#!/usr/bin/env node
/**
 * 狼人杀 → 飞书表格 同步桥接（部署到公司内网服务器）
 * - 纯 Node 实现（兼容 Node 14），无外部依赖，直接用 node 运行
 * - 用飞书 OpenAPI（appId/appSecret 换 tenant_access_token）读写表格
 * - 前端 H5 通过 nginx 反代 /werewolf-sync 访问本服务
 *
 * 复盘：每个游戏月自动新建子表 tab（如「2026-09复盘」），每局一行 14 列表格（表头深蓝+冻结）。
 * 赛季：按自然季度，新季度首局同步时把上季度排名前 3 存入「历赛季前三」tab，并清零排名表开新赛季。
 *
 * 环境变量：
 *   APP_ID            飞书应用 App ID
 *   APP_SECRET        飞书应用 App Secret
 *   SPREADSHEET_TOKEN 飞书表格 token
 *   RANK_SHEET_ID     「积分统计排名」sheet_id
 *   RECORD_SHEET_ID   旧「每局复盘记录」sheet_id（仅用于 gameId 幂等去重）
 *   ACCESS_PASSWORD   同步口令（前端带 x-access-password 头）
 *   PORT              监听端口（默认 3460）
 * 启动：PORT=3460 APP_ID=.. APP_SECRET=.. node server.js
 */
"use strict"

const http = require("http")
const fs = require("fs")
const path = require("path")
const { layoutFor, headerRow, gameRow, gameRows, leftBodySegments, monthTabTitle, headerMerges, rowMerges, titleMergesFor } = require("./record-block.cjs")
const {
  quarterKeyOf,
  quarterLater,
  quarterBefore,
  rankHasHistory,
  readConfigSeason,
  archiveRowFor,
  rankResetRows,
  CONFIG_SEASON_CELL,
} = require("./season-archive.cjs")

// 自动加载同目录 .env（KEY=VALUE 每行一行，忽略 # 注释）
const envFile = path.join(__dirname, ".env")
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith("#")) continue
    const eq = t.indexOf("=")
    if (eq > 0) {
      const k = t.slice(0, eq).trim()
      const v = t.slice(eq + 1).trim()
      if (k && process.env[k] === undefined) process.env[k] = v
    }
  }
}

const PORT = Number(process.env.PORT || 3460)
const ENV = {
  /** 飞书 OpenAPI 根地址；仅测试/私有化部署需要覆盖，默认官方地址 */
  FEISHU_BASE: process.env.FEISHU_BASE || "https://open.feishu.cn",
  APP_ID: process.env.APP_ID || "",
  APP_SECRET: process.env.APP_SECRET || "",
  SPREADSHEET_TOKEN: process.env.SPREADSHEET_TOKEN || "",
  RANK_SHEET_ID: process.env.RANK_SHEET_ID || "",
  RECORD_SHEET_ID: process.env.RECORD_SHEET_ID || "",
  ACCESS_PASSWORD: process.env.ACCESS_PASSWORD || "",
}
const SEASONS_TAB_TITLE = "历赛季前三"

// 狼人杀飞书群 chat_id（读群成员用；可用环境变量覆盖）
const WEREWOLF_CHAT_ID = process.env.WEREWOLF_CHAT_ID || "oc_336d1cd3a4eb1ea9187d4114dd616fc8"

// 月度复盘布局（F=整局一合并块左对齐/默认），可用 LAYOUT_MODE 覆盖
const LAYOUT = String(process.env.LAYOUT_MODE || "F").toUpperCase()

// ===== 飞书 tenant_access_token 缓存 =====
let tokenCache = { token: "", expireAt: 0 }

async function getTenantToken() {
  const now = Date.now()
  if (tokenCache.token && now < tokenCache.expireAt) return tokenCache.token
  const res = await fetchJson(`${ENV.FEISHU_BASE}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: ENV.APP_ID, app_secret: ENV.APP_SECRET }),
  })
  if (!res.tenant_access_token) throw new Error("获取飞书 token 失败: " + (res.code || "") + " " + (res.msg || ""))
  tokenCache = { token: res.tenant_access_token, expireAt: now + ((res.expire || 7200) - 300) * 1000 }
  return res.tenant_access_token
}

/** 通用 fetch + JSON（兼容 Node 14） */
const https = require("https")
const httpMod = require("http")

/** 值得重试的 socket 错误：连接被重置/超时/断连/临时 DNS 抖动 */
const TRANSIENT_ERR_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EAI_AGAIN",
])
/** 值得重试的 HTTP 状态：限流与网关类瞬时故障 */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

const REQ_TIMEOUT_MS = Number(process.env.SYNC_REQ_TIMEOUT_MS || 20000)
const MAX_ATTEMPTS = Number(process.env.SYNC_MAX_ATTEMPTS || 4)
const BASE_BACKOFF_MS = Number(process.env.SYNC_BACKOFF_MS || 300)
const MAX_BACKOFF_MS = 5000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 指数退避 + 抖动，避免多个并发同步同时重试打爆对端 */
function backoffMs(attempt) {
  const base = Math.min(BASE_BACKOFF_MS * Math.pow(2, attempt - 1), MAX_BACKOFF_MS)
  return Math.round(base * (0.7 + Math.random() * 0.6))
}

function isRetryableError(err) {
  return !!(err && typeof err.code === "string" && TRANSIENT_ERR_CODES.has(err.code))
}

/**
 * 飞书 IP 亲和：部分机房/出口对 open.feishu.cn 的部分 CDN 节点会随机
 * RST 连接（实测 16 个 IP 中 13 个不稳定、3 个稳定）。DNS 轮询会随机命中
 * 坏节点导致 read ECONNRESET。这里按 Pinned_IP 顺序轮换，让重试换节点，
 * 而不是重连同一个坏节点。未配置时行为与之前完全一致。
 */
const PINNED_IPS = String(process.env.SYNC_PINNED_IPS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
/** 每个 host 下一个游标，保证同一节点连挂后换下一个 */
const ipCursor = new Map()
function nextPinnedIp(hostname) {
  if (!PINNED_IPS.length) return undefined
  const start = ipCursor.get(hostname) || 0
  const ip = PINNED_IPS[start % PINNED_IPS.length]
  ipCursor.set(hostname, (start + 1) % PINNED_IPS.length)
  return ip
}

/** 单次请求，返回 { status, body }；由调用方判断业务错误码 */
function requestOnce(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const mod = u.protocol === "https:" ? https : httpMod
    const pinned = nextPinnedIp(u.hostname)
    // connect 到指定 IP，但 SNI 与 Host 仍用域名，证书与路由才正确
    const target = pinned
      ? { protocol: u.protocol, host: pinned, servername: u.hostname, path: u.pathname + u.search }
      : u
    const req = mod.request(
      target,
      {
        method: opts.method || "GET",
        headers: Object.assign({ Host: u.host }, opts.headers || {}),
        // 每次新建连接：keep-alive 复用的 socket 若已被对端关闭，
        // 读第一口就会抛 ECONNRESET（低 QPS 场景下握手开销可忽略）
        agent: false,
        timeout: opts.timeout || REQ_TIMEOUT_MS,
      },
      (res) => {
        let data = ""
        res.setEncoding("utf8")
        res.on("data", (c) => (data += c))
        res.on("end", () => resolve({ status: res.statusCode, body: data }))
        res.on("error", reject)
      },
    )
    req.on("timeout", () => {
      const e = new Error(`请求超时（${req.timeout || REQ_TIMEOUT_MS}ms）`)
      e.code = "ETIMEDOUT"
      req.destroy(e)
    })
    req.on("error", reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

/**
 * 带超时与重试的 JSON 请求。
 * 瞬时网络故障（ECONNRESET 等）与 429/5xx 会按指数退避重试；
 * 业务级 4xx 仍原样返回给调用方按飞书错误码处理。
 */
async function fetchJson(url, opts = {}) {
  const max = Math.max(1, Number(opts.retries != null ? opts.retries : MAX_ATTEMPTS))
  let lastErr = null
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      const { status, body } = await requestOnce(url, opts)
      const parsed = (() => {
        try {
          return JSON.parse(body)
        } catch {
          return { raw: body }
        }
      })()
      if (RETRYABLE_STATUS.has(status) && attempt < max) {
        lastErr = new Error(`上游返回 HTTP ${status}`)
        lastErr.status = status
        await sleep(backoffMs(attempt))
        continue
      }
      if (RETRYABLE_STATUS.has(status)) {
        // 重试用尽：抛出而不是把 5xx 当成空数据静默吞掉
        const e = new Error(`上游返回 HTTP ${status}（已重试 ${max} 次）`)
        e.status = status
        throw e
      }
      return parsed
    } catch (e) {
      lastErr = e
      if (attempt >= max || !isRetryableError(e)) throw e
      await sleep(backoffMs(attempt))
    }
  }
  throw lastErr || new Error("请求失败")
}

function checkAuth(req) {
  return req.headers["x-access-password"] === ENV.ACCESS_PASSWORD
}

function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
}

/**
 * 拉取飞书群成员（分页遍历；去空、去重、保持顺序）。
 * 返回 [{ member_id, name }]，与本地桥接 /api/members 结构对齐，便于 dev/prod 共用前端。
 */
async function fetchGroupMembers(token) {
  const users = []
  const seen = new Set()
  let pageToken = ""
  for (let guard = 0; guard < 50; guard++) {
    const qs =
      "member_id_type=open_id&page_size=100" +
      (pageToken ? "&page_token=" + encodeURIComponent(pageToken) : "")
    const res = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/im/v1/chats/${WEREWOLF_CHAT_ID}/members?${qs}`,
      { headers: authHeaders(token) },
    )
    if (res.code && res.code !== 0) throw new Error("读群成员失败: " + res.code + " " + (res.msg || ""))
    const data = res.data || {}
    const items = data.items || []
    for (const it of items) {
      const id = String((it && it.member_id) || "")
      const name = String((it && (it.name || it.member_id)) || "").trim()
      const key = name || id
      if (key && !seen.has(key)) {
        seen.add(key)
        users.push({ member_id: id, name })
      }
    }
    if (!data.has_more) break
    pageToken = data.page_token || ""
    if (!pageToken) break
  }
  return users
}

// ===== 通用表格读写 =====
/** 拍平单元格值：富文本片段数组 / {text} / 普通字符串统一为纯文本 */
function cellPlainText(v) {
  if (v == null) return ""
  if (typeof v === "string" || typeof v === "number") return String(v)
  if (Array.isArray(v)) return v.map(cellPlainText).join("")
  if (typeof v === "object" && typeof v.text === "string") return v.text
  return String(v)
}

async function readValues(token, sheetId, range) {
  const url = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values/${sheetId}!${range}`
  const rr = await fetchJson(url, { headers: { Authorization: `Bearer ${token}` } })
  if (rr.code && rr.code !== 0) throw new Error("读取失败: " + rr.code + " " + (rr.msg || ""))
  return (rr.data && rr.data.valueRange && rr.data.valueRange.values) || []
}

/** 数字 → 列字母（1 起，如 27 → AA） */
function colToLetters(n) {
  let s = ""
  while (n > 0) {
    n--
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26)
  }
  return s
}

/** 起始格 + 数据 → 显式区间（如 A1 + 14 列 → A1:N1）。飞书 values 批量接口不接受裸起始格（会 90202 wrong range）；列宽取所有行最大值 */
function rangeFor(startCell, values) {
  const m = String(startCell).match(/^([A-Z]+)(\d+)$/)
  const rows = Array.isArray(values) ? values.length : 0
  if (!m || !rows) return String(startCell)
  let cols = 1
  for (const r of values) {
    if (r && Array.isArray(r) && r.length > cols) cols = r.length
  }
  let ci = 0
  for (const ch of m[1]) ci = ci * 26 + (ch.charCodeAt(0) - 64)
  const lastCol = colToLetters(ci + cols - 1)
  const lastRow = parseInt(m[2], 10) + rows - 1
  return `${m[1]}${parseInt(m[2], 10)}:${lastCol}${lastRow}`
}

async function writeValues(token, sheetId, startCell, values) {
  const url = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`
  const range = `${sheetId}!${rangeFor(startCell, values)}`
  const res = await fetchJson(url, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ valueRanges: [{ range, values }] }),
  })
  if (res.code && res.code !== 0) throw new Error("写值失败: " + res.code + " " + (res.msg || ""))
}

/** 写入带局部样式（segmentStyle）的富文本单元格（PUT /values） */
async function writeRichCell(token, sheetId, cell, segments) {
  const url = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values`
  const res = await fetchJson(url, {
    method: "PUT",
    headers: authHeaders(token),
    body: JSON.stringify({ valueRange: { range: `${sheetId}!${cell}:${cell}`, values: [[segments]] } }),
  })
  if (res.code && res.code !== 0) throw new Error("写富文本失败: " + res.code + " " + (res.msg || ""))
}

/** 找最后一行有数据的行号（1 起），空表返回 1 */
function lastDataRow(values) {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i]
    if (v && v.some((x) => x !== null && x !== undefined && cellPlainText(x).trim() !== "")) return i + 1
  }
  return 1
}

// ===== 子表（tab）管理 =====
async function listSheets(token) {
  const url = `${ENV.FEISHU_BASE}/open-apis/sheets/v3/spreadsheets/${ENV.SPREADSHEET_TOKEN}/sheets/query`
  const res = await fetchJson(url, { headers: { Authorization: `Bearer ${token}` } })
  if (res.code && res.code !== 0) throw new Error("读工作簿失败: " + res.code + " " + (res.msg || ""))
  const map = new Map()
  for (const s of (res.data && res.data.sheets) || []) {
    if (s && s.sheet_id && s.title) map.set(s.title, s.sheet_id)
  }
  return map
}

async function addSheet(token, title, index) {
  const url = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/sheets_batch_update`
  const properties = { title }
  // 不传 index 时飞书默认插到 index 0（最前）；显式传现有表数量则追加到末尾
  if (typeof index === "number" && index >= 0) properties.index = index
  const res = await fetchJson(url, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ requests: [{ addSheet: { properties } }] }),
  })
  if (res.code && res.code !== 0) throw new Error("建 tab 失败: " + res.code + " " + (res.msg || ""))
  const sid =
    res.data &&
    res.data.replies &&
    res.data.replies[0] &&
    res.data.replies[0].addSheet &&
    res.data.replies[0].addSheet.properties &&
    res.data.replies[0].addSheet.properties.sheetId
  if (!sid) throw new Error("建 tab 响应无 sheetId")
  return sid
}

/** 确保标题 tab 存在；不存在则创建并初始化，返回 { sheetId, created }。飞书对删表/建表的快照最终一致，90210（标题已存在于快照）时轮询重列并复用，避免建表偶发失败 */
async function ensureSheet(token, title, initFn, index) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const map = await listSheets(token)
    if (map.has(title)) return { sheetId: map.get(title), created: false }
    let sheetId
    try {
      sheetId = await addSheet(token, title, typeof index === "number" ? index : map.size)
    } catch (e) {
      if (attempt < 5 && String((e && e.message) || "").includes("90210")) {
        await new Promise((r) => setTimeout(r, 15000))
        continue
      }
      throw e
    }
    await initFn(token, sheetId, title)
    return { sheetId, created: true }
  }
  const map = await listSheets(token)
  const sheetId = map.get(title)
  if (sheetId) {
    await initFn(token, sheetId, title)
    return { sheetId, created: true }
  }
  throw new Error("建 tab 始终失败: 90210 快照未收敛")
}

/** 合并单元格（失败只告警，不阻断数据落盘） */
async function safeStyle(fn) {
  try {
    await fn()
  } catch (e) {
    console.error("[warn] 复盘样式失败（数据不受影响）:", (e && e.message) || e)
  }
}

/** 月度复盘 tab 初始化：表头 + 合并 + 表头样式 + 列宽 + 行高 + 冻结 */
async function initMonthTab(token, sheetId, title) {
  await safeStyle(async () => {
    const L = layoutFor(LAYOUT)
    // 布局 G：无表头行，数据从第 1 行开始；其他布局保留表头
    if (LAYOUT !== "G") {
      // 表头标题按时间显示，如「2026年09月 对局记录」
      const m = String(title || "").match(/^(\d{4})-(\d{2})复盘$/)
      const headerCell = m ? `${m[1]}年${String(m[2])}月 对局记录` : (title ? `${title} 对局记录` : headerRow(LAYOUT)[0])
      const headerVals = headerRow(LAYOUT)
      headerVals[0] = headerCell
      await writeValues(token, sheetId, "A1", [headerVals])
      const mergeUrl = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/merge_cells`
      for (const range of headerMerges(LAYOUT)) {
        const mRes = await fetchJson(mergeUrl, {
          method: "POST",
          headers: authHeaders(token),
          body: JSON.stringify({ range: `${sheetId}!${range}`, mergeType: "MERGE_ALL" }),
        })
        if (mRes.code && mRes.code !== 0) throw new Error("合并失败: " + mRes.code + " " + (mRes.msg || ""))
      }
      const sRes = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            data: [{ ranges: [`${sheetId}!${L.headerStyle}`], style: { backColor: "#1668dc", foreColor: "#ffffff", font: { bold: true, size: "11pt/1.5" }, hAlign: 2, vAlign: 1 } }],
          }),
        },
      )
      if (sRes.code && sRes.code !== 0) throw new Error("表头样式失败: " + sRes.code + " " + (sRes.msg || ""))
      // 表头行高 30px
      const hRes = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            dimension: { sheetId, majorDimension: "ROWS", startIndex: 1, endIndex: 1 },
            dimensionProperties: { fixedSize: 30 },
          }),
        },
      )
      if (hRes.code && hRes.code !== 0) throw new Error("表头行高失败: " + hRes.code + " " + (hRes.msg || ""))
      // 冻结表头首行
      await fetchJson(`${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/frozen_rows`, {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ sheetId, frozenRowCount: 1 }),
      })
    }
    // 列宽（px，逐列）——所有布局都需要
    for (const [letters, px] of Object.entries(L.widths)) {
      const start = colToIndex(letters)
      const dRes = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            dimension: { sheetId, majorDimension: "COLUMNS", startIndex: start, endIndex: start + 1 },
            dimensionProperties: { fixedSize: px },
          }),
        },
      )
      if (dRes.code && dRes.code !== 0) throw new Error("列宽失败: " + dRes.code + " " + (dRes.msg || ""))
    }
  })
}

/** 列名 → 1 起始索引（飞书维度索引 >=1，如 A=1） */
function colToIndex(letters) {
  let n = 0
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

/** 「历赛季前三」tab 初始化：表头 + 样式（配置存 Z1，不占 A/B） */
async function initSeasonsTab(token, sheetId) {
  await safeStyle(async () => {
    // 表头 A1:B1 = "赛季"/"前三名"；配置存 Z1（远端）
    await writeValues(token, sheetId, "A1", [["赛季", "前三名"]])
    const sRes = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
      {
        method: "PUT",
        headers: authHeaders(token),
        body: JSON.stringify({
          data: [{ ranges: [`${sheetId}!A1:B1`], style: { backColor: "#1668dc", foreColor: "#ffffff", font: { bold: true, size: "11pt/1.5" }, hAlign: 2, vAlign: 1 } }],
        }),
      },
    )
    if (sRes.code && sRes.code !== 0) throw new Error("表头样式失败: " + sRes.code + " " + (sRes.msg || ""))
    for (const [key, px] of Object.entries({ A: 180, B: 450 })) {
      const start = colToIndex(key)
      await fetchJson(`${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`, {
        method: "PUT",
        headers: authHeaders(token),
        body: JSON.stringify({
          dimension: { sheetId, majorDimension: "COLUMNS", startIndex: start, endIndex: start + 1 },
          dimensionProperties: { fixedSize: px },
        }),
      })
    }
  })
}

// ===== 幂等去重 =====
/**
 * 判断某个 A 列单元格是否属于该 gameId。
 * 旧 14 列布局：A 列整格就是 gameId；
 * 卡片块布局 F：A 列整格是「🎮 第1局｜2026/9/28\n🃏 板子…」多行合并块；
 * 卡片块布局 G：标题行 A 列是「HH:mm  🧑‍⚖️ 法官：…  ｜ #gameId」。
 * 因此不能整格全等比较，只能在首行内按 token 匹配，并用数字边界避免
 * 「第1局」误配到「第11局」「第21局」。
 */
function cellHasGameId(cell, gameId) {
  const text = cellPlainText(cell)
  const g = String(gameId == null ? "" : gameId).trim()
  if (!g) return false
  if (text.trim() === g) return true
  const firstLine = text.split("\n")[0] || ""
  const idx = firstLine.indexOf(g)
  if (idx < 0) return false
  const before = idx > 0 ? firstLine[idx - 1] : ""
  const after = firstLine[idx + g.length]
  if (before && /[0-9]/.test(before)) return false
  if (after && /[0-9]/.test(after)) return false
  return true
}

async function hasGameId(token, gameId, monthTabId) {
  if (!gameId) return false
  if (monthTabId) {
    const a = await readValues(token, monthTabId, "A1:A5000")
    if (a.some((v) => v && cellHasGameId(v[0], gameId))) return true
  }
  if (ENV.RECORD_SHEET_ID) {
    const b = await readValues(token, ENV.RECORD_SHEET_ID, "A1:A5000")
    if (b.some((v) => v && cellHasGameId(v[0], gameId))) return true
  }
  return false
}

/**
 * 在月度复盘 A 列中定位某局的表行号（1 起）。找不到返回 null。
 * - F 布局 / 带 #gameId 标记：A 列首行含 gameId 即命中
 * - 旧 G 布局无标记：按「原始时间串 + 第N局」匹配（时间精确到秒，唯一）
 */
function locateGameRowIndex(rows, body, layoutName) {
  const gameId = String((body && body.gameId) || "").trim()
  const ju = (String(gameId).match(/第(\d+)局/) || [])[1]
  const dateText = String((body && body.date) || "")
  for (let i = 0; i < rows.length; i++) {
    const cell = rows[i] && rows[i][0]
    if (gameId && cellHasGameId(cell, gameId)) return i + 1
    const firstLine = cellPlainText(cell).split("\n")[0]
    if (dateText && ju && firstLine.includes(dateText) && firstLine.includes(`第${ju}局`)) return i + 1
  }
  return null
}

/**
 * 计算回滚时的排名扣减（纯函数）。rankValues = 排名表 A2:K 的数据行。
 * entries = [{ name, win, score }]，返回 { updates:[{row, vals:[场次,胜,负,胜率,积分]}], missing:[name] }。
 * row 为实际表行号（数据行索引 i 对应表行 i+2）。
 */
function deductRankingRows(rankValues, entries) {
  const nameToRow = new Map()
  for (let i = 0; i < rankValues.length; i++) {
    const nick = String(rankValues[i] && rankValues[i][1] != null ? rankValues[i][1] : "").trim()
    if (nick) nameToRow.set(nick, i + 2)
  }
  const updates = []
  const missing = []
  for (const e of entries || []) {
    if (!e || !e.name) continue
    const row = nameToRow.get(String(e.name).trim())
    if (!row) {
      missing.push(e.name)
      continue
    }
    const prev = rankValues[row - 2] || []
    const games = Math.max(0, Number(prev[2] || 0) - 1)
    const wins = Math.max(0, Number(prev[3] || 0) - (e.win ? 1 : 0))
    const losses = Math.max(0, Number(prev[4] || 0) - (e.win ? 0 : 1))
    const score = Math.round((Number(prev[6] || 0) - Number(e.score || 0)) * 10) / 10
    const rate = games ? ((wins / games) * 100).toFixed(2) + "%" : "0.00%"
    updates.push({ row, vals: [games, wins, losses, rate, score] })
  }
  return { updates, missing }
}

/**
 * 计算回滚时的荣誉次数扣减（纯函数）。rankValues = 排名表 A2:K 的数据行。
 * honors = { mvp, svp }；返回 { updates:[{row, vals:[MVP,SVP]}], missing:[name] }。
 * 计数下限 0；找不到的玩家进 missing。背锅不落排名表。
 */
function deductHonorRows(rankValues, honors) {
  const nameToRow = new Map()
  for (let i = 0; i < rankValues.length; i++) {
    const nick = String(rankValues[i] && rankValues[i][1] != null ? rankValues[i][1] : "").trim()
    if (nick) nameToRow.set(nick, i + 2)
  }
  const updates = []
  const missing = []
  const apply = (name, field) => {
    const key = String(name == null ? "" : name).trim()
    if (!key) return
    const row = nameToRow.get(key)
    if (!row) {
      if (!missing.includes(key)) missing.push(key)
      return
    }
    let u = updates.find((x) => x.row === row)
    if (!u) {
      const prev = rankValues[row - 2] || []
      u = { row, vals: [honorCount(prev[7]), honorCount(prev[8])] }
      updates.push(u)
    }
    const idx = field === "mvp" ? 0 : 1
    u.vals[idx] = Math.max(0, u.vals[idx] - 1)
  }
  if (honors) {
    apply(honors.mvp, "mvp")
    apply(honors.svp, "svp")
  }
  return { updates, missing }
}

/** 写回荣誉次数 H:I 列 */
async function writeRankHonorUpdates(token, updates) {
  if (!updates.length) return
  const res = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ valueRanges: updates.map((u) => ({ range: `${ENV.RANK_SHEET_ID}!H${u.row}:I${u.row}`, values: [u.vals] })) }),
    },
  )
  if (res.code && res.code !== 0) throw new Error("扣回荣誉次数失败: " + res.code + " " + res.msg)
}

/** 计算回滚时的法官积分扣减（纯函数）。返回 { row, score } 或 null。 */
function deductJudgeRow(rankValues, judge) {
  if (!judge || !judge.name) return null
  const score = Number(judge.score || 0)
  if (!score) return null
  for (let i = 0; i < rankValues.length; i++) {
    const nick = String(rankValues[i] && rankValues[i][1] != null ? rankValues[i][1] : "").trim()
    if (nick === String(judge.name).trim()) {
      const s = Math.round((Number(rankValues[i][6] || 0) - score) * 10) / 10
      return { row: i + 2, score: s }
    }
  }
  return null
}

// ===== 季度存档 + 排名清零 =====
/** 把 rankRows 的前三按 quarterKey 追加到「历赛季前三」，并清零排名表 */
async function archiveAndReset(token, seasonsId, cfgRows, rankRows, quarterKey) {
  const archRow = archiveRowFor(rankRows.slice(1), quarterKey, new Date().toLocaleString())
  const sNext = lastDataRow(cfgRows) + 1
  await writeValues(token, seasonsId, `A${sNext}`, [archRow])
  await writeValues(token, ENV.RANK_SHEET_ID, "A1", rankResetRows(rankRows))
}

async function archiveSeasonIfChanged(token, date) {
  const seasonKey = quarterKeyOf(date)
  if (!seasonKey) return
  const seasons = await ensureSheet(token, SEASONS_TAB_TITLE, initSeasonsTab)
  const cfgRows = await readValues(token, seasons.sheetId, "A1:Z100")
  const cur = readConfigSeason(cfgRows)
  if (cur && !quarterLater(seasonKey, cur)) return
  const rankRows = await readValues(token, ENV.RANK_SHEET_ID, "A1:K200")
  if (cur) {
    // 上季度（cur）前三 →「历赛季前三」追加一行，再清零开新赛季
    await archiveAndReset(token, seasons.sheetId, cfgRows, rankRows, cur)
  } else if (rankHasHistory(rankRows)) {
    // 首跑但排名已有累计：视为上一季度遗留，归档+清零，避免静默跳过赛季边界
    const prev = quarterBefore(seasonKey)
    if (prev) await archiveAndReset(token, seasons.sheetId, cfgRows, rankRows, prev)
  }
  await writeValues(token, seasons.sheetId, CONFIG_SEASON_CELL, [[seasonKey]])
}

// ===== 月度复盘追加 =====
const RECORD_READ_LIMIT = 5000

function wrapRangeFor(layout, row) {
  const [a, b] = String(layout.wrapCols).split(":")
  return `${a}${row}:${b}${row}`
}

async function decorateGameRow(token, sheetId, titleRow, bodyRow, layoutName) {
  const L = layoutFor(layoutName)
  await safeStyle(async () => {
    const mergeUrl = `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/merge_cells`
    // 标题行合并 + 样式（蓝底、居中）
    for (const range of titleMergesFor(titleRow, layoutName)) {
      const mRes = await fetchJson(mergeUrl, {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ range: `${sheetId}!${range}`, mergeType: "MERGE_ALL" }),
      })
      if (mRes.code && mRes.code !== 0) throw new Error("合并失败: " + mRes.code + " " + (mRes.msg || ""))
    }
    const lastCol = colToLetters(L.cols)
    const sTitle = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
      {
        method: "PUT",
        headers: authHeaders(token),
        body: JSON.stringify({
          data: [{ ranges: [`${sheetId}!A${titleRow}:${lastCol}${titleRow}`], style: { backColor: "#1668dc", foreColor: "#ffffff", font: { bold: true, size: "11pt/1.5" }, hAlign: 0, vAlign: 2, border: { bottom: { color: "#1668dc", style: "SOLID" } } } }],
        }),
      },
    )
    if (sTitle.code && sTitle.code !== 0) throw new Error("标题行样式失败: " + sTitle.code + " " + (sTitle.msg || ""))
    // 内容行合并 + 样式（左对齐、白底、边框、自动换行）
    if (bodyRow) {
      const bodyRanges = rowMerges(bodyRow, layoutName)
      for (const range of bodyRanges) {
        const mRes = await fetchJson(mergeUrl, {
          method: "POST",
          headers: authHeaders(token),
          body: JSON.stringify({ range: `${sheetId}!${range}`, mergeType: "MERGE_ALL" }),
        })
        if (mRes.code && mRes.code !== 0) throw new Error("合并失败: " + mRes.code + " " + (mRes.msg || ""))
      }
      const sBody = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            data: [{ ranges: bodyRanges.map((r) => `${sheetId}!${r}`), style: { backColor: "#ffffff", foreColor: "#111827", font: { size: "11pt/1.5" }, hAlign: 0, vAlign: 0, textWrap: true, border: { borderAll: { color: "#e5e7eb", style: "SOLID" } } } }],
          }),
        },
      )
      if (sBody.code && sBody.code !== 0) throw new Error("内容行样式失败: " + sBody.code + " " + (sBody.msg || ""))
      // 行高：标题行固定 36px（左对齐+底部留白），内容行按内容估算（最低 400px）
      await Promise.all([
        fetchJson(`${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`, {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            dimension: { sheetId, majorDimension: "ROWS", startIndex: titleRow, endIndex: titleRow },
            dimensionProperties: { fixedSize: 36 },
          }),
        }),
        autoSizeRowEstimate(token, sheetId, bodyRow, false),
      ])
    } else {
      // 兼容旧布局：单行
      const sRes = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            data: [{ ranges: [`${sheetId}!A${titleRow}:${lastCol}${titleRow}`], style: { font: { size: "11pt/1.5" }, hAlign: 0, vAlign: 0, border: { borderAll: { color: "#e5e7eb", style: "SOLID" } } } }],
          }),
        },
      )
      if (sRes.code && sRes.code !== 0) throw new Error("行样式失败: " + sRes.code + " " + (sRes.msg || ""))
      const wRes = await fetchJson(
        `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
        {
          method: "PUT",
          headers: authHeaders(token),
          body: JSON.stringify({
            data: [{ ranges: [`${sheetId}!${wrapRangeFor(L, titleRow)}`], style: { vAlign: 0, textWrap: true } }],
          }),
        },
      )
      if (wRes.code && wRes.code !== 0) throw new Error("换行样式失败: " + wRes.code + " " + (wRes.msg || ""))
      await autoSizeRowEstimate(token, sheetId, titleRow, false)
    }
  })
}

/** 某列（1 起始）在布局中的展示宽度：落在合并块里则取合并总宽，否则取本列宽 */
function contentWidthFor(L, idx) {
  const n = idx + 1
  for (const range of L.mergesFor(1)) {
    const [a, b] = String(range).replace(/\d+/g, "").split(":")
    const s = colToIndex(a)
    const e = colToIndex(b)
    if (n >= s && n <= e) {
      let w = 0
      for (let c = s; c <= e; c++) w += L.widths[colToLetters(c)] || 0
      return w
    }
  }
  return L.widths[colToLetters(idx + 1)] || 0
}

// 行高：按内容行数估算像素高度（合并块按总宽估算换行数）
async function autoSizeRowEstimate(token, sheetId, row, isTitleRow = false) {
  const L = layoutFor(LAYOUT)
  const rows = await readValues(token, sheetId, `A${row}:${colToLetters(L.cols)}${row}`)
  const data = rows[0] || []
  let lines = 1
  for (let i = 0; i < data.length; i++) {
    const cell = cellPlainText(data[i])
    if (!cell) continue
    const colPx = contentWidthFor(L, i)
    const charsPerLine = Math.max(4, Math.floor((colPx * 1.15) / 16)) // 11pt 中文约 16px/字，含间隙
    const cellLines = cell.split("\n").reduce((n, seg) => n + Math.max(1, Math.ceil((seg.length || 1) / charsPerLine)), 0)
    if (cellLines > lines) lines = cellLines
  }
  // 布局 G 内容行最低 400px，标题行固定 30px
  const minPx = LAYOUT === "G" && !isTitleRow ? 400 : 36
  const px = Math.max(minPx, Math.round(lines * 22 + 12))
  await fetchJson(`${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`, {
    method: "PUT",
    headers: authHeaders(token),
    body: JSON.stringify({
      dimension: { sheetId, majorDimension: "ROWS", startIndex: row, endIndex: row },
      dimensionProperties: { fixedSize: px },
    }),
  })
}

function monthTabInsertIndex(titles, title) {
  const monthTabs = []
  titles.forEach((t, i) => { if (/^\d{4}-\d{2}复盘$/.test(t)) monthTabs.push({ t, i }) })
  if (!monthTabs.length) return titles.length
  // 倒序：新月份插到比它旧的月份前面；都比它新则放到月度块末尾
  for (const m of monthTabs) {
    if (title > m.t) return m.i
  }
  return monthTabs[monthTabs.length - 1].i + 1
}

async function appendMonthGame(token, body) {
  const title = monthTabTitle(body.date)
  const L = layoutFor(LAYOUT)
  // 新建月度复盘 tab 按月份倒序排列（新月份在前）；已存在则不移动
  const titles = [...(await listSheets(token)).keys()]
  const { sheetId } = await ensureSheet(token, title, initMonthTab, monthTabInsertIndex(titles, title))
  const rows = await readValues(token, sheetId, `A1:${colToLetters(L.cols)}${RECORD_READ_LIMIT}`)
  let nextRow = lastDataRow(rows) + 1
  // 布局 G 无表头：空表时从第 1 行开始；非空表在顶部插入 2 行实现倒序（最新在上）
  if (LAYOUT === "G" && nextRow === 2) nextRow = 1
  if (LAYOUT === "G" && nextRow > 1) {
    if (lastDataRow(rows) + 2 > RECORD_READ_LIMIT) throw new Error(`复盘表已写满（${RECORD_READ_LIMIT} 行），请扩容或归档后重试`)
    const ins = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/insert_dimension_range`,
      {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ dimension: { sheetId, majorDimension: "ROWS", startIndex: 0, endIndex: 2 } }),
      },
    )
    if (ins.code && ins.code !== 0) throw new Error("顶部插入复盘行失败: " + ins.code + " " + (ins.msg || ""))
    nextRow = 1
  }
  if (nextRow > RECORD_READ_LIMIT) throw new Error(`复盘表已写满（${RECORD_READ_LIMIT} 行），请扩容或归档后重试`)
  // 写入：布局 G 双行，其他布局单行
  let titleRow, bodyRow
  if (LAYOUT === "G") {
    const [tRow, bRow] = gameRows(body, LAYOUT)
    titleRow = nextRow
    bodyRow = nextRow + 1
    await writeValues(token, sheetId, `A${titleRow}`, [tRow])
    await writeValues(token, sheetId, `A${bodyRow}`, [[bRow[L.slots.left] || ""]])
    await writeValues(token, sheetId, `C${bodyRow}`, [[bRow[L.slots.right] || ""]])
  } else {
    titleRow = nextRow
    await writeValues(token, sheetId, `A${titleRow}`, [gameRow(body, LAYOUT)])
  }
  await decorateGameRow(token, sheetId, titleRow, bodyRow, LAYOUT)
  if (LAYOUT === "G" && bodyRow) {
    try {
      await writeRichCell(token, sheetId, `A${bodyRow}`, leftBodySegments(body))
    } catch (e) {
      const [, bRow] = gameRows(body, LAYOUT)
      await writeValues(token, sheetId, `A${bodyRow}`, [[bRow[L.slots.left] || ""]])
    }
  }
}

// ===== 更新积分排名 =====
/** 荣誉次数增量：{ mvp, svp } → Map<昵称, {mvp,svp}>（各 +1 次）；背锅不落排名表 */
function honorDeltas(honors) {
  const d = new Map()
  const add = (name, field) => {
    const key = String(name == null ? "" : name).trim()
    if (!key) return
    const cur = d.get(key) || { mvp: 0, svp: 0 }
    cur[field] += 1
    d.set(key, cur)
  }
  if (honors) {
    add(honors.mvp, "mvp")
    add(honors.svp, "svp")
  }
  return d
}

/** 荣誉列取整计数（兼容 "-"、空、非法值） */
function honorCount(v) {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) && n > 0 ? n : 0
}

async function updateRanking(token, rows, honors) {
  const readUrl =
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values/${ENV.RANK_SHEET_ID}!A2:K200`
  const readRes = await fetchJson(readUrl, { headers: { Authorization: `Bearer ${token}` } })
  if (readRes.code && readRes.code !== 0) throw new Error("读排名失败: " + readRes.code)
  const values = (readRes.data && readRes.data.valueRange && readRes.data.valueRange.values) || []

  const nameToRow = new Map()
  for (let i = 0; i < values.length; i++) {
    const nick = String(values[i] && values[i][1] ? values[i][1] : "").trim()
    if (nick) nameToRow.set(nick, i + 2)
  }

  const agg = new Map()
  for (const r of rows) {
    if (!r.name) continue
    const cur = agg.get(r.name) || { games: 0, wins: 0, score: 0 }
    cur.games++
    if (r.win) cur.wins++
    cur.score += r.score
    agg.set(r.name, cur)
  }

  const hd = honorDeltas(honors)
  const updates = []
  const appends = []
  let nextRank = nameToRow.size + 1
  for (const [name, a] of agg) {
    const row = nameToRow.get(name)
    const d = hd.get(name) || { mvp: 0, svp: 0 }
    if (row) {
      const prev = values[row - 2] || []
      const g = Number(prev[2] || 0) + a.games
      const w = Number(prev[3] || 0) + a.wins
      const l = Number(prev[4] || 0) + (a.games - a.wins)
      const s = Number(prev[6] || 0) + a.score
      const rate = g ? ((w / g) * 100).toFixed(2) + "%" : "0.00%"
      updates.push({
        row,
        vals: [g, w, l, rate, s],
        honor: [honorCount(prev[7]) + d.mvp, honorCount(prev[8]) + d.svp],
      })
    } else {
      const rate = a.games ? ((a.wins / a.games) * 100).toFixed(2) + "%" : "0.00%"
      appends.push([nextRank, name, a.games, a.wins, a.games - a.wins, rate, a.score, d.mvp, d.svp, "-", "-"])
      nextRank++
    }
  }

  if (updates.length) {
    const valueRanges = []
    for (const u of updates) {
      valueRanges.push({ range: `${ENV.RANK_SHEET_ID}!C${u.row}:G${u.row}`, values: [u.vals] })
      valueRanges.push({ range: `${ENV.RANK_SHEET_ID}!H${u.row}:I${u.row}`, values: [u.honor] })
    }
    const res = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`,
      {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ valueRanges }),
      },
    )
    if (res.code && res.code !== 0) throw new Error("更新排名失败: " + res.code + " " + res.msg)
  }

  if (appends.length) {
    let firstEmpty = values.length + 2
    for (let i = 0; i < values.length; i++) {
      const v = values[i]
      const hasData = v && v.some((x) => x !== null && x !== undefined && String(x).trim() !== "")
      if (!hasData) {
        firstEmpty = i + 2
        break
      }
    }
    const res = await fetchJson(
      `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`,
      {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({
          valueRanges: appends.map((row, i) => ({
            range: `${ENV.RANK_SHEET_ID}!A${firstEmpty + i}:K${firstEmpty + i}`,
            values: [row],
          })),
        }),
      },
    )
    if (res.code && res.code !== 0) throw new Error("追加玩家失败: " + res.code + " " + res.msg)
  }
}

// ===== 法官计分 =====
async function addJudgeScore(token, judge) {
  if (!judge || !judge.name) return
  const score = Number(judge.score || 0)
  if (!score) return
  const readUrl =
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values/${ENV.RANK_SHEET_ID}!A2:K200`
  const rr = await fetchJson(readUrl, { headers: { Authorization: `Bearer ${token}` } })
  if (rr.code && rr.code !== 0) throw new Error("读排名失败: " + rr.code)
  const vals = (rr.data && rr.data.valueRange && rr.data.valueRange.values) || []
  const url =
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`
  let row = null
  for (let i = 0; i < vals.length; i++) {
    if (vals[i] && String(vals[i][1] || "").trim() === String(judge.name).trim()) {
      row = i + 2
      break
    }
  }
  if (row) {
    const prev = vals[row - 2] || []
    const s = Math.round((Number(prev[6] || 0) + score) * 10) / 10
    const res = await fetchJson(url, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ valueRanges: [{ range: `${ENV.RANK_SHEET_ID}!G${row}:G${row}`, values: [[s]] }] }),
    })
    if (res.code && res.code !== 0) throw new Error("法官计分失败: " + res.code + " " + res.msg)
  } else {
    let firstEmpty = vals.length + 2
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]
      const hasData = v && v.some((x) => x !== null && x !== undefined && String(x).trim() !== "")
      if (!hasData) {
        firstEmpty = i + 2
        break
      }
    }
    const res = await fetchJson(url, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({
        valueRanges: [{ range: `${ENV.RANK_SHEET_ID}!A${firstEmpty}:K${firstEmpty}`, values: [[firstEmpty - 1, judge.name, 0, 0, 0, "0", score, 0, 0, "-", "-"]] }],
      }),
    })
    if (res.code && res.code !== 0) throw new Error("法官新增失败: " + res.code + " " + res.msg)
  }
}

// ===== 按总积分降序重排排名表 =====
async function reSortRanking(token) {
  const readUrl =
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values/${ENV.RANK_SHEET_ID}!A2:K200`
  const rr = await fetchJson(readUrl, { headers: { Authorization: `Bearer ${token}` } })
  if (rr.code && rr.code !== 0) throw new Error("读排名失败: " + rr.code)
  const vals = (rr.data && rr.data.valueRange && rr.data.valueRange.values) || []
  const rows = vals
    .map((v) => v.slice(0, 11))
    .filter((v) => v.some((x) => x !== null && x !== undefined && String(x).trim() !== ""))
  rows.sort((a, b) => Number(b[6] || 0) - Number(a[6] || 0) || String(a[1] || "").localeCompare(String(b[1] || ""), "zh"))
  rows.forEach((r, i) => {
    r[0] = i + 1
  })
  const out = rows.slice()
  while (out.length < 199) out.push(["", "", "", "", "", "", "", "", "", "", ""])
  const url =
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`
  const res = await fetchJson(url, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ valueRanges: [{ range: `${ENV.RANK_SHEET_ID}!A2:K200`, values: out }] }),
  })
  if (res.code && res.code !== 0) throw new Error("重排排名失败: " + res.code + " " + res.msg)
  const styleRes = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/styles_batch_update`,
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ data: [{ ranges: [`${ENV.RANK_SHEET_ID}!A2:K200`], style: { border: { borderAll: { color: "#2b3145", style: "SOLID" } } } }] }),
    },
  )
  if (styleRes.code && styleRes.code !== 0) throw new Error("排名表边框失败: " + styleRes.code + " " + styleRes.msg)
}

// ===== 回滚：撤销某局已同步的数据（复盘行 + 排名贡献 + 法官分） =====
/** 读排名表 A2:K200 数据行 */
async function readRankValues(token) {
  const res = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values/${ENV.RANK_SHEET_ID}!A2:K200`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (res.code && res.code !== 0) throw new Error("读排名失败: " + res.code)
  return (res.data && res.data.valueRange && res.data.valueRange.values) || []
}

/** 批量写回玩家排名 C:G */
async function writeRankPlayerUpdates(token, updates) {
  if (!updates.length) return
  const res = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ valueRanges: updates.map((u) => ({ range: `${ENV.RANK_SHEET_ID}!C${u.row}:G${u.row}`, values: [u.vals] })) }),
    },
  )
  if (res.code && res.code !== 0) throw new Error("扣回排名失败: " + res.code + " " + res.msg)
}

/** 写回法官积分（仅 G 列） */
async function writeJudgeScoreCell(token, row, score) {
  const res = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/values_batch_update?valueInputOption=RAW`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ valueRanges: [{ range: `${ENV.RANK_SHEET_ID}!G${row}:G${row}`, values: [[score]] }] }),
    },
  )
  if (res.code && res.code !== 0) throw new Error("扣回法官分失败: " + res.code + " " + res.msg)
}

/** 删除行（dimension_range DELETE）；失败时抛错由调用方降级清空 */
async function deleteRowsAt(token, sheetId, startIndex, count) {
  const res = await fetchJson(
    `${ENV.FEISHU_BASE}/open-apis/sheets/v2/spreadsheets/${ENV.SPREADSHEET_TOKEN}/dimension_range`,
    {
      method: "DELETE",
      headers: authHeaders(token),
      body: JSON.stringify({ dimension: { sheetId, majorDimension: "ROWS", startIndex, endIndex: startIndex + count } }),
    },
  )
  if (res.code && res.code !== 0) throw new Error("删除复盘行失败: " + res.code + " " + (res.msg || ""))
}

/** 降级清空行内容（保留合并结构与行，仅清掉文字，避免删行接口不可用时卡住回滚） */
async function clearRowsAt(token, sheetId, startRow, count) {
  for (let i = 0; i < count; i++) {
    await writeValues(token, sheetId, `A${startRow + i}`, [[""]])
  }
}

/**
 * 回滚一局的飞书数据。返回 { found }。
 * 顺序：扣排名 → 扣法官分 → 重排 → 删复盘行（提交点）。
 * 用 rollback:gameId 的步骤日志，保证半失败重试不重复扣分。
 */
async function rollbackGame(token, body) {
  const title = monthTabTitle(body.date)
  const sheets = await listSheets(token)
  const sheetId = sheets.get(title)
  if (!sheetId) return { found: false }

  const rows = await readValues(token, sheetId, `A1:A${RECORD_READ_LIMIT}`)
  const startRow = locateGameRowIndex(rows, body, LAYOUT)
  if (!startRow) return { found: false }

  const gid = String(body.gameId || "").trim()
  const journal = gid ? stepJournalFor("rollback:" + gid) : null

  const entries = (body.players || []).map((p) => ({ name: p.name, win: p.win, score: Number(p.base || 0) + Number(p.skill || 0) + Number(p.vote || 0) }))

  await runStep(journal, "rb:rank", "扣回排名", async () => {
    const rankValues = await readRankValues(token)
    const { updates } = deductRankingRows(rankValues, entries)
    await writeRankPlayerUpdates(token, updates)
  })
  await runStep(journal, "rb:honor", "扣回荣誉次数", async () => {
    const rankValues = await readRankValues(token)
    const { updates } = deductHonorRows(rankValues, { mvp: body.mvp, svp: body.svp, beiguo: body.beiguo })
    await writeRankHonorUpdates(token, updates)
  })
  await runStep(journal, "rb:judge", "扣回法官分", async () => {
    const rankValues = await readRankValues(token)
    const u = deductJudgeRow(rankValues, body.judge)
    if (u) await writeJudgeScoreCell(token, u.row, u.score)
  })
  await runStep(journal, "rb:sort", "重排排名", () => reSortRanking(token))

  const count = LAYOUT === "G" ? 2 : 1
  await runStep(journal, "rb:record", "删除复盘行", async () => {
    try {
      await deleteRowsAt(token, sheetId, startRow, count)
    } catch (e) {
      await clearRowsAt(token, sheetId, startRow, count)
    }
  })
  if (gid) clearStepJournal("rollback:" + gid)
  return { found: true }
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,x-access-password",
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = ""
    req.on("data", (c) => (data += c))
    req.on("end", () => resolve(data))
  })
}

// ===== 同步步骤日志（进程内） =====
// 一次同步是多步非原子写：季度归档 → 排名累加 → 法官分 → 重排 → 复盘行（提交点）。
// updateRanking / addJudgeScore 都是「读改写累加」，若中途失败、用户整体重试，
// 会把积分/场次加两遍。日志让重试只补未完成的步骤。
// 进程重启后日志丢失 → 退化为原有行为（最坏重复累加），不会漏写，故仅作增强。
const STEP_JOURNAL = new Map()
const STEP_JOURNAL_MAX = 50

function stepJournalFor(gameId) {
  let steps = STEP_JOURNAL.get(gameId)
  if (!steps) {
    // 兜底上限：异常 gameId 不会让 Map 无限增长
    if (STEP_JOURNAL.size >= STEP_JOURNAL_MAX) {
      STEP_JOURNAL.delete(STEP_JOURNAL.keys().next().value)
    }
    steps = new Set()
    STEP_JOURNAL.set(gameId, steps)
  }
  return steps
}

function clearStepJournal(gameId) {
  STEP_JOURNAL.delete(gameId)
}

/** 已完成的步骤直接跳过；失败时补上步骤名，便于定位是哪一步断的 */
async function runStep(journal, step, label, fn) {
  if (journal && journal.has(step)) return
  try {
    await fn()
  } catch (e) {
    const msg = (e && e.message) || String(e)
    throw new Error(`${label}失败：${msg}`)
  }
  if (journal) journal.add(step)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const path = url.pathname

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,x-access-password",
    })
    res.end()
    return
  }

  try {
    if (path === "/api/health") {
      sendJson(res, 200, { ok: true })
      return
    }
    if (path === "/api/sync-test" && req.method === "POST") {
      if (!checkAuth(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" })
      sendJson(res, 200, { ok: true, test: true })
      return
    }
    if (path === "/api/members" && req.method === "GET") {
      if (!checkAuth(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" })
      const token = await getTenantToken()
      const users = await fetchGroupMembers(token)
      sendJson(res, 200, { ok: true, users, count: users.length })
      return
    }
    if (path === "/api/sync" && req.method === "POST") {
      if (!checkAuth(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" })
      const body = JSON.parse((await readBody(req)) || "{}")
      if (!body.players || !body.players.length) return sendJson(res, 400, { ok: false, error: "players 不能为空" })
      const token = await getTenantToken()

      // 幂等去重：该 gameId 已落在当月复盘 tab 或旧复盘 tab = 已同步，直接成功返回
      const sheets = await listSheets(token)
      const title = monthTabTitle(body.date)
      const monthTabId = sheets.get(title) || null
      if (await hasGameId(token, body.gameId, monthTabId)) {
        sendJson(res, 200, { ok: true })
        return
      }

      const gid = String(body.gameId || "").trim()
      const journal = gid ? stepJournalFor(gid) : null

      // 新季度首局：先留存上季前三 + 排名清零，再累计当季度
      await runStep(journal, "archive", "季度归档", () => archiveSeasonIfChanged(token, body.date))

      // 排名 / 法官 / 重排
      await runStep(journal, "ranking", "更新排名", () =>
        updateRanking(
          token,
          body.players.map((p) => ({ name: p.name, win: p.win, score: p.base + p.skill + p.vote })),
          { mvp: body.mvp, svp: body.svp, beiguo: body.beiguo },
        ),
      )
      await runStep(journal, "judge", "写法官积分", () => addJudgeScore(token, body.judge))
      await runStep(journal, "sort", "重排排名", () => reSortRanking(token))

      // 复盘表写入放最后作为「提交点」：gameId 落盘 ⇒ 整局已累计完成
      await runStep(journal, "record", "写复盘行", () => appendMonthGame(token, body))
      if (gid) clearStepJournal(gid)
      sendJson(res, 200, { ok: true })
      return
    }
    // 回滚某局：撤销已写入飞书的复盘行 + 排名贡献 + 法官分（入参为该局完整 payload）
    if (path === "/api/sync-rollback" && req.method === "POST") {
      if (!checkAuth(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" })
      const body = JSON.parse((await readBody(req)) || "{}")
      if (!body.gameId || !body.date) return sendJson(res, 400, { ok: false, error: "gameId/date 不能为空" })
      const token = await getTenantToken()
      const result = await rollbackGame(token, body)
      sendJson(res, 200, { ok: true, found: result.found })
      return
    }
    sendJson(res, 404, { ok: false, error: "not found" })
  } catch (e) {
    sendJson(res, 500, { ok: false, error: (e && e.message) || String(e) })
  }
})

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`🛰️ 狼人杀飞书同步桥接已启动: http://0.0.0.0:${PORT}`)
    console.log(`   表格: ${ENV.SPREADSHEET_TOKEN}`)
  })
}

module.exports = {
  ENV,
  PORT,
  LAYOUT,
  getTenantToken,
  fetchGroupMembers,
  fetchJson,
  cellHasGameId,
  locateGameRowIndex,
  deductRankingRows,
  deductHonorRows,
  deductJudgeRow,
  rollbackGame,
  isRetryableError,
  backoffMs,
  nextPinnedIp,
  requestOnce,
  runStep,
  stepJournalFor,
  clearStepJournal,
  STEP_JOURNAL,
  readValues,
  writeValues,
  writeRichCell,
  cellPlainText,
  monthTabInsertIndex,
  addSheet,
  ensureSheet,
  initMonthTab,
  decorateGameRow,
  autoSizeRowEstimate,
  appendMonthGame,
}