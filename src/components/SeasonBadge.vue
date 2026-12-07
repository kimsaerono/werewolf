<script setup lang="ts">
import { computed } from "vue"
import { currentSeason } from "@/game/season"

const props = withDefaults(defineProps<{ variant?: "page" | "corner" }>(), { variant: "page" })
const season = computed(() => currentSeason())
</script>

<template>
  <div
    class="season-badge"
    :class="`season-badge-${props.variant}`"
    :title="`${season.key} · ${season.label}`"
  >
    <span class="season-badge-icon">🍂</span>
    <span class="season-badge-label">当前赛季</span>
    <span class="season-badge-name">{{ season.label }}</span>
  </div>
</template>

<style scoped>
.season-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #cfd8ff;
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
}
.season-badge-icon {
  font-size: 14px;
  line-height: 1;
}
.season-badge-label {
  opacity: 0.7;
}
.season-badge-name {
  font-weight: 600;
  color: #fff;
}
.season-badge-corner {
  position: fixed;
  right: 72px;
  bottom: 16px;
  z-index: 600;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(8px);
}
@media (max-width: 640px) {
  .season-badge {
    padding: 3px 10px;
    font-size: 12px;
  }
}
</style>
