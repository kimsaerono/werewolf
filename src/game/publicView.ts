import type { GameState } from "./logic"
import { boardLabelOf, boardLabels, effectiveCampOf, getBoardRoles, getChainType, getRoleInstance, isEffectiveWolf, isEffectiveWolfPack } from "./logic"
import { getRole } from "./roles/registry"
import { computeStepKeys } from "./step-flow"
import { STEP_META } from "./ui/step-meta"
import { currentSeason } from "./season"

/**
 * 玩家公屏数据模型。
 *
 * 展示策略（经产品确认）：
 * - 夜间不再整屏遮罩，而是按「当前步骤」镜像该睁眼角色应知的信息（目标/结论/身份等）；
 *   依赖「该步骤只有对应角色睁眼」这一现场前提。
 * - 顶部提供「一键遮挡」兜底；遮挡时整屏遮罩。
 * - 结算后 / 等待下一局时展示精简回顾（胜负、板子、座位角色阵营、女巫用药、验人、关键事件）。
 *
 * buildPublicView 仍是**纯函数 + 白名单**：只显式挑选字段，绝不整体展开 state/player。
 */

export interface PublicSeat {
  no: number
  name: string
  alive: boolean
  /** 是否当前警长（公开信息） */
  sheriff: boolean
}

export interface PublicStep {
  key: string
  label: string
  emoji: string
}

export type Camp = "wolf" | "god" | "villager" | "third"

/** 当前睁眼角色在座位墙上的高亮（用于在座位号上叠加角色背景图） */
export interface NightActor {
  no: number
  role: string
}

/** 夜间当前步骤详情（仅暴露当前步骤信息） */
export type NightDetail =
  | { kind: "plain" }
  | { kind: "target"; targetNo: number | null; note: string }
  | {
      kind: "witch"
      saveAvailable: boolean
      poisonAvailable: boolean
      killNo: number | null
      action: "save" | "poison" | null
      actionNo: number | null
    }
  | { kind: "check"; targetNo: number | null; verdict: "good" | "wolf" | null }
  | { kind: "gargoyle"; targetNo: number | null; role: string | null; killedNo: number | null }
  | { kind: "grave"; targetNo: number | null; verdict: "good" | "wolf" | null }
  | { kind: "lovers"; numbers: number[] }
  | { kind: "wolves"; numbers: number[] }
  | { kind: "identity"; role: string; no: number | null }

export interface NightStage {
  activeKey: string
  label: string
  emoji: string
  detail: NightDetail
  /** 当前睁眼角色对应的座位（仅在座位号上叠加该角色背景，绝不叠加其它角色） */
  actors: NightActor[]
}

export interface RevealSeat {
  no: number
  name: string
  role: string
  /** 角色 emoji（无定义时空串） */
  emoji: string
  camp: Camp
  alive: boolean
  lovers: boolean
}

export interface RevealEvent {
  text: string
  tone: "wolf" | "good" | "neutral"
}

/** 有技能角色的行动回顾（预言家验人 / 女巫双药 / 功能狼技能过程与结果 …） */
export interface RevealSkill {
  /** 角色 emoji */
  icon: string
  /** 角色名（如「预言家」） */
  role: string
  camp: Camp
  /** 按夜次/时间顺序的技能记录 */
  lines: string[]
}

/** 结算回顾按阵营分组的座位（狼 / 民 / 神 / 三方分行展示） */
export interface RevealGroup {
  camp: Camp
  label: string
  seats: RevealSeat[]
}

/** 板子按阵营分行：单个角色及数量 */
export interface BoardRoleItem {
  role: string
  short: string
  emoji: string
  count: number
}

/** 板子按阵营分行（狼 / 民 / 神 / 三方），供公屏顶部展示 */
export interface BoardGroup {
  camp: Camp
  label: string
  roles: BoardRoleItem[]
}

/** 结算回顾（精简，仅关键信息） */
export interface RevealData {
  board: string
  winner: string
  reason: string
  seats: RevealSeat[]
  /** 按阵营分组（狼 / 平民 / 神职 / 三方），用于分行展示 */
  groups: RevealGroup[]
  /** 女巫用药，如「解药✅（救7号）· 毒药❌」；无女巫时 null */
  witch: string | null
  /** 验人汇总，如 ["3号→🐺", "5号→好人"] */
  checks: string[]
  /** 有技能角色的行动汇总（预言家 / 女巫 / 守卫 / 功能狼 …） */
  skills: RevealSkill[]
  /** 决定性事件，最多几条 */
  highlights: RevealEvent[]
}

/** 法官端「实时舞台」计时快照（来自 useLiveStage） */
export interface LiveStageLike {
  speechRunning: boolean
  speechLeft: number
  randNo: number | null
  lastWordsShow: boolean
  lastWordsRunning: boolean
  lastWordsLeft: number
  lastWordsName: string
  lastDawnDeaths: string[]
}

/** 展示主模式（决定公屏渲染哪一屏） */
export type DisplayMode = "playing" | "finished" | "idle"

export type PublicPhase = "idle" | "night" | "day" | "finished"

/** 构造结算回顾所需的最小记录结构（GameRecord 结构上兼容） */
export interface RevealRecordLike {
  board: string
  boardFinal?: string
  winner: string
  reason: string
  players: { no: number; name: string; role: string; alive: boolean; mark?: unknown }[]
  lovers?: string[]
  chain?: "GG" | "WW" | "WG" | ""
  flow?: { night: number; label: string; target: string; detail: string }[]
  witchSaveUsed?: boolean
  witchPoisonUsed?: boolean
}

export interface BuildOptions {
  /** 一键遮挡：true 时整屏遮罩，覆盖一切 */
  covered?: boolean
  /** 最近一局历史记录（用于结算/等待期的回顾） */
  lastRecord?: RevealRecordLike | null
  /** 当前时间（默认 new Date()，仅用于日期/赛季展示） */
  now?: Date | string
}

export interface PublicView {
  /** 数据格式版本，便于未来演进时前端做兼容 */
  v: 1
  themeId: string
  phase: PublicPhase
  /** 公屏主模式：playing 对局中 / finished 本局结束 / idle 等待开局 */
  mode: DisplayMode
  finished: boolean
  round: number
  /** 一键遮挡（紧急遮罩） */
  covered: boolean
  /** 兼容旧字段：等价于 covered */
  nightMask: boolean
  winMode: "edge" | "city"
  /** 当天日期，如「2026年12月8日」 */
  dateLabel: string
  /** 当前赛季 */
  season: { key: string; label: string }
  boardLabel: string
  /** 板子角色按阵营分行（公开信息，供公屏顶部展示） */
  boardGroups: BoardGroup[]
  seatCount: number
  seats: PublicSeat[]
  /** 白天/其它阶段的当前步骤；夜间为 null（夜间信息走 night） */
  step: PublicStep | null
  /** 夜间当前步骤详情（仅在 playing 且 phase=night 且未遮挡时有值） */
  night: NightStage | null
  speech: { running: boolean; left: number }
  randNo: number | null
  lastWords: { show: boolean; running: boolean; left: number; name: string }
  dawnDeaths: { no: number; name: string }[]
  /** 白天且昨夜为平安夜（最近一次「天亮」流程 target 为空） */
  dawnPeace: boolean
  win: { camp: string; text: string; reason: string } | null
  /** 结算 / 等待下一局的精简回顾 */
  reveal: RevealData | null
}

/** 与法官结算弹窗保持一致的胜方文案（wolf/third/draw 之外均视为好人胜利） */
function winTextOf(camp: string): string {
  if (camp === "wolf") return "狼人胜利"
  if (camp === "third") return "第三方胜利"
  if (camp === "draw") return "平局"
  return "好人胜利"
}

function seatOf(name: string, state: GameState): { no: number; name: string } {
  const p = state.players.find((x) => x.name === name)
  return { no: p?.no ?? 0, name }
}

function noOfName(players: { no: number; name: string }[], name: string): number | null {
  if (!name) return null
  const p = players.find((x) => x.name === name)
  return p && p.no ? p.no : null
}

function findRole(state: GameState, roleId: string) {
  return state.players.find((p) => getRoleInstance(p.role)?.def.id === roleId)
}

/** 日期文案：YYYY年M月D日 */
function dateLabelOf(now: Date | string): string {
  const d = now instanceof Date ? now : new Date(now)
  if (isNaN(d.getTime())) return ""
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

function verdictOf(isWolf: boolean): "good" | "wolf" {
  return isWolf ? "wolf" : "good"
}

/** 当前睁眼角色的座位（按角色 id 反查，用于在座位号上叠加角色背景） */
function roleActors(state: GameState, roleId: string): NightActor[] {
  return state.players
    .filter((p) => getRoleInstance(p.role)?.def.id === roleId)
    .map((p) => ({ no: p.no, role: roleId }))
    .filter((a) => !!a.no)
}

/** 构造夜间当前步骤详情（只放当前步骤信息） */
function buildNight(state: GameState): NightStage | null {
  const key = computeStepKeys(state)[0] || "idle"
  const meta = STEP_META[key]
  const stage = (detail: NightDetail, actors: NightActor[] = []): NightStage => ({
    activeKey: key,
    label: meta?.label ?? key,
    emoji: meta?.emoji ?? "",
    detail,
    actors,
  })

  const no = (name: string | null | undefined) => noOfName(state.players, name || "")

  switch (key) {
    case "cupid":
      return stage(
        {
          kind: "lovers",
          numbers: state.lovers.map((n) => noOfName(state.players, n)).filter((n): n is number => !!n),
        },
        roleActors(state, "丘比特"),
      )
    case "loversMeet":
      // 情侣认亲：不叠加任何角色背景（否则会泄露情侣的真实角色）
      return stage({
        kind: "lovers",
        numbers: state.lovers.map((n) => noOfName(state.players, n)).filter((n): n is number => !!n),
      })
    case "wildChild": {
      const wc = findRole(state, "野孩子")
      return stage({ kind: "target", targetNo: no(wc?.mark.roleModel), note: "" }, roleActors(state, "野孩子"))
    }
    case "guard":
      return stage({ kind: "target", targetNo: no(state.nightGuardTarget), note: "" }, roleActors(state, "守卫"))
    case "gargoyleAssign": {
      const g = findRole(state, "石像鬼")
      return stage({ kind: "identity", role: "石像鬼", no: g?.no ?? null }, roleActors(state, "石像鬼"))
    }
    case "hiddenWolf":
      // 隐狼单独睁眼：不叠加背景（否则会暴露隐狼身份）；详情仅告知狼人号码
      return stage({
        kind: "wolves",
        numbers: state.players
          .filter((p) => isEffectiveWolf(p))
          .sort((a, b) => (a.no || 0) - (b.no || 0))
          .map((p) => p.no)
          .filter((n) => !!n),
      })
    case "nightmare":
      return stage({ kind: "target", targetNo: no(state.nightmareFearTarget), note: "" }, roleActors(state, "噩梦之影"))
    case "wolf": {
      const wolfActors: NightActor[] = state.players
        .filter((p) => isEffectiveWolfPack(p))
        .sort((a, b) => (a.no || 0) - (b.no || 0))
        .map((p) => ({ no: p.no, role: getRoleInstance(p.role)?.def.id ?? p.role }))
        .filter((a) => !!a.no)
      return stage(
        {
          kind: "target",
          targetNo: no(state.nightWolfKill),
          note: state.nightSteps.wolf && !state.nightWolfKill ? "空刀" : "",
        },
        wolfActors,
      )
    }
    case "gargoyle": {
      const g = findRole(state, "石像鬼")
      const killed = g?.mark.gargoyleKilledTonight ? no(state.nightWolfKill) : null
      return stage(
        {
          kind: "gargoyle",
          targetNo: no(state.nightGargoyleTarget),
          role: state.nightGargoyleRole || null,
          killedNo: killed,
        },
        roleActors(state, "石像鬼"),
      )
    }
    case "charm":
      return stage({ kind: "target", targetNo: no(state.charmedName), note: "" }, roleActors(state, "狼美人"))
    case "hunterWolf":
      return stage({ kind: "target", targetNo: no(state.nightHuntTarget), note: "" }, roleActors(state, "猎魔人"))
    case "dreamer":
      return stage(
        {
          kind: "target",
          targetNo: no(state.nightDreamTarget),
          note: state.nightDreamKill ? "连梦 · 梦杀" : "",
        },
        roleActors(state, "摄梦人"),
      )
    case "prophet":
      return stage(
        {
          kind: "check",
          targetNo: no(state.nightProphetTarget),
          verdict: state.nightProphetResult || null,
        },
        roleActors(state, "预言家"),
      )
    case "witch":
      return stage(
        {
          kind: "witch",
          saveAvailable: !state.witchSaveUsed,
          poisonAvailable: !state.witchPoisonUsed,
          killNo: no(state.nightWolfKill),
          action: state.nightUsedDrug,
          actionNo:
            state.nightUsedDrug === "save"
              ? no(state.nightWitchSave)
              : state.nightUsedDrug === "poison"
                ? no(state.nightWitchPoison)
                : null,
        },
        roleActors(state, "女巫"),
      )
    case "gravekeeper": {
      const out = state.lastVoteOut
      const target = state.players.find((x) => x.name === out)
      return stage(
        {
          kind: "grave",
          targetNo: no(out),
          verdict: target ? verdictOf(isEffectiveWolf(target)) : null,
        },
        roleActors(state, "守墓人"),
      )
    }
    case "knight":
      return stage({ kind: "identity", role: "骑士", no: findRole(state, "骑士")?.no ?? null }, roleActors(state, "骑士"))
    case "hunterOpen":
      return stage({ kind: "identity", role: "猎人", no: findRole(state, "猎人")?.no ?? null }, roleActors(state, "猎人"))
    case "idiotOpen":
      return stage({ kind: "identity", role: "白痴", no: findRole(state, "白痴")?.no ?? null }, roleActors(state, "白痴"))
    case "bomberOpen":
      return stage({ kind: "identity", role: "炸弹人", no: findRole(state, "炸弹人")?.no ?? null }, roleActors(state, "炸弹人"))
    default:
      return stage({ kind: "plain" })
  }
}

function campOf(p: { name: string; role: string; mark?: unknown }, chain: string, lovers: string[]): Camp {
  const role = getRoleInstance(p.role)
  const id = role?.def.id
  if (id === "炸弹人") return "third"
  if (chain === "WG" && (id === "丘比特" || lovers.includes(p.name))) return "third"
  const base = effectiveCampOf(p as Parameters<typeof effectiveCampOf>[0])
  if (base === "wolf" || base === "god" || base === "villager" || base === "third") return base
  return "villager"
}

/** 结算分行顺序：狼 / 民 / 神 / 三方 */
const CAMP_ORDER: Camp[] = ["wolf", "villager", "god", "third"]

const CAMP_LABEL: Record<Camp, string> = {
  wolf: "狼人",
  villager: "平民",
  god: "神职",
  third: "三方",
}

/** 板子角色按阵营分行（狼 / 民 / 神 / 三方），同角色合并计数 */
function buildBoardGroups(state: GameState): BoardGroup[] {
  const counts = new Map<string, number>()
  for (const role of getBoardRoles(state)) counts.set(role, (counts.get(role) || 0) + 1)
  return CAMP_ORDER.map((camp) => ({
    camp,
    label: CAMP_LABEL[camp],
    roles: [...counts.entries()]
      .filter(([role]) => (getRole(role)?.camp ?? "villager") === camp)
      .map(([role, count]) => ({
        role,
        short: getRole(role)?.short ?? role,
        emoji: getRole(role)?.emoji ?? "",
        count,
      })),
  })).filter((g) => g.roles.length > 0)
}

/** flow 标签 → 归属角色（用于把技能过程/结果汇总到对应角色；女巫单独处理双药） */
const FLOW_ROLE: Record<string, string> = {
  预言家验人: "预言家",
  石像鬼验人: "石像鬼",
  石像鬼刀人: "石像鬼",
  守卫守人: "守卫",
  狼人刀人: "狼人",
  狼美人魅惑: "狼美人",
  噩梦之影恐惧: "噩梦之影",
  野孩子选榜样: "野孩子",
  野孩子变身: "野孩子",
  丘比特连人: "丘比特",
  猎魔人狩猎: "猎魔人",
  摄梦人入梦: "摄梦人",
  炸弹引爆: "炸弹人",
  炸弹人全票: "炸弹人",
  猎人开枪: "猎人",
  猎人弃枪: "猎人",
  狼王开枪: "狼王",
  狼王弃枪: "狼王",
  骑士决斗: "骑士",
  血月封印: "血月使徒",
}

/** 神 / 狼 / 三方 / 民的展示优先级（让先看神职与功能狼） */
const SKILL_CAMP_RANK: Record<Camp, number> = { god: 0, wolf: 1, third: 2, villager: 3 }

function skillLine(
  f: { night: number; label: string; target: string; detail: string },
  fmtTarget: (t: string) => string,
): string {
  const night = f.night > 0 ? `第${f.night}夜 ` : ""
  const t = fmtTarget(f.target)
  switch (f.label) {
    case "预言家验人": {
      const mark = f.detail === "狼" ? "🐺 狼" : f.detail === "好" ? "✅ 好人" : f.detail || "?"
      return `${night}验 ${t || "?"} → ${mark}`
    }
    case "石像鬼验人":
      return `${night}验 ${t || "?"} → ${f.detail || "?"}`
    case "石像鬼刀人":
      return t ? `${night}刀 ${t}` : `${night}空刀`
    case "守卫守人":
      return `${night}守 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    case "狼人刀人":
      if (f.detail === "空刀" || !t) return `${night}空刀`
      return `${night}${f.detail === "自刀" ? "自刀" : "刀"} ${t}`
    case "狼美人魅惑":
      return `${night}魅惑 ${t || "?"}`
    case "噩梦之影恐惧":
      return `${night}恐惧 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    case "野孩子选榜样":
      return `榜样 ${t || "?"}`
    case "野孩子变身":
      return `${night}黑化为狼`
    case "丘比特连人":
      return `连 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    case "猎魔人狩猎":
      return `${night}狩猎 ${t || "?"}`
    case "摄梦人入梦":
      return `${night}入梦 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    case "炸弹引爆":
      return `${night}炸死 ${t || "?"}`
    case "炸弹人全票":
      return "达成全票引爆"
    case "猎人开枪":
    case "狼王开枪":
      return `${night}带走 ${t || "?"}`
    case "猎人弃枪":
    case "狼王弃枪":
      return "放弃开枪"
    case "骑士决斗":
      return `决斗 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    case "血月封印":
      return `${night}封印 ${t || "?"}${f.detail ? `（${f.detail}）` : ""}`
    default:
      return `${night}${f.label}${t ? ` ${t}` : ""}${f.detail ? `（${f.detail}）` : ""}`
  }
}

/**
 * 汇总有技能角色的行动过程与结果：
 * - 神职：预言家验人、女巫双药、守卫守人、摄梦/猎魔/骑士/猎人…；
 * - 功能狼：狼人刀人、狼美人魅惑、噩梦之影恐惧、石像鬼、白狼王/狼王、血月…；
 * - 三方：丘比特连人、野孩子、炸弹人。
 * 女巫始终展示双药状态（未用也标注），其余角色仅在其有行动时出现。
 */
function buildSkills(
  seats: RevealSeat[],
  flow: { night: number; label: string; target: string; detail: string }[],
  noOf: (name: string) => number | null,
): RevealSkill[] {
  const fmtTarget = (t: string) => {
    if (!t) return ""
    return t
      .split("、")
      .map((raw) => {
        const name = raw.trim()
        if (!name) return ""
        const n = noOf(name)
        return n ? `${n}号` : name
      })
      .filter(Boolean)
      .join("、")
  }

  const roleCamp = new Map<string, Camp>()
  for (const s of seats) if (!roleCamp.has(s.role)) roleCamp.set(s.role, s.camp)

  const order: string[] = []
  const acc = new Map<string, RevealSkill>()
  const ensure = (role: string): RevealSkill => {
    let skill = acc.get(role)
    if (!skill) {
      skill = {
        icon: getRoleInstance(role)?.def.emoji ?? "•",
        role,
        camp: roleCamp.get(role) ?? "villager",
        lines: [],
      }
      acc.set(role, skill)
      order.push(role)
    }
    return skill
  }

  let witchSave = ""
  let witchPoison = ""
  for (const f of flow) {
    if (f.label === "女巫解药") {
      if (!witchSave) witchSave = fmtTarget(f.target)
      continue
    }
    if (f.label === "女巫毒药") {
      if (!witchPoison) witchPoison = fmtTarget(f.target)
      continue
    }
    const role = FLOW_ROLE[f.label]
    if (!role) continue
    ensure(role).lines.push(skillLine(f, fmtTarget))
  }

  if (seats.some((s) => s.role === "女巫")) {
    ensure("女巫").lines.push(
      witchSave ? `解药✅ 救 ${witchSave}` : "解药未使用",
      witchPoison ? `毒药✅ 毒 ${witchPoison}` : "毒药未使用",
    )
  }

  return order
    .map((role) => {
      const skill = acc.get(role) as RevealSkill
      return { ...skill, lines: skill.lines.slice(-8) }
    })
    .sort((a, b) => SKILL_CAMP_RANK[a.camp] - SKILL_CAMP_RANK[b.camp])
}

/** 由历史记录构造精简回顾 */
function buildReveal(rec: RevealRecordLike): RevealData {
  const lovers = rec.lovers ?? []
  const chain = rec.chain ?? ""
  const players = [...rec.players].sort((a, b) => (a.no || 0) - (b.no || 0))
  const seats: RevealSeat[] = players.map((p) => ({
    no: p.no,
    name: p.name,
    role: p.role,
    emoji: getRoleInstance(p.role)?.def.emoji ?? "",
    camp: campOf(p, chain, lovers),
    alive: p.alive,
    lovers: lovers.includes(p.name),
  }))

  const flow = rec.flow ?? []
  const noOf = (name: string) => noOfName(players, name)

  let saveText = ""
  let poisonText = ""
  for (const f of flow) {
    if (f.label === "女巫解药" && !saveText) saveText = `解药✅（救${noOf(f.target) ?? "?"}号）`
    if (f.label === "女巫毒药" && !poisonText) poisonText = `毒药✅（毒${noOf(f.target) ?? "?"}号）`
  }
  const hasWitch = players.some((p) => getRoleInstance(p.role)?.def.id === "女巫")
  let witch: string | null = null
  if (saveText || poisonText || hasWitch) {
    const s = saveText || "解药❌"
    const pz = poisonText || "毒药❌"
    // 旧记录无 flow：退回用布尔
    if (!flow.length) {
      const s2 = rec.witchSaveUsed ? "解药✅" : "解药❌"
      const p2 = rec.witchPoisonUsed ? "毒药✅" : "毒药❌"
      witch = `${s2} · ${p2}`
    } else {
      witch = `${s} · ${pz}`
    }
  }

  const checks: string[] = []
  for (const f of flow) {
    if (f.label === "预言家验人") {
      const mark = f.detail === "狼" ? "🐺" : f.detail === "好" ? "好人" : f.detail
      checks.push(`${noOf(f.target) ?? "?"}号→${mark}`)
    } else if (f.label === "石像鬼验人") {
      checks.push(`${noOf(f.target) ?? "?"}号→${f.detail || "?"}`)
    }
  }

  const DECISIVE = new Set([
    "放逐",
    "猎人开枪",
    "狼王开枪",
    "狼人自爆",
    "白狼王自爆",
    "骑士决斗",
    "炸弹引爆",
    "野孩子变身",
    "血月封印",
  ])
  const highlights: RevealEvent[] = []
  for (const f of flow) {
    if (!DECISIVE.has(f.label)) continue
    const tone: RevealEvent["tone"] =
      f.detail.includes("狼") || f.label.includes("狼") ? "wolf" : "neutral"
    const tgt = noOf(f.target)
    const tail = f.detail ? `（${f.detail}）` : ""
    highlights.push({ text: `${f.label}${tgt ? ` ${tgt}号` : ""}${tail}`, tone })
  }

  const groups: RevealGroup[] = CAMP_ORDER.map((camp) => ({
    camp,
    label: CAMP_LABEL[camp],
    seats: seats.filter((s) => s.camp === camp),
  })).filter((g) => g.seats.length > 0)

  return {
    board: rec.boardFinal || boardLabels[rec.board] || rec.board || "",
    winner: rec.winner,
    reason: rec.reason,
    seats,
    groups,
    witch,
    checks: checks.slice(-6),
    skills: buildSkills(seats, flow, noOf),
    highlights: highlights.slice(-3),
  }
}

/** 从 state 兜底构造回顾（finished 但尚无历史记录时） */
function revealFromState(state: GameState): RevealData {
  const rec: RevealRecordLike = {
    board: state.board,
    winner: state.winCamp ? winTextOf(state.winCamp) : "未结束",
    reason: state.winReason || "",
    players: state.players.map((p) => ({ no: p.no, name: p.name, role: p.role, alive: p.alive, mark: p.mark })),
    lovers: state.lovers,
    chain: getChainType(state),
    flow: state.flow.map((f) => ({ ...f })),
    witchSaveUsed: state.witchSaveUsed,
    witchPoisonUsed: state.witchPoisonUsed,
  }
  return buildReveal(rec)
}

/**
 * 由对局状态 + 实时计时 + 主题 + 选项，构造公屏可见数据（纯函数，可测试）。
 */
export function buildPublicView(
  state: GameState,
  live: LiveStageLike,
  themeId: string,
  opts: BuildOptions = {},
): PublicView {
  const finished = state.finished
  const phase: PublicPhase = finished ? "finished" : state.phase
  const mode: DisplayMode = finished ? "finished" : state.phase === "idle" ? "idle" : "playing"
  const covered = !!opts.covered

  const seats: PublicSeat[] = [...state.players]
    .sort((a, b) => (a.no || 0) - (b.no || 0))
    .map((p) => ({
      no: p.no,
      name: p.name,
      alive: p.alive,
      sheriff: state.jingHui === p.name,
    }))

  // 白天当前步骤（夜间信息走 night）
  let step: PublicStep | null = null
  if (mode === "playing" && state.phase === "day") {
    const key = computeStepKeys(state)[0] || "idle"
    const meta = STEP_META[key]
    step = { key, label: meta?.label ?? key, emoji: meta?.emoji ?? "" }
  }

  // 夜间当前步骤详情
  const night: NightStage | null =
    mode === "playing" && state.phase === "night" && !covered ? buildNight(state) : null

  const dawnDeaths =
    mode === "playing" && state.phase === "day"
      ? live.lastDawnDeaths.map((n) => seatOf(n, state))
      : []

  // 平安夜：以持久化的「天亮」流程为准（target 为空且 detail 为平安夜），
  // 不受法官端瞬时数组 undo/redo 清空影响。
  const lastDawn = [...state.flow].reverse().find((f) => f.label === "天亮")
  const dawnPeace =
    mode === "playing" && state.phase === "day" && !!lastDawn && lastDawn.target === ""

  const win =
    finished && state.winCamp
      ? { camp: state.winCamp, text: winTextOf(state.winCamp), reason: state.winReason || "" }
      : null

  // 结算回顾：仅在对局结束时展示（重置/开下一局后回到「等待开局」，不残留上一局结算）
  let reveal: RevealData | null = null
  if (!covered && finished) {
    reveal = opts.lastRecord ? buildReveal(opts.lastRecord) : revealFromState(state)
  }

  const season = currentSeason(opts.now ?? new Date())

  return {
    v: 1,
    themeId,
    phase,
    mode,
    finished,
    round: state.round,
    covered,
    nightMask: covered,
    winMode: state.winMode,
    dateLabel: dateLabelOf(opts.now ?? new Date()),
    season,
    boardLabel: boardLabelOf(state),
    boardGroups: buildBoardGroups(state),
    seatCount: state.players.length,
    seats,
    step,
    night,
    speech: { running: live.speechRunning, left: live.speechLeft },
    randNo: live.randNo,
    lastWords: {
      show: !covered && state.phase === "day" && live.lastWordsShow,
      running: live.lastWordsRunning,
      left: live.lastWordsLeft,
      name: live.lastWordsName,
    },
    dawnDeaths,
    dawnPeace,
    win,
    reveal,
  }
}
