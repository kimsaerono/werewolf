import { onBeforeUnmount, onMounted, watch, type Ref } from "vue"
import type { PublicView } from "@/game/publicView"

/**
 * 法官端 ↔ 玩家公屏 的同源实时同步（BroadcastChannel）。
 *
 * 采用 BroadcastChannel 而非后端/WebSocket：双窗在同一台机器、同一浏览器、同源，
 * 完全离线可用，无需任何服务器。公屏窗口通过 `?view=display` 打开。
 *
 * 协议：
 * - 公屏启动时发 `hello`；
 * - 法官端收到 `hello` 立即回一份 `snapshot`（避免公屏错过启动前的最新状态）；
 * - 法官端状态变化时主动广播 `snapshot`。
 */

const CHANNEL_NAME = "werewolf_display_v1"

type DisplayMessage = { type: "hello" } | { type: "snapshot"; view: PublicView }

function isBroadcastSupported(): boolean {
  return typeof BroadcastChannel !== "undefined"
}

/** 法官端：发布公屏数据；收到 hello 时回发最新快照 */
export function usePublisher(view: Ref<PublicView>): { resend: () => void } {
  let ch: BroadcastChannel | null = null

  const post = (msg: DisplayMessage) => {
    try {
      ch?.postMessage(msg)
    } catch {
      /* 通道已关闭等情况忽略 */
    }
  }

  onMounted(() => {
    if (!isBroadcastSupported()) return
    ch = new BroadcastChannel(CHANNEL_NAME)
    ch.onmessage = (e: MessageEvent<DisplayMessage>) => {
      if (e.data?.type === "hello") post({ type: "snapshot", view: view.value })
    }
    post({ type: "snapshot", view: view.value })
  })

  watch(view, (v) => post({ type: "snapshot", view: v }))

  onBeforeUnmount(() => {
    ch?.close()
    ch = null
  })

  return { resend: () => post({ type: "snapshot", view: view.value }) }
}

/** 玩家公屏：接收法官端快照，并在挂载时发 hello 请求当前状态 */
export function useReceiver(onView: (view: PublicView) => void): void {
  let ch: BroadcastChannel | null = null

  onMounted(() => {
    if (!isBroadcastSupported()) return
    ch = new BroadcastChannel(CHANNEL_NAME)
    ch.onmessage = (e: MessageEvent<DisplayMessage>) => {
      if (e.data?.type === "snapshot") onView(e.data.view)
    }
    try {
      ch.postMessage({ type: "hello" } satisfies DisplayMessage)
    } catch {
      /* ignore */
    }
  })

  onBeforeUnmount(() => {
    ch?.close()
    ch = null
  })
}
