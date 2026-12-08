<script setup lang="ts">
import { computed, h, ref, watch, watchEffect } from "vue"
import { App as AntApp } from "ant-design-vue"
import { speak, speakVoice, stopSpeak, speakQueue, getVoiceStyle, setVoiceStyle, voiceStyleOptions } from "@/utils/speech"
import { playerLabelShort, gargoyleCanKill, gravekeeperResult, isEffectiveWolf, bombVoterCandidates } from "@/game/logic"
import { getRoleInstance } from "@/game/roles/builtin"
import { computeStepKeys } from "@/game/step-flow"
import { playSfx, type SfxName } from "@/utils/sfx"
import { themeRoleEmoji, themeRoleName, themeRoleShort, themeRoleShortName, themeText } from "@/composables/useTheme"
import { useLiveStage } from "@/composables/useLiveStage"
import { startCountdown, stopCountdown } from "@/utils/countdown"
import SeatBoard from "@/components/SeatBoard.vue"
import RoleHelp from "@/components/RoleHelp.vue"
import FullscreenPicker from "@/components/FullscreenPicker.vue"
import WinPredictorPanel from "@/components/WinPredictorPanel.vue"
import { STEP_META } from "@/game/ui/step-meta"
import type { Game } from "@/types"
import type { Player } from "@/game/logic"

const { message, modal } = AntApp.useApp()

const props = defineProps<{ game: Game }>()
const { state, activeTab, aliveList, actions, refs, sessionNo, snapshot, softStep, undo, redo, canUndo, canRedo, describeUndo, describeRedo, syncStatus, winPrediction, forcedWin, isJudge } = props.game

// 实时舞台计时（发言/遗言倒计时、随机发言号、天亮出局）：单例，供玩家公屏实时同步
const { speechRunning, speechLeft, randNo, lastWordsShow, lastWordsRunning, lastWordsLeft, lastWordsName, lastDawnDeaths } =
  useLiveStage()

// 同步成功/失败提示已由 App.vue 全局统一处理（此处不再重复弹）

// ===== 通用玩家弹窗（单选 / 多选）=====
const picker = ref<{
  title: string
  options: { value: string; label: string }[]
  multi?: boolean
  min?: number
  max?: number
  initial?: string[]
  blockedValues?: string[]
  blockedMsg?: string
  disabledMap?: Record<string, string>
  onConfirm?: (v: string) => void
  onConfirmMulti?: (v: string[]) => void
} | null>(null)
const pickerValue = ref("")
const pickerValues = ref<string[]>([])
/** 打开单选弹窗 */
function openPicker(
  title: string,
  options: { value: string; label: string }[],
  onConfirm: (v: string) => void,
  opts?: { blockedValues?: string[]; blockedMsg?: string; disabledMap?: Record<string, string> },
) {
  picker.value = { title, options, onConfirm, ...opts }
  pickerValue.value = ""
  pickerValues.value = []
}
/** 打开多选弹窗：需至少选 min 个（默认 1） */
function openMultiPicker(
  title: string,
  options: { value: string; label: string }[],
  onConfirm: (v: string[]) => void,
  min = 1,
  max = options.length,
  initial: string[] = [],
  opts?: { blockedValues?: string[]; blockedMsg?: string; disabledMap?: Record<string, string> },
) {
  picker.value = { title, options, multi: true, min, max, initial: [...initial], onConfirmMulti: onConfirm, ...opts }
  pickerValue.value = ""
  pickerValues.value = [...initial]
}
/** 全屏单选：点选即确认 */
function onPickerSingle(v: string) {
  const cb = picker.value?.onConfirm
  picker.value = null
  pickerValue.value = ""
  cb?.(v)
}
/** 全屏多选：选满后确认 */
function onPickerMulti(vals: string[]) {
  const cb = picker.value?.onConfirmMulti
  const min = picker.value?.min ?? 1
  if (vals.length < min) {
    message.warning(`请至少选择 ${min} 位`)
    return
  }
  picker.value = null
  pickerValues.value = []
  cb?.(vals)
}

// ===== 各步选择状态 =====
const checkResult = ref("")
/** 预言家全屏查验：null=选择中；{label,isWolf}=已查验待告知 */
const prophetReveal = ref<{ label: string; isWolf: boolean | null } | null>(null)
const jingHuiOwner = ref("")
const sheriffDeathModal = ref(false)
const deadSheriff = ref("")
const idiotFlip = ref(false)
/** 天亮结算前 globalLog 长度快照，用于区分天亮前后的殉情日志 */
const dawnLogSnapshot = ref(0)
/** 殉情全局提示 */
const loverDeathMsg = ref("")

const jinghuiModal = ref(false)
/** 警长竞选平票 PK 状态：false=首轮，true=已平票进入PK二次投票 */
const jinghuiPk = ref(false)
const voiceDrawer = ref(false)
const witchModal = ref<"save" | "poison" | null>(null)
const rightActionsOpen = ref(false)

// ===== 首夜睁眼认人：底部上滑半屏确认 =====
const roleConfirm = ref<{ role: string; name: string } | null>(null)
const roleConfirmVisible = ref(false)
const roleConfirmLabel = computed(() => {
  const rc = roleConfirm.value
  if (!rc) return ""
  const p = state.players.find((x) => x.name === rc.name)
  return p ? themeText(refs.playerLabel(p)) : rc.name
})
const roleConfirmColor = computed(() => (roleConfirm.value ? roleColor(roleConfirm.value.role) : "#fff"))

// ===== 通用底部上滑确认（本轮不守 / 不竞选 / 无人出局等） =====
const confirmSheet = ref<{ title: string; content: string; onOk: () => void; okText?: string } | null>(null)
const confirmSheetVisible = ref(false)

// ===== 遗言计时（白天出局玩家） =====
const LAST_WORDS_SECONDS = 35
/** 炸弹人遗言队列：炸弹人 → 直接炸死者按号码升序 */
const lastWordsQueue = ref<string[]>([])
function startLastWords() {
  lastWordsRunning.value = true
  lastBeep = 99
  startCountdown(
    LAST_WORDS_SECONDS,
    (s) => {
      lastWordsLeft.value = s
      if (s >= 1 && s <= 7 && lastBeep !== s) {
        lastBeep = s
        if (s <= 2) playSfx("urgentDouble")
        else if (s <= 5) playSfx("urgent")
        else playSfx("beep")
      }
      if (s <= 0) {
        playSfx("ding")
        message.warning("遗言时间到！")
      }
    },
    () => {
      lastWordsRunning.value = false
      lastWordsLeft.value = 0
    },
  )
  playSfx("beep")
}
function stopLastWords() {
  stopCountdown()
  lastWordsRunning.value = false
  lastWordsLeft.value = 0
}
/** 遗言计时重置：从头重新计时 */
function resetLastWords() {
  if (!lastWordsRunning.value) return startLastWords()
  stopCountdown()
  startLastWords()
}
/** 炸弹人遗言队列开始：炸弹人先，随后直接炸死者按号码升序 */
function startBombLastWordsQueue(bomberName: string) {
  const victims = [...state.lastBombVictims].sort((a, b) => {
    const na = state.players.find((p) => p.name === a)?.no || 0
    const nb = state.players.find((p) => p.name === b)?.no || 0
    return na - nb
  })
  lastWordsQueue.value = [bomberName, ...victims]
  lastWordsName.value = bomberName
  lastWordsShow.value = true
  lastWordsRunning.value = false
  lastWordsLeft.value = 0
}
/** 下一位遗言；队列结束后恢复胜负判定 */
function nextLastWords() {
  stopLastWords()
  lastWordsQueue.value.shift()
  if (lastWordsQueue.value.length === 0) {
    lastWordsShow.value = false
    lastWordsName.value = ""
    actions.finishBombLastWords()
    return
  }
  lastWordsName.value = lastWordsQueue.value[0]
  lastWordsLeft.value = 0
}

// ===== 发言倒计时（白天，全局唯一计时器） =====
let lastBeep = 99
const SPEECH_SECONDS = computed(() => (state.jingHui ? 35 : 30))
const speechOrderHint = computed(() => {
  if (state.jingHui) return `警长 ${jingHuiLabel.value} 左右侧发言`
  return "无警长：死左 / 死右发言（天亮自动抽号）"
})
function startSpeech() {
  speechRunning.value = true
  lastBeep = 99
  startCountdown(
    SPEECH_SECONDS.value,
    (s) => {
      speechLeft.value = s
      if (s >= 1 && s <= 7 && lastBeep !== s) {
        lastBeep = s
        if (s <= 2) playSfx("urgentDouble")
        else if (s <= 5) playSfx("urgent")
        else playSfx("beep")
      }
      if (s <= 0) {
        playSfx("ding")
        message.warning("发言时间到！")
      }
    },
    () => {
      speechRunning.value = false
      speechLeft.value = 0
    },
  )
  playSfx("beep")
}
function stopSpeech() {
  stopCountdown()
  speechRunning.value = false
  speechLeft.value = 0
}
function rollRand() {
  // 只在存活玩家中抽随机号，避免抽中已出局玩家
  const aliveNos = state.players.filter((p) => p.alive).map((p) => p.no)
  if (!aliveNos.length) return
  randNo.value = aliveNos[Math.floor(Math.random() * aliveNos.length)]
}
/** 发言随机号回到「未抽」初始状态（每次天亮 / 回退 / 开局都调用） */
function resetSpeechRand() {
  randNo.value = null
}
/** 保底确保随机号有效：无警长时，为空或已指向出局玩家则自动重抽 */
function ensureSpeechRand() {
  if (state.jingHui || state.finished) return
  const aliveNos = state.players.filter((p) => p.alive).map((p) => p.no)
  if (randNo.value == null || !aliveNos.includes(randNo.value)) rollRand()
}
/** 抽中的号对应的存活玩家（用于展示名字） */
const randPlayer = computed(() => {
  if (randNo.value == null) return null
  return state.players.find((p) => p.alive && p.no === randNo.value) || null
})
function finishSpeech() {
  stopSpeech()
  markDoneStep("speech")
  message.success("发言结束，进入投票")
}

// ===== 回退 / 重做 =====
function doUndo() {
  const desc = describeUndo()
  modal.confirm({
    title: "确认回退上一步？",
    content: `将撤销：${desc}。恢复玩家状态、日志与对局流程进度（可连续回退，本阶段内有效）。`,
    okText: "确认回退",
    okButtonProps: { danger: true },
    cancelText: "取消",
    onOk() {
      const label = undo()
      if (!label) return message.warning("暂无可回退的操作")
      // 回退后重置本地瞬时展示（步骤/进度由 state 自动恢复）
      stopSpeech()
      resetSpeechRand()
      checkResult.value = ""
      lastDawnDeaths.value = []
      message.success(`已回退：${label}`)
    },
  })
}
function doRedo() {
  const desc = describeRedo()
  if (!canRedo.value) return message.warning("暂无可重做的操作")
  modal.confirm({
    title: "确认重做？",
    content: `将重做：${desc || "下一步操作"}。`,
    okText: "确认重做",
    cancelText: "取消",
    onOk() {
      const label = redo()
      if (!label) return message.warning("暂无可重做的操作")
      stopSpeech()
      resetSpeechRand()
      checkResult.value = ""
      lastDawnDeaths.value = []
      message.success(`已重做：${label}`)
    },
  })
}

// 使用角色系统查找玩家
const findPlayerByRoleId = (roleId: string) => computed(() => state.players.find((p) => {
  const role = getRoleInstance(p.role)
  return role && role.def.id === roleId
}))
const hasRoleId = (roleId: string) => computed(() => state.players.some((p) => {
  const role = getRoleInstance(p.role)
  return role && role.def.id === roleId
}))

const hasProphet = hasRoleId("预言家")
const hasWitch = hasRoleId("女巫")
const hasGuard = hasRoleId("守卫")
const hasHunter = hasRoleId("猎人")
const hasKnight = hasRoleId("骑士")
const hasIdiot = hasRoleId("白痴")
const hasCupid = hasRoleId("丘比特")
const hunterObj = findPlayerByRoleId("猎人")
const guardObj = findPlayerByRoleId("守卫")
const witchObj = findPlayerByRoleId("女巫")
const witchIsKillTarget = computed(() => !!witchObj.value && state.nightWolfKill === witchObj.value.name)
const witchCanSelfSave = computed(() => state.round <= 1 || !witchIsKillTarget.value)
const prophetObj = findPlayerByRoleId("预言家")
const hasBeauty = hasRoleId("狼美人")
const charmObj = findPlayerByRoleId("狼美人")
const hasGargoyle = hasRoleId("石像鬼")
const gargoyleObj = findPlayerByRoleId("石像鬼")
const hasGravekeeper = hasRoleId("守墓人")
const gravekeeperObj = findPlayerByRoleId("守墓人")
const hasHiddenWolf = hasRoleId("隐狼")
const hiddenWolfObj = findPlayerByRoleId("隐狼")
const hasNightmare = hasRoleId("噩梦之影")
const nightmareObj = findPlayerByRoleId("噩梦之影")
const hasWolfHunter = hasRoleId("猎魔人")
const wolfHunterObj = findPlayerByRoleId("猎魔人")
const hasDreamer = hasRoleId("摄梦人")
const dreamerObj = findPlayerByRoleId("摄梦人")
const hasWildChild = hasRoleId("野孩子")
const wildChildObj = findPlayerByRoleId("野孩子")
const hasBomber = hasRoleId("炸弹人")
const bomberObj = findPlayerByRoleId("炸弹人")
/** 野孩子榜样对象 */
const wildChildModelObj = computed(() =>
  wildChildObj.value ? state.players.find((p) => p.name === wildChildObj.value?.mark.roleModel) : undefined,
)
/** 噩梦之影恐惧选项：全员显示，已出局/自己禁选 */
const nightmarePicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === nightmareObj.value?.name) return "不能恐惧自己"
    return null
  }),
)
/** 野孩子榜样选项：全员显示，已出局/自己禁选 */
const wildChildPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === wildChildObj.value?.name) return "不能选自己"
    return null
  }),
)
/** 猎魔人狩猎：全员显示，已出局/自己禁选 */
const hunterWolfPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === wolfHunterObj.value?.name) return "不能狩猎自己"
    return null
  }),
)
const dreamerPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === dreamerObj.value?.name) return "不能梦自己"
    return null
  }),
)
/** 炸弹人票选名单：只列存活且不是炸弹人自己的玩家 */
const bombVoterPicker = computed(() => {
  const bomber = bomberObj.value?.name || ""
  const options = bombVoterCandidates(state, bomber)
    .sort((a, b) => (a.no || 0) - (b.no || 0))
    .map((p) => playerOption(p))
  return { options, disabledMap: {} }
})
/** 石像鬼查验结果（全屏弹窗） */
const gargoyleReveal = ref<{ label: string; role: string } | null>(null)
/** 隐狼首夜狼人名单（全屏弹窗） */
const hiddenWolfReveal = ref<{ self: string; wolves: string } | null>(null)
/** 守墓人本夜信息（null=无信息） */
const gravekeeperInfo = computed(() => gravekeeperResult(state))
/** 魅惑对象：全员显示，已出局/狼美人自己禁选 */
const charmPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === charmObj.value?.name) return "不能自魅"
    return null
  }),
)
const jingHuiObj = computed(() => state.players.find((p) => p.name === state.jingHui))
const jingHuiLabel = computed(() =>
  jingHuiObj.value ? refs.playerLabel(jingHuiObj.value) : state.jingHui,
)
const labelOf = (name: string) => {
  const p = state.players.find((x) => x.name === name)
  return p ? refs.playerLabel(p) : name
}
const noOf = (name: string) => {
  const p = state.players.find((x) => x.name === name)
  return p ? `${p.no || "?"}号` : name
}
// 页面刷新/重开后恢复炸弹人遗言队列（状态里保存了炸弹人与直接炸死者）
watchEffect(() => {
  if (!state.bombLastWordsPending || lastWordsShow.value || !state.lastBombBomber) return
  const victims = [...state.lastBombVictims].sort((a, b) => {
    const na = state.players.find((p) => p.name === a)?.no || 0
    const nb = state.players.find((p) => p.name === b)?.no || 0
    return na - nb
  })
  lastWordsQueue.value = [state.lastBombBomber, ...victims]
  lastWordsName.value = state.lastBombBomber
  lastWordsShow.value = true
})
const hunterStatus = computed(() => {
  const h = hunterObj.value
  if (!h) return ""
  if (h.mark.hunterIsPoisoned || state.nightWitchPoison === h.name) return "⛔ 被毒吞枪"
  if (state.hunterShotPending) return "🔴 可开枪"
  if (state.hunterShotDone) return "✅ 已开枪"
  if (!h.alive) return "❌ 已出局"
  return "🔫 正常可开枪"
})
const wolfKingObj = findPlayerByRoleId("狼王")
const wolfKingStatus = computed(() => {
  const wk = wolfKingObj.value
  if (!wk) return ""
  if (wk.mark.wolfKingIsPoisoned || state.nightWitchPoison === wk.name) return "⛔ 被毒吞枪"
  if (state.wolfKingShotPending) return "🔴 可开枪"
  if (state.wolfKingShotDone) return "✅ 已开枪"
  if (!wk.alive) return "❌ 已出局"
  return "🔫 正常可开枪"
})
const aliveCount = computed(() => state.players.filter((p) => p.alive).length)
const phaseText = computed(() =>
  state.phase === "idle" ? "未开局" : state.phase === "night" ? "🌙夜晚" : "☀️白天",
)
/** 当前板子配置摘要：角色 × 数量（用于顶部展示），角色用简称 */
const boardSummary = computed(() => {
  const roles = refs.getBoardRoles(state)
  const counts: Record<string, number> = {}
  roles.forEach((r) => (counts[r] = (counts[r] || 0) + 1))
  return Object.entries(counts)
    .map(([role, n]) => `${themeRoleEmoji(role) || ""}${themeRoleShort(role)}×${n}`)
    .join(" ")
})
const boardLabel = computed(() => refs.boardLabels[state.board] || state.board)

// ===== 对局流程进度 =====
const FLOW_EMOJI: Record<string, string> = {
  守卫守人: "🛡️",
  狼人刀人: "🌑",
  预言家验人: "🔮",
  女巫解药: "💚",
  女巫毒药: "☠️",
  天亮: "🌅",
  丘比特连人: "💘",
   猎人开枪: "🔫",
   猎人弃枪: "⏭️",
   狼王开枪: "🔫",
   狼王弃枪: "⏭️",
  骑士决斗: "⚔️",
  警徽: "📢",
  放逐: "🗳️",
  狼人自爆: "💥",
   白狼王自爆: "💥",
}
const flowGroups = computed(() => {
  const map: Record<number, typeof state.flow> = {}
  for (const f of state.flow) {
    if (!map[f.night]) map[f.night] = []
    map[f.night].push(f)
  }
  return Object.entries(map).sort((a, b) => Number(a[0]) - Number(b[0]))
})
/** 流程标签里的人名统一转成 号码(身份) 展示 */
function flowTargetLabel(target: string): string {
  const p = state.players.find((x) => x.name === target)
  return p ? refs.playerLabel(p) : target
}
function flowText(f: { label: string; target: string; detail: string }) {
  const base = `${FLOW_EMOJI[f.label] || "·"}${f.label}`
  if (f.label === "天亮") return themeText(base) // 具体死亡情况由该晚标题后的情况标签展示
  const t = f.target ? flowTargetLabel(f.target) : ""
  const text = t ? `${base}(${t}${f.detail ? `·${f.detail}` : ""})` : f.target === "" && f.detail ? `${base}(${f.detail})` : base
  return themeText(text)
}
function nightSituation(steps: { label: string; target: string; detail: string }[]): string {
  const dawn = steps.find((s) => s.label === "天亮")
  if (!dawn) return ""
  if (!dawn.target) return "平安夜"
  const labels = dawn.target.split("、").map((n) => flowTargetLabel(n)).join("、")
  return themeText(`昨夜：${labels} 出局`)
}
/** 日志展示：去时间前缀 + 玩家名转 号码(身份) */
const displayLog = (l: string) => themeText(refs.decorateLog(state, refs.cleanLogLine(l)))

/** 统一玩家下拉选项：号码（姓名 角色），并带上与座位牌一致的状态标识 */
function playerOption(p: Player, extra = "") {
  const role = getRoleInstance(p.role)
  const wg = refs.getChainType(state) === "WG"
  const isBomber = role?.def.id === "炸弹人"
  const third = isBomber || (wg && (role?.def.id === "丘比特" || state.lovers.includes(p.name)))
  const dreamer = state.players.find((x) => getRoleInstance(x.role)?.def.id === "摄梦人")
  const dreamShield = state.players.find((x) => x.alive && x.mark?.dreamShield)
  return {
    value: p.name,
    label: (p.name === state.jingHui ? "👑 " : "") + refs.playerLabel(p) + extra,
    no: p.no,
    name: p.name,
    role: p.role || "",
    alive: p.alive,
    third,
    thirdIcon: isBomber ? "bomb" : role?.def.id === "丘比特" ? "cupid" : "heart",
    lover: state.lovers.includes(p.name),
    cupidThird: third && role?.def.id === "丘比特",
    sheriff: p.name === state.jingHui,
    judge: p.name === state.judge,
    idiot: !!p.mark?.idiotFlipped,
    dreamFog: dreamShield ? dreamShield.name === p.name : dreamer?.mark?.prevDreamTarget === p.name,
    model: state.players.some(
      (x) => getRoleInstance(x.role)?.def.id === "野孩子" && x.mark?.roleModel === p.name,
    ),
    wildTransformed: role?.def.id === "野孩子" && !!p.mark?.isTransform,
  }
}
/**
 * 构建「全量玩家 + 禁选映射」的 picker 选项。
 * getDisableReason 返回禁选原因字符串（该玩家不可选），返回 null 表示可选。
 * 排序：左下角=1，右下角=最大号；右列自上而下增序。
 * 视觉（n=6）：3 4 / 2 5 / 1 6  → DOM 按行交错填充 grid。
 */
function buildPickerOptions(
  getDisableReason: (p: Player) => string | null,
): { options: ReturnType<typeof playerOption>[]; disabledMap: Record<string, string> } {
  const sorted = [...state.players].sort((a, b) => a.no - b.no)
  const n = sorted.length
  const mid = Math.ceil(n / 2)
  const leftCol = sorted.slice(0, mid).reverse() // 自上而下: mid..1
  const rightCol = sorted.slice(mid) // 自上而下: mid+1..n
  const ordered: typeof sorted = []
  for (let i = 0; i < mid; i++) {
    ordered.push(leftCol[i])
    if (i < rightCol.length) ordered.push(rightCol[i])
  }
  const options = ordered.map((p) => playerOption(p))
  const disabledMap: Record<string, string> = {}
  for (const p of state.players) {
    const reason = getDisableReason(p)
    if (reason) disabledMap[p.name] = reason
  }
  return { options, disabledMap }
}
/** 全员显示，已出局禁选 */
const alivePicker = computed(() =>
  buildPickerOptions((p) => (!p.alive ? "已出局" : null)),
)
/** 放逐投票选项：全员显示，已出局/已翻牌白痴禁选 */
const votePicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    const role = getRoleInstance(p.role)
    if (role && role.def.id === "白痴" && p.mark.idiotFlipped) return "已翻牌"
    return null
  }),
)
/** 女巫毒药目标：全员显示，已出局/女巫自己禁选 */
const witchPoisonPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === witchObj.value?.name) return "不能自毒"
    return null
  }),
)
const playerOptions = computed(() => state.players.map((p) => playerOption(p)))
/** 守卫守人选项：全员显示，已出局禁选；上局守护由 blockedValues 处理 */
const guardPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    return null
  }),
)
const wolfAliveOptions = computed(() =>
  aliveList.value.filter((p) => refs.isWolfRole(p.role)).map((p) => playerOption(p)),
)
/** 自爆选项：全员显示，已出局/非狼阵营/狼美人/石像鬼/恶灵骑士禁选 */
const wolfPlainPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (!isEffectiveWolf(p)) return "非狼阵营"
    if (getRoleInstance(p.role)?.def.id === "狼美人") return "不能自爆"
    if (getRoleInstance(p.role)?.def.id === "石像鬼") return "不能自爆"
    if (getRoleInstance(p.role)?.def.id === "恶灵骑士") return "不能自爆"
    return null
  }),
)
/** 石像鬼刀人目标：全员显示，已出局/狼阵营禁选 */
const gargoyleKillPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (refs.isWolfRole(p.role)) return "不能刀狼"
    return null
  }),
)
/** 狼刀目标：全员显示，已出局/狼美人/恶灵骑士禁选 */
const wolfKillPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    const roleId = getRoleInstance(p.role)?.def.id
    if (roleId === "狼美人") return "禁止被刀"
    if (roleId === "恶灵骑士") return "不能自刀"
    return null
  }),
)
// ===== 首夜睁眼认人：板子角色配额与确认状态 =====
const boardRolesArr = computed(() => refs.getBoardRoles(state))
const wolfCampRoles = computed(() => boardRolesArr.value.filter((r) => refs.isWolfPackRole(r)))
const wolfCampStatus = computed(() => {
  const map: Record<string, { need: number; have: number }> = {}
  for (const r of wolfCampRoles.value) {
    if (!map[r]) map[r] = { need: 0, have: 0 }
    map[r].need++
  }
  for (const p of state.players) {
    if (p.role && refs.isWolfPackRole(p.role)) {
      if (!map[p.role]) map[p.role] = { need: 0, have: 0 }
      map[p.role].have++
    }
  }
  return map
})
const wolfAllConfirmed = computed(() =>
  Object.values(wolfCampStatus.value).every((s) => s.have >= s.need),
)
const wolfCampUnconfirmed = computed(() =>
  wolfCampRoles.value.filter((r) => (wolfCampStatus.value[r]?.have || 0) < (wolfCampStatus.value[r]?.need || 0)),
)
const wolfCampSingleUnconfirmed = computed(() => wolfCampUnconfirmed.value.filter((r) => r !== "狼人"))
const wolfNeed = computed(() => wolfCampStatus.value["狼人"]?.need || 0)
const wolfCount = computed(() => wolfCampStatus.value["狼人"]?.have || 0)
/** 普通狼（狼群成员）配额与存活：用于判断本夜狼人环节是否有人睁眼 */
const packWolfQuota = computed(() => boardRolesArr.value.filter((r) => refs.isWolfPackRole(r)).length)
const packWolfAlive = computed(() =>
  state.players.some((p) => p.alive && (refs.isWolfPackRole(p.role) || (p.role === "野孩子" && p.mark.isTransform))),
)
/** 本夜狼人环节无人睁眼：板子无普通狼，或普通狼全部出局且隐狼无刀（仍照常念台词，杜绝语音暗示） */
const wolfNoOne = computed(
  () => packWolfQuota.value === 0
    ? !(hiddenWolfObj.value?.alive && hiddenWolfObj.value?.mark.hasKnife)
    : wolfAllConfirmed.value && !packWolfAlive.value && !(hiddenWolfObj.value?.alive && hiddenWolfObj.value?.mark.hasKnife),
)
/** 未确认身份且存活的玩家（用于睁眼认人）：全员显示，已出局/已分配身份禁选 */
const unassignedAlivePicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.role) return "已分配身份"
    return null
  }),
)
/** 白狼王自爆带走目标：全员显示，已出局/白狼王自己禁选 */
const wwkObj = findPlayerByRoleId("白狼王")
const wwkBoomTarPicker = computed(() =>
  buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.name === wwkObj.value?.name) return "自己不能被带走"
    return null
  }),
)

// ===== 单步向导 =====

const STEP_VOICE: Record<string, string> = {
  wildChild: "wild_child",
  guard: "guard",
  hiddenWolf: "hiddenWolf",
  nightmare: "nightmare",
  wolf: "wolf",
  gargoyle: "gargoyle",
  gargoyleAssign: "gargoyle_assign",
  charm: "charm",
  prophet: "prophet",
  hunterWolf: "hunterWolf",
  dreamer: "dreamer",
  witch: "witch",
  gravekeeper: "gravekeeper",
  knight: "knight",
  cupid: "cupid",
  loversMeet: "lovers_meet",
  hunterOpen: "hunter_open",
  idiotOpen: "idiot_open",
  bomberOpen: "bomber_open",
  wolfkingShot: "wolfkingShot",
  prophetReport: "prophetReport",
  speech: "speech",
  jinghui: "jinghui",
  vote: "vote",
}
/** 步骤完成后的闭眼语音 */
const STEP_CLOSE: Record<string, string> = {
  wildChild: "wild_child_close",
  guard: "guard_close",
  hiddenWolf: "hiddenWolf_close",
  nightmare: "nightmare_close",
  wolf: "wolf_close",
  gargoyle: "gargoyle_close",
  charm: "charm_close",
  prophet: "prophet_close",
  hunterWolf: "hunterWolf_close",
  dreamer: "dreamer_close",
  witch: "witch_close",
  gravekeeper: "gravekeeper_close",
  knight: "knight_close",
  cupid: "cupid_close",
  loversMeet: "lovers_close",
  hunterOpen: "hunter_close",
  idiotOpen: "idiot_close",
  bomberOpen: "bomber_close",
}
const VOICE_LABEL: Record<string, string> = {
  night_start: "进入夜晚（天黑请闭眼）",
  cupid: "丘比特睁眼",
  cupid_close: "丘比特闭眼",
  lovers_meet: "情侣认亲",
  lovers_close: "情侣闭眼",
  wolf: "狼人睁眼",
  gargoyle: "石像鬼睁眼",
  gargoyle_assign: "石像鬼分配（首夜）",
  gargoyle_close: "石像鬼闭眼",
  charm: "狼美人睁眼",
  charm_close: "狼美人闭眼",
  wolf_king_gesture: "狼王/白狼王举手示意",
  wolf_close: "狼人闭眼",
  prophet: "预言家睁眼",
  prophet_close: "预言家闭眼",
  guard: "守卫睁眼",
  guard_close: "守卫闭眼",
  witch: "女巫睁眼",
  witch_close: "女巫闭眼",
  gravekeeper: "守墓人睁眼",
  gravekeeper_close: "守墓人闭眼",
  knight: "骑士睁眼",
  knight_duel_start: "骑士决斗开场",
  knight_close: "骑士闭眼",
  wild_child: "野孩子睁眼",
  wild_child_close: "野孩子闭眼",
  hiddenWolf: "隐狼睁眼",
  hiddenWolf_close: "隐狼闭眼",
  nightmare: "噩梦之影睁眼",
  nightmare_close: "噩梦之影闭眼",
  hunterWolf: "猎魔人睁眼",
  hunterWolf_close: "猎魔人闭眼",
  dreamer: "摄梦人睁眼",
  dreamer_close: "摄梦人闭眼",
  bomber_open: "炸弹人睁眼",
  bomber_close: "炸弹人闭眼",
  blood_seal: "血月自爆封印",
  bomber_boom: "炸弹引爆",
  dawn: "天亮",
  dawn_peace: "天亮（平安夜）",
  death: "出局播报",
  vote: "放逐投票",
  explode: "狼人自爆",
  wwk_boom: "白狼王自爆带人",
  hunter: "猎人开枪",
  hunter_poisoned: "猎人被毒",
  hunter_open: "猎人睁眼",
  hunter_close: "猎人闭眼",
  idiot_open: "白痴睁眼",
  idiot_close: "白痴闭眼",
  idiot_flip: "白痴翻牌",
  knight_duel_wolf: "骑士决斗戳狼",
  knight_duel_good: "骑士决斗戳错",
  jinghui: "警徽竞选",
  wolfkingShot: "狼王开枪",
  prophetReport: "公布首夜情况",
  speech: "发言开始",
}

const uiDone = computed(() => state.uiDone)
function markDone(key: string) {
  state.uiDone = { ...state.uiDone, [key]: true }
}
/** 软步骤（闭眼/跳过等无状态变更的操作）先快照再标记，保证可回退 */
function markDoneStep(key: string) {
  softStep()
  markDone(key)
}

const stepKeys = computed(() => computeStepKeys(state))

const currentStep = computed(() => {
  if (state.finished) return "end"
  return stepKeys.value[0] || "idle"
})

/** 只在「对局操作」tab 可见时自动播报；出局播报期间抑制 */
let suppressStepVoiceUntil = 0
watch(
  currentStep,
  (key, old) => {
    if (!key || key === old) return
    if (activeTab.value !== "game") return
    if (Date.now() < suppressStepVoiceUntil) return
    const vid = STEP_VOICE[key]
    if (vid && state.voiceEnabled) {
      if (currentStep.value === key && Date.now() >= suppressStepVoiceUntil)
        speak(themeText(refs.resolveVoice(state, vid)))
      // 狼人睁眼：仅首夜板子含狼王/白狼王 → 补一句举手示意
      if (key === "wolf" && state.round <= 1) {
        const roles = refs.getBoardRoles(state)
        if (roles.includes("狼王") || roles.includes("白狼王")) {
          setTimeout(() => {
            if (currentStep.value === key && Date.now() >= suppressStepVoiceUntil)
              speak(refs.resolveVoice(state, "wolf_king_gesture"))
          }, 3200)
        }
      }
    }
  },
)
// 预言家步骤开始时自动弹出查验选择器
watch(
  currentStep,
  (key, old) => {
    if (key === "prophet" && old !== "prophet" && hasProphet.value && prophetObj.value?.alive) {
      openPicker("选择查验对象", alivePicker.value.options, doProphetCheck, alivePicker.value)
    }
  },
)
watch(
  () => state.phase,
  (ph) => {
    if (ph === "night") {
      lastDawnDeaths.value = []
      lastWordsShow.value = false
      lastWordsName.value = ""
    }
  },
)
// 猎人可开枪：集中触发唯一播报（天亮/放逐/自爆带人/狼枪 都会置真 pending）
watch(
  () => state.hunterShotPending,
  (v) => {
    if (v) promptHunterShot()
  },
)
// 警长出局：killPlayer 统一置 state.badgePending，这里集中弹窗决策移交/流失（不再散落调用点）
watch(
  () => state.badgePending,
  (v) => {
    if (v && !state.finished) {
      deadSheriff.value = v
      sheriffDeathModal.value = true
    }
  },
)
// 殉情：新日志出现"殉情" → 仅白天弹全局提示 + 播报（夜晚殉情由天亮死亡播报统一展示）
watch(
  () => state.globalLog.length,
  (len, old) => {
    if (len <= old) return
    if (state.phase !== "day") return
    const added = state.globalLog.slice(Math.max(old, dawnLogSnapshot.value))
    const loverNames: string[] = []
    const charmNames: string[] = []
    for (const l of added) {
      const lm = l.match(/💔(.+?)因情侣殉情出局/)
      if (lm) {
        loverNames.push(lm[1])
        continue
      }
      const cm = l.match(/💔(.+?)遭狼美人殉情出局/)
      if (cm) charmNames.push(cm[1])
    }
    if (loverNames.length) {
      const nos = loverNames.map((n) => noOf(n))
      const txt = `${nos.join("、")}对象没了，跟着殉情了，爱情的力量就是这么无情`
      loverDeathMsg.value = txt
      if (state.voiceEnabled) speak(txt)
    }
    if (charmNames.length) {
      const nos = charmNames.map((n) => noOf(n))
      const txt = `${nos.join("、")}失去理智，追随狼美人而去`
      loverDeathMsg.value = txt
      if (state.voiceEnabled) speak(txt)
    }
  },
)
// 步骤切换时清空弹窗选择（v28）
watch(currentStep, (key) => {
  picker.value = null
  pickerValue.value = ""
  pickerValues.value = []
  if (key === "jinghui") {
    jinghuiPk.value = false
  }
  if (key === "speech") ensureSpeechRand()
})

function playVoice(id: string) {
  if (state.voiceEnabled) speakVoice(id, themeText(refs.resolveVoice(state, id)))
}
/** 万圣节主题下实际播报文案（与编辑框原文不同才显示预览） */
function themedVoicePreview(id: string): string {
  const raw = state.voices[id] || ""
  const themed = themeText(raw)
  return themed !== raw ? themed : ""
}
function playStepVoice() {
  const vid = STEP_VOICE[currentStep.value]
  if (vid && state.voiceEnabled) speak(themeText(refs.resolveVoice(state, vid)))
}

// ===== 各步骤操作 =====

function doWolfKill(v: string) {
  snapshot()
  const err = actions.wolfKill(v)
  if (err) return message.error(err)
  const victim = state.players.find((x) => x.name === v)
  effect("wolf", "death", victim ? `狼人刀：${refs.playerLabel(victim)}` : `狼人刀：${v}`)
}
function doWolfEmptyKill() {
  snapshot()
  const err = actions.wolfEmptyKill()
  if (err) return message.error(err)
  effect("wolf", undefined, "狼人空刀：本夜不刀人")
}
function doWolfClose() {
  markDoneStep("wolf")
  playVoice("wolf_close")
}

// ===== 狼美人魅惑 =====
function doCharm(v: string) {
  snapshot()
  const err = actions.charmDo(v)
  if (err) return message.error(err)
  const target = state.players.find((x) => x.name === v)
  effect("charm", undefined, target ? `狼美人魅惑：${refs.playerLabel(target)}` : `狼美人魅惑：${v}`)
}
function openCharm() {
  openPicker(
    '选择魅惑对象（出局时其殉情）',
    charmPicker.value.options,
    (v) => doCharm(v),
    { ...charmPicker.value, ...(state.charmLastTarget ? { blockedValues: [state.charmLastTarget], blockedMsg: "上一夜已魅惑，不能连续两晚同一人" } : {}) },
  )
}
function doCharmClose() {
  markDoneStep("charm")
  playVoice("charm_close")
}

// ===== 石像鬼 =====
function doGargoyleCheck(v: string) {
  snapshot()
  const r = actions.gargoyleCheck(v)
  if (typeof r === "string") return message.error(r)
  if (r) {
    const target = state.players.find((x) => x.name === r.name)
    const lbl = target ? refs.playerLabel(target) : r.name
    gargoyleReveal.value = { label: lbl, role: r.role }
  }
}
function doGargoyleKill(v: string) {
  snapshot()
  const err = actions.gargoyleKill(v)
  if (err) return message.error(err)
  const target = state.players.find((x) => x.name === v)
  effect("wolf", "death", target ? `石像鬼刀：${refs.playerLabel(target)}` : `石像鬼刀：${v}`)
}
function doGargoyleEmpty() {
  snapshot()
  const err = actions.gargoyleEmpty()
  if (err) return message.error(err)
  message.success("石像鬼本夜空刀")
}
function doGargoyleClose() {
  markDoneStep("gargoyle")
  gargoyleReveal.value = null
  playVoice("gargoyle_close")
}
function doGravekeeperClose() {
  markDoneStep("gravekeeper")
  playVoice("gravekeeper_close")
}

// ===== 首夜睁眼认人：法官确认角色身份（二次确认，防选错） =====
/** 角色配色：身份确认弹窗内玩家名字/身份按角色着色 */
const ROLE_COLOR: Record<string, string> = {
  狼人: "#ff4d4f",
  白狼王: "#ff4d4f",
  狼王: "#ff4d4f",
  狼美人: "#ff4d4f",
  预言家: "#40a9ff",
  女巫: "#73d13d",
  猎人: "#ffa940",
  守卫: "#36cfc9",
  骑士: "#b37feb",
  白痴: "#ffd666",
  丘比特: "#ff85c0",
  平民: "#bfbfbf",
}
function roleColor(role: string): string {
  return ROLE_COLOR[role] || "#fff"
}
function confirmRoleWithCheck(role: string, v: string) {
  roleConfirm.value = { role, name: v }
  roleConfirmVisible.value = true
}
/** 底部抽屉：确认身份 */
function doConfirmRole() {
  const rc = roleConfirm.value
  if (!rc) return
  snapshot()
  const err = actions.confirmRole(rc.name, rc.role)
  if (err) return message.error(err)
  message.success(`已确认 ${rc.name} 为${themeRoleEmoji(rc.role) || ""}${themeRoleName(rc.role)}`)
  roleConfirmVisible.value = false
  roleConfirm.value = null
  // 隐狼确认身份后立即展示首夜狼人名单（全屏，手动关闭）
  if (rc.role === "隐狼") showHiddenWolfList()
}
/** 底部抽屉：重新选择 → 关闭并重开选择器 */
function cancelConfirmRole() {
  const role = roleConfirm.value?.role
  roleConfirmVisible.value = false
  roleConfirm.value = null
  if (role) {
    openPicker(`确认${role}（睁眼认人）`, unassignedAlivePicker.value.options, (v2) => confirmRoleWithCheck(role, v2), unassignedAlivePicker.value)
  }
}
function openWolfConfirm() {
  const wolfPicker = buildPickerOptions((p) => {
    if (!p.alive) return "已出局"
    if (p.role && p.role !== "狼人") return "已分配身份"
    return null
  })
  openMultiPicker(
    "🐺 确认狼人（睁眼认人，勾选" + wolfNeed.value + "个）",
    wolfPicker.options,
    (sel) => {
      if (sel.length !== wolfNeed.value) {
        message.error(`本板子需要确认 ${wolfNeed.value} 个狼人，当前勾选 ${sel.length} 个`)
        return
      }
      snapshot()
      const err = actions.confirmWolves(sel, "狼人")
      if (err) message.error(err)
      else message.success("狼人身份已确认")
    },
    wolfNeed.value,
    wolfNeed.value,
    state.players.filter((p) => p.role === "狼人").map((p) => p.name),
    wolfPicker,
  )
}

// ===== 丘比特连人 =====
const cupidObj = findPlayerByRoleId("丘比特")
/** 链型是否公开：狼人身份确认后（狼人步骤确认完）才体现 GG/WW/WG */
const chainRevealed = computed(() => wolfAllConfirmed.value)
const chainText = computed(() => {
  if (!chainRevealed.value) return ""
  const c = refs.getChainType(state)
  if (c === "WG") return "人狼恋·第三方"
  if (c === "WW") return "狼狼恋"
  if (c === "GG") return "人人恋"
  return ""
})
const loversLabel = computed(() => state.lovers.map((n) => labelOf(n)).join(" ❤ ") || "")
function openCupidConnect() {
  const initial = state.lovers.filter((n) => n)
  const cupidPicker = buildPickerOptions((p) => (!p.alive ? "已出局" : null))
  openMultiPicker(
    "💘 丘比特连人（首夜，勾选 2 位）",
    cupidPicker.options,
    (sel) => {
      if (sel.length !== 2) {
        message.error("请选择两位玩家作为情侣")
        return
      }
      snapshot()
      const err = actions.cupidConnect(sel)
      if (err) return message.error(err)
      const c = refs.getChainType(state)
      const txt = c === "WG" ? "人狼恋 → 第三方阵营成立！" : c === "WW" ? "狼狼恋" : c === "GG" ? "人人恋" : "已连人（身份确认后判定链型）"
      message.success(`💘 ${state.lovers.join(" ❤ ")} 连为情侣（${txt}）`)
      effect("cupid", undefined, `情侣：${state.lovers.join(" ❤ ")}`)
      markDoneStep("cupid")
      playVoice("cupid_close")
    },
    2,
    2,
    initial,
    cupidPicker,
  )
}
/** 情侣已连：法官确认完成本步 */
function finishCupidStep() {
  markDoneStep("cupid")
  playVoice("cupid_close")
}
/** 情侣认亲：确认情侣已互相认识，闭眼 */
function doLoversMeetClose() {
  markDoneStep("loversMeet")
  playVoice("lovers_close")
}
/** 情侣解散判定（双方均已出局） */
const loversGone = computed(() => state.lovers.length === 2 && state.lovers.every((n) => !state.players.find((p) => p.name === n)?.alive))
const thirdActive = computed(() => chainRevealed.value && refs.getChainType(state) === "WG")
/** 第三方成员名单（丘比特 + 人狼恋人，用于座位牌紫色角标）
 *  与 Picker 对齐：只要链型是 WG 就显示，不等狼人全部确认。 */
const thirdMembersList = computed(() =>
  refs.getChainType(state) === "WG"
    ? state.players.filter((p) => {
        const role = getRoleInstance(p.role)
        return (role && role.def.id === "丘比特") || state.lovers.includes(p.name)
      }).map((p) => p.name)
    : [],
)
/** 情侣标签 tooltip 说明 */
const loversTip = computed(() => {
  if (!chainRevealed.value) return "情侣已连接，狼人身份确认后判定链型"
  if (thirdActive.value) return "❤️ 第三方阵营：丘比特 + 人狼情侣三人一体，需双方阵营连同情侣一起清空才能获胜"
  if (refs.getChainType(state) === "GG" || refs.getChainType(state) === "WW")
    return "情侣同生共死：一人出局另一人立即殉情（丘比特属好人阵营）"
  if (loversGone.value) return "第三方已解散，回归好狼对抗"
  return "情侣已连接，身份确认后判定链型"
})

/** idle 步骤：开局重置后进入第 1 晚 */
function doBeginGame() {
  resetSpeechRand()
  actions.startGame()
  doFlow()
}
function doProphetCheck(v: string) {
  snapshot()
  const r = actions.prophetCheck(v)
  if (typeof r === "string") return message.error(r)
  if (r) {
    const target = state.players.find((x) => x.name === r.name)
    const lbl = target ? `${target.no} ${target.name}` : r.name
    const verdict = r.isWolf ? "狼人🐺" : "好人👼"
    checkResult.value = `${lbl} 是【${verdict}】`
    prophetReveal.value = { label: lbl, isWolf: r.isWolf }
  } else {
    message.info("本晚不验人，已记录")
    checkResult.value = "本晚不验人"
    prophetReveal.value = { label: "本晚不验人", isWolf: null }
  }
}
function doProphetClose() {
  markDoneStep("prophet")
  checkResult.value = ""
  prophetReveal.value = null
  playVoice("prophet_close")
}
function doWildChildPick(v: string) {
  snapshot()
  const err = actions.wildChildPick(v)
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === v)
  message.success(`野孩子榜样：${v}`)
  effect("wildChild", undefined, t ? `榜样：${refs.playerLabel(t)}` : `榜样：${v}`)
  playVoice("wild_child_close")
}
function doWildChildClose() {
  markDoneStep("wildChild")
  playVoice("wild_child_close")
}
function doHiddenWolfClose() {
  hiddenWolfReveal.value = null
  markDoneStep("hiddenWolf")
  playVoice("hiddenWolf_close")
}
/** 隐狼首夜名单：首夜狼人商议刀法后一次性展示所有狼阵营号码（含自己） */
function showHiddenWolfList() {
  const self = hiddenWolfObj.value
  const wolves = state.players
    .filter((p) => p.role && isEffectiveWolf(p))
    .sort((a, b) => (a.no || 0) - (b.no || 0))
    .map((p) => `${p.no || "?"}号${p.name}${p.name === self?.name ? "（你）" : ""}`)
    .join("、")
  hiddenWolfReveal.value = { self: self ? `${self.no || "?"}号${self.name}` : "", wolves }
}
function doNightmareFear(v: string) {
  snapshot()
  const err = actions.nightmareFear(v)
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === v)
  message.success(`已恐惧 ${v}`)
  effect("nightmare", undefined, t ? `恐惧：${refs.playerLabel(t)}` : `恐惧：${v}`)
  playVoice("nightmare_close")
}
function doNightmareClose() {
  markDoneStep("nightmare")
  playVoice("nightmare_close")
}
function doHunterWolfHunt(v: string) {
  snapshot()
  const err = actions.hunterHunt(v)
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === v)
  effect("hunterWolf", undefined, t ? `狩猎：${refs.playerLabel(t)}` : `狩猎：${v}`)
  playVoice("hunterWolf_close")
  markDoneStep("hunterWolf")
  playVoice("hunterWolf_close")
}
function doHunterWolfClose() {
  markDoneStep("hunterWolf")
  playVoice("hunterWolf_close")
}
function doDreamerDream(v: string) {
  snapshot()
  const err = actions.dreamDo(v)
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === v)
  effect("dreamer", undefined, t ? `入梦：${refs.playerLabel(t)}` : `入梦：${v}`)
  playVoice("dreamer_close")
  markDoneStep("dreamer")
  playVoice("dreamer_close")
}
function doDreamerClose() {
  markDoneStep("dreamer")
  playVoice("dreamer_close")
}
function doBomberClose() {
  markDoneStep("bomberOpen")
  playVoice("bomber_close")
}
function doGuard(v: string) {
  snapshot()
  const err = actions.guardDo(v, false)
  if (err) {
    undo()
    message.warning(err)
    openPicker("选择守护对象", guardPicker.value.options, (v2) => doGuard(v2), { ...guardPicker.value, ...(state.guardLastTarget ? { blockedValues: [state.guardLastTarget], blockedMsg: "上局守护，本局不能守护" } : {}) })
    return
  }
  const target = state.players.find((x) => x.name === v)
  effect("guard", "guard", target ? `守卫：${refs.playerLabel(target)}` : "")
  playVoice("guard_close")
}
function doGuardSealedDone() {
  markDoneStep("guard")
  playVoice("guard_close")
}
function openWitchModal(type: "save" | "poison") {
  if (type === "save") {
    if (!state.nightWolfKill) return message.warning("本晚还没有被刀者，无法使用解药")
    if (state.witchSaveUsed) return message.warning("解药已用完")
    if (state.nightUsedDrug !== null) return message.warning("本晚已用过一瓶药")
    witchModal.value = "save"
  }
}
function confirmWitch() {
  if (witchModal.value !== "save") return
  snapshot()
  const err = actions.witchSave()
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === state.nightWolfKill)
  message.success("已使用解药救人")
  effect("witch", "witch", t ? `解药救：${refs.playerLabel(t)}` : "解药救：被刀者")
  witchModal.value = null
}
/** 本晚被刀者展示 */
const nightKillObj = computed(() => state.players.find((p) => p.name === state.nightWolfKill) || null)
const nightKillLabel = computed(() =>
  nightKillObj.value ? refs.playerLabel(nightKillObj.value) : state.nightWolfKill || "尚未记录",
)
/** 女巫面板：被刀者简化显示（号码 + 角色emoji） */
const nightKillDisplay = computed(() => {
  if (!nightKillObj.value) return { no: state.nightWolfKill || 0, roleEmoji: "", roleName: "" }
  const p = nightKillObj.value
  const roleEmoji = refs.ROLE_EMOJI[p.role] || ""
  return { no: p.no, roleEmoji, roleName: p.role }
})
/** 女巫步骤里只报号码+姓名，不暴露被刀者身份 */
const nightKillPlainLabel = computed(() => {
  const p = nightKillObj.value
  return p ? `${p.no || "?"}号${p.name}` : ""
})
/** 女巫解药（全屏遮罩用，直接使用） */
function doWitchSave() {
  if (!state.nightWolfKill) return message.warning("本晚还没有被刀者，无法使用解药")
  if (state.witchSaveUsed) return message.warning("解药已用完")
  if (state.nightUsedDrug !== null) return message.warning("本晚已用过一瓶药")
  snapshot()
  const err = actions.witchSave()
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === state.nightWolfKill)
  message.success("已使用解药救人")
  effect("witch", "witch", t ? `解药救：${refs.playerLabel(t)}` : "解药救：被刀者")
}
function doWitchPoison(v: string) {
  snapshot()
  const err = actions.witchPoison(v)
  if (err) return message.error(err)
  const t = state.players.find((x) => x.name === v)
  message.success(`已对 ${v} 用毒`)
  effect("witchPoison", "witch", t ? `毒药：${refs.playerLabel(t)}` : `毒药：${v}`)
}
function doWitchDone() {
  // 女巫已出局 / 解药毒药都用完 / 被封印恐惧时直接闭眼，不再二次确认
  if (
    (witchObj.value && !witchObj.value.alive) ||
    (state.witchSaveUsed && state.witchPoisonUsed) ||
    state.bloodMoonSeal ||
    witchObj.value?.mark.skillDisabled
  ) {
    markDoneStep("witch")
    playVoice("witch_close")
    return
  }
  confirmSheet.value = {
    title: "本轮不开药？",
    content: themeText("女巫本晚不使用解药和毒药，确认后闭眼"),
    okText: "确认不开药",
    onOk() {
      markDoneStep("witch")
      playVoice("witch_close")
    },
  }
  confirmSheetVisible.value = true
}
function doKnightOpen() {
  markDoneStep("knight")
  playVoice("knight_close")
}
function doHunterOpen() {
  markDoneStep("hunterOpen")
  playVoice("hunter_close")
}
function doIdiotOpen() {
  markDoneStep("idiotOpen")
  playVoice("idiot_close")
}
function doHunterShoot(v: string) {
  snapshot()
  const err = actions.hunterShoot(v)
  if (err) return message.error(err)
  effect("hunter", "gunshot")
}
function doHunterGiveUp() {
  modal.confirm({
    title: "放弃开枪？",
    content: themeText("猎人放弃开枪，确认后继续"),
    okText: "确认放弃",
    okButtonProps: { danger: true },
    cancelText: "取消",
    onOk() {
      snapshot()
      actions.hunterGiveUp()
    },
  })
}
function doWolfKingShoot(v: string) {
  snapshot()
  const err = actions.wolfKingShoot(v)
  if (err) return message.error(err)
  effect("hunter", "gunshot")
}
function doWolfKingGiveUp() {
  modal.confirm({
    title: "放弃开枪？",
    content: "狼王放弃开枪，确认后继续",
    okText: "确认放弃",
    okButtonProps: { danger: true },
    cancelText: "取消",
    onOk() {
      snapshot()
      actions.wolfKingGiveUp()
    },
  })
}
function confirmSkip(title: string, content: string, fn: () => void) {
  confirmSheet.value = { title, content, onOk: fn }
  confirmSheetVisible.value = true
}
function cancelConfirmSheet() {
  confirmSheetVisible.value = false
  confirmSheet.value = null
}
function doConfirmSheet() {
  const c = confirmSheet.value
  confirmSheetVisible.value = false
  confirmSheet.value = null
  c?.onOk()
}
function doJingHui(v: string) {
  snapshot()
  const owner = v
  const ownerP = owner ? state.players.find((x) => x.name === owner) : null
  actions.setJingHui(owner, false)
  markDone("jinghui")
  if (ownerP && refs.isWolfRole(ownerP.role)) {
    message.success(`⚠️ ${refs.playerLabel(ownerP)} 狼人悍跳拿到警徽！`)
  } else {
    message.success("警徽已设置")
  }
  if (ownerP) effect("jinghui", undefined, `${refs.playerLabel(ownerP)} 成为警长`)
}
/** 两轮竞选平票：警徽永久流失，跳过竞选 */
function doJingHuiLose() {
  snapshot()
  actions.setJingHui("", false)
  markDoneStep("jinghui")
  effect("jinghuiLose", undefined, "两轮平票，警徽流失")
  message.warning("两轮竞选平票，警徽永久流失，本局无警长")
}
function openJinghuiModal() {
  jingHuiOwner.value = ""
  jinghuiModal.value = true
}
/** 参考刀人弹窗：弹出单选玩家列表，重复选择同一人时自动交换顺位 */
function finishJinghuiSetup() {
  snapshot()
  const owner = jingHuiOwner.value
  const ownerP = owner ? state.players.find((x) => x.name === owner) : null
  if (owner) actions.setJingHui(owner, false)
  jinghuiModal.value = false
  if (ownerP && refs.isWolfRole(ownerP.role)) {
    message.success(`⚠️ ${refs.playerLabel(ownerP)} 狼人悍跳拿到警徽！`)
  } else if (owner) {
    message.success("警徽已移交")
  } else {
    message.success("警徽设置已保存")
  }
  if (ownerP) effect("jinghui", undefined, `${refs.playerLabel(ownerP)} 成为警长`)
}
/** 猎人可开枪时语音提示法官（唯一播报源，防重复）：pending 置真后延迟播一次 */
let hunterPromptTimer: ReturnType<typeof setTimeout> | null = null
function promptHunterShot() {
  if (hunterPromptTimer) clearTimeout(hunterPromptTimer)
  if (state.hunterShotPending && !state.finished) {
    hunterPromptTimer = setTimeout(() => {
      if (state.hunterShotPending && !state.finished) playVoice("hunter")
      hunterPromptTimer = null
    }, 2500)
  }
}
function onSheriffAuto() {
  sheriffDeathModal.value = false
  actions.loseJingHui()
  effect("jinghuiLose", undefined, "警徽流失")
  message.warning("警徽流失")
}
function onSheriffManual() {
  sheriffDeathModal.value = false
  openJinghuiModal()
}
function onSheriffLose() {
  sheriffDeathModal.value = false
  actions.loseJingHui()
  effect("jinghuiLose", undefined, "警徽流失")
  message.warning("警徽流失")
}
function doFinishVote(v: string) {
  const outP = state.players.find((p) => p.name === v)
  if (!outP) return message.error("请选择放逐出局对象")
  const outRole = getRoleInstance(outP.role)
  // 炸弹人：先全屏过场动画，再勾选票选名单（多选），最后放逐引爆
  if (outRole && outRole.def.id === "炸弹人") {
    effect("bomber", undefined, `炸弹人放逐：${refs.playerLabel(outP)}`, 1800)
    setTimeout(() => {
      openMultiPicker("勾选投票给炸弹人的玩家（可多选）", bombVoterPicker.value.options, (voters) => {
        snapshot()
        const err = actions.finishVote(outP.name, false, voters)
        if (err) return message.error(err)
        effect("explode", "explode", "炸弹爆炸")
        playVoice("bomber_boom")
        markDone("vote")
        startBombLastWordsQueue(outP.name)
      }, 1, bombVoterPicker.value.options.length, [], bombVoterPicker.value)
    }, 1800)
    return
  }
  snapshot()
  if (outRole && outRole.def.id === "白痴" && !outP.mark.idiotFlipped) {
    // 白痴被放逐 → 直接翻牌免死（失去投票权，保留在场上）
    const err = actions.finishVote(outP.name, true)
    if (err) return message.error(err)
    effect("idiot", "boing")
    playVoice("idiot_flip")
    markDone("vote")
    return
  }
  const err = actions.finishVote(v, false)
  if (err) return message.error(err)
  effect("vote", undefined, `放逐出局：${refs.playerLabel(outP)}`)
  markDone("vote")
  // 放逐玩家有遗言；血月延迟出局未真正死亡，不弹遗言
  if (!outP.alive) {
    lastWordsQueue.value = []
    lastWordsName.value = v
    lastWordsShow.value = true
  }
}
function doWolfBaoZha(v: string) {
  const p = state.players.find((x) => x.name === v)
  const pRole = p ? getRoleInstance(p.role) : null
  // 白狼王：弹第二层选择带走目标
  if (pRole && pRole.def.id === "白狼王") {
    openPicker("选择白狼王带走目标", wwkBoomTarPicker.value.options, (tar) => {
      snapshot()
      stopSpeech()
      const err = actions.wolfKingBaoZha(v, tar)
      if (err) return message.error(err)
      message.success("白狼王自爆带人，直接进入黑夜")
      effect("explode", "explode")
      playVoice("wwk_boom")
    }, wwkBoomTarPicker.value)
    return
  }
  snapshot()
  stopSpeech()
  const err = actions.wolfBaoZha(v)
  if (err) return message.error(err)
  // 血月使徒自爆：当夜神职技能封印
  if (pRole && pRole.def.id === "血月使徒") {
    message.warning("血月当空，今夜神职技能全部失效！")
    effect("explode", "explode", "血月封印：当夜神职失效")
    playVoice("blood_seal")
    return
  }
  message.success("狼人自爆，直接进入黑夜")
  effect("explode", "explode")
  playVoice("explode")
}
function openKnightDuel() {
  playVoice("knight_duel_start")
  openPicker("选择决斗对象", alivePicker.value.options, (v) => doKnightDuel(v), alivePicker.value)
}
function doKnightDuel(v: string) {
  snapshot()
  const tar = state.players.find((x) => x.name === v)
  const tarRole = tar?.role || ""
  const err = actions.knightDuel(v)
  if (err) return message.error(err)
  const lbl = tar ? refs.playerLabel(tar) : v
  const isWolf = refs.isWolfRole(tarRole)
  message.success(`骑士决斗：${lbl}${isWolf ? " 戳中狼人" : " 戳错，骑士出局"}`)
  effect("knight", "sword", `决斗对象：${lbl}`)
  playVoice(isWolf ? "knight_duel_wolf" : "knight_duel_good")
  if (isWolf && !state.finished) {
    state.skipVote = true
    lastWordsShow.value = false
    suppressStepVoiceUntil = Date.now() + 5000
    doFlow()
  }
}
function doDawn() {
  actions.autoFillCivilians()
  if (state.players.some((p) => !p.role)) {
    return message.error("还有玩家未确认身份，请先完成所有睁眼确认（剩余玩家会自动补为平民）后再天亮")
  }
  snapshot()
  const before = aliveList.value.map((p) => p.name)
  const err = actions.dawnSettle()
  dawnLogSnapshot.value = state.globalLog.length
  if (err) return message.error(err)
  // 天亮自动抽发言号（无警长时生效）；有警长则清空，避免残留
  if (state.jingHui) resetSpeechRand()
  else rollRand()
  const after = aliveList.value.map((p) => p.name)
  lastDawnDeaths.value = before.filter((n) => !after.includes(n))
  const dawnDeaths = lastDawnDeaths.value
  message.success("天亮了，已结算昨夜")
  const deathInfo = dawnDeaths
    .map((n) => {
      const p = state.players.find((x) => x.name === n)
      return p ? `${p.no || "?"}号` : n
    })
    .join("、")
  // 全屏过场动画：天亮展示平安夜；死亡名单放到骷髅(死亡)页
  effect("dawn", "rooster", lastDawnDeaths.value.length ? "天亮了" : "平安夜")
  // 平安夜 / 有人出局 的语音播报
  if (lastDawnDeaths.value.length) {
    playVoice("dawn")
  } else {
    playVoice("dawn_peace")
  }
  // 出局播报；对局已结束时交给胜利播报
  if (dawnDeaths.length && !state.finished) {
    suppressStepVoiceUntil = Date.now() + 5000
    if (state.finished) return
    // 骷髅死亡页：展示死亡玩家信息
    effect("death", "death", `昨夜死亡：${deathInfo}`)
    const nos = dawnDeaths.map((n) => {
      const p = state.players.find((x) => x.name === n)
      return `${p?.no || "?"}`
    })
    const deathVoice = refs.resolveVoice(state, "death")
    const baseTxt = deathVoice.includes("{nos}") ? deathVoice.replace(/\{nos\}/g, nos.join("、")) : ""
    const txt =
      baseTxt ||
      (nos.length === 1
        ? `${nos[0]}号玩家出局，bye-bye，下局见！`
        : `昨夜${nos.length === 2 ? "双死" : `${nos.length}死`}，${nos.join("、")}号玩家出局，bye-bye，下局见！`)
    if (state.voiceEnabled) speakQueue([txt])
  }
}
function doFlow() {
  const enteringNight = state.phase !== "night"
  actions.flowToggle()
  if (enteringNight) {
    playSfx("howl")
    if (state.voiceEnabled) playVoice("night_start")
  }
}

function openNextGame() {
  actions.startNextGame()
  message.success(`第 ${sessionNo.value} 局已开启，保留上一局玩家，请直接分配角色`)
}

// ===== 音效/动画 =====
const overlay = ref<{ type: string; key: number; result?: string } | null>(null)
let overlayTimer: ReturnType<typeof setTimeout> | null = null
const EFFECT_META: Record<string, { emoji: string; bg: string; label: string }> = {
  wolf: { emoji: "🐺", bg: "rgba(160,20,20,.92)", label: "狼人出刀" },
  charm: { emoji: "🌹", bg: "rgba(150,40,90,.92)", label: "狼美人魅惑" },
  prophet: { emoji: "🔮", bg: "rgba(80,50,150,.92)", label: "预言家查验" },
  guard: { emoji: "🛡️", bg: "rgba(30,80,150,.92)", label: "守卫守护" },
  witch: { emoji: "🧪", bg: "rgba(20,120,80,.92)", label: "女巫用药" },
  witchPoison: { emoji: "☠️", bg: "rgba(90,30,110,.95)", label: "女巫用毒" },
  hunter: { emoji: "🔫", bg: "rgba(190,110,20,.92)", label: "猎人开枪" },
  idiot: { emoji: "🙊", bg: "rgba(190,150,20,.92)", label: "白痴翻牌" },
  dawn: { emoji: "🌅", bg: "rgba(210,130,40,.88)", label: "天亮了" },
  explode: { emoji: "💥", bg: "rgba(190,50,20,.92)", label: "狼人自爆" },
  bomber: { emoji: "💣", bg: "rgba(120,20,20,.95)", label: "炸弹人" },
  knight: { emoji: "⚔️", bg: "rgba(120,120,150,.92)", label: "骑士决斗" },
  cupid: { emoji: "💘", bg: "rgba(190,60,110,.92)", label: "丘比特连人" },
  death: { emoji: "💀", bg: "rgba(70,70,90,.88)", label: "玩家出局" },
  vote: { emoji: "⚖️", bg: "rgba(60,80,140,.92)", label: "放逐出局" },
  jinghui: { emoji: "👑", bg: "rgba(200,160,30,.92)", label: "警徽易主" },
  jinghuiLose: { emoji: "👑", bg: "rgba(110,90,60,.9)", label: "警徽流失" },
  hunterWolf: { emoji: "🗡️", bg: "rgba(190, 40, 40, .92)", label: "猎魔人狩猎" },
  dreamer: { emoji: "💭", bg: "rgba(120, 80, 200, .92)", label: "摄梦人入梦" },
}
function effect(type: string, sfx?: SfxName, result?: string, duration = 1200) {
  if (sfx) playSfx(sfx)
  overlay.value = { type, key: Date.now(), result }
  if (overlayTimer) clearTimeout(overlayTimer)
  overlayTimer = setTimeout(() => (overlay.value = null), Math.max(0, duration))
}

defineExpose({ openVoiceDrawer: () => (voiceDrawer.value = true) })
</script>

<template>
  <div class="panel">
    <a-card :bordered="false">
      <!-- 板子配置：最顶部，可换行展示全部角色 -->
      <a-tooltip :title="boardLabel" placement="bottomLeft">
        <div class="board-config-line">🎲 {{ boardSummary }}</div>
      </a-tooltip>

      <!-- 胜率预测面板 -->
      <WinPredictorPanel
        :game="props.game"
        :onFinishEarly="actions.finishGameEarly"
      />

      <a-flex :justify="'space-between'" :wrap="'wrap'" :gap="12" style="margin-bottom: 12px">
        <a-space :wrap="true">
          <a-tag color="geekblue">阶段：{{ phaseText }}</a-tag>
          <a-tag color="purple">第 {{ state.round }} 晚</a-tag>
          <a-tag :color="aliveCount > 0 ? 'green' : 'error'">存活 {{ aliveCount }} / {{ state.players.length }}</a-tag>
          <a-tooltip v-if="state.lovers.length" :title="loversTip">
            <a-tag :color="thirdActive ? 'purple' : 'volcano'" style="cursor: help">
              💘 {{ loversLabel }}<template v-if="chainText"> ｜ <b style="color: #fff">{{ chainText }}</b></template><template v-else> ｜ <span style="opacity:.75">待确认链型</span></template>
            </a-tag>
          </a-tooltip>
          <a-tag v-if="state.jingHui" color="gold">👑 警长：{{ jingHuiLabel }}</a-tag>
          <a-tag v-if="aliveCount <= 2 && !state.finished" color="volcano">⚡ 最后一推！</a-tag>
          <a-tag v-if="state.hunterShotPending" color="error">🔴 {{ themeText("猎人可开枪") }}</a-tag>
        </a-space>
      </a-flex>

      <!-- 天亮公布昨夜情况已并入「对局流程进度」的每一晚标题后 -->

      <!-- 当前步骤卡片 -->
      <a-card class="step-card" :bordered="false">
        <!-- 开始游戏 -->
        <div v-if="currentStep === 'idle'" class="step-body">
          <div class="step-emoji">🚀</div>
          <h3 class="step-title">开始第 1 晚</h3>
          <p class="small" style="text-align: center">请先发角色卡，身份将在夜晚睁眼时由法官确认</p>
          <a-button type="primary" size="large" style="height: 48px; min-width: 220px" @click="doBeginGame">🌙 发牌完毕，进入夜晚</a-button>
        </div>

        <!-- 丘比特连人 -->
        <div v-else-if="currentStep === 'cupid'" class="step-body">
          <div class="step-emoji">💘</div>
          <h3 class="step-title">丘比特连人</h3>
          <template v-if="!hasCupid">
            <p class="small" style="text-align: center">丘比特睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认丘比特（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('丘比特', v), unassignedAlivePicker)">💘 确认丘比特</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">
              丘比特：{{ cupidObj ? playerLabelShort(cupidObj) : "-" }}
              <template v-if="state.lovers.length">｜已连：{{ loversLabel }}<template v-if="chainText"> ｜ 链型：<b style="color:#fff">{{ chainText }}</b></template><template v-else> ｜ 链型待狼人确认</template></template>
            </p>
            <a-button v-if="state.lovers.length < 2" type="primary" size="large" @click="openCupidConnect">💘 选择两位情侣（必须连两人）</a-button>
            <a-button v-else type="primary" size="large" @click="finishCupidStep">✅ 确认连人，闭眼</a-button>
          </template>
        </div>

        <!-- 情侣认亲 -->
        <div v-else-if="currentStep === 'loversMeet'" class="step-body">
          <div class="step-emoji">💑</div>
          <h3 class="step-title">情侣认亲</h3>
          <p class="small" style="text-align: center">被选中的两位情侣睁眼，互相认识一下（只知道对方编号，不知道身份）</p>
          <div class="fs-result" style="border-color:#ff85c0">
            <div class="fs-result-emoji">💑</div>
            <div class="fs-result-text">{{ loversLabel }}</div>
          </div>
          <a-button type="primary" size="large" @click="doLoversMeetClose">确认情侣闭眼</a-button>
        </div>

        <!-- 守卫 -->
        <div v-else-if="currentStep === 'guard'" class="step-body">
          <div class="step-emoji">🛡️</div>
          <h3 class="step-title">{{ themeText("守卫守人") }}</h3>
          <template v-if="!hasGuard">
            <p class="small" style="text-align: center">{{ themeText("守卫睁眼，法官确认其身份") }}</p>
            <a-button type="primary" size="large" @click="openPicker(themeText('确认守卫（睁眼认人）'), unassignedAlivePicker.options, (v) => confirmRoleWithCheck('守卫', v), unassignedAlivePicker)">🛡️ {{ themeText("确认守卫") }}</a-button>
          </template>
          <template v-else>
            <template v-if="guardObj && !guardObj.alive">
              <p class="small" style="text-align: center; color: #ff7875">{{ themeText("守卫已出局，本晚不能守人（走流程）") }}</p>
              <a-button type="primary" size="large" @click="markDoneStep('guard')">已确认{{ themeRoleShortName("守卫") }}出局，进入下一步</a-button>
            </template>
            <template v-else-if="guardObj?.mark.skillDisabled || state.bloodMoonSeal">
              <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : themeText("守卫被恐惧，本晚不能守人") }}</p>
              <a-button type="primary" size="large" @click="doGuardSealedDone">进入下一步</a-button>
            </template>
            <template v-else>
            <p class="small" style="text-align: center">
              {{ themeRoleShortName("守卫") }}：{{ guardObj ? playerLabelShort(guardObj) : "-" }}
              <template v-if="state.guardLastTarget">｜上局守护 {{ labelOf(state.guardLastTarget) }}（不能同守）</template>
            </p>
            <a-button type="primary" size="large" @click="openPicker('选择守护对象', guardPicker.options, (v) => doGuard(v), { ...guardPicker, ...(state.guardLastTarget ? { blockedValues: [state.guardLastTarget], blockedMsg: '上局守护，本局不能守护' } : {}) })">🛡️ 确认守人</a-button>
            <a-button type="text" style="margin-top: 12px" @click="confirmSkip('本轮不守？', themeText('守卫本晚不守护任何人，确认后进入下一步'), () => markDoneStep('guard'))">本轮不守</a-button>
            </template>
          </template>
        </div>

        <!-- 狼人刀人 -->
        <div v-else-if="currentStep === 'wolf'" class="step-body">
          <div class="step-emoji">🌑</div>
          <h3 class="step-title">狼人刀人</h3>
          <template v-if="wolfNoOne">
            <p class="small" style="text-align: center">本夜狼人环节：无人睁眼（照常念台词，避免语音暗示）</p>
            <a-button type="primary" size="large" @click="doWolfClose">🌑 狼人闭眼，继续</a-button>
          </template>
          <template v-else-if="state.wolfFearedTonight">
            <p class="small" style="text-align: center; color: #ff7875">😱 狼队被噩梦之影恐惧，本夜无法刀人</p>
            <template v-if="state.nightSteps.wolf && !state.nightWolfKill">
              <div class="prophet-result">
                <div class="prophet-result-main">🌑 本夜空刀：狼人被恐惧，无法刀人</div>
              </div>
              <a-button type="primary" danger size="large" @click="doWolfClose">已确认狼人闭眼</a-button>
            </template>
            <a-button v-else type="primary" size="large" @click="doWolfEmptyKill">🈳 确认空刀（被恐惧）</a-button>
          </template>
          <template v-else-if="!wolfAllConfirmed">
            <p class="small" style="text-align: center">狼人阵营睁眼，法官按身份逐个确认</p>
            <a-button v-if="(wolfCampStatus['狼人']?.have || 0) < (wolfCampStatus['狼人']?.need || 0)" danger size="large" @click="openWolfConfirm">🐺 确认狼人（{{ wolfCount }}/{{ wolfNeed }}）</a-button>
            <a-button v-for="cr in wolfCampSingleUnconfirmed" :key="cr" type="primary" size="large" @click="openPicker(themeText(`确认${cr}（睁眼认人）`), unassignedAlivePicker.options, (v) => confirmRoleWithCheck(cr, v), unassignedAlivePicker)">{{ themeRoleEmoji(cr) || "" }} {{ themeText(`确认${cr}`) }}</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">
              狼人阵营已确认，请开始商量刀人（选中即自动标记自刀）
              <template v-if="hiddenWolfObj?.alive && hiddenWolfObj?.mark.hasKnife"><br /><b style="color:#ff7875">🐺 隐狼已获得刀人能力（其余狼出局）</b></template>
              <template v-if="state.players.some((p) => p.alive && p.role === '野孩子' && p.mark.isTransform)"><br /><b style="color:#ff7875">🐺 黑化野孩子已加入狼队，参与狼刀</b></template>
            </p>
            <a-button v-if="!state.nightWolfKill" danger size="large" @click="openPicker('选择被刀对象', wolfKillPicker.options, (v) => doWolfKill(v), wolfKillPicker)">🌑 确认刀人</a-button>
            <a-button v-if="!state.nightWolfKill" size="large" @click="doWolfEmptyKill">🈳 空刀（不刀人）</a-button>
            <div v-if="state.nightSteps.wolf && !state.nightWolfKill" class="prophet-result">
              <div class="prophet-result-main">
                🌑 本夜空刀：狼人一致决定不刀人
              </div>
              <a-button type="primary" danger @click="doWolfClose">已确认狼人闭眼</a-button>
            </div>
            <div v-else-if="state.nightWolfKill" class="prophet-result">
              <div class="prophet-result-main">
                🌑 已刀：{{ (() => { const v = state.players.find((x) => x.name === state.nightWolfKill); return v ? playerLabelShort(v) : state.nightWolfKill })() }}
              </div>
              <a-button type="primary" danger @click="doWolfClose">已确认狼人闭眼</a-button>
            </div>
          </template>
        </div>

        <!-- 石像鬼分配（首夜提前确认角色，保证预言家验人正确） -->
        <div v-else-if="currentStep === 'gargoyleAssign'" class="step-body">
          <div class="step-emoji">🗿</div>
          <h3 class="step-title">石像鬼分配</h3>
          <template v-if="!hasGargoyle">
            <p class="small" style="text-align: center">石像鬼单独睁眼，法官确认其身份（不与普通狼见面）</p>
            <a-button type="primary" size="large" @click="openPicker('确认石像鬼（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('石像鬼', v), unassignedAlivePicker)">🗿 确认石像鬼</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">石像鬼身份已确认（{{ gargoyleObj?.no }}号{{ gargoyleObj?.name }}），闭眼</p>
            <a-button type="primary" size="large" @click="markDoneStep('gargoyleAssign'); playVoice('gargoyle_close')">🗿 石像鬼闭眼</a-button>
          </template>
        </div>

        <!-- 石像鬼（狼群外，独自验人；普通狼全灭后解锁刀人） -->
        <div v-else-if="currentStep === 'gargoyle'" class="step-body">
          <div class="step-emoji">🗿</div>
          <h3 class="step-title">石像鬼</h3>
          <template v-if="!hasGargoyle">
            <p class="small" style="text-align: center; color: #ff7875">石像鬼身份尚未确认，请先完成「石像鬼分配」步骤</p>
          </template>
          <template v-else>
            <template v-if="gargoyleObj && !gargoyleObj.alive">
              <p class="small" style="text-align: center; color: #ff7875">石像鬼已出局，本晚不能行动（走流程）</p>
              <a-button type="primary" size="large" @click="doGargoyleClose">已确认石像鬼出局，进入下一步</a-button>
            </template>
            <template v-else>
              <p class="small" style="text-align: center">查验一名存活玩家的完整身份</p>
              <a-button v-if="!gargoyleReveal" type="primary" size="large" @click="openPicker('石像鬼查验对象', alivePicker.options, (v) => doGargoyleCheck(v), alivePicker)">🗿 查验身份</a-button>
              <div v-else class="prophet-result">
                <div class="prophet-result-main">{{ gargoyleReveal.label }} 的身份：{{ gargoyleReveal.role }}</div>
                <a-button size="small" @click="gargoyleReveal = null">重新查验</a-button>
              </div>
              <template v-if="state.round > 1 && gargoyleCanKill(state)">
                <p class="small" style="text-align: center; color: #ff7875">普通狼已全部出局，石像鬼解锁刀人能力</p>
                <a-button v-if="!state.nightWolfKill" danger size="large" @click="openPicker('石像鬼刀人', gargoyleKillPicker.options, (v) => doGargoyleKill(v), gargoyleKillPicker)">🌑 确认刀人</a-button>
                <a-button v-if="!state.nightWolfKill" size="large" @click="doGargoyleEmpty">🈳 空刀（不刀人）</a-button>
                <div v-if="state.nightWolfKill" class="prophet-result">
                  <div class="prophet-result-main">🌑 已刀：{{ (() => { const v = state.players.find((x) => x.name === state.nightWolfKill); return v ? playerLabelShort(v) : state.nightWolfKill })() }}</div>
                </div>
              </template>
              <a-button type="primary" danger size="large" style="margin-top: 8px" @click="doGargoyleClose">石像鬼闭眼</a-button>
            </template>
          </template>
        </div>

        <!-- 守墓人（首夜确认身份；第二夜起被动读取上一白天放逐阵营） -->
        <div v-else-if="currentStep === 'gravekeeper'" class="step-body">
          <div class="step-emoji">🪦</div>
          <h3 class="step-title">守墓人验尸</h3>
          <template v-if="!hasGravekeeper">
            <p class="small" style="text-align: center">守墓人睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认守墓人（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('守墓人', v), unassignedAlivePicker)">🪦 确认守墓人</a-button>
          </template>
          <template v-else>
            <template v-if="gravekeeperObj && !gravekeeperObj.alive">
              <p class="small" style="text-align: center; color: #ff7875">守墓人已出局，技能失效（走流程）</p>
            </template>
            <template v-else-if="gravekeeperObj?.mark.skillDisabled || state.bloodMoonSeal">
              <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : "守墓人被恐惧，本晚不能验尸" }}</p>
            </template>
            <template v-else-if="state.round <= 1">
              <p class="small" style="text-align: center">首夜不触发技能，本夜无信息</p>
            </template>
            <template v-else-if="gravekeeperInfo">
              <p class="small" style="text-align: center">上一白天被放逐：{{ labelOf(gravekeeperInfo.name) }}</p>
              <div class="prophet-result">
                <div class="prophet-result-main">{{ gravekeeperInfo.isWolf ? "属于【狼人阵营】🐺" : "属于【好人阵营】👼" }}</div>
              </div>
            </template>
            <p v-else class="small" style="text-align: center">上一白天无人被放逐，本夜无信息</p>
            <a-button type="primary" danger size="large" @click="doGravekeeperClose">已告知守墓人，闭眼</a-button>
          </template>
        </div>

        <!-- 野孩子（首夜选榜样） -->
        <div v-else-if="currentStep === 'wildChild'" class="step-body">
          <div class="step-emoji">🌱</div>
          <h3 class="step-title">野孩子选榜样</h3>
          <template v-if="!hasWildChild">
            <p class="small" style="text-align: center">野孩子睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认野孩子（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('野孩子', v), unassignedAlivePicker)">🌱 确认野孩子</a-button>
          </template>
          <template v-else-if="wildChildObj && !wildChildObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">野孩子已出局（走流程）</p>
            <a-button type="primary" size="large" @click="doWildChildClose">进入下一步</a-button>
          </template>
          <template v-else-if="!wildChildObj?.mark.roleModel">
            <p class="small" style="text-align: center">选择一名玩家作为榜样（不能选自己）；榜样死后野孩子将黑化为狼</p>
            <a-button type="primary" size="large" @click="openPicker('选择榜样', wildChildPicker.options, (v) => doWildChildPick(v), wildChildPicker)">🌱 选择榜样</a-button>
          </template>
          <template v-else>
            <div class="prophet-result">
              <div class="prophet-result-main">已选榜样：{{ labelOf(String(wildChildObj.mark.roleModel)) }}</div>
            </div>
            <a-button type="primary" danger size="large" @click="doWildChildClose">野孩子闭眼</a-button>
          </template>
        </div>

        <!-- 隐狼（首夜在狼人商议刀法后睁眼；带刀后并入狼人环节） -->
        <div v-else-if="currentStep === 'hiddenWolf'" class="step-body">
          <div class="step-emoji">🐺</div>
          <h3 class="step-title">隐狼睁眼</h3>
          <template v-if="!hasHiddenWolf">
            <p class="small" style="text-align: center">隐狼睁眼，法官单独确认其身份（不与狼群见面）</p>
            <a-button type="primary" size="large" @click="openPicker('确认隐狼（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('隐狼', v), unassignedAlivePicker)">🐺 确认隐狼</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">隐狼验人为金水，狼群全灭后获得刀人能力</p>
            <p class="small" style="text-align: center">首夜已单独获知全部狼人阵营号码（后续黑化不补充）</p>
            <a-button size="large" @click="showHiddenWolfList">🐺 查看狼人号码</a-button>
            <a-button type="primary" size="large" @click="doHiddenWolfClose">隐狼闭眼</a-button>
          </template>
        </div>

        <!-- 噩梦之影 -->
        <div v-else-if="currentStep === 'nightmare'" class="step-body">
          <div class="step-emoji">😱</div>
          <h3 class="step-title">噩梦之影恐惧</h3>
          <template v-if="!hasNightmare">
            <p class="small" style="text-align: center">噩梦之影睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认噩梦之影（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('噩梦之影', v), unassignedAlivePicker)">😱 确认噩梦之影</a-button>
          </template>
          <template v-else-if="nightmareObj && !nightmareObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">噩梦之影已出局，本晚不能恐惧（走流程）</p>
            <a-button type="primary" size="large" @click="doNightmareClose">进入下一步</a-button>
          </template>
          <template v-else-if="nightmareObj?.mark.skillDisabled">
            <p class="small" style="text-align: center; color: #ff7875">噩梦之影被封印/恐惧，本晚不能行动</p>
            <a-button type="primary" size="large" @click="doNightmareClose">进入下一步</a-button>
          </template>
          <template v-else-if="!state.nightSteps.nightmare">
            <p class="small" style="text-align: center">恐惧狼阵营 → 该阵营当晚无法刀人；恐惧神职 → 其技能当晚失效</p>
            <a-button type="primary" size="large" @click="openPicker('选择恐惧对象', nightmarePicker.options, (v) => doNightmareFear(v), nightmarePicker)">😱 选择恐惧对象</a-button>
          </template>
          <template v-else>
            <div class="prophet-result">
              <div class="prophet-result-main">已恐惧：{{ labelOf(state.nightmareFearTarget) }}</div>
            </div>
            <a-button type="primary" danger size="large" @click="doNightmareClose">噩梦之影闭眼</a-button>
          </template>
        </div>

        <!-- 猎魔人 -->
        <div v-else-if="currentStep === 'hunterWolf'" class="step-body">
          <div class="step-emoji">🗡️</div>
          <h3 class="step-title">猎魔人狩猎</h3>
          <template v-if="!hasWolfHunter">
            <p class="small" style="text-align: center">猎魔人睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认猎魔人（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('猎魔人', v), unassignedAlivePicker)">🗡️ 确认猎魔人</a-button>
          </template>
          <template v-else-if="wolfHunterObj && !wolfHunterObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">猎魔人已出局，本晚不能狩猎（走流程）</p>
            <a-button type="primary" size="large" @click="doHunterWolfClose">进入下一步</a-button>
          </template>
          <template v-else-if="wolfHunterObj?.mark.skillDisabled || state.bloodMoonSeal">
            <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : "猎魔人被恐惧，本晚不能行动" }}</p>
            <a-button type="primary" size="large" @click="doHunterWolfClose">进入下一步</a-button>
          </template>
          <template v-else-if="!state.nightSteps.hunterWolf">
            <template v-if="state.round <= 1">
              <p class="small" style="text-align: center">首夜猎魔人只认人，不狩猎</p>
              <a-button type="primary" size="large" @click="doHunterWolfClose">猎魔人闭眼</a-button>
            </template>
            <template v-else>
              <p class="small" style="text-align: center">{{ themeText("选择一名玩家狩猎（天亮结算）：是狼则狼死，是好人则猎魔人反噬；免疫女巫毒") }}</p>
              <div style="display: flex; flex-direction: column; gap: 12px">
                <a-button type="primary" size="large" @click="openPicker('选择狩猎对象', hunterWolfPicker.options, (v) => doHunterWolfHunt(v), hunterWolfPicker)">🗡️ 选择狩猎对象</a-button>
                <a-button size="large" @click="doHunterWolfClose">空过，不狩猎</a-button>
              </div>
            </template>
          </template>
          <template v-else>
            <div class="prophet-result">
              <div class="prophet-result-main">已锁定狩猎目标：{{ labelOf(state.nightHuntTarget) }}（天亮结算）</div>
            </div>
            <a-button type="primary" danger size="large" @click="doHunterWolfClose">猎魔人闭眼</a-button>
          </template>
        </div>

        <!-- 摄梦人 -->
        <div v-else-if="currentStep === 'dreamer'" class="step-body">
          <div class="step-emoji">💭</div>
          <h3 class="step-title">摄梦人入梦</h3>
          <template v-if="!hasDreamer">
            <p class="small" style="text-align: center">摄梦人睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认摄梦人（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('摄梦人', v), unassignedAlivePicker)">💭 确认摄梦人</a-button>
          </template>
          <template v-else-if="dreamerObj && !dreamerObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">摄梦人已出局，本晚不能入梦（走流程）</p>
            <a-button type="primary" size="large" @click="doDreamerClose">进入下一步</a-button>
          </template>
          <template v-else-if="dreamerObj?.mark.skillDisabled || state.bloodMoonSeal">
            <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : "摄梦人被恐惧，本晚不能行动" }}</p>
            <a-button type="primary" size="large" @click="doDreamerClose">进入下一步</a-button>
          </template>
          <template v-else-if="!state.nightSteps.dreamer">
            <p class="small" style="text-align: center">选择一名玩家成为梦游者，其免疫夜间伤害；连续两晚入同一人的梦，该玩家天亮被梦杀出局</p>
            <a-button type="primary" size="large" @click="openPicker('选择入梦对象', dreamerPicker.options, (v) => doDreamerDream(v), dreamerPicker)">💭 选择入梦对象</a-button>
          </template>
          <template v-else>
            <div class="prophet-result">
              <div v-if="state.nightDreamKill" class="prophet-result-main">💭 连续同梦：{{ labelOf(state.nightDreamKill) }}（天亮梦杀）</div>
              <div v-else class="prophet-result-main">已入梦：{{ labelOf(state.nightDreamTarget) }}（梦游者免疫夜间伤害）</div>
            </div>
            <a-button type="primary" danger size="large" @click="doDreamerClose">摄梦人闭眼</a-button>
          </template>
        </div>

        <!-- 炸弹人（首夜认人） -->
        <div v-else-if="currentStep === 'bomberOpen'" class="step-body">
          <div class="step-emoji">💣</div>
          <h3 class="step-title">炸弹人睁眼</h3>
          <template v-if="!hasBomber">
            <p class="small" style="text-align: center">炸弹人睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认炸弹人（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('炸弹人', v), unassignedAlivePicker)">💣 确认炸弹人</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">被放逐时引爆炸弹，炸死票选你的玩家；若被全票放逐则独赢</p>
            <a-button type="primary" size="large" @click="doBomberClose">炸弹人闭眼</a-button>
          </template>
        </div>

        <!-- 狼美人魅惑 -->
        <div v-else-if="currentStep === 'charm'" class="step-body">
          <div class="step-emoji">
            <img v-if="refs.roleAvatar('狼美人')" :src="refs.roleAvatar('狼美人')" class="step-role-img" alt="狼美人" />
            <span v-else>🌹</span>
          </div>
          <h3 class="step-title">狼美人魅惑</h3>
          <template v-if="!hasBeauty">
            <p class="small" style="text-align: center">狼美人睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认狼美人（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('狼美人', v), unassignedAlivePicker)">
              <img v-if="refs.roleAvatar('狼美人')" :src="refs.roleAvatar('狼美人')" class="role-btn-img" alt="狼美人" />
              <span v-else>🌹</span>
              确认狼美人
            </a-button>
          </template>
          <template v-else>
            <template v-if="charmObj && !charmObj.alive">
              <p class="small" style="text-align: center; color: #ff7875">狼美人已出局，本晚不能魅惑（走流程）</p>
              <a-button type="primary" size="large" @click="doCharmClose">已确认狼美人出局，进入下一步</a-button>
            </template>
            <template v-else>
              <p class="small" style="text-align: center">每晚魅惑一人，被魅惑者在狼美人被票/枪杀时殉情</p>
              <a-button v-if="!state.nightSteps.charm" type="primary" size="large" @click="openCharm">
                <img v-if="refs.roleAvatar('狼美人')" :src="refs.roleAvatar('狼美人')" class="role-btn-img" alt="狼美人" />
                <span v-else>🌹</span>
                选择魅惑对象
              </a-button>
              <div v-else class="prophet-result">
                <div class="prophet-result-main">
                  <img v-if="refs.roleAvatar('狼美人')" :src="refs.roleAvatar('狼美人')" class="role-btn-img" alt="狼美人" />
                  <span v-else>🌹</span>
                  已魅惑：{{ labelOf(state.charmedName) }}
                </div>
                <a-button type="primary" danger @click="doCharmClose">已确认狼美人闭眼</a-button>
              </div>
            </template>
          </template>
        </div>

        <!-- 预言家 -->
        <div v-else-if="currentStep === 'prophet'" class="step-body">
          <div class="step-emoji">🔮</div>
          <h3 class="step-title">{{ themeText("预言家验人") }}</h3>
          <template v-if="!hasProphet">
            <p class="small" style="text-align: center">{{ themeText("预言家睁眼，法官确认其身份") }}</p>
            <a-button type="primary" size="large" @click="openPicker(themeText('确认预言家（睁眼认人）'), unassignedAlivePicker.options, (v) => confirmRoleWithCheck('预言家', v), unassignedAlivePicker)">🔮 {{ themeText("确认预言家") }}</a-button>
          </template>
          <template v-else>
            <template v-if="prophetObj && !prophetObj.alive">
              <p class="small" style="text-align: center; color: #ff7875">{{ themeText("预言家已出局，本晚不能验人（走流程）") }}</p>
              <a-button type="primary" size="large" @click="doProphetClose">已确认{{ themeRoleShortName("预言家") }}出局，进入下一步</a-button>
            </template>
            <template v-else-if="prophetObj?.mark.skillDisabled || state.bloodMoonSeal">
              <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : themeText("预言家被恐惧，本晚不能验人") }}</p>
              <a-button type="primary" size="large" @click="doProphetClose">进入下一步</a-button>
            </template>
<template v-else>
            <a-button v-if="!checkResult" type="primary" size="large" @click="openPicker('选择查验对象', [{ value: refs.NO_CHECK, label: '🙅 不验' }, ...alivePicker.options], (v) => doProphetCheck(v), alivePicker)">🔮 确认查验</a-button>
            <div v-else class="prophet-result">
              <p class="small" style="text-align: center; color: #888">{{ themeText("查验完成，请在弹窗告知预言家") }}</p>
              <a-button type="primary" danger @click="doProphetClose">{{ themeText("已告知预言家，闭眼") }}</a-button>
            </div>
          </template>
          </template>
        </div>

        <!-- 女巫 -->
        <div v-else-if="currentStep === 'witch'" class="step-body">
          <div class="step-emoji">🧪</div>
          <h3 class="step-title">{{ themeText("女巫操作") }}</h3>
          <template v-if="!hasWitch">
            <p class="small" style="text-align: center">{{ themeText("女巫睁眼，法官确认其身份") }}</p>
            <p v-if="!state.witchSaveUsed" class="small" style="text-align: center; margin-bottom: 6px">
              本晚被刀：<b class="key-name">{{ state.nightWolfKill ? nightKillPlainLabel : (state.nightSteps.wolf ? "空刀（不刀人）" : "尚未记录") }}</b>
            </p>
            <a-button type="primary" size="large" @click="openPicker(themeText('确认女巫（睁眼认人）'), unassignedAlivePicker.options, (v) => confirmRoleWithCheck('女巫', v), unassignedAlivePicker)">🧙 {{ themeText("确认女巫") }}</a-button>
          </template>
          <template v-else>
          <template v-if="witchObj && !witchObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">{{ themeText("女巫已出局，本晚不能用药（走流程）") }}</p>
            <a-button type="primary" size="large" @click="doWitchDone">已确认{{ themeRoleShortName("女巫") }}出局，进入下一步</a-button>
          </template>
          <template v-else-if="witchObj?.mark.skillDisabled || state.bloodMoonSeal">
            <p class="small" style="text-align: center; color: #ff7875">{{ state.bloodMoonSeal ? "血月封印：本夜神职技能失效" : themeText("女巫被恐惧，本晚不能用药") }}</p>
            <a-button type="primary" size="large" @click="doWitchDone">进入下一步</a-button>
          </template>
          <template v-else>
          <!-- 解药已用完时，女巫不需要知道被刀者，隐藏其号码姓名（仅剩毒药仍睁眼走流程） -->
          <p v-if="!state.witchSaveUsed" class="small" style="text-align: center; margin-bottom: 4px">
            本晚被刀：<b class="key-name">{{ state.nightWolfKill ? nightKillPlainLabel : (state.nightSteps.wolf ? "空刀（不刀人）" : "尚未记录") }}</b>
          </p>
           <div class="witch-actions">
            <div
              class="witch-action"
              :class="{ used: state.witchSaveUsed || !witchCanSelfSave }"
              @click="(!state.witchSaveUsed && witchCanSelfSave) && openWitchModal('save')"
            >
              <div class="witch-action-emoji">🧪</div>
              <div class="witch-action-name">{{ witchIsKillTarget && !witchCanSelfSave ? '非首夜不能自救' : '用解药' }}</div>
            </div>
            <div
              class="witch-action witch-action-poison"
              :class="{ used: state.witchPoisonUsed }"
              @click="!state.witchPoisonUsed && openPicker('选择毒杀目标', witchPoisonPicker.options, (v) => doWitchPoison(v), witchPoisonPicker)"
            >
              <div class="witch-action-emoji">☠️</div>
              <div class="witch-action-name">用毒药</div>
            </div>
          </div>
          <div class="witch-skip" @click="doWitchDone">🙅 不用药</div>
          <div class="small">一晚只能使用一瓶</div>

          <div v-if="state.nightWitchSave" class="small">💚 已解救：{{ labelOf(state.nightWitchSave) }}</div>
          <div v-if="state.nightWitchPoison" class="small">☠️ 已毒杀：{{ labelOf(state.nightWitchPoison) }}</div>
          </template>
          </template>
        </div>

        <!-- 猎人睁眼 -->
        <div v-else-if="currentStep === 'hunterOpen'" class="step-body">
          <div class="step-emoji">🔫</div>
          <h3 class="step-title">{{ themeText("猎人睁眼") }}</h3>
          <template v-if="!hasHunter">
            <p class="small" style="text-align: center">{{ themeText("猎人睁眼，法官确认其身份") }}</p>
            <a-button type="primary" size="large" @click="openPicker(themeText('确认猎人（睁眼认人）'), unassignedAlivePicker.options, (v) => confirmRoleWithCheck('猎人', v), unassignedAlivePicker)">🔫 {{ themeText("确认猎人") }}</a-button>
          </template>
          <template v-else-if="hunterObj && !hunterObj.alive">
            <p class="small" style="text-align: center; color: #ff7875">{{ themeText("猎人已出局，本夜走流程（照常念台词）") }}</p>
            <a-button type="primary" size="large" @click="doHunterOpen">🔫 {{ themeText("猎人闭眼") }}</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">确认你的枪状态，白天/夜里按规则触发开枪</p>
            <a-tag
              v-if="hunterStatus"
              size="large"
              :color="state.hunterShotPending ? 'error' : (hunterObj?.mark.hunterIsPoisoned || state.nightWitchPoison === hunterObj?.name) ? 'default' : 'green'"
            >
              {{ hunterStatus }}
            </a-tag>
            <a-button type="primary" @click="doHunterOpen">确认身份，闭眼</a-button>
          </template>
        </div>

        <!-- 白痴睁眼 -->
        <div v-else-if="currentStep === 'idiotOpen'" class="step-body">
          <div class="step-emoji">🙊</div>
          <h3 class="step-title">白痴睁眼</h3>
          <template v-if="!hasIdiot">
            <p class="small" style="text-align: center">白痴睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认白痴（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('白痴', v), unassignedAlivePicker)">🙊 确认白痴</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">确认身份，继续闭眼摸鱼</p>
            <a-button type="primary" @click="doIdiotOpen">确认身份，闭眼</a-button>
          </template>
        </div>

        <!-- 骑士睁眼 -->
        <div v-else-if="currentStep === 'knight'" class="step-body">
          <div class="step-emoji">⚔️</div>
          <h3 class="step-title">骑士睁眼</h3>
          <template v-if="!hasKnight">
            <p class="small" style="text-align: center">骑士睁眼，法官确认其身份</p>
            <a-button type="primary" size="large" @click="openPicker('确认骑士（睁眼认人）', unassignedAlivePicker.options, (v) => confirmRoleWithCheck('骑士', v), unassignedAlivePicker)">⚔️ 确认骑士</a-button>
          </template>
          <template v-else>
            <p class="small" style="text-align: center">确认身份后闭眼，白天可用「骑士决斗」</p>
            <a-button type="primary" @click="doKnightOpen">确认身份，闭眼</a-button>
          </template>
        </div>

        <!-- 天亮 -->
        <div v-else-if="currentStep === 'dawn'" class="step-body">
          <div class="step-emoji">🌅</div>
          <h3 class="step-title">天亮了</h3>
          <p class="small" style="text-align: center">自动处理昨夜死亡并判定胜负</p>
          <a-button type="primary" danger size="large" style="height: 48px; min-width: 220px" @click="doDawn">☀️ 天亮（公布昨夜）</a-button>
        </div>

        <!-- 猎人开枪 -->
        <div v-else-if="currentStep === 'hunter'" class="step-body">
          <div class="step-emoji">🔫</div>
          <h3 class="step-title">{{ themeText("猎人开枪") }}</h3>
          <p class="small" style="text-align: center">{{ themeRoleShortName("猎人") }}：{{ hunterObj ? playerLabelShort(hunterObj) : "-" }}</p>
          <a-tag v-if="hunterStatus" :color="state.hunterShotPending ? 'error' : 'default'" size="large">
            状态：{{ hunterStatus }}
          </a-tag>
          <a-button type="primary" size="large" @click="openPicker('选择带走目标', alivePicker.options, (v) => doHunterShoot(v), alivePicker)">🔫 确认开枪带走</a-button>
          <a-button style="margin-top: 8px" @click="doHunterGiveUp">放弃开枪</a-button>
        </div>

        <!-- 狼王开枪（狼枪） -->
        <div v-else-if="currentStep === 'wolfkingShot'" class="step-body">
          <div class="step-emoji">🔫</div>
          <h3 class="step-title">狼王开枪</h3>
          <p class="small" style="text-align: center">本局狼王：{{ wolfKingObj ? playerLabelShort(wolfKingObj) : "-" }}</p>
          <a-tag v-if="wolfKingStatus" :color="state.wolfKingShotPending ? 'error' : 'default'" size="large">
            状态：{{ wolfKingStatus }}
          </a-tag>
          <a-button type="primary" danger size="large" @click="openPicker('选择狼王带走目标', alivePicker.options, (v) => doWolfKingShoot(v), alivePicker)">🔫 确认开枪带走</a-button>
          <a-button style="margin-top: 8px" @click="doWolfKingGiveUp">放弃开枪</a-button>
        </div>

        <!-- 竞选警长 -->
        <div v-else-if="currentStep === 'jinghui'" class="step-body">
          <div class="step-emoji">📢</div>
          <h3 class="step-title">竞选警长</h3>
          <template v-if="!jinghuiPk">
            <p class="choice-hint">按本轮实际情况，直接点对应按钮</p>
            <div class="choice-row">
              <a-button type="primary" size="large" class="choice-btn" @click="openPicker('选择警长', alivePicker.options, (v) => doJingHui(v), alivePicker)">📢 设置警长</a-button>
              <a-button size="large" class="choice-btn" @click="jinghuiPk = true">⚖️ 二次平票 PK</a-button>
              <a-button size="large" class="choice-btn" @click="confirmSkip('本轮不竞选？', '本局不竞选警长，确认后进入下一步', () => markDoneStep('jinghui'))">🚫 本轮不竞选</a-button>
            </div>
          </template>
          <template v-else>
            <p class="choice-hint">第一轮投票平票，进入 PK 二次投票</p>
            <div class="choice-row">
              <a-button type="primary" size="large" class="choice-btn" @click="openPicker('选择警长（PK）', alivePicker.options, (v) => doJingHui(v), alivePicker)">📢 设置警长（PK）</a-button>
              <a-button danger size="large" class="choice-btn" @click="doJingHuiLose">💔 二次仍平票 · 警徽流失</a-button>
              <a-button size="large" class="choice-btn" @click="jinghuiPk = false">↩️ 返回上一轮</a-button>
            </div>
          </template>
        </div>

        <!-- 竞选警长后公布首夜情况（仅死讯，验人结果由预言家发言时自报） -->
        <div v-else-if="currentStep === 'prophetReport'" class="step-body">
          <div class="step-emoji">📢</div>
          <h3 class="step-title">公布首夜情况</h3>
          <p class="small" style="text-align: center">{{ themeText("竞选警长结束，法官公布首夜死讯（验人结果由预言家自己发言）") }}</p>
          <div v-if="lastDawnDeaths.length" class="prophet-result-main">
            ☠️ 昨夜死亡：{{ lastDawnDeaths.map((n) => noOf(n)).join("、") }}
          </div>
          <div v-else class="prophet-result-main peace">昨夜平安夜</div>
          <a-button type="primary" size="large" @click="markDoneStep('prophetReport')">已公布，进入发言</a-button>
        </div>

        <!-- 发言环节 -->
        <div v-else-if="currentStep === 'speech'" class="step-body">
          <div class="step-emoji">🗣️</div>
          <h3 class="step-title">发言环节</h3>
          <p class="small" style="text-align: center">{{ speechOrderHint }}（计时 {{ SPEECH_SECONDS }}s）</p>

          <div class="speech-main-row">
            <div class="speech-timer-box">
              <span class="countdown" :class="{ warning: speechRunning && speechLeft <= 7 }">
                {{ speechRunning ? `${speechLeft}s` : "待开始" }}
              </span>
              <a-button type="primary" size="default" block @click="speechRunning ? stopSpeech() : startSpeech()">
                {{ speechRunning ? "⏹ 停止/重置" : "▶ 开始计时" }}
              </a-button>
            </div>

            <div v-if="!state.jingHui" class="speech-rand-box">
              <div class="speech-rand-title">🎲 无警长 · 随机发言顺序（已自动抽号）</div>
              <div v-if="randNo" class="speech-rand-result">
                <span class="speech-rand-num">{{ randNo }}</span>
                <span class="speech-rand-hint">号先发言<template v-if="randPlayer">（{{ randPlayer.name }}）</template></span>
              </div>
              <div v-else class="speech-rand-hint">暂无可抽号玩家</div>
              <a-button type="dashed" size="default" block @click="rollRand">重新抽号</a-button>
            </div>
          </div>

          <a-button type="primary" size="large" style="margin-top: 6px" @click="finishSpeech">💬 发言结束，进入投票</a-button>
        </div>

        <!-- 放逐投票 -->
        <div v-else-if="currentStep === 'vote'" class="step-body">
          <div class="step-emoji">🗳️</div>
          <h3 class="step-title">放逐投票</h3>
          <p class="small" style="text-align: center">选择本日被放逐出局的玩家</p>
          <a-button danger type="primary" size="large" @click="openPicker('选择放逐出局对象', votePicker.options, (v) => doFinishVote(v), votePicker)">🗳️ 确认放逐</a-button>
          <a-button type="text" style="margin-top: 12px" @click="confirmSkip('无人出局？', '本日无人被放逐，确认后进入夜晚', () => markDoneStep('vote'))">无人出局，进入夜晚</a-button>
        </div>

        <!-- 炸弹人遗言：结束前不能进入夜晚 -->
        <div v-else-if="currentStep === 'bombLastWords'" class="step-body">
          <div class="step-emoji">💣</div>
          <h3 class="step-title">炸弹人遗言</h3>
          <p class="small" style="text-align: center">请先完成炸弹人及被炸玩家的遗言，结束后自动判定胜负</p>
          <a-button type="primary" size="large" @click="nextLastWords">
            {{ lastWordsQueue.length > 1 ? "下一位遗言" : "结束遗言并判定胜负" }}
          </a-button>
        </div>

        <!-- 进入夜晚 -->
        <div v-else-if="currentStep === 'night'" class="step-body">
          <div class="step-emoji">🌙</div>
          <h3 class="step-title">进入夜晚</h3>
          <a-button type="primary" size="large" style="height: 48px; min-width: 220px" @click="doFlow">🌙 进入夜晚（第 {{ state.round + 1 }} 晚）</a-button>
        </div>

        <!-- 本局结束 -->
        <div v-else-if="currentStep === 'end'" class="step-body">
          <div class="step-emoji">🏁</div>
          <h3 class="step-title">本局已结束</h3>
          <p class="small" style="text-align: center">积分已保存到「📊 分数明细」与历史记录，本局对局操作已锁定</p>
          <a-button type="primary" size="large" style="height: 48px; min-width: 220px" @click="openNextGame">
            ➡️ 开启第 {{ sessionNo }} 局
          </a-button>
        </div>
      </a-card>

      <!-- 女巫全屏操作遮罩：醒目显示当夜被刀者（解药已用完时隐藏被刀者号码姓名） -->
      <div v-if="currentStep === 'witch' && hasWitch && !witchObj?.mark.skillDisabled && !state.bloodMoonSeal" class="fullscreen-overlay">
        <div class="fs-title">🧪 {{ themeText("女巫操作") }}</div>
        <div v-if="!state.witchSaveUsed && witchObj?.alive" class="fs-death">
          <div class="fs-death-label">{{ witchIsKillTarget && !witchCanSelfSave ? themeText('本晚被刀（女巫自己，非首夜不能自救）') : '本晚被刀' }}</div>
          <div v-if="!witchIsKillTarget || witchCanSelfSave" class="fs-death-name">
            <template v-if="nightKillObj">
              <span class="night-kill-no">{{ nightKillDisplay.no }}</span>
              <span class="night-kill-role" v-if="nightKillDisplay.roleEmoji">{{ nightKillDisplay.roleEmoji }}{{ nightKillDisplay.roleName }}</span>
            </template>
            <template v-else>{{ nightKillLabel }}</template>
          </div>
        </div>
        <div v-else class="fs-death" style="border-color: #666">
          <div class="fs-death-label">{{ witchObj?.alive ? "无解药" : themeText("女巫已出局") }}</div>
        </div>
        <div class="witch-actions">
          <div
            v-if="!state.witchSaveUsed && state.nightWolfKill && state.nightUsedDrug === null && witchObj?.alive"
            class="witch-action"
            :class="{ used: !witchCanSelfSave }"
            @click="witchCanSelfSave && doWitchSave()"
          >
            <div class="witch-action-emoji">🧪</div>
            <div class="witch-action-name">{{ witchIsKillTarget && !witchCanSelfSave ? '非首夜不能自救' : `用解药救 ${nightKillLabel}` }}</div>
          </div>
          <div
            v-if="!state.witchPoisonUsed && state.nightUsedDrug === null && witchObj?.alive"
            class="witch-action witch-action-poison"
            @click="openPicker('选择毒杀目标', witchPoisonPicker.options, (v) => doWitchPoison(v), witchPoisonPicker)"
          >
            <div class="witch-action-emoji">☠️</div>
            <div class="witch-action-name">用毒药（选目标）</div>
          </div>
        </div>
        <div class="witch-skip" @click="doWitchDone">🙅 不用药，闭眼</div>
        <div v-if="state.nightUsedDrug" class="fs-note">本晚已使用：{{ state.nightUsedDrug === "save" ? "解药" : "毒药" }}</div>
      </div>

      <!-- 预言家查验结果全屏展示：紫色背景、大字、emoji -->
      <div v-if="prophetReveal" class="fullscreen-overlay prophet-result-overlay" style="z-index: 9999;">
        <div class="fs-result prophet-reveal" :class="prophetReveal.isWolf === null ? 'none' : prophetReveal.isWolf ? 'wolf' : 'good'">
          <div class="fs-result-emoji">{{ prophetReveal.isWolf === null ? "🙅" : prophetReveal.isWolf ? "🐺" : "👼" }}</div>
          <div class="fs-result-text">
            {{ prophetReveal.label }} 是【{{ prophetReveal.isWolf === null ? "未验人" : prophetReveal.isWolf ? "狼人" : "好人" }}】
          </div>
        </div>
        <a-button type="primary" danger size="large" @click="doProphetClose">{{ themeText("已告知预言家，闭眼") }}</a-button>
      </div>

      <!-- 石像鬼查验结果全屏展示 -->
      <div v-if="gargoyleReveal" class="fullscreen-overlay" style="z-index: 9999;">
        <div class="fs-result" style="border-color: #8a6dff">
          <div class="fs-result-emoji">🗿</div>
          <div class="fs-result-text">{{ gargoyleReveal.label }} 的身份是【{{ gargoyleReveal.role }}】</div>
        </div>
        <a-button type="primary" size="large" @click="gargoyleReveal = null">知道了</a-button>
      </div>

      <!-- 隐狼首夜名单全屏展示（手动关闭，不自动消失） -->
      <div v-if="hiddenWolfReveal" class="fullscreen-overlay" style="z-index: 9999;">
        <div class="fs-result" style="border-color: #8a6dff">
          <div class="fs-result-emoji">🐺</div>
          <div class="fs-result-text">你是 {{ hiddenWolfReveal.self }}</div>
          <div class="fs-result-text">本局狼人阵营：{{ hiddenWolfReveal.wolves || "无" }}</div>
          <div class="fs-result-text" style="font-size: 13px; opacity: .8">仅首夜告知一次，后续黑化不补充</div>
        </div>
        <a-button type="primary" size="large" @click="hiddenWolfReveal = null">知道了</a-button>
      </div>

      <!-- 猎人可开枪全屏遮罩：法官提示处理枪 -->
      <div v-if="state.hunterShotPending && !state.finished" class="fullscreen-overlay">
        <div class="fs-title">🔫 {{ themeText("猎人可开枪") }}</div>
        <div class="fs-death" style="border-color: #ffa940">
          <div class="fs-death-label">{{ themeRoleShortName("猎人") }}</div>
          <div class="fs-death-name" style="color: #ffa940">{{ hunterObj ? playerLabelShort(hunterObj) : "-" }}</div>
        </div>
        <div class="fs-actions">
          <a-button type="primary" size="large" @click="openPicker('选择带走目标', alivePicker.options, (v) => doHunterShoot(v), alivePicker)">🔫 确认开枪带走</a-button>
          <a-button size="large" @click="doHunterGiveUp">放弃开枪</a-button>
        </div>
      </div>

      <!-- 情侣认亲全屏过场：法官叫醒情侣互相认识 -->
      <div v-if="currentStep === 'loversMeet'" class="fullscreen-overlay">
        <div class="fs-title">💑 情侣认亲</div>
        <div class="fs-result" style="border-color: #ff85c0">
          <div class="fs-result-emoji">💑</div>
          <div class="fs-result-text">{{ loversLabel }}</div>
        </div>
        <p class="small" style="color: #aaa; text-align: center; max-width: 420px">
          请叫醒这两位情侣睁眼，互相认识（只看编号，不知道彼此身份）
        </p>
        <a-button type="primary" size="large" @click="doLoversMeetClose">✅ 确认情侣已认识，闭眼</a-button>
      </div>

      <!-- 殉情全局提示 -->
      <div v-if="loverDeathMsg" class="fullscreen-overlay" style="z-index: 1500">
        <div class="fs-result" style="border-color: #ff85c0">
          <div class="fs-result-emoji">💔</div>
          <div class="fs-result-text">{{ loverDeathMsg }}</div>
        </div>
        <a-button type="primary" size="large" @click="loverDeathMsg = ''">知道了</a-button>
      </div>

      <!-- 遗言计时（白天出局玩家） -->
      <a-card v-if="lastWordsShow && state.phase === 'day'" class="last-words-card" :bordered="false">
        <div class="last-words-title">💬 遗言（{{ noOf(lastWordsName) }}）</div>
        <div class="last-words-timer">
          <span class="countdown" :class="{ warning: lastWordsRunning && lastWordsLeft <= 7 }">
            {{ lastWordsRunning ? `${lastWordsLeft}s` : "待开始" }}
          </span>
          <a-button type="primary" @click="lastWordsRunning ? resetLastWords() : startLastWords()">
            {{ lastWordsRunning ? "🔄 重置时间" : "▶ 开始遗言计时" }}
          </a-button>
        </div>
      </a-card>

      <!-- 对局流程进度（可折叠） -->
      <a-collapse v-if="flowGroups.length" style="margin-top: 12px">
        <a-collapse-panel key="flow" header="📊 对局流程进度（含每晚具体情况）">
          <div v-for="[night, steps] in flowGroups" :key="night" class="flow-night">
            <span class="flow-night-title">第 {{ night }} 晚</span>
            <a-tag
              v-if="nightSituation(steps)"
              :color="nightSituation(steps) === '平安夜' ? 'green' : 'error'"
              style="padding: 2px 10px"
            >
              {{ nightSituation(steps) }}
            </a-tag>
            <a-space :wrap="true" :size="6">
              <a-tag
                v-for="(f, i) in steps"
                :key="i"
                color="blue"
                style="padding: 2px 10px"
              >
                {{ flowText(f) }}
              </a-tag>
            </a-space>
          </div>
        </a-collapse-panel>
      </a-collapse>

      <!-- 左右两列悬浮座位牌 -->
      <SeatBoard
        v-if="state.players.length"
        :players="state.players"
        floating
        show-lover
        :lovers="state.lovers"
        :third-members="thirdMembersList"
        :judge="state.judge"
        :jing-hui="state.jingHui"
      />

      <!-- 语音配置 + 日志 -->
      <a-collapse style="margin-top: 12px">
        <a-collapse-panel key="log" header="📜 对局日志">
          <div class="logbox">
            <div v-for="(l, i) in state.globalLog" :key="i">{{ i + 1 }}. {{ displayLog(l) }}</div>
          </div>
        </a-collapse-panel>
      </a-collapse>

      <!-- 语音配置抽屉（悬浮按钮打开） -->
      <a-drawer v-model:open="voiceDrawer" title="🔊 语音播报配置" placement="right" :width="460">
        <div class="voice-sec-title">🎤 语音风格</div>
        <a-select
          :value="getVoiceStyle()"
          style="width: 100%; margin-bottom: 4px"
          :options="voiceStyleOptions()"
          @change="(v: string) => { setVoiceStyle(v as never); playStepVoice() }"
        />
        <div class="small" style="color:#888; margin-bottom: 16px">系统 TTS 模拟角色音，切换后立即试听当前步</div>

        <div class="voice-sec-title">🔊 播报开关</div>
        <a-space style="margin-bottom: 16px" :wrap="true">
          <a-switch :checked="state.voiceEnabled" @change="actions.setVoiceEnabled(!!$event)" />
          <span class="small">{{ state.voiceEnabled ? "已开启" : "已关闭" }}</span>
          <a-button size="small" @click="stopSpeak">停止播报</a-button>
        </a-space>

        <div class="voice-sec-title">📝 播报文案</div>
        <a-row :gutter="[12, 10]">
          <a-col v-for="st in Object.entries(refs.DEFAULT_VOICES)" :key="st[0]" :xs="24" :sm="12">
            <div class="voice-row">
              <div class="voice-row-label">{{ themeText(VOICE_LABEL[st[0]] || st[0]) }}</div>
              <a-space :wrap="false" style="width: 100%">
                <a-input
                  style="flex: 1; min-width: 0"
                  :value="state.voices[st[0]] || ''"
                  placeholder="输入播报文案"
                  @change="actions.setVoice(st[0], ($event.target as HTMLInputElement).value)"
                />
                <a-button size="small" @click="playVoice(st[0])">🔊</a-button>
              </a-space>
              <div v-if="themedVoicePreview(st[0])" class="voice-row-preview">
                实际播报：{{ themedVoicePreview(st[0]) }}
              </div>
            </div>
          </a-col>
        </a-row>
      </a-drawer>

      <!-- 悬浮按钮（右侧）：展开的功能项 -->
      <TransitionGroup name="fab-pop-right" tag="div" class="right-actions-items">
        <a-tooltip v-if="rightActionsOpen && !state.skipVote && !state.finished && !lastWordsShow && (currentStep === 'jinghui' || (state.phase === 'day' && currentStep === 'speech'))" title="狼人自爆（白狼王可选带走目标）" key="explode">
          <a-button class="fab fab-explode" type="primary" danger shape="circle" size="large" @click="openPicker('选择自爆狼人', wolfPlainPicker.options, (v) => doWolfBaoZha(v), wolfPlainPicker)"><img v-if="refs.roleAvatar('自爆')" :src="refs.roleAvatar('自爆')" class="fab-icon" alt="自爆" /><span v-else>💥</span></a-button>
        </a-tooltip>
        <a-tooltip v-if="rightActionsOpen && state.jingHui && !state.finished" title="警徽设置（移交）" key="jinghui">
          <a-button class="fab" type="default" shape="circle" size="large" @click="openJinghuiModal">👑</a-button>
        </a-tooltip>
        <a-tooltip v-if="rightActionsOpen && hasKnight && !state.knightDuelUsed && state.phase === 'day' && !state.finished" title="骑士决斗（每局一次）" key="knight">
          <a-button class="fab" type="default" shape="circle" size="large" @click="openKnightDuel">⚔️</a-button>
        </a-tooltip>
        <a-tooltip v-if="rightActionsOpen && canUndo" title="回退上一步（可连续）" key="undo">
          <a-button class="fab" type="primary" danger shape="circle" size="large" @click="doUndo">↩️</a-button>
        </a-tooltip>
        <a-tooltip v-if="rightActionsOpen && canRedo" title="重做（恢复刚撤销的操作）" key="redo">
          <a-button class="fab" type="primary" shape="circle" size="large" @click="doRedo">↪️</a-button>
        </a-tooltip>
        <a-tooltip v-if="rightActionsOpen" title="重复播报当前步（防止对应玩家没睁眼）" key="voice">
          <a-button class="fab" type="primary" shape="circle" size="large" @click="playStepVoice">🔊</a-button>
        </a-tooltip>
      </TransitionGroup>
      <!-- 右侧：固定在底部的 toggle -->
      <a-button class="fab fab-toggle right-toggle" shape="circle" size="large" @click="rightActionsOpen = !rightActionsOpen">⋯</a-button>

      <!-- 底部上滑：警徽设置（移交警徽） -->
      <a-drawer
        v-model:open="jinghuiModal"
        placement="bottom"
        :height="330"
        :closable="false"
        root-class-name="role-confirm-sheet"
        :body-style="{ padding: 0 }"
      >
        <div class="role-sheet sheet-form">
          <div class="role-sheet-handle"></div>
          <div class="confirm-sheet-title" style="text-align: center">👑 警徽设置</div>
          <p class="small" style="margin: 12px 0">
            当前警长：{{ jingHuiLabel }}｜选择新警长或保持现状
          </p>
          <div class="flow-row">
            <span class="flow-row-label">移交警徽</span>
            <a-button v-if="!jingHuiOwner" type="dashed" block @click="openPicker('选择新警长', alivePicker.options, (v) => (jingHuiOwner = v), alivePicker)">👤 选择新警长</a-button>
            <a-tag v-else closable color="gold" style="font-size: 14px; padding: 4px 12px" @close="jingHuiOwner = ''">{{ labelOf(jingHuiOwner) }}</a-tag>
          </div>
          <div class="role-sheet-actions">
            <a-button block size="large" @click="jinghuiModal = false">取消</a-button>
            <a-button block size="large" type="primary" @click="finishJinghuiSetup">确认保存</a-button>
          </div>
        </div>
      </a-drawer>

      <!-- 女巫解药：底部上滑半屏 -->
      <a-drawer
        :open="witchModal === 'save'"
        placement="bottom"
        :height="260"
        :closable="false"
        root-class-name="role-confirm-sheet"
        :body-style="{ padding: 0 }"
        @close="witchModal = null"
      >
        <div class="role-sheet">
          <div class="role-sheet-handle"></div>
          <div class="confirm-sheet-title">💚 使用解药</div>
          <div class="role-sheet-desc">
            解药目标固定为本晚被刀者：<b class="key-name">{{ state.nightWolfKill || "尚未记录" }}</b>
          </div>
          <div class="role-sheet-actions">
            <a-button block size="large" @click="witchModal = null">取消</a-button>
            <a-button block size="large" type="primary" @click="confirmWitch">确认解救</a-button>
          </div>
        </div>
      </a-drawer>

      <!-- 通用玩家选择（全屏卡片式：单选点选即确认；多选选满N个后确认） -->
      <Teleport to="body">
        <FullscreenPicker
          :open="!!picker"
          :title="picker?.title || ''"
          :options="picker?.options || []"
          :multi="!!picker?.multi"
          :min="picker?.min ?? 1"
          :max="picker?.max ?? 0"
          :initial="picker?.initial || []"
          :blocked-values="picker?.blockedValues || []"
          :blocked-msg="picker?.blockedMsg || '不能选择该玩家'"
          :disabled-map="picker?.disabledMap || {}"
          @confirm-single="onPickerSingle"
          @confirm-multi="onPickerMulti"
          @cancel="picker = null"
        />
      </Teleport>

      <!-- 弹窗：警长出局，警徽去留 -->
      <a-drawer v-model:open="sheriffDeathModal" placement="bottom" :height="280" :closable="false" root-class-name="role-confirm-sheet" :body-style="{ padding: 0 }">
        <div class="role-sheet">
          <div class="role-sheet-handle"></div>
          <div class="confirm-sheet-title">👑 警长出局</div>
          <div class="role-sheet-desc">警长 {{ noOf(deadSheriff) }} 已出局，警徽如何处理？</div>
          <div class="role-sheet-actions">
            <a-button block size="large" type="primary" @click="onSheriffManual">手动移交警徽</a-button>
            <a-button block size="large" danger @click="onSheriffLose">警徽流失（作废）</a-button>
          </div>
        </div>
      </a-drawer>
    </a-card>

    <!-- 全局操作动画遮罩 -->
    <transition name="fx">
      <div v-if="overlay" :key="overlay.key" class="fx-overlay" :style="{ background: EFFECT_META[overlay.type]?.bg }">
        <div class="fx-inner">
          <div class="fx-emoji">
            <img v-if="overlay.type === 'charm' && refs.roleAvatar('狼美人')" :src="refs.roleAvatar('狼美人')" class="fx-role-img" alt="狼美人" />
            <span v-else>{{ EFFECT_META[overlay.type]?.emoji }}</span>
          </div>
          <div class="fx-label">{{ themeText(EFFECT_META[overlay.type]?.label || "") }}</div>
          <div v-if="overlay.result" class="fx-result">{{ themeText(overlay.result) }}</div>
        </div>
      </div>
    </transition>

    <!-- 首夜认人：底部上滑半屏确认 -->
    <a-drawer
      v-model:open="roleConfirmVisible"
      placement="bottom"
      :height="300"
      :closable="false"
      root-class-name="role-confirm-sheet"
      :body-style="{ padding: 0 }"
    >
      <div v-if="roleConfirm" class="role-sheet">
        <div class="role-sheet-handle"></div>
        <div class="role-sheet-role" :style="{ color: roleConfirmColor }">
          {{ themeRoleEmoji(roleConfirm.role) }}{{ themeRoleName(roleConfirm.role) }}
        </div>
        <div class="role-sheet-label" :style="{ color: roleConfirmColor }">{{ roleConfirmLabel }}</div>
        <div class="role-sheet-desc">确认将其设为 <b>{{ themeRoleName(roleConfirm.role) }}</b> ？</div>
        <div class="role-sheet-actions">
          <a-button block size="large" @click="cancelConfirmRole">🔄 重新选择</a-button>
          <a-button block size="large" type="primary" @click="doConfirmRole">✅ 确认</a-button>
        </div>
      </div>
    </a-drawer>

    <!-- 通用确认：底部上滑半屏 -->
    <a-drawer
      v-model:open="confirmSheetVisible"
      placement="bottom"
      :height="260"
      :closable="false"
      root-class-name="role-confirm-sheet"
      :body-style="{ padding: 0 }"
    >
      <div v-if="confirmSheet" class="role-sheet">
        <div class="role-sheet-handle"></div>
        <div class="confirm-sheet-title">{{ confirmSheet.title }}</div>
        <div class="role-sheet-desc">{{ confirmSheet.content }}</div>
        <div class="role-sheet-actions">
          <a-button block size="large" @click="cancelConfirmSheet">取消</a-button>
          <a-button block size="large" danger @click="doConfirmSheet">{{ confirmSheet.okText || "确认" }}</a-button>
        </div>
      </div>
    </a-drawer>
  </div>
</template>

<style scoped>
/* 对局操作页的卡片全部无标题，App.vue 里「有标题才收紧 padding」的规则管不到这里，
   统一去掉 body 内边距，由各内容块（步骤卡 / 板子行 / 遗言卡）自己控制留白。
   .panel 是本组件根元素，scoped 会给它带上属性选择器，合成特异性 (0,3,0)
   高于 Ant 的 :where(.css-hash).ant-card .ant-card-body（:where 权重为 0，即 (0,2,0)）。 */
.panel:deep(.ant-card-body) {
  padding: 0;
}
/* 板子配置行：可换行完整展示，不与其它标签冲突 */
.board-config-line {
  font-size: 12px;
  color: #7ec3ff;
  background: rgba(0, 122, 255, 0.1);
  border: 1px solid rgba(0, 122, 255, 0.25);
  border-radius: 8px;
  padding: 5px 10px;
  margin: 0 0 10px;
  line-height: 1.6;
  white-space: normal;
  word-break: break-word;
  cursor: help;
}
.step-card {
  background: #171b28;
  border: 1px solid #2b3145;
  border-radius: 14px;
}
/* ===== 当前待操作步骤：边框流光高亮（复用警长流光边框的 @property + conic + mask 方案） ===== */
@property --step-angle {
  syntax: "<angle>";
  inherits: false;
  initial-value: 0deg;
}
.step-card {
  border-color: #58b8ff;
  box-shadow: 0 0 12px rgba(88, 184, 255, 0.3);
  animation: step-glow 1.8s ease-in-out infinite alternate;
}
/* 仅支持 mask 时才叠加流光环；不支持时退化为静态蓝边，避免整块渐变盖住卡片内容 */
@supports (mask-composite: exclude) or (-webkit-mask-composite: xor) {
  .step-card::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    padding: 2px;
    background: conic-gradient(
      from var(--step-angle, 0deg),
      #eaf8ff 0%,
      #58b8ff 14%,
      #0b5fa5 28%,
      #04121f 42%,
      #0b5fa5 56%,
      #58b8ff 70%,
      #eaf8ff 86%,
      #58b8ff 94%,
      #eaf8ff 100%
    );
    -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    -webkit-mask-composite: xor;
    mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    mask-composite: exclude;
    pointer-events: none;
    z-index: 1;
    animation: step-flow 2.4s linear infinite;
  }
}
@keyframes step-flow {
  to {
    --step-angle: 360deg;
  }
}
@keyframes step-glow {
  from {
    box-shadow: 0 0 6px rgba(88, 184, 255, 0.22);
  }
  to {
    box-shadow: 0 0 18px 2px rgba(88, 184, 255, 0.5);
  }
}
.step-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding:0 10px 15px;
}
.step-emoji {
  font-size: 34px;
}
.step-title {
  margin: 0;
  font-size: 18px;
}
/* 竞选警长：三选一的按钮组，避免主按钮 + 两个文字链的层级落差 */
.choice-hint {
  margin: 0;
  text-align: center;
  color: #8b93ab;
  font-size: 13px;
}
.choice-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  width: 100%;
}
.choice-btn {
  flex: 1 1 150px;
  min-width: 140px;
  height: 48px;
  font-weight: 600;
}
.key-name {
  color: #ff6464;
  font-size: 18px;
  text-transform: uppercase;
}
.btn-save {
  background: #2ed573;
  border-color: #2ed573;
  color: #0f1115;
  font-weight: 700;
}
.btn-save:hover:not(:disabled) {
  background: #26c765;
  border-color: #26c765;
  color: #0f1115;
}
.btn-save:disabled {
  background: #1d2233;
  border-color: #2b3145;
  color: #555;
}
.btn-poison {
  background: rgba(150, 90, 220, 0.85);
  border-color: #9a6fe8;
  color: #fff;
  font-weight: 700;
}
.btn-poison:hover:not(:disabled) {
  background: #9a6fe8;
  border-color: #b08cff;
  color: #fff;
}
.btn-poison:disabled {
  background: #1d2233;
  border-color: #2b3145;
  color: #555;
}
.witch-actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 14px;
  margin: 10px 0;
  width: 100%;
  max-width: 420px;
}
.witch-action {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px 16px;
  border-radius: 14px;
  border: 2px solid rgba(46, 213, 115, 0.6);
  background: rgba(46, 213, 115, 0.12);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s, opacity 0.2s;
}
.witch-action:nth-child(2),
.witch-action-poison {
  border-color: rgba(150, 90, 220, 0.8);
  background: rgba(150, 90, 220, 0.25);
}
.witch-action:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
.witch-action.used {
  opacity: 0.4;
  border-style: dashed;
  pointer-events: none;
}
.witch-action-emoji {
  font-size: 36px;
  line-height: 1;
}
.witch-action-name {
  font-weight: 700;
  color: #eee;
  font-size: 15px;
}
.witch-skip {
  width: 100%;
  max-width: 420px;
  padding: 14px 0;
  text-align: center;
  font-size: 15px;
  font-weight: 600;
  color: #bbb;
  border-radius: 10px;
  border: 1px dashed rgba(120, 130, 150, 0.5);
  background: rgba(120, 130, 150, 0.08);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
  margin-top: 8px;
}
.witch-skip:hover {
  background: rgba(120, 130, 150, 0.18);
  color: #eee;
}
.pick-list {
  max-height: 380px;
  overflow-y: auto;
}
.pick-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  cursor: pointer;
  font-size: 18px;
  font-weight: 600;
  transition: background 0.15s, border-color 0.15s;
}
.pick-item:hover {
  background: #232a3d;
}
.pick-item.active {
  background: #2ed57314;
  border-color: #2ed57355;
  color: #2ed573;
  font-weight: 700;
}
.pick-check {
  width: 22px;
  text-align: center;
  font-size: 18px;
  color: #888;
}
.wolf-pick-item {
  padding: 8px 4px;
  font-size: 16px;
  border-bottom: 1px solid #22283a;
}
.pick-item.active .pick-check {
  color: #2ed573;
}
.voice-sec-title {
  font-weight: 700;
  color: #ccc;
  margin-bottom: 6px;
}
.voice-row {
  background: #171b28;
  border: 1px solid #2b3145;
  border-radius: 10px;
  padding: 8px 10px;
}
.voice-row-label {
  font-size: 12px;
  color: #999;
  margin-bottom: 4px;
}
.voice-row-preview {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  color: #ffb86b;
}
.prophet-result {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  background: rgba(80, 50, 150, 0.25);
  border: 1px solid rgba(80, 50, 150, 0.6);
  border-radius: 12px;
  padding: 14px 18px;
}
.prophet-result-main {
  font-size: 18px;
  font-weight: 700;
  color: #fff;
}
/* 平安夜：绿色（沿用项目"存活/成功"色），不加 ☠️ */
.prophet-result-main.peace {
  color: #2ed573;
  text-shadow: 0 0 14px rgba(46, 213, 115, 0.45);
}
.dawn-deaths {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.flow-night {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.flow-night-title {
  font-weight: 700;
  color: #ffa502;
  min-width: 62px;
}
.flow-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.flow-row-label {
  flex: none;
  width: 62px;
  color: #888;
  font-size: 13px;
}
.flow-row .a-button,
.flow-row .a-tag {
  flex: 1;
  min-width: 0;
}
.logbox {
  max-height: 260px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.8;
  color: #aaa;
}
.fx-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto; /* 弹层期间拦截点击，防止穿透误触下层按钮 */
}
.fx-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.fx-emoji {
  font-size: 96px;
  animation: fx-pop 0.6s ease-out, fx-float 1s ease-in-out 0.4s infinite alternate;
  filter: drop-shadow(0 6px 18px rgba(0, 0, 0, 0.5));
}
.fx-label {
  font-size: 22px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.5);
  animation: fx-pop 0.6s ease-out;
}
.fx-result {
  font-size: 20px;
  font-weight: 700;
  color: #fff;
  background: rgba(0, 0, 0, 0.35);
  padding: 6px 18px;
  border-radius: 999px;
  animation: fx-pop 0.6s ease-out;
}
@keyframes fx-pop {
  0% {
    transform: scale(0.3);
    opacity: 0;
  }
  60% {
    transform: scale(1.15);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}
@keyframes fx-float {
  from {
    transform: translateY(0);
  }
  to {
    transform: translateY(-12px);
  }
}
.fx-enter-active,
.fx-leave-active {
  transition: opacity 0.4s;
}
.fx-enter-from,
.fx-leave-to {
  opacity: 0;
}
.countdown {
  font-size: 32px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  min-width: 110px;
  color: #2ed573;
}
.countdown.warning {
  color: #ff6464;
  animation: fx-pop 0.6s ease-out infinite alternate;
}
.last-words-card {
  background: #1f2333;
  border: 1px solid #3a4260;
  border-radius: 12px;
  margin-top: 12px;
}
.last-words-title {
  font-weight: 700;
  color: #ffd666;
  margin-bottom: 10px;
}
.last-words-timer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
}
.speech-main-row {
  display: flex;
  gap: 12px;
  justify-content: center;
  width: 100%;
  max-width: 850px;
}
.speech-timer-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  flex: 1 1 200px;
  max-width: 400px;
  min-width: 0;
  padding: 12px;
  border-radius: 12px;
  background: #1d2233;
  border: 1px solid #333c55;
}
.speech-rand-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  flex: 1 1 200px;
  max-width: 400px;
  min-width: 0;
  padding: 12px;
  border-radius: 12px;
  background: #2a200f;
  border: 1px dashed #ffa50288;
}
.speech-rand-title {
  font-size: 12px;
  color: #ffa502;
  font-weight: 700;
}
.speech-rand-result {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.speech-rand-num {
  font-size: 36px;
  font-weight: 800;
  color: #ffa502;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.speech-rand-hint {
  font-size: 12px;
  color: #bbb;
}
/* 右侧：toggle 固定底部 */
.right-toggle {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 501;
}
/* 右侧：功能项在 toggle 上方 */
.right-actions-items {
  position: fixed;
  right: 16px;
  bottom: 72px;
  z-index: 500;
  display: flex;
  flex-direction: column-reverse;
  gap: 10px;
  align-items: center;
}
.fab-toggle {
  background: rgba(30, 35, 50, 0.92) !important;
  color: #eee !important;
  border: 1px solid rgba(255,255,255,0.15) !important;
  box-shadow: 0 2px 10px rgba(0,0,0,0.5) !important;
  font-size: 20px;
  letter-spacing: 2px;
  transition: transform 0.25s ease, box-shadow 0.25s ease;
}
.fab-toggle:active {
  transform: scale(0.92);
}
.fab {
  width: 48px;
  height: 48px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  overflow: hidden;
}
.fab-icon {
  width: 26px;
  height: 26px;
  object-fit: contain;
  pointer-events: none;
}
.role-btn-img {
  height: clamp(18px, 2.5vw, 22px);
  width: auto;
  object-fit: contain;
  vertical-align: middle;
  margin-right: 4px;
}
.step-role-img {
  height: clamp(56px, 8vw, 80px);
  width: auto;
  object-fit: contain;
  vertical-align: middle;
  filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.25));
}
.fx-role-img {
  height: clamp(64px, 10vw, 96px);
  width: auto;
  object-fit: contain;
  vertical-align: middle;
  filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.35));
}

/* 右侧展开/收起动画 */
.fab-pop-right-enter-active {
  transition: opacity 0.25s ease, transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fab-pop-right-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
  position: absolute;
}
.fab-pop-right-enter-from {
  opacity: 0;
  transform: translateY(20px) scale(0.5);
}
.fab-pop-right-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.5);
}
.fab-pop-right-move {
  transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
}
@media (max-width: 720px) {
  .right-toggle {
    right: 10px;
    bottom: 14px;
  }
  .right-actions-items {
    right: 10px;
    bottom: 66px;
  }
}

/* ===== 预言家/女巫 全屏操作遮罩 ===== */
.fullscreen-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(8, 11, 20, 0.97);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 24px;
  overflow-y: auto;
}
.fs-title {
  font-size: 20px;
  font-weight: 700;
  color: #fff;
  text-align: center;
}
.fs-result {
  text-align: center;
  padding: 24px 32px;
  border-radius: 16px;
  background: #1d2233;
  border: 3px solid #2b3145;
}
.fs-result.wolf {
  border-color: #ff4d4f;
}
.fs-result.good {
  border-color: #2ed573;
}
.fs-result.none {
  border-color: #888;
}
.fs-result.prophet-reveal {
  background: rgba(80, 50, 150, 0.92); /* 预言家查验：保留原过场紫色背景 */
}
.fs-result-emoji {
  font-size: 60px;
  line-height: 1;
}
.fs-result-text {
  font-size: 24px;
  font-weight: 700;
  color: #fff;
  margin-top: 10px;
}
.fs-death {
  text-align: center;
  padding: 18px 28px;
  border-radius: 14px;
  background: #1d2233;
  border: 2px solid #ff4d4f;
}
.fs-death-label {
  font-size: 14px;
  color: #aaa;
}
.fs-death-name {
  font-size: 26px;
  font-weight: 700;
  color: #ff6b6b;
  margin-top: 6px;
}
.night-kill-no {
  font-size: 36px;
  font-weight: 800;
  color: #ff6b6b;
  margin-right: 8px;
}
.night-kill-role {
  font-size: 20px;
  color: #ffd666;
}
.fs-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(360px, 100%);
}
.fs-note {
  font-size: 14px;
  color: #ffd666;
}

/* ===== 首夜认人底部半屏 ===== */
.role-sheet {
  padding: 8px 24px 28px;
  text-align: center;
}
.role-sheet-handle {
  width: 40px;
  height: 4px;
  border-radius: 2px;
  background: rgba(140, 140, 140, 0.4);
  margin: 6px auto 18px;
}
.role-sheet-role {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: 1px;
}
.role-sheet-label {
  font-size: 40px;
  font-weight: 800;
  line-height: 1.25;
  letter-spacing: 1px;
  margin-top: 6px;
}
.confirm-sheet-title {
  font-size: 20px;
  font-weight: 700;
  color: #fff;
  letter-spacing: 1px;
  margin-top: 4px;
}
.role-sheet-desc {
  font-size: 14px;
  color: #bbb;
  margin-top: 12px;
}
.role-sheet-desc b {
  color: #fff;
}
.role-sheet-actions {
  display: flex;
  gap: 12px;
  margin-top: 24px;
}
.role-sheet-actions :deep(.ant-btn) {
  flex: 1;
}
.role-sheet.sheet-form {
  text-align: left;
}
.role-sheet.sheet-form .role-sheet-desc {
  text-align: left;
}
</style>

<style>
/* 底部认人半屏抽屉（teleport 到 body，需全局样式） */
.role-confirm-sheet .ant-drawer-content {
  border-radius: 18px 18px 0 0;
  background: #171b28;
  box-shadow: 0 -8px 40px rgba(0, 0, 0, 0.5);
}
.role-confirm-sheet .ant-drawer-header {
  display: none;
}
</style>