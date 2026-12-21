import { computed, reactive, ref, watch } from "vue"
import * as g from "@/game/logic"
import { predictWinRate, checkForcedWin } from "@/game/win-predictor"
import type { GameState, Player, WinCamp, FlowStep } from "@/game/logic"
import { roleAvatar } from "@/assets/roles"
import { speak } from "@/utils/speech"
import { syncGameToFeishu, rollbackGameFromFeishu, buildSyncPayload } from "@/api/feishuSync"
import { bindThemeChange, themeId as currentThemeId } from "@/composables/useTheme"

/** 重构版存储键：与线上稳定版(stable-v1.0 读写的 v8/无后缀键)完全隔离，
 *  保证任意时刻回退线上版本时法官数据零损失。旧键只读迁移、绝不回写。 */
const LEGACY_STORAGE_KEY = "werewolf_judge_v8"
const STORAGE_KEY = "werewolf_judge_v9"
const LEGACY_HISTORY_KEY = "werewolf_history"
const HISTORY_KEY = "werewolf_history_v2"

export interface GameRecord {
  title: string
  time: string
  board: string
  /** 最终板子角色组成（含手动加的角色），如"狼人×3 预言家×1…" */
  boardFinal: string
  winner: string
  reason: string
  judge: string
  judgeScore: number
    players: {
      no: number
      name: string
      role: string
      alive: boolean
      scoreRound: number
      scoreTotal: number
      star: string
      scoreDetail: string[]
      mark?: Record<string, unknown>
    }[]
    log: string[]
    /** 情侣名单（用于第三方胜负判定） */
    lovers: string[]
    /** 结算时的最终链型；野孩子作为情侣黑化会改变链型，历史面板据此显示第三方 */
    chain?: "GG" | "WW" | "WG" | ""
    /** 第三方胜方（WG 人狼恋 / bomber 炸弹人 / 空） */
    winningThird?: "WG" | "bomber" | ""
    /** 是否已同步到飞书（防止重复累加） */
    synced: boolean
    /** 是否模拟对局（真实/模拟各自独立历史与编号） */
    sim: boolean
    /** MVP / SVP / 背锅侠（有则显示，无则空） */
    mvp: string
    svp: string
    beiguo: string
    /** 本局荣誉是否已确认（刷新后据此恢复结算弹窗，防止绕过） */
    honorConfirmed?: boolean
    /** 结算时状态快照：用于修改对局时复用 recalcScore 完整重算技能分 */
    bombVictory?: boolean
    jingHui?: string
    witchSaveUsed?: boolean
    witchPoisonUsed?: boolean
    /** 是否为带 mark 快照的新记录（老记录缺此字段，走回退逻辑） */
    hasMarkSnapshot?: boolean
    /** 本局流程记录（用于结算回顾：女巫用药/验人/关键事件）；老记录无此字段 */
    flow?: FlowStep[]
  }

function load(): GameState {
  try {
    const s = localStorage.getItem(STORAGE_KEY)
    if (s) return g.normalizeState(JSON.parse(s))
    // 一次性从旧版本键只读迁移（旧键保留给线上稳定版，绝不回写）
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (legacy) return g.normalizeState(JSON.parse(legacy))
  } catch {
    /* ignore */
  }
  return g.defaultState()
}

function loadHistory(): GameRecord[] {
  try {
    const s = localStorage.getItem(HISTORY_KEY) ?? localStorage.getItem(LEGACY_HISTORY_KEY)
    if (s) {
      return (JSON.parse(s) as GameRecord[]).map((r) => ({ ...r, synced: r.synced ?? false, sim: r.sim ?? false, boardFinal: r.boardFinal ?? "", mvp: r.mvp ?? "", svp: r.svp ?? "", beiguo: r.beiguo ?? "", honorConfirmed: r.honorConfirmed ?? true }))
    }
  } catch {
    /* ignore */
  }
  return []
}

function saveHistory(): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
  } catch {
    /* ignore */
  }
}

const state = reactive<GameState>(load())
const uiMode = ref<"night" | "day">("night")
const activeTab = ref("board")
const history = ref<GameRecord[]>(loadHistory())
const winNotice = ref<{ text: string; reason: string; camps: string } | null>(null)
const winNoticeOpen = computed({
  get: () => !!winNotice.value,
  set: (v: boolean) => {
    if (!v) winNotice.value = null
  },
})
/** 飞书同步状态："" 空闲 / "syncing" 同步中 / 成功文案 / 失败文案 */
const syncStatus = ref("")
/** 正在同步中的对局（自动/手动互斥，防止同一局被并发发两次导致重复累计） */
const syncingRefs = ref<Set<GameRecord>>(new Set())

// 主题仅影响显示/播报，但“圣诞守卫守中”加成需要按主题计分：把主题同步进 state 并重算
if (state.themeId !== currentThemeId.value) {
  state.themeId = currentThemeId.value
  g.recalcScore(state)
}
bindThemeChange((id) => {
  if (state.themeId === id) return
  state.themeId = id
  g.recalcScore(state)
  persist()
})

const sessionNo = computed(() => modeHistory.value.length + 1)
const sessionTitle = computed(() => {
  const d = new Date()
  return `第${sessionNo.value}局 · ${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
})

/** 当前模式的对局历史（真实/模拟各自独立） */
const modeHistory = computed(() => history.value.filter((h) => h.sim === state.simMode))

/** 记录日期键：YYYY/M/D（按天维度） */
function dayKey(time: string): string {
  const d = new Date(time)
  if (isNaN(d.getTime())) return ""
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}
/** 最终板子角色组成（含手动加的角色），如"狼×3 预×1…"，角色用简称 */
function boardFinalText(): string {
  const roles = g.getBoardRoles(state)
  const counts: Record<string, number> = {}
  roles.forEach((r) => (counts[r] = (counts[r] || 0) + 1))
  return Object.entries(counts)
    .map(([role, n]) => `${g.roleShort(role)}×${n}`)
    .join(" ")
}
/** 日期文案：YYYY年M月D日 */
function dayLabelOf(key: string): string {
  const [y, m, d] = key.split("/")
  return `${y}年${Number(m) || ""}月${Number(d) || ""}日`
}
const todayKey = computed(() => dayKey(new Date().toLocaleString()))
/** 今天的对局（分数明细只展示当天，过期不展示；仅当前模式） */
const todayGames = computed(() => modeHistory.value.filter((h) => dayKey(h.time) === todayKey.value))
/** 当天对局编号文案：第1局/第2局/第3局 */
function dayGameLabel(idx: number): string {
  return `第${idx + 1}局`
}
/** 按天分组（天倒序，天内按局序）：历史对局展示用（仅当前模式） */
const historyByDay = computed(() => {
  const map = new Map<string, GameRecord[]>()
  for (const h of modeHistory.value) {
    const k = dayKey(h.time) || "未知日期"
    const arr = map.get(k) || []
    arr.push(h)
    map.set(k, arr)
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] === "未知日期" ? 1 : b[0] === "未知日期" ? -1 : b[0].localeCompare(a[0])))
    .map(([key, games]) => ({ key, label: key === "未知日期" ? "未知日期" : dayLabelOf(key), games }))
})
/** 单局在当天内的 gameId（第X局 · 该局日期）：自动/手动/历史同步统一使用，保证幂等一致 */
function gameIdFor(rec: GameRecord): string {
  const k = dayKey(rec.time) || ""
  const group = k ? history.value.filter((h) => dayKey(h.time) === k && h.sim === rec.sim) : []
  const idx = group.indexOf(rec)
  const dayLabel = k ? dayLabelOf(k) : dayLabelOf(todayKey.value)
  const modeTag = rec.sim ? "模拟" : "真实"
  return `${modeTag}·${dayGameLabel(idx >= 0 ? idx : group.length)} · ${dayLabel}`
}
/** 是否正在同步中（UI 显示 loading 用） */
function isSyncing(rec: GameRecord): boolean {
  return syncingRefs.value.has(rec)
}
/** 单局完整复盘文本（复制本局详情 / 导出当天 用） */
function recordTxtOf(h: GameRecord): string {
  const logTxt = h.log
    .map((l, i) => `${i + 1}. ${g.decorateLog({ players: h.players } as never, g.cleanLogLine(l))}`)
    .join("\n")
  const honors = [h.mvp ? `MVP：${h.mvp}` : "", h.svp ? `SVP：${h.svp}` : "", h.beiguo ? `背锅侠：${h.beiguo}` : ""].filter(Boolean).join(" ｜ ")
  return (
    `====${gameIdFor(h)}====\n时间：${h.time}\n板子：${h.boardFinal || g.boardShortName(h.board)}\n胜负：${h.winner}（${h.reason}）\n法官：${h.judge || "-"}（累计 ${h.judgeScore}）` +
    (honors ? `\n荣誉：${honors}` : "") +
    `\n` +
    h.players
      .map((p) => `玩家 ${p.no}.${p.name} 身份：${p.role}，${p.alive ? "存活" : "出局"}，本轮分：${p.scoreRound.toFixed(1)}，总分：${p.scoreTotal.toFixed(1)}`)
      .join("\n") +
    `\n\n----对局日志----\n${logTxt}\n\n`
  )
}

/** 自动同步一局到飞书：按天编号写入对应场次 + 累计排名，成功标记已同步（不阻塞本地） */
async function autoSyncRecord(rec: GameRecord): Promise<void> {
  if (rec.synced || syncingRefs.value.has(rec)) return
  syncingRefs.value.add(rec)
  const gameId = gameIdFor(rec)
  syncStatus.value = "syncing"
  try {
    const err = await syncGameToFeishu(rec, gameId)
    if (err) {
      syncStatus.value = `⚠️ ${gameId} 同步失败：${err}`
    } else {
      rec.synced = true
      saveHistory()
      syncStatus.value = `✅ ${gameId} 已同步到飞书`
    }
  } finally {
    syncingRefs.value.delete(rec)
  }
  setTimeout(() => {
    syncStatus.value = ""
  }, 6000)
}

/** 修正历史对局的入参：胜负/原因/荣誉 + 逐人本轮分 */
export interface RecordPatch {
  winner: string
  reason: string
  mvp: string
  svp: string
  beiguo: string
  scores: { name: string; scoreRound: number }[]
}

/** 修正历史对局（仅本地）：改胜负/原因/荣誉/逐人本轮分；分数改动顺延到该局之后所有同模式记录 */
function correctRecord(rec: GameRecord, patch: RecordPatch): string | null {
  rec.winner = patch.winner
  rec.reason = patch.reason
  rec.mvp = patch.mvp
  rec.svp = patch.svp
  rec.beiguo = patch.beiguo
  rec.honorConfirmed = true

  const changes = new Map<string, number>()
  for (const s of patch.scores || []) {
    const p = rec.players.find((x) => x.name === s.name)
    if (!p) continue
    const newRound = Math.round(Number(s.scoreRound || 0) * 10) / 10
    const delta = Math.round((newRound - p.scoreRound) * 10) / 10
    if (delta === 0) continue
    p.scoreRound = newRound
    p.scoreTotal = Math.round((p.scoreTotal + delta) * 10) / 10
    // 明细重写为单条手动修正：保证 buildSyncPayload 拆出的 base+skill 合计等于本轮分（排名权威）
    p.scoreDetail = [newRound === 0 ? "手动修正+0" : `手动修正${newRound > 0 ? "+" : ""}${newRound}`]
    changes.set(p.name, delta)
  }

  const idx = history.value.indexOf(rec)
  if (changes.size && idx >= 0) {
    for (let i = idx + 1; i < history.value.length; i++) {
      const h = history.value[i]
      if (h.sim !== rec.sim) continue
      for (const p of h.players) {
        const d = changes.get(p.name)
        if (d) p.scoreTotal = Math.round((p.scoreTotal + d) * 10) / 10
      }
    }
  }
  saveHistory()
  return null
}

/** 修改并同步飞书：已同步局先按旧值回滚飞书数据，再改本地、再写新值，避免重复计分 */
async function editAndResync(rec: GameRecord, patch: RecordPatch): Promise<string | null> {
  if (state.simMode) return "当前为模拟模式，不会同步到飞书"
  // 仅当天可修改：已过当天的对局禁止改分/改胜负，防止篡改历史
  if (dayKey(rec.time) !== dayKey(new Date().toLocaleString())) return "只能修改当天的对局（已过当天不可修改）"
  if (syncingRefs.value.has(rec)) return "该局正在同步中"
  const gameId = gameIdFor(rec)
  // 必须在改本地之前抓旧值：回滚要扣的是当初真正写进飞书的数
  const oldPayload = rec.synced ? buildSyncPayload(rec) : null
  if (oldPayload) oldPayload.gameId = gameId
  syncingRefs.value.add(rec)
  syncStatus.value = "syncing"
  try {
    if (oldPayload) {
      const rbErr = await rollbackGameFromFeishu(oldPayload)
      if (rbErr) {
        syncStatus.value = `⚠️ ${gameId} 回滚失败：${rbErr}`
        return rbErr
      }
      rec.synced = false
      saveHistory()
    }
    correctRecord(rec, patch)
    const syncErr = await syncGameToFeishu(rec, gameId)
    if (syncErr) {
      syncStatus.value = `⚠️ ${gameId} 同步失败：${syncErr}`
      rec.synced = false
      saveHistory()
      return syncErr
    }
    rec.synced = true
    saveHistory()
    syncStatus.value = `✅ ${gameId} 已更新到飞书`
    return null
  } finally {
    syncingRefs.value.delete(rec)
  }
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
}

/** 多级回退 + 重做：每次操作前压栈快照；阶段切换/结算/开新局清空双栈 */
interface UndoEntry {
  snapshot: string
  flowLen: number
  /** 该条快照对应「将被撤销/重做」的操作描述（撤销时按 flow 差量计算后回填到重做栈） */
  label?: string
}
const UNDO_CAP = 200
const undoStack: UndoEntry[] = []
const redoStack: UndoEntry[] = []
const canUndo = ref(false)
const canRedo = ref(false)
function syncUndoFlags(): void {
  canUndo.value = undoStack.length > 0
  canRedo.value = redoStack.length > 0
}
function pushUndoEntry(entry: UndoEntry): void {
  undoStack.push(entry)
  if (undoStack.length > UNDO_CAP) undoStack.shift()
}
function snapshot(): void {
  const snap = JSON.stringify(state)
  const top = undoStack[undoStack.length - 1]
  // 连续两次快照之间状态未变时不重复入栈（避免产生「空撤销步」）
  if (!top || top.snapshot !== snap) pushUndoEntry({ snapshot: snap, flowLen: state.flow.length })
  redoStack.length = 0
  syncUndoFlags()
}
/** 软步骤（闭眼/跳过等）：流程未推进时覆盖栈顶，让回退落到真正的上一步操作 */
function softStep(): void {
  const top = undoStack[undoStack.length - 1]
  if (!top || top.flowLen === state.flow.length) {
    const snap = JSON.stringify(state)
    if (top && top.flowLen === state.flow.length) top.snapshot = snap
    else pushUndoEntry({ snapshot: snap, flowLen: state.flow.length })
  }
  redoStack.length = 0
  syncUndoFlags()
}
/** 阶段切换/开局/结算时清空，避免跨阶段回退 */
function clearPendingUndo(): void {
  undoStack.length = 0
  redoStack.length = 0
  syncUndoFlags()
}
/** 把「自某流程长度以来新增的流程条目」描述成一句话（用于撤销/重做提示） */
function describeSince(flowLen: number): string {
  const steps = state.flow.slice(flowLen)
  if (!steps.length) return "上一步操作"
  const last = steps[steps.length - 1]
  const seat = (name: string) => {
    const p = state.players.find((x) => x.name === name)
    return p && p.no ? `${p.no}号` : name
  }
  const tgt = last.target ? `：${seat(last.target)}` : ""
  const det = last.detail ? `（${last.detail}）` : ""
  const more = steps.length > 1 ? `（等${steps.length}步）` : ""
  return `第${last.night}夜 · ${last.label}${tgt}${det}${more}`
}
/** 预览：点击「回退」将撤销的操作（不改变状态） */
function describeUndo(): string {
  const top = undoStack[undoStack.length - 1]
  return top ? describeSince(top.flowLen) : ""
}
/** 预览：点击「重做」将恢复的操作（不改变状态） */
function describeRedo(): string {
  return redoStack[redoStack.length - 1]?.label || ""
}
/** 回退一步（多级），返回被撤销操作的描述；无可回退返回 null */
function undo(): string | null {
  const top = undoStack.pop()
  if (!top) {
    syncUndoFlags()
    return null
  }
  const label = describeSince(top.flowLen)
  const curSnap = JSON.stringify(state)
  // 仅当操作真正改变了状态时才允许重做（例如「操作失败后自动撤销」不产生重做项）
  if (curSnap !== top.snapshot) {
    redoStack.push({ snapshot: curSnap, flowLen: state.flow.length, label })
  }
  try {
    Object.assign(state, g.normalizeState(JSON.parse(top.snapshot)))
  } catch {
    syncUndoFlags()
    return null
  }
  syncUndoFlags()
  persist()
  return label
}
/** 重做（多级），返回被恢复操作的描述；无可重做返回 null */
function redo(): string | null {
  const top = redoStack.pop()
  if (!top) {
    syncUndoFlags()
    return null
  }
  const curSnap = JSON.stringify(state)
  if (curSnap !== top.snapshot) {
    pushUndoEntry({ snapshot: curSnap, flowLen: state.flow.length })
  }
  try {
    Object.assign(state, g.normalizeState(JSON.parse(top.snapshot)))
  } catch {
    syncUndoFlags()
    return null
  }
  syncUndoFlags()
  persist()
  return top.label || "下一步操作"
}

/** 结算收尾：保存本局、锁定对局、弹结算面板（自动判胜与「提前结束对局」共用） */
function settle(reason: string, skipFinish = false): void {
  if (!skipFinish) g.finishGameAuto(state)
  const winText =
    state.winCamp === "wolf" ? "狼人胜利"
    : state.winCamp === "third" ? "第三方胜利"
    : state.winCamp === "draw" ? "平局"
    : "好人胜利"
  state.recordText = g.buildAutoRecord(state, sessionTitle.value)
  history.value.push({
    title: sessionTitle.value,
    time: new Date().toLocaleString(),
    board: state.board,
    boardFinal: boardFinalText(),
    winner: winText,
    reason,
    judge: state.judge,
    judgeScore: g.judgeTotal(state),
    players: state.players.map((p: Player) => ({
      no: p.no,
      name: p.name,
      role: p.role,
      alive: p.alive,
      scoreRound: p.scoreRound,
      scoreTotal: p.scoreTotal,
      star: p.star,
      scoreDetail: [...p.scoreDetail],
      mark: { ...p.mark },
    })),
    log: [...state.globalLog],
    lovers: [...state.lovers],
    chain: g.getChainType(state),
    winningThird: state.winningThird,
    synced: false,
    sim: state.simMode,
    mvp: state.mvp,
    svp: state.svp,
    beiguo: state.beiguo,
    honorConfirmed: false,
    bombVictory: state.bombVictory,
    jingHui: state.jingHui,
    witchSaveUsed: state.witchSaveUsed,
    witchPoisonUsed: state.witchPoisonUsed,
    hasMarkSnapshot: true,
    flow: state.flow.map((f) => ({ ...f })),
  })
  saveHistory()
  // 飞书同步延后到「完成结算」：先让法官选完本局荣誉，再带着荣誉一起写入飞书
  winNotice.value = { text: winText, reason, camps: g.campBreakdown(state) }
  if (state.voiceEnabled) speak(`${winText}！${reason}`)
}

/** 刷新后恢复未确认的结算弹窗：上次结算了但没点「完成结算」，就继续要求确认 */
function restorePendingSettlement(): void {
  if (!state.finished || winNotice.value) return
  const rec = history.value[history.value.length - 1]
  if (!rec || rec.sim !== state.simMode || rec.honorConfirmed !== false) return
  if (!state.winCamp) return
  const text =
    state.winCamp === "wolf" ? "狼人胜利"
    : state.winCamp === "third" ? "第三方胜利"
    : state.winCamp === "draw" ? "平局"
    : "好人胜利"
  winNotice.value = {
    text,
    reason: state.winReason || rec.reason,
    camps: g.campBreakdown(state),
  }
}

/** 每次操作后调用：重算分数 + 自动判胜负（判出则保存本局、锁定对局、弹窗） */
function refresh(): void {
  // 炸弹人爆炸后遗言未结束：先不判胜负，等 finishBombLastWords 再判
  if (state.bombLastWordsPending) {
    g.recalcScore(state)
    persist()
    return
  }
  const r = g.checkWin(state)
  g.recalcScore(state)
  // 胜局可能已由死亡事件锁定（recordWin）；若有猎人/狼王开枪待处理，先结算完技能再结束
  if (state.winCamp && !state.finished && !state.hunterShotPending && !state.wolfKingShotPending) {
    settle(state.winReason || r.reason)
  }
  persist()
}

export function useGame() {
  const playerCount = computed(() => state.players.length)
  const maxNeed = computed(() => g.maxNeed(state))
  const aliveList = computed(() => state.players.filter((p) => p.alive))
  const judgeScore = computed(() => g.judgeTotal(state))

  // ===== 胜率预测与必然结局检测 =====
  const winPrediction = computed(() => predictWinRate(state))
  const forcedWin = computed(() => checkForcedWin(state))
  /** 三档确定度：A 真必然 / B 单方必胜 / C 均势 */
  const certainty = computed(() => winPrediction.value.certainty)

  /** 当前处于劣势的阵营：A 档取败方（完全没赢法），B 档取弱势方，C 档没有劣势方 */
  const disadvantagedCamp = computed<g.Camp | null>(() => {
    const c = certainty.value
    if (c.tier === "even" || !c.winner) return null
    if (c.tier === "oneSided") return c.underdog
    return c.winner === "wolf" ? "good" : "wolf"
  })

  // 观察劣势方并记进本局；结算时胜方命中它就是绝地翻盘。
  // 用 watch 而不是写死在每个 action 里：任何改动 state 的路径（含撤销、模拟对局）都会自动记上。
  // logic 侧按「连续 N 次才算真被压制」过滤，所以这里可以如实上报每一次观察。
  watch(
    disadvantagedCamp,
    (camp) => {
      if (camp && g.noteUnderdog(state, camp)) persist()
    },
    { immediate: true },
  )
  const isJudge = computed(() => state.judge && state.players.some(p => p.name === state.judge)) // 简化判断，实际可能需要更精确的判断

  const actions = {
    setThemeId(id: string) {
      if (state.themeId === id) return
      state.themeId = id
      g.recalcScore(state)
      persist()
    },
    setBoard(b: string) {
      g.applyBoard(state, b)
      persist()
    },
    setWinMode(m: "edge" | "city") {
      // 诸神之战固定屠城，不可切换
      state.winMode = state.simVariant === "gods" ? "city" : m
      persist()
    },
    setSimMode(v: boolean) {
      state.simMode = v
      if (!v) state.simVariant = "normal"
      persist()
    },
    setSimVariant(v: "normal" | "gods") {
      state.simVariant = v
      if (v === "gods") state.winMode = "city"
      persist()
    },
    setModeChosen(v: boolean) {
      state.modeChosen = v
      if (v) activeTab.value = "board"
      persist()
    },
    setBoardRoles(roles: string[]): string | null {
      const err = g.setBoardRoles(state, roles)
      persist()
      return err
    },
    setVoice(id: string, text: string) {
      g.setVoice(state, id, text)
      persist()
    },
    setVoiceEnabled(enabled: boolean) {
      g.setVoiceEnabled(state, enabled)
      persist()
    },
    setJudge(name: string) {
      g.setJudge(state, name)
      persist()
    },
    clearJudge() {
      g.setJudge(state, "")
      persist()
    },
    confirmPlayers() {
      g.confirmPlayers(state)
      persist()
    },
    addPlayer(nick: string, no?: number): string | null {
      const err = g.addPlayer(state, nick, no)
      if (err === null) g.renumberPlayers(state)
      persist()
      return err
    },
    delPlayer(idx: number) {
      g.delPlayer(state, idx)
      g.renumberPlayers(state)
      persist()
    },
    movePlayer(from: number, to: number) {
      g.movePlayer(state, from, to)
      g.renumberPlayers(state)
      persist()
    },
    reorderPlayers(names: string[]) {
      g.reorderPlayers(state, names)
      persist()
    },
    clearPlayers() {
      g.clearAllPlayers(state)
      persist()
    },
    resetWholeGame(): boolean {
      clearPendingUndo()
      const s = g.resetWholeGame(state)
      Object.assign(state, s)
      refresh()
      return true
    },
    /** 开启下一局：保留法官/法官累计分/参与玩家，清角色与分数，直跳分配角色 */
    startNextGame() {
      clearPendingUndo()
      const board = state.board
      const boardRoles = state.boardRoles ? [...state.boardRoles] : null
      const judge = state.judge
      const judgeScores = { ...state.judgeScores }
      const winMode = state.winMode
      const simMode = state.simMode
      const modeChosen = state.modeChosen
      // 保留上一局参与玩家（号码、姓名、累计分、头像），清空角色/状态/本轮分数
      const players = state.players.map((p) => {
        const np = g.newPlayer(p.name)
        np.no = p.no
        np.scoreTotal = p.scoreTotal
        np.avatar = p.avatar
        return np
      })
      const s = g.defaultState()
      s.board = board
      s.boardRoles = boardRoles
      s.judge = judge
      s.judgeScores = judgeScores
      s.winMode = winMode
      s.simMode = simMode
      s.modeChosen = modeChosen
      s.players = players
      s.playersConfirmed = true
      Object.assign(state, s)
      activeTab.value = "game"
      persist()
    },
    importPlayers(names: string[]): number {
      let added = 0
      for (const n of names) {
        if (g.addPlayer(state, n) === null) added++
      }
      if (added > 0) g.renumberPlayers(state)
      persist()
      return added
    },
    /** 开局（idle 步骤）：清角色并重置对局状态，随后进入第 1 晚 */
    startGame() {
      clearPendingUndo()
      g.startNewGame(state)
      refresh()
    },
    confirmRole(name: string, role: string): string | null {
      const err = g.confirmRole(state, name, role)
      refresh()
      return err
    },
    confirmWolves(names: string[], roleId?: string): string | null {
      const err = g.confirmWolves(state, names, roleId)
      refresh()
      return err
    },
    autoFillCivilians(): number {
      const n = g.autoFillCivilians(state)
      refresh()
      return n
    },

    cupidConnect(names: string[]): string | null {
      const err = g.cupidConnect(state, names)
      refresh()
      return err
    },

    flowToggle() {
      // 炸弹人遗言未结束：先结束遗言再判胜负/入夜
      if (state.bombLastWordsPending) return
      if (state.phase === "night") {
        uiMode.value = uiMode.value === "night" ? "day" : "night"
      } else {
        clearPendingUndo()
        g.nextNight(state)
        uiMode.value = "night"
      }
      refresh()
    },
    setUiMode(m: "night" | "day") {
      uiMode.value = m
    },

    wolfKill(sel: string) {
      const err = g.wolfKill(state, sel)
      refresh()
      return err
    },
    charmDo(sel: string) {
      const err = g.charmDo(state, sel)
      refresh()
      return err
    },
    prophetCheck(sel: string) {
      const r = g.prophetCheck(state, sel)
      refresh()
      return r
    },
    gargoyleCheck(sel: string) {
      const r = g.gargoyleCheck(state, sel)
      refresh()
      return r
    },
    gargoyleKill(sel: string) {
      const err = g.gargoyleKill(state, sel)
      refresh()
      return err
    },
    gargoyleEmpty() {
      const err = g.gargoyleEmptyKill(state)
      refresh()
      return err
    },
    nightmareFear(sel: string) {
      const err = g.nightmareFear(state, sel)
      refresh()
      return err
    },
    wildChildPick(sel: string) {
      const err = g.wildChildPick(state, sel)
      refresh()
      return err
    },
    hunterHunt(sel: string) {
      const err = g.hunterHunt(state, sel)
      refresh()
      return err
    },
    dreamDo(sel: string) {
      const err = g.dreamDo(state, sel)
      refresh()
      return err
    },
    guardDo(sel: string, same: boolean) {
      const err = g.guardDo(state, sel, same)
      refresh()
      return err
    },
    witchSave() {
      const err = g.witchSave(state)
      refresh()
      return err
    },
    witchPoison(sel: string) {
      const err = g.witchPoison(state, sel)
      refresh()
      return err
    },
    hunterShoot(tar: string) {
      const err = g.hunterShootConfirm(state, tar)
      refresh()
      return err
    },
    hunterGiveUp() {
      const err = g.hunterGiveUpShot(state)
      refresh()
      return err
    },
    wolfKingShoot(tar: string) {
      const err = g.wolfKingShootConfirm(state, tar)
      refresh()
      return err
    },
    wolfKingGiveUp() {
      const err = g.wolfKingGiveUpShot(state)
      refresh()
      return err
    },
    knightDuel(tar: string) {
      const err = g.knightDuel(state, tar)
      refresh()
      return err
    },
    dawnSettle() {
      const err = g.resolveNightDeath(state)
      if (err === null) {
        clearPendingUndo()
        uiMode.value = "day"
      }
      refresh()
      return err
    },

    setJingHui(owner: string, hanTiao: boolean) {
      g.setJingHui(state, owner, hanTiao)
      refresh()
    },
    autoTransferJingHui(): string | null {
      const r = g.autoTransferJingHui(state)
      refresh()
      return r
    },
    loseJingHui() {
      g.loseJingHui(state)
      refresh()
    },
    finishVote(out: string, idiotFlip: boolean, bombVoters?: string[]) {
      const err = g.finishVote(state, out, idiotFlip, bombVoters)
      refresh()
      return err
    },
    finishBombLastWords() {
      g.finishBombLastWords(state)
      refresh()
    },
    wolfBaoZha(sel: string) {
      const err = g.wolfBaoZha(state, sel)
      refresh()
      return err
    },
    wolfKingBaoZha(sel: string, tar: string) {
      const err = g.wolfKingBaoZha(state, sel, tar)
      refresh()
      return err
    },

    /** 局末提交手动荣誉：补算本轮分差、回写历史，真实模式再带着荣誉同步飞书 */
    commitHonors(mvp: string, svp: string, beiguo: string): string | null {
      const picks = [mvp, svp, beiguo].filter(Boolean)
      if (new Set(picks).size !== picks.length) return "MVP / SVP / 背锅侠不能选同一名玩家"
      const rec = history.value[history.value.length - 1]
      if (!rec || rec.sim !== state.simMode) return "没有可提交荣誉的对局"
      if (rec.synced) return "该局已同步飞书，无法再修改荣誉"
      const before = new Map(state.players.map((p) => [p.name, p.scoreRound]))
      if (picks.length) g.applyHonor(state, mvp, svp, beiguo)
      else {
        state.mvp = ""
        state.svp = ""
        state.beiguo = ""
      }
      g.recalcScore(state)
      state.players.forEach((p) => {
        const delta = Math.round((p.scoreRound - (before.get(p.name) ?? 0)) * 10) / 10
        p.scoreTotal = Math.round((p.scoreTotal + delta) * 10) / 10
        const rp = rec.players.find((r) => r.name === p.name)
        if (rp) {
          rp.scoreRound = p.scoreRound
          rp.scoreTotal = p.scoreTotal
          rp.star = p.star
          rp.scoreDetail = [...p.scoreDetail]
        }
      })
      rec.mvp = mvp
      rec.svp = svp
      rec.beiguo = beiguo
      rec.honorConfirmed = true
      rec.log = [...state.globalLog]
      state.recordText = g.buildAutoRecord(state, rec.title)
      saveHistory()
      persist()
      if (!state.simMode && state.winCamp !== "draw") autoSyncRecord(rec)
      return null
    },
    /** 刷新后恢复未确认的结算弹窗（App 启动时调用） */
    restorePendingSettlement() {
      restorePendingSettlement()
    },
    resetRoundScore() {
      g.resetRoundScore(state)
      refresh()
    },
    finishGameAuto(): string | null {
      const err = g.finishGameAuto(state)
      refresh()
      return err
    },

    /** 空刀：狼人本夜不刀人 */
    wolfEmptyKill(): string | null {
      const err = g.wolfEmptyKill(state)
      refresh()
      return err
    },

    /** 提前结束对局（仅在检测到必然结局时可用）：按求解出的胜方直接结算 */
    finishGameEarly(): string | null {
      // 炸弹人爆炸后必须先走完遗言，不能从胜率面板提前结束
      if (state.bombLastWordsPending) return "炸弹人遗言尚未结束，请先完成遗言"
      const forced = checkForcedWin(state)
      if (!forced?.detected) {
        return "当前局势未达成必然结局条件，无法提前结束"
      }
      const camp: WinCamp = forced.winner === "good" ? "god" : (forced.winner as WinCamp)
      const err = g.finishGameAuto(state, { camp, reason: forced.reason })
      if (err) {
        refresh()
        return err
      }
      settle(forced.reason, true)
      persist()
      return null
    },

    buildRecord(): string {
      state.recordText = g.buildAutoRecord(state, sessionTitle.value)
      persist()
      return state.recordText
    },
    clearRecord() {
      state.recordText = ""
      persist()
    },
    /** 手动同步最近一局到飞书（返回错误信息或 null） */
    async syncLastGame(): Promise<string | null> {
      if (state.simMode) return "当前为模拟模式，不会同步到飞书"
      const rec = modeHistory.value[modeHistory.value.length - 1]
      if (!rec) return "暂无已结算的对局"
      syncStatus.value = "syncing"
      const err = await syncGameToFeishu(rec)
      syncStatus.value = err ? `⚠️ 同步失败：${err}` : "✅ 已同步最近一局到飞书"
      setTimeout(() => {
        syncStatus.value = ""
      }, 6000)
      return err
    },
    /** 批量同步今日对局到飞书：逐局写复盘+累加排名，成功标记已同步，失败停止可重试（与自动同步互斥） */
    async syncDayGames(): Promise<{ ok: number; failed: number; err: string | null }> {
      if (state.simMode) return { ok: 0, failed: 0, err: "当前为模拟模式，不会同步到飞书" }
      const list = todayGames.value.filter((h) => !h.synced && !syncingRefs.value.has(h))
      if (!list.length) return { ok: 0, failed: 0, err: "今天没有待同步的对局" }
      syncStatus.value = "syncing"
      let ok = 0
      let err: string | null = null
      for (const rec of list) {
        // 循环内逐个再判断：防止与并发中的自动同步撞车
        if (rec.synced || syncingRefs.value.has(rec)) continue
        syncingRefs.value.add(rec)
        const e = await syncGameToFeishu(rec, gameIdFor(rec))
        syncingRefs.value.delete(rec)
        if (e) {
          err = e
          break
        }
        ok++
        rec.synced = true
        saveHistory()
      }
      syncStatus.value = err ? `⚠️ 同步失败：${err}（已同步 ${ok} 局，剩余可重试）` : `✅ 已同步今日 ${ok} 局到飞书`
      setTimeout(() => {
        syncStatus.value = ""
      }, 6000)
      return { ok, failed: list.length - ok, err }
    },
    /** 单场同步（历史对局用）：校验未同步+互斥，成功标记已同步，可重试 */
    async syncRecord(rec: GameRecord): Promise<string | null> {
      if (state.simMode) return "当前为模拟模式，不会同步到飞书"
      if (rec.synced || syncingRefs.value.has(rec)) return "该局已同步或正在同步"
      syncingRefs.value.add(rec)
      syncStatus.value = "syncing"
      const gameId = gameIdFor(rec)
      try {
        const err = await syncGameToFeishu(rec, gameId)
        if (err) {
          syncStatus.value = `⚠️ ${gameId} 同步失败：${err}`
          return err
        }
        rec.synced = true
        saveHistory()
        syncStatus.value = `✅ ${gameId} 已同步到飞书`
        return null
      } finally {
        syncingRefs.value.delete(rec)
      }
    },
    /** 修正历史对局（仅本地）：改胜负/原因/荣誉/逐人本轮分，分数顺延后续累计 */
    correctRecord,
    /** 修正并同步飞书：已同步局自动先回滚旧数据再写新值 */
    editAndResync,
    /** 清空所有历史数据：保留板子/法官/胜负模式，清玩家/角色/积分/日志/历史/法官累计分（全新周期） */
    clearAllData() {
      const s = g.resetWholeGame(state)
      s.boardRoles = state.boardRoles
      s.judgeScores = {}
      Object.assign(state, s)
      history.value = []
      saveHistory()
      persist()
    },
  }

  return {
    state,
    uiMode,
    activeTab,
    winNotice,
    winNoticeOpen,
    history,
    sessionNo,
    sessionTitle,
    todayGames,
    historyByDay,
    syncStatus,
    isSyncing,
    recordTxtOf,
    playerCount,
    maxNeed,
    aliveList,
    judgeScore,
    winPrediction,
    forcedWin,
    certainty,
    isJudge,
    snapshot,
    softStep,
    undo,
    redo,
    canUndo,
    canRedo,
    describeUndo,
    describeRedo,
    actions,
    refs: {
      boardConfig: g.boardConfig,
      boardLabels: g.boardLabels,
      boardShortName: g.boardShortName,
      boardLabelOf: g.boardLabelOf,
      ALL_ROLE_OPT: g.ALL_ROLE_OPT,
      ROLE_EMOJI: g.ROLE_EMOJI,
      NO_CHECK: g.NO_CHECK,
      WIN_TEXT: g.WIN_TEXT,
      getBoardRoles: g.getBoardRoles,
      canAddRole: g.canAddRole,
      DEFAULT_VOICES: g.DEFAULT_VOICES,
      resolveVoice: g.resolveVoice,
      playerLabel: g.playerLabel,
      campBreakdown: g.campBreakdown,
      suggestHonor: g.suggestHonor,
      isWolfRole: g.isWolfRole,
      isWolfPackRole: g.isWolfPackRole,
      getChainType: g.getChainType,
      thirdCampLabel: g.thirdCampLabel,
      roleAvatar,
      decorateLog: g.decorateLog,
      cleanLogLine: g.cleanLogLine,
    },
  }
}