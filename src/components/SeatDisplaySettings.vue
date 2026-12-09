<script setup lang="ts">
import { computed } from "vue"
import { useSeatDisplay } from "@/composables/useSeatDisplay"

const { alwaysOpen, setAlwaysOpen } = useSeatDisplay()

const tip = computed(() => (alwaysOpen.value ? "座位常显：开（点击关闭）" : "座位常显：关（点击开启）"))

function toggle() {
  setAlwaysOpen(!alwaysOpen.value)
}
</script>

<template>
  <a-tooltip :title="tip" placement="right">
    <a-button
      class="fab"
      :class="{ 'is-on': alwaysOpen }"
      type="default"
      shape="circle"
      size="large"
      @click="toggle"
    >{{ alwaysOpen ? "📍" : "📌" }}</a-button>
  </a-tooltip>
</template>

<style scoped>
.fab {
  width: 48px;
  height: 48px;
  padding: 0;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  transition: background 0.2s, border-color 0.2s, box-shadow 0.2s;
}
.fab.is-on {
  background: linear-gradient(135deg, #3a2c08 0%, #241c05 100%) !important;
  border: 2px solid #d4a017 !important;
  box-shadow: 0 0 0 3px rgba(212, 160, 23, 0.18);
}
</style>
