import { ref, type Ref } from "vue"
import type { LiveStageLike } from "@/game/publicView"

/**
 * 法官端「实时舞台」状态（模块级单例）。
 *
 * 这些是纯前端瞬时展示状态（发言/遗言倒计时、随机发言号、天亮出局名单），
 * 不属于持久化的 GameState，但公屏需要实时同步，因此抽成单例共享：
 * - GamePanel 负责写入（开/停计时等，行为零改动）；
 * - App.vue 读取快照广播给玩家公屏（?view=display 窗口）。
 */
export interface LiveStageRefs {
  speechRunning: Ref<boolean>
  speechLeft: Ref<number>
  randNo: Ref<number | null>
  lastWordsShow: Ref<boolean>
  lastWordsRunning: Ref<boolean>
  lastWordsLeft: Ref<number>
  lastWordsName: Ref<string>
  lastDawnDeaths: Ref<string[]>
}

const speechRunning = ref(false)
const speechLeft = ref(0)
const randNo = ref<number | null>(null)
const lastWordsShow = ref(false)
const lastWordsRunning = ref(false)
const lastWordsLeft = ref(0)
const lastWordsName = ref("")
const lastDawnDeaths = ref<string[]>([])

export function useLiveStage(): LiveStageRefs {
  return {
    speechRunning,
    speechLeft,
    randNo,
    lastWordsShow,
    lastWordsRunning,
    lastWordsLeft,
    lastWordsName,
    lastDawnDeaths,
  }
}

/** 读取当前值快照（在 computed 中调用可正确追踪依赖） */
export function snapshotLiveStage(): LiveStageLike {
  return {
    speechRunning: speechRunning.value,
    speechLeft: speechLeft.value,
    randNo: randNo.value,
    lastWordsShow: lastWordsShow.value,
    lastWordsRunning: lastWordsRunning.value,
    lastWordsLeft: lastWordsLeft.value,
    lastWordsName: lastWordsName.value,
    lastDawnDeaths: [...lastDawnDeaths.value],
  }
}
