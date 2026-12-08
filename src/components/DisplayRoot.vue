<script setup lang="ts">
import { ref } from "vue"
import { useReceiver } from "@/composables/useDisplayChannel"
import PlayerDisplay from "@/components/PlayerDisplay.vue"
import type { PublicView } from "@/game/publicView"

/**
 * `?view=display` 独立窗口的根组件。
 *
 * 注意：这里**不能**初始化 useGame 单例，否则会读/写与法官端共享的 localStorage，
 * 造成状态串味。公屏是纯只读镜像，仅通过 BroadcastChannel 接收 PublicView。
 */
const view = ref<PublicView | null>(null)
useReceiver((v) => {
  view.value = v
})
</script>

<template>
  <PlayerDisplay v-if="view" :view="view" />
  <div v-else class="pd-connecting">
    <div class="pd-connecting-emoji">📡</div>
    <div class="pd-connecting-text">正在连接法官端…</div>
    <div class="pd-connecting-sub">请保持法官端页面处于打开状态</div>
  </div>
</template>

<style>
html,
body {
  margin: 0;
  height: 100%;
}
body {
  background: #0a0d16;
}
#app {
  height: 100%;
}
.pd-connecting {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  background: radial-gradient(70% 60% at 50% 30%, #16233f 0%, #0a0f1c 70%, #05070d 100%);
  color: #e9eefb;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  text-align: center;
}
.pd-connecting-emoji {
  font-size: clamp(64px, 9vw, 120px);
  animation: pd-connecting-float 2.6s ease-in-out infinite;
}
@keyframes pd-connecting-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-12px); }
}
.pd-connecting-text {
  font-size: clamp(26px, 3.2vw, 48px);
  font-weight: 800;
  letter-spacing: 2px;
}
.pd-connecting-sub {
  font-size: clamp(16px, 1.6vw, 24px);
  color: #93a0b8;
}
</style>
