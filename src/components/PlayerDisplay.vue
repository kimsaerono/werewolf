<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import type { PublicView } from "@/game/publicView"
import { roleAvatar } from "@/assets/roles"

/**
 * 玩家公屏（投屏到电视用，只读）。
 *
 * 只消费 PublicView 白名单数据。展示优先级：
 * 1) 一键遮挡（covered）整屏遮罩；
 * 2) 结算 / 等待下一局回顾（reveal）；
 * 3) 对局中：夜间显示「当前步骤」信息，白天显示步骤/计时/死讯/座位墙。
 */
const props = defineProps<{ view: PublicView }>()

const phaseLabel = computed(() => {
  switch (props.view.phase) {
    case "idle":
      return "准备中"
    case "night":
      return "🌙 夜晚"
    case "day":
      return "☀️ 白天"
    default:
      return "🏁 结束"
  }
})
const winModeLabel = computed(() => (props.view.winMode === "city" ? "屠城" : "屠边"))

type ThemePack = {
  logo: string
  title: string
  badge: string
  badgeClass: string
  decor: string[]
  snow: string[]
  garland: string[]
}
const THEME_PACKS: Record<string, ThemePack> = {
  classic: {
    logo: "🐺",
    title: "狼人杀 · 玩家公屏",
    badge: "",
    badgeClass: "",
    decor: ["✨", "🌙", "⭐", "🐾", "✨", "🌙", "⭐", "🐾", "✨", "⭐", "🌙", "✨"],
    snow: ["·", "✦", "·", "✧", "·", "✦", "·", "✧", "·", "✦", "·", "✧"],
    garland: ["◆", "◇", "◆", "◇", "◆", "◇", "◆", "◇", "◆", "◇", "◆", "◇"],
  },
  halloween: {
    logo: "🎃",
    title: "万圣夜 · 玩家公屏",
    badge: "🎃 万圣节专场",
    badgeClass: "pd-theme-badge-halloween",
    decor: ["🎃", "🦇", "💀", "🕸️", "🕯️", "🕷️", "🌙", "🦇", "🍬", "⚰️", "🦇", "🎃", "🕸️", "💀", "🕯️", "🕷️"],
    snow: ["🦇", "·", "✦", "·", "🦇", "·", "✧", "·", "🦇", "·", "✦", "·"],
    garland: ["🎃", "🦇", "🎃", "🕸️", "🎃", "🦇", "🎃", "🕸️", "🎃", "🦇", "🎃", "🕸️"],
  },
  christmas: {
    logo: "🎄",
    title: "平安夜 · 玩家公屏",
    badge: "🎄 平安夜专场 · 守卫守中+1",
    badgeClass: "pd-theme-badge-xmas",
    decor: ["🎄", "❄️", "🎁", "🔔", "✨", "⭐", "🦌", "🍬", "🧦", "🌟", "🎄", "🎁", "❄️", "🔔", "🫎", "🍪", "🎀", "🕯️", "❄️", "🎄"],
    snow: ["❄", "✦", "❅", "✧", "❄", "✦", "❅", "✧", "❄", "✦", "❅", "✧", "❄", "✦", "❅", "✧", "❄", "✦"],
    garland: ["🔴", "🟡", "🟢", "🔴", "🟡", "🟢", "🔴", "🟡", "🟢", "🔴", "🟡", "🟢", "🔴", "🟡", "🟢"],
  },
}
const themePack = computed(() => THEME_PACKS[props.view.themeId] || THEME_PACKS.classic)
const themeClass = computed(() => `pd-theme-${props.view.themeId || "classic"}`)
const isHalloween = computed(() => props.view.themeId === "halloween")
const isChristmas = computed(() => props.view.themeId === "christmas")
const night = computed(() => props.view.night)
const d = computed(() => (night.value ? night.value.detail : null))

// 夜间当前睁眼角色对应座位号 → 角色 id（仅这些座位叠加角色背景，避免泄露其它角色）
const actorMap = computed(() => {
  const m = new Map<number, string>()
  for (const a of night.value?.actors ?? []) m.set(a.no, a.role)
  return m
})
const actorRole = (no: number) => actorMap.value.get(no)
const seatAlive = (no: number) => props.view.seats.find((s) => s.no === no)?.alive ?? true

// 切步自动遮挡：夜间进入/换角色时瞬间满屏盖住，保持到第 2 秒，2→2.5s 渐隐揭开，
// 给上一名睁眼角色留出闭眼时间，杜绝切步过快泄露下一角色的面板。
// 若本轮对应角色已出局（如女巫已死），该步骤不再遮挡。
const autoCover = ref(false)
const coverNonce = ref(0)
let coverTimer: ReturnType<typeof setTimeout> | null = null

function triggerAutoCover(): void {
  coverNonce.value += 1
  autoCover.value = true
  if (coverTimer) clearTimeout(coverTimer)
  coverTimer = setTimeout(endAutoCover, 2620)
}
function endAutoCover(): void {
  autoCover.value = false
  if (coverTimer) {
    clearTimeout(coverTimer)
    coverTimer = null
  }
}

const stepSig = computed(() => `${props.view.phase}|${props.view.night?.activeKey ?? ""}`)
watch(stepSig, (val, old) => {
  const [p, k] = val.split("|")
  if (p !== "night" || !k) return
  const [op, ok] = (old ?? "").split("|")
  const enterNight = op !== "night"
  const stepSwitch = op === "night" && !!ok && ok !== k
  if (!enterNight && !stepSwitch) return
  const actors = props.view.night?.actors ?? []
  if (actors.length && !actors.some((a) => seatAlive(a.no))) return
  triggerAutoCover()
})

// ===== 屏幕尺寸自适应：内容超出视口时整体等比缩放，保证一屏可见、永不滚动 =====
const rootRef = ref<HTMLElement | null>(null)
const fitRef = ref<HTMLElement | null>(null)
const fitStyle = ref<Record<string, string>>({})
let fitObserver: ResizeObserver | null = null
let fitRaf = 0

function applyFit(): void {
  const root = rootRef.value
  const fit = fitRef.value
  if (!root || !fit) return
  const pad = 30
  const availW = root.clientWidth - pad * 2
  const availH = root.clientHeight - pad
  // scrollWidth/Height 反映的是缩放前的真实布局尺寸，transform 不影响它们，可安全测量。
  const contentW = fit.scrollWidth
  const contentH = fit.scrollHeight
  if (!availW || !availH || !contentW || !contentH) return
  const scale = Math.min(1, availW / contentW, availH / contentH)
  const offsetY = Math.max(0, (availH - contentH * scale) / 2)
  fitStyle.value = {
    transform: `translateY(${offsetY}px) scale(${scale})`,
    transformOrigin: "top center",
  }
}
function scheduleFit(): void {
  cancelAnimationFrame(fitRaf)
  fitRaf = requestAnimationFrame(applyFit)
}

const campClass = (camp: string) => `pd-camp-${camp}`

const CAMP_ICON: Record<string, string> = { wolf: "🐺", god: "✨", villager: "👥", third: "🎭" }
const campIcon = (camp: string) => CAMP_ICON[camp] ?? "👥"

const CAMP_TEXT: Record<string, string> = { wolf: "狼", god: "神", villager: "民", third: "三方" }

// 尽量阻止投屏时息屏（Safari 16.4+ / Chrome 支持；不支持时静默忽略）
let wakeLock: { release: () => Promise<void> } | null = null
async function acquireWakeLock(): Promise<void> {
  try {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> }
    }
    if (document.visibilityState === "visible" && nav.wakeLock) {
      wakeLock = await nav.wakeLock.request("screen")
    }
  } catch {
    /* 忽略：不支持或被拒 */
  }
}
function onVisibilityChange(): void {
  if (document.visibilityState === "visible") acquireWakeLock()
}
onMounted(() => {
  acquireWakeLock()
  document.addEventListener("visibilitychange", onVisibilityChange)
  fitObserver = new ResizeObserver(() => scheduleFit())
  if (rootRef.value) fitObserver.observe(rootRef.value)
  if (fitRef.value) fitObserver.observe(fitRef.value)
  nextTick(scheduleFit)
})
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibilityChange)
  fitObserver?.disconnect()
  fitObserver = null
  cancelAnimationFrame(fitRaf)
  if (coverTimer) {
    clearTimeout(coverTimer)
    coverTimer = null
  }
  wakeLock?.release().catch(() => {})
  wakeLock = null
})
// 公屏数据变化（换步骤/结算/座位增减等）后重新测量一次，ResizeObserver 兜底。
watch(() => props.view, () => nextTick(scheduleFit))
</script>

<template>
  <div
    ref="rootRef"
    class="pd-root"
    :class="[`pd-${view.phase}`, themeClass, { 'pd-night-mask': view.covered }]"
  >
    <div class="pd-theme-stage" aria-hidden="true">
      <div class="pd-garland">
        <span v-for="(g, i) in themePack.garland" :key="'g'+i" class="pd-garland-item" :style="{ animationDelay: (i * 0.12) + 's' }">{{ g }}</span>
      </div>
      <div class="pd-snow">
        <span v-for="(s, i) in themePack.snow" :key="'s'+i" class="pd-snowflake" :style="{ left: ((i * 100) / themePack.snow.length) + '%', animationDelay: (i * 0.7) + 's', animationDuration: (8 + (i % 5) * 1.5) + 's', fontSize: (14 + (i % 4) * 6) + 'px' }">{{ s }}</span>
      </div>
      <div class="pd-theme-decor">
        <span v-for="(e, i) in themePack.decor" :key="'d'+i" :class="'d' + (i + 1)">{{ e }}</span>
      </div>
      <div class="pd-ground-glow"></div>
    </div>
    <div ref="fitRef" class="pd-fit" :style="fitStyle">
    <header class="pd-header">
      <div class="pd-brand">
        <span class="pd-brand-logo">{{ themePack.logo }}</span>
        <span class="pd-brand-text">{{ themePack.title }}</span>
        <span v-if="themePack.badge" class="pd-theme-badge" :class="themePack.badgeClass">{{ themePack.badge }}</span>
        
        <span
          v-if="view.phase !== 'idle'"
          class="pd-winmode"
          :class="`pd-winmode-${view.winMode}`"
          >⚔️ {{ winModeLabel }}</span
        >
      </div>
      <div class="pd-header-right">
        <div class="pd-corner">
          <span v-if="view.dateLabel" class="pd-corner-item">🗓 {{ view.dateLabel }}</span>
          <span v-if="view.season?.label" class="pd-corner-item">🏅 {{ view.season.label }}</span>
        </div>
        <div class="pd-meta">
          <span v-if="view.round > 0" class="pd-meta-item">第 {{ view.round }} 轮</span>
          <span class="pd-meta-item pd-phase">{{ phaseLabel }}</span>
        </div>
      </div>
    </header>

   

    <main class="pd-main">
      <!-- 板子：按阵营分行展示角色与数量，绝对定位在左上角 -->
      <div v-if="!view.reveal && view.boardGroups?.length" class="pd-board">
        <div
          v-for="g in view.boardGroups"
          :key="g.camp"
          class="pd-board-row"
          :class="campClass(g.camp)"
        >
          <span class="pd-board-camp">
            <span class="pd-board-icon">{{ campIcon(g.camp) }}</span>{{ g.label }}
          </span>
          <span class="pd-board-roles">
            <span v-for="r in g.roles" :key="r.role" class="pd-board-role">
              <span v-if="r.emoji" class="pd-board-role-emoji">{{ r.emoji }}</span>
              <span class="pd-board-role-name">{{ r.short }}</span>
              <span v-if="r.count > 1" class="pd-board-role-count">×{{ r.count }}</span>
            </span>
          </span>
        </div>
      </div>

      <!-- 夜间步骤大标题：步骤信息在最上 -->
      <div v-if="!view.covered && !view.reveal && view.night && d" class="pd-night-step">
        <span class="pd-night-emoji">{{ view.night.emoji }}</span>
        <span class="pd-night-label">{{ view.night.label }}</span>
      </div>

      <!-- 1) 一键遮挡 -->
      <section v-if="view.covered" class="pd-center pd-night">
        <div class="pd-big-emoji">🙈</div>
        <div class="pd-big-text">屏幕已遮挡</div>
        <div class="pd-sub-text">请勿观看，静候法官提示</div>
      </section>

      <!-- 2) 结算 / 等待下一局：精简回顾 -->
      <section v-else-if="view.reveal" class="pd-reveal">
        <div class="pd-reveal-head">
          <div class="pd-reveal-emoji">🏁</div>
          <div class="pd-reveal-win">{{ view.reveal.winner }}</div>
          <div class="pd-reveal-tags">
            <span v-if="view.reveal.reason" class="pd-reveal-tag">{{ view.reveal.reason }}</span>
            <span v-if="view.reveal.board" class="pd-reveal-tag pd-reveal-tag-muted">{{ view.reveal.board }}</span>
          </div>
        </div>

        <div class="pd-reveal-body">
          <div class="pd-reveal-groups">
            <div
              v-for="g in view.reveal.groups"
              :key="g.camp"
              class="pd-rg"
              :class="campClass(g.camp)"
            >
              <div class="pd-rg-label">
                <span class="pd-rg-icon">{{ campIcon(g.camp) }}</span>
                <span class="pd-rg-name">{{ g.label }}</span>
                <span class="pd-rg-count">{{ g.seats.length }}人</span>
              </div>
              <div class="pd-rg-seats">
                <div
                  v-for="s in g.seats"
                  :key="s.no"
                  class="pd-rs"
                  :class="[campClass(s.camp), { 'pd-rs-dead': !s.alive }]"
                >
                  <div class="pd-rs-no">{{ s.no }}</div>
                  <div class="pd-rs-main">
                    <div class="pd-rs-name">{{ s.name }}</div>
                    <div class="pd-rs-role">
                      <span v-if="s.emoji" class="pd-rs-emoji">{{ s.emoji }}</span>
                      <span>{{ s.role }}</span>
                    </div>
                  </div>
                  <div class="pd-rs-badges">
                    <span v-if="s.lovers" title="情侣">💞</span>
                    <span v-if="!s.alive" title="出局">☠️</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-if="view.reveal.skills.length" class="pd-reveal-skills">
            <div class="pd-skills-title">🎯 技能回顾</div>
            <div class="pd-skills-grid">
              <div
                v-for="sk in view.reveal.skills"
                :key="sk.role"
                class="pd-skill"
                :class="campClass(sk.camp)"
              >
                <div class="pd-skill-head">
                  <span class="pd-skill-icon">{{ sk.icon }}</span>
                  <span class="pd-skill-role">{{ sk.role }}</span>
                </div>
                <div class="pd-skill-lines">
                  <div v-for="(ln, i) in sk.lines" :key="i" class="pd-skill-line">{{ ln }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div v-if="view.reveal.highlights.length" class="pd-reveal-events">
          <span class="pd-foot-label">⭐ 关键</span>
          <span
            v-for="(h, i) in view.reveal.highlights"
            :key="i"
            class="pd-event"
            :class="`pd-hl-${h.tone}`"
            >{{ h.text }}</span
          >
        </div>
      </section>

      <!-- 3a) 夜间：当前步骤大标题 + 该步骤信息 -->
      <template v-else-if="view.night && d">
        <div class="pd-night-popup">
        <div class="pd-night-detail">
          <template v-if="d.kind === 'target'">
            <div v-if="d.targetNo" class="pd-night-big">→ {{ d.targetNo }} 号</div>
            <div v-else class="pd-night-muted">请选择目标…</div>
            <div v-if="d.note" class="pd-night-note">{{ d.note }}</div>
          </template>

          <template v-else-if="d.kind === 'witch'">
            <div class="pd-witch-row">
              <span class="pd-pill" :class="d.saveAvailable ? 'pd-pill-on' : 'pd-pill-off'">解药 {{ d.saveAvailable ? "可用" : "已用" }}</span>
              <span class="pd-pill" :class="d.poisonAvailable ? 'pd-pill-on' : 'pd-pill-off'">毒药 {{ d.poisonAvailable ? "可用" : "已用" }}</span>
            </div>
            <div v-if="d.killNo && d.saveAvailable" class="pd-night-line">今晚被刀：<b>{{ d.killNo }} 号</b></div>
            <div v-if="d.action" class="pd-night-line">
              {{ d.action === "save" ? "💚 使用解药救" : "☠️ 使用毒药毒" }}
              <b v-if="d.actionNo">{{ d.actionNo }} 号</b>
            </div>
          </template>

          <template v-else-if="d.kind === 'check'">
            <div v-if="d.targetNo" class="pd-night-line">查验 <b>{{ d.targetNo }} 号</b></div>
            <div v-else class="pd-night-muted">请选择查验对象…</div>
            <div v-if="d.verdict" class="pd-night-big" :class="d.verdict === 'wolf' ? 'pd-wolf' : 'pd-good'">
              {{ d.verdict === "wolf" ? "🐺 狼人" : "✅ 好人" }}
            </div>
          </template>

          <template v-else-if="d.kind === 'gargoyle'">
            <div v-if="d.targetNo" class="pd-night-line">查验 <b>{{ d.targetNo }} 号</b></div>
            <div v-else class="pd-night-muted">请选择查验对象…</div>
            <div v-if="d.role" class="pd-night-big">身份：{{ d.role }}</div>
            <div v-if="d.killedNo" class="pd-night-line">🗿 今晚刀：<b>{{ d.killedNo }} 号</b></div>
          </template>

          <template v-else-if="d.kind === 'grave'">
            <div v-if="d.targetNo" class="pd-night-line">昨日放逐 <b>{{ d.targetNo }} 号</b></div>
            <div v-else class="pd-night-muted">昨日无人被放逐</div>
            <div v-if="d.verdict" class="pd-night-big" :class="d.verdict === 'wolf' ? 'pd-wolf' : 'pd-good'">
              {{ d.verdict === "wolf" ? "🐺 狼人" : "✅ 好人" }}
            </div>
          </template>

          <template v-else-if="d.kind === 'lovers'">
            <div v-if="d.numbers.length" class="pd-night-big">💞 {{ d.numbers.join(" 号 ❤ ") }} 号</div>
            <div v-else class="pd-night-muted">请选择情侣…</div>
          </template>

          <template v-else-if="d.kind === 'wolves'">
            <div class="pd-night-muted">本局狼人阵营</div>
            <div class="pd-night-big">{{ d.numbers.map((n) => n + "号").join("、") }}</div>
          </template>

          <template v-else-if="d.kind === 'identity'">
            <div class="pd-night-big">{{ d.role }}：{{ d.no ? d.no + " 号" : "（未分配）" }}</div>
          </template>

          <template v-else>
            <div class="pd-night-muted">…</div>
          </template>
        </div>
        </div>
      </template>

      <!-- 3b) 等待开局（无回顾） -->
      <section v-else-if="view.mode === 'idle'" class="pd-center pd-idle">
        <div class="pd-big-emoji">🐺</div>
        <div class="pd-big-text">等待法官开局</div>
        <div v-if="view.seatCount" class="pd-sub-text">已入座 {{ view.seatCount }} 位玩家</div>
      </section>

      <!-- 3c) 白天：步骤 + 计时 + 死讯 + 座位墙 -->
      <template v-else>
        <div v-if="view.step" class="pd-step">
          <span class="pd-step-emoji">{{ view.step.emoji }}</span>
          <span class="pd-step-label">{{ view.step.label }}</span>
        </div>

        <div class="pd-timers">
          <div v-if="view.speech.running" class="pd-timer">
            <div class="pd-timer-label">🗣️ 发言倒计时</div>
            <div class="pd-timer-num" :class="{ 'pd-warn': view.speech.left <= 7 }">{{ view.speech.left }}</div>
          </div>
          <div v-if="view.lastWords.show" class="pd-timer pd-timer-lastwords">
            <div class="pd-timer-label">💬 {{ view.lastWords.name }} 遗言</div>
            <div
              class="pd-timer-num"
              :class="{ 'pd-warn': view.lastWords.running && view.lastWords.left <= 7 }"
            >
              {{ view.lastWords.running ? view.lastWords.left : "待开始" }}
            </div>
          </div>
          <div v-if="view.randNo != null" class="pd-rand">
            <div class="pd-rand-label">🎲 发言从</div>
            <div class="pd-rand-num">{{ view.randNo }} 号</div>
            <div class="pd-rand-label">开始</div>
          </div>
        </div>

        <div v-if="view.dawnDeaths.length" class="pd-deaths">
          ☠️ 昨夜出局：
          <span v-for="(dd, i) in view.dawnDeaths" :key="dd.name" class="pd-death-item">
            {{ dd.no || "?" }} 号 {{ dd.name }}<span v-if="i < view.dawnDeaths.length - 1">、</span>
          </span>
        </div>
      </template>

      <!-- 玩家座位墙：步骤信息之下 -->
      <div
        v-if="!view.covered && !view.reveal && view.mode === 'playing' && view.seats.length"
        class="pd-seats"
      >
        <div
          v-for="s in view.seats"
          :key="s.no"
          class="pd-seat"
          :class="{ 'pd-dead': !s.alive, 'pd-sheriff': s.sheriff, 'pd-seat-actor': !!actorRole(s.no) }"
        >
          <img
            v-if="actorRole(s.no)"
            class="pd-seat-bg"
            :src="roleAvatar(actorRole(s.no)!)"
            :alt="actorRole(s.no)!"
            aria-hidden="true"
          />
          <div class="pd-seat-no">{{ s.no }}</div>
          <div class="pd-seat-name">{{ s.name }}</div>
          <div v-if="actorRole(s.no)" class="pd-seat-role">{{ actorRole(s.no) }}</div>
          <div class="pd-seat-badges">
            <span v-if="s.sheriff" class="pd-sheriff-badge">👑</span>
            <span v-if="!s.alive" class="pd-dead-badge">☠️</span>
          </div>
        </div>
      </div>
    </main>
    </div>

    <div v-if="autoCover" :key="coverNonce" class="pd-autocover" @animationend="endAutoCover">
      <div class="pd-big-emoji">🙈</div>
      <div class="pd-big-text">请闭眼</div>
      <div class="pd-sub-text">即将切换 · 请勿观看</div>
    </div>
  </div>
</template>

<style scoped>
.pd-root {
  position: fixed;
  inset: 0;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: linear-gradient(160deg, #0b1020 0%, #131a2c 55%, #0a0d16 100%);
  color: #f3efe2;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  transition: background 0.5s ease;
}
/* 一屏铺满的内容层：左右与底部留 30px 边距、顶部贴边；内容过高时由脚本整体等比缩小（见 applyFit） */
.pd-fit {
  position: absolute;
  top: 0;
  left: 30px;
  width: calc(100% - 60px);
  min-height: calc(100% - 30px);
  display: flex;
  flex-direction: column;
  will-change: transform;
}
.pd-root.pd-night-mask {
  background: radial-gradient(70% 60% at 50% 30%, #16233f 0%, #0a0f1c 70%, #05070d 100%);
}
.pd-root.pd-win {
  background: radial-gradient(75% 60% at 50% 20%, #1f2a12 0%, #101a0e 60%, #070a06 100%);
}
/* ===== 主题舞台基线（所有主题共用结构，换皮肤变量/装饰） ===== */
.pd-root.pd-theme-classic {
  --pd-glow1: rgba(120, 160, 255, 0.18);
  --pd-glow2: rgba(255, 210, 120, 0.1);
  --pd-accent: #ffd666;
  --pd-accent2: #8fb3ff;
  --pd-border: rgba(160, 190, 255, 0.22);
  --pd-card: rgba(18, 26, 44, 0.72);
}
.pd-root.pd-theme-halloween {
  --pd-glow1: rgba(255, 122, 24, 0.24);
  --pd-glow2: rgba(160, 90, 255, 0.18);
  --pd-accent: #ff9a3c;
  --pd-accent2: #d59cff;
  --pd-border: rgba(255, 150, 80, 0.28);
  --pd-card: rgba(40, 20, 34, 0.72);
  background:
    radial-gradient(80% 55% at 15% 0%, rgba(255, 122, 24, 0.24), transparent 70%),
    radial-gradient(70% 45% at 85% 0%, rgba(140, 70, 200, 0.2), transparent 70%),
    linear-gradient(160deg, #170a1e 0%, #2a1020 60%, #0d0812 100%);
}
.pd-root.pd-theme-christmas {
  --pd-glow1: rgba(90, 220, 140, 0.26);
  --pd-glow2: rgba(224, 90, 90, 0.2);
  --pd-accent: #7fe0a8;
  --pd-accent2: #ffcc66;
  --pd-border: rgba(120, 220, 160, 0.3);
  --pd-card: rgba(16, 45, 30, 0.74);
  background:
    radial-gradient(900px 420px at 15% 0%, rgba(224, 90, 90, 0.22), transparent 70%),
    radial-gradient(900px 420px at 85% 0%, rgba(90, 220, 140, 0.26), transparent 70%),
    radial-gradient(70% 45% at 50% 100%, rgba(255, 215, 120, 0.12), transparent 70%),
    radial-gradient(circle at 20% 20%, rgba(255, 255, 255, 0.14) 0 1px, transparent 1.5px),
    radial-gradient(circle at 70% 35%, rgba(255, 255, 255, 0.1) 0 1px, transparent 1.5px),
    linear-gradient(160deg, #0a2418 0%, #12422c 48%, #1a2a16 100%);
  background-size: auto, auto, auto, 120px 120px, 160px 160px, auto;
  box-shadow: inset 0 0 0 2px rgba(120, 220, 160, 0.18), inset 0 0 120px rgba(255, 215, 120, 0.06);
}
.pd-theme-stage { position:absolute; inset:0; pointer-events:none; z-index:0; overflow:hidden; }
.pd-garland {
  position: absolute; top: 0; left: 0; right: 0; height: 34px;
  display: flex; justify-content: space-around; align-items: flex-start;
  padding: 2px 24px; font-size: 16px; opacity: 0.85;
  filter: drop-shadow(0 0 6px rgba(255,255,255,0.25));
}
.pd-root.pd-theme-christmas .pd-garland { background: linear-gradient(180deg, rgba(20,60,35,0.55), transparent); }
.pd-root.pd-theme-halloween .pd-garland { background: linear-gradient(180deg, rgba(50,20,10,0.45), transparent); }
.pd-garland-item { animation: pd-twinkle 2.4s ease-in-out infinite; display:inline-block; }
@keyframes pd-twinkle { 0%,100%{ transform: translateY(0) scale(1); opacity:.75;} 50%{ transform: translateY(2px) scale(1.15); opacity:1;} }
.pd-snow { position:absolute; inset:0; }
.pd-snowflake {
  position: absolute; top: -30px; color: rgba(255,255,255,0.75);
  animation: pd-snowfall linear infinite; text-shadow: 0 0 6px rgba(255,255,255,0.4);
}
@keyframes pd-snowfall {
  0% { transform: translateY(-20px) translateX(0) rotate(0deg); opacity: 0; }
  10% { opacity: 0.85; }
  100% { transform: translateY(105vh) translateX(30px) rotate(180deg); opacity: 0.15; }
}
.pd-ground-glow {
  position:absolute; left:5%; right:5%; bottom:-40px; height:140px; border-radius: 50%;
  background: radial-gradient(50% 60% at 50% 50%, var(--pd-glow1), transparent 70%);
  filter: blur(10px);
}
.pd-theme-decor span {
  position: absolute;
  font-size: clamp(26px, 3.6vw, 64px);
  opacity: 0.16;
  filter: drop-shadow(0 0 14px rgba(255, 255, 255, 0.15));
}
.pd-root.pd-theme-christmas .pd-theme-decor span { opacity: 0.22; }
.pd-root.pd-theme-halloween .pd-theme-decor span { opacity: 0.18; }
.pd-theme-decor .d1 { top: 44px; left: 16px; font-size: clamp(40px, 5vw, 90px); }
.pd-theme-decor .d2 { top: 44px; right: 18px; font-size: clamp(34px, 4vw, 72px); }
.pd-theme-decor .d3 { bottom: 18px; left: 24px; font-size: clamp(34px, 4vw, 72px); }
.pd-theme-decor .d4 { bottom: 24px; right: 24px; font-size: clamp(34px, 4vw, 72px); }
.pd-theme-decor .d5 { top: 42%; right: 1.5%; font-size: clamp(22px, 2.8vw, 48px); }
.pd-theme-decor .d6 { top: 8%; left: 48%; font-size: clamp(20px, 2.4vw, 42px); }
.pd-theme-decor .d7 { top: 16%; left: 7%; font-size: clamp(22px, 2.8vw, 52px); }
.pd-theme-decor .d8 { top: 64%; left: 1.5%; font-size: clamp(20px, 2.6vw, 44px); }
.pd-theme-decor .d9 { top: 72%; right: 8%; font-size: clamp(20px, 2.6vw, 44px); }
.pd-theme-decor .d10 { bottom: 12%; left: 46%; font-size: clamp(20px, 2.4vw, 40px); }
.pd-theme-decor .d11 { top: 34%; left: 1.5%; font-size: clamp(18px, 2.2vw, 38px); }
.pd-theme-decor .d12 { top: 42px; left: 46%; font-size: clamp(26px, 3.2vw, 58px); opacity: 0.12; }
.pd-theme-decor .d13 { top: 22%; right: 6%; font-size: clamp(22px, 2.8vw, 48px); }
.pd-theme-decor .d14 { bottom: 34%; right: 2%; font-size: clamp(20px, 2.4vw, 42px); }
.pd-theme-decor .d15 { bottom: 30%; left: 6%; font-size: clamp(20px, 2.4vw, 42px); }
.pd-theme-decor .d16 { top: 54%; left: 48%; font-size: clamp(18px, 2vw, 36px); opacity: 0.1; }
.pd-theme-decor .d17 { top: 10%; right: 18%; font-size: clamp(18px, 2.2vw, 38px); }
.pd-theme-decor .d18 { bottom: 8%; right: 42%; font-size: clamp(20px, 2.4vw, 42px); }
.pd-theme-decor .d19 { top: 78%; left: 16%; font-size: clamp(18px, 2.2vw, 38px); }
.pd-theme-decor .d20 { top: 6%; left: 20%; font-size: clamp(18px, 2.2vw, 38px); }

/* 主题化组件皮肤 */
.pd-root.pd-theme-halloween .pd-header,
.pd-root.pd-theme-christmas .pd-header { border-bottom-color: var(--pd-border); }
.pd-root.pd-theme-halloween .pd-brand-text { color: #ffe8d2; text-shadow: 0 0 18px rgba(255, 150, 70, 0.25); }
.pd-root.pd-theme-christmas .pd-brand-text { color: #eafff2; text-shadow: 0 0 18px rgba(120, 220, 160, 0.25); }
.pd-root.pd-theme-halloween .pd-phase { color: #ffbf7a; }
.pd-root.pd-theme-christmas .pd-phase { color: #8fe6b3; }
.pd-root.pd-theme-christmas .pd-corner { color: #e6f7ec; }
.pd-root.pd-theme-halloween .pd-board-row,
.pd-root.pd-theme-christmas .pd-board-row {
  background: color-mix(in srgb, var(--pd-card) 70%, transparent);
  border-left-color: var(--pd-accent);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.05), 0 8px 24px rgba(0,0,0,0.2);
}
.pd-root.pd-theme-halloween .pd-night-step,
.pd-root.pd-theme-halloween .pd-step {
  background: linear-gradient(135deg, rgba(255, 140, 50, 0.2), rgba(140, 70, 200, 0.16));
  border-color: rgba(255, 160, 90, 0.42);
}
.pd-root.pd-theme-christmas .pd-night-step,
.pd-root.pd-theme-christmas .pd-step {
  background: linear-gradient(135deg, rgba(80, 200, 130, 0.2), rgba(224, 90, 90, 0.14));
  border-color: rgba(140, 230, 170, 0.42);
}
.pd-root.pd-theme-halloween .pd-night-popup,
.pd-root.pd-theme-halloween .pd-timer,
.pd-root.pd-theme-halloween .pd-reveal,
.pd-root.pd-theme-halloween .pd-rg {
  background: color-mix(in srgb, var(--pd-card) 88%, transparent);
  border-color: var(--pd-border);
}
.pd-root.pd-theme-christmas .pd-night-popup,
.pd-root.pd-theme-christmas .pd-timer,
.pd-root.pd-theme-christmas .pd-reveal,
.pd-root.pd-theme-christmas .pd-rg {
  background: color-mix(in srgb, var(--pd-card) 88%, transparent);
  border-color: var(--pd-border);
}
.pd-root.pd-theme-halloween .pd-win-text { color: #ffd08a; text-shadow: 0 0 34px rgba(255, 140, 50, 0.45), 0 6px 24px rgba(0,0,0,0.6); }
.pd-root.pd-theme-christmas .pd-win-text { color: #ffe7a3; text-shadow: 0 0 34px rgba(120, 220, 160, 0.35), 0 6px 24px rgba(0,0,0,0.6); }
.pd-root.pd-theme-halloween .pd-seat { background: rgba(40, 20, 34, 0.78); border-color: rgba(255, 150, 80, 0.2); }
.pd-root.pd-theme-christmas .pd-seat { background: rgba(16, 45, 30, 0.8); border-color: rgba(120, 220, 160, 0.22); box-shadow: 0 10px 28px rgba(0,0,0,0.25), inset 0 0 0 1px rgba(255, 215, 120, 0.06); }
.pd-root.pd-theme-halloween .pd-seat-no { background: linear-gradient(135deg, #ff9a3c, #ff5e1a); color: #1a0b12; }
.pd-root.pd-theme-christmas .pd-seat-no { background: linear-gradient(135deg, #4fd18a, #e05a5a); color: #0d1a12; }
.pd-root.pd-theme-christmas .pd-brand-logo { filter: drop-shadow(0 0 10px rgba(120, 220, 160, 0.35)); }
@media (prefers-reduced-motion: reduce) {
  .pd-snowflake, .pd-garland-item { animation: none !important; }
}

.pd-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: clamp(14px, 2vw, 26px) 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  flex-wrap: wrap;
}
.pd-brand {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  font-weight: 800;
  letter-spacing: 1px;
  font-size: clamp(20px, 2.4vw, 34px);
}
.pd-brand-logo {
  filter: drop-shadow(0 0 12px rgba(255, 170, 60, 0.5));
}
.pd-theme-badge {
  display: inline-flex;
  align-items: center;
  padding: 6px 14px;
  border-radius: 999px;
  font-size: clamp(13px, 1.1vw, 18px);
  font-weight: 800;
  letter-spacing: 0.5px;
  white-space: nowrap;
  border: 1px solid transparent;
}
.pd-theme-badge-xmas {
  color: #f3fff7;
  background: linear-gradient(135deg, rgba(60, 170, 110, 0.35), rgba(224, 90, 90, 0.28));
  border-color: rgba(140, 230, 170, 0.55);
  box-shadow: 0 0 18px rgba(120, 220, 160, 0.25);
}
.pd-theme-badge-halloween {
  color: #fff0dd;
  background: linear-gradient(135deg, rgba(255, 122, 24, 0.35), rgba(140, 60, 180, 0.28));
  border-color: rgba(255, 170, 90, 0.55);
}
.pd-meta {
  display: flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 22px);
  flex-wrap: wrap;
  color: #b9c2d6;
  font-size: clamp(14px, 1.3vw, 20px);
}
.pd-header-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: clamp(4px, 0.6vw, 10px);
}
/* 右上角：时间与赛季 */
.pd-corner {
  display: flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 22px);
  color: #dbe3f4;
  font-size: clamp(15px, 1.4vw, 22px);
  font-weight: 700;
}
.pd-corner-item {
  white-space: nowrap;
}
.pd-meta-item {
  white-space: nowrap;
}
.pd-phase {
  color: #ffd666;
  font-weight: 700;
}
.pd-winmode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: clamp(6px, 0.8vw, 11px) clamp(16px, 1.8vw, 28px);
  border-radius: 999px;
  font-weight: 900;
  font-size: clamp(20px, 1.9vw, 30px);
  letter-spacing: 2px;
  white-space: nowrap;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.5);
}
.pd-winmode-edge {
  color: #ffe2e2;
  background: linear-gradient(135deg, rgba(255, 90, 90, 0.42), rgba(200, 40, 60, 0.34));
  border: 2px solid rgba(255, 130, 130, 0.85);
  box-shadow: 0 0 28px rgba(255, 80, 80, 0.5);
}
.pd-winmode-city {
  color: #ffeacc;
  background: linear-gradient(135deg, rgba(255, 170, 60, 0.42), rgba(255, 120, 30, 0.34));
  border: 2px solid rgba(255, 195, 110, 0.85);
  box-shadow: 0 0 28px rgba(255, 170, 60, 0.5);
}

/* 板子：按阵营分行展示 */
.pd-board {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 6;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: clamp(4px, 0.6vw, 10px);
}
.pd-board-row {
  width: auto;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 20px);
  padding: clamp(4px, 0.6vw, 8px) clamp(10px, 1.2vw, 16px);
  border-radius: 12px;
  border-left: 4px solid transparent;
  background: rgba(255, 255, 255, 0.03);
}
.pd-board-camp {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: clamp(70px, 7vw, 110px);
  font-weight: 900;
  font-size: clamp(15px, 1.5vw, 22px);
  letter-spacing: 1px;
}
.pd-board-icon {
  font-size: 1.1em;
}
.pd-board-row.pd-camp-wolf .pd-board-camp { color: #ff9a9a; }
.pd-board-row.pd-camp-god .pd-board-camp { color: #c8b3ff; }
.pd-board-row.pd-camp-villager .pd-board-camp { color: #9cc4ff; }
.pd-board-row.pd-camp-third .pd-board-camp { color: #ffd666; }
.pd-board-roles {
  display: flex;
  flex-wrap: wrap;
  gap: clamp(6px, 1vw, 16px);
}
.pd-board-role {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-size: clamp(15px, 1.5vw, 22px);
  font-weight: 700;
  color: #eef2fb;
}
.pd-board-role-emoji {
  font-size: 1.05em;
}
.pd-board-role-count {
  font-size: 0.85em;
  font-weight: 700;
  color: #9aa6bf;
}

.pd-main {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: clamp(16px, 2vw, 30px);
  padding: clamp(18px, 2.6vw, 44px) 0 clamp(28px, 4vw, 60px);
}

/* 居中大屏（遮挡 / 结束 / 准备中） */
.pd-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(14px, 2vw, 28px);
  text-align: center;
}
.pd-big-emoji {
  font-size: clamp(78px, 12vw, 180px);
  line-height: 1;
  filter: drop-shadow(0 0 26px rgba(120, 160, 255, 0.4));
}
.pd-night .pd-big-emoji {
  animation: pd-float 4s ease-in-out infinite;
}
@keyframes pd-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-14px); }
}
.pd-big-text {
  font-size: clamp(40px, 6.4vw, 104px);
  font-weight: 900;
  letter-spacing: clamp(2px, 0.6vw, 10px);
  text-shadow: 0 6px 30px rgba(0, 0, 0, 0.6);
}
.pd-sub-text {
  font-size: clamp(18px, 2vw, 30px);
  color: #9aa6bf;
  letter-spacing: 2px;
}

/* 切步自动遮挡：瞬间满屏 → 保持到 2s → 2~2.5s 渐隐揭开下一角色面板 */
.pd-autocover {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(14px, 2vw, 28px);
  text-align: center;
  pointer-events: none;
  background: radial-gradient(70% 60% at 50% 30%, #16233f 0%, #0a0f1c 70%, #05070d 100%);
  animation: pd-autocover 2.5s ease-in-out both;
}
.pd-autocover .pd-big-emoji {
  animation: pd-float 4s ease-in-out infinite;
}
@keyframes pd-autocover {
  0% {
    opacity: 1;
  }
  80% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
.pd-win-text {
  font-size: clamp(46px, 7vw, 120px);
  font-weight: 900;
  color: #ffe08a;
  text-shadow: 0 0 34px rgba(255, 190, 60, 0.55), 0 6px 24px rgba(0, 0, 0, 0.6);
}
.pd-win-reason {
  font-size: clamp(18px, 2vw, 30px);
  color: #cfd6e6;
  max-width: 80vw;
}

/* 夜间步骤 */
.pd-night-step {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 20px);
  padding: clamp(10px, 1.4vw, 20px) clamp(24px, 3vw, 48px);
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(255, 170, 60, 0.16), rgba(120, 90, 255, 0.14));
  border: 1px solid rgba(255, 200, 120, 0.35);
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.4);
}
.pd-night-emoji {
  font-size: clamp(28px, 3.4vw, 52px);
}
.pd-night-label {
  font-size: clamp(24px, 2.8vw, 44px);
  font-weight: 800;
  letter-spacing: 2px;
}
.pd-night-popup {
  align-self: center;
  width: min(1100px, 92vw);
  padding: clamp(16px, 2vw, 30px) clamp(20px, 3vw, 44px);
  border-radius: 24px;
  background: rgba(12, 18, 34, 0.72);
  border: 1px solid rgba(140, 170, 255, 0.2);
  box-shadow: 0 16px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(6px);
}
.pd-night-detail {
  min-height: clamp(120px, 16vh, 220px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(10px, 1.6vw, 22px);
  text-align: center;
}
.pd-night-big {
  font-size: clamp(44px, 7vw, 112px);
  font-weight: 900;
  letter-spacing: clamp(1px, 0.4vw, 6px);
  text-shadow: 0 6px 26px rgba(0, 0, 0, 0.55);
}
.pd-night-line {
  font-size: clamp(22px, 2.8vw, 44px);
  color: #d7ddec;
}
.pd-night-line b {
  color: #ffd666;
}
.pd-night-muted {
  font-size: clamp(22px, 2.6vw, 40px);
  color: #93a0b8;
  letter-spacing: 2px;
}
.pd-night-note {
  font-size: clamp(18px, 2vw, 30px);
  color: #ff9a9a;
}
.pd-wolf { color: #ff6b6b; text-shadow: 0 0 30px rgba(255, 90, 90, 0.5); }
.pd-good { color: #7ee0a0; text-shadow: 0 0 30px rgba(110, 220, 150, 0.45); }

/* 夜间睁眼角色座位：仅在对应座位号叠加该角色背景 */
.pd-seat-actor {
  border-color: rgba(255, 200, 120, 0.55);
  box-shadow: 0 0 26px rgba(255, 180, 80, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.06);
}
.pd-seat-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  border-radius: inherit;
  filter: brightness(0.5) saturate(0.95);
  z-index: 0;
}
.pd-seat-actor .pd-seat-no,
.pd-seat-actor .pd-seat-name,
.pd-seat-actor .pd-seat-role {
  position: relative;
  z-index: 1;
}
.pd-seat-actor .pd-seat-badges {
  z-index: 1;
}
.pd-seat-role {
  font-size: clamp(14px, 1.4vw, 22px);
  font-weight: 800;
  color: #ffe0a8;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.9);
}

.pd-witch-row {
  display: flex;
  gap: clamp(12px, 2vw, 28px);
  flex-wrap: wrap;
  justify-content: center;
}
.pd-pill {
  font-size: clamp(20px, 2.4vw, 36px);
  font-weight: 800;
  padding: clamp(8px, 1.2vw, 16px) clamp(18px, 2.4vw, 36px);
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.pd-pill-on {
  background: linear-gradient(135deg, rgba(90, 220, 140, 0.22), rgba(40, 160, 90, 0.16));
  color: #8affb8;
  border-color: rgba(120, 240, 160, 0.4);
}
.pd-pill-off {
  background: rgba(60, 66, 84, 0.6);
  color: #8892a6;
}

/* 步骤徽标（白天） */
.pd-step {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 20px);
  padding: clamp(10px, 1.4vw, 20px) clamp(24px, 3vw, 48px);
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(255, 170, 60, 0.16), rgba(120, 90, 255, 0.14));
  border: 1px solid rgba(255, 200, 120, 0.35);
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.4);
}
.pd-step-emoji {
  font-size: clamp(28px, 3.4vw, 52px);
}
.pd-step-label {
  font-size: clamp(24px, 2.8vw, 44px);
  font-weight: 800;
  letter-spacing: 2px;
}

/* 计时区 */
.pd-timers {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: clamp(16px, 2.4vw, 40px);
  flex-wrap: wrap;
}
.pd-timer {
  min-width: clamp(200px, 22vw, 340px);
  padding: clamp(16px, 2vw, 30px) clamp(22px, 3vw, 44px);
  border-radius: 22px;
  background: rgba(20, 28, 46, 0.7);
  border: 1px solid rgba(255, 255, 255, 0.1);
  text-align: center;
}
.pd-timer-lastwords {
  border-color: rgba(255, 130, 130, 0.35);
  background: rgba(46, 20, 24, 0.6);
}
.pd-timer-label {
  font-size: clamp(16px, 1.6vw, 26px);
  color: #b9c2d6;
  margin-bottom: 8px;
}
.pd-timer-num {
  font-size: clamp(52px, 7vw, 120px);
  font-weight: 900;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: #eaf0ff;
}
.pd-timer-num.pd-warn {
  color: #ff6b6b;
  animation: pd-pulse 1s ease-in-out infinite;
}
@keyframes pd-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.08); opacity: 0.85; }
}
.pd-rand {
  min-width: clamp(180px, 18vw, 280px);
  padding: clamp(16px, 2vw, 30px) clamp(22px, 3vw, 40px);
  border-radius: 22px;
  background: linear-gradient(135deg, rgba(255, 190, 70, 0.18), rgba(255, 120, 40, 0.12));
  border: 1px solid rgba(255, 190, 90, 0.4);
  text-align: center;
}
.pd-rand-label {
  font-size: clamp(16px, 1.6vw, 26px);
  color: #d8c8a0;
}
.pd-rand-num {
  font-size: clamp(48px, 6vw, 96px);
  font-weight: 900;
  color: #ffd666;
  line-height: 1.1;
}

/* 死讯 */
.pd-deaths {
  align-self: center;
  padding: clamp(10px, 1.2vw, 16px) clamp(20px, 3vw, 40px);
  border-radius: 14px;
  background: rgba(80, 20, 26, 0.5);
  border: 1px solid rgba(255, 90, 90, 0.35);
  color: #ffb4b4;
  font-size: clamp(18px, 1.9vw, 30px);
  font-weight: 700;
  text-align: center;
}
.pd-death-item {
  white-space: nowrap;
}

/* 座位墙 */
.pd-seats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(clamp(120px, 12vw, 180px), 1fr));
  gap: clamp(12px, 1.6vw, 24px);
  margin-top: clamp(6px, 1vw, 16px);
}
.pd-seat {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: clamp(16px, 2vw, 28px) clamp(10px, 1.2vw, 18px);
  border-radius: 18px;
  background: rgba(26, 33, 52, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
}
.pd-seat.pd-sheriff {
  border-color: rgba(255, 200, 80, 0.75);
  background: linear-gradient(180deg, rgba(70, 55, 15, 0.55), rgba(26, 33, 52, 0.72));
  box-shadow: 0 0 22px rgba(255, 190, 60, 0.25);
}
.pd-seat.pd-dead {
  opacity: 0.42;
  filter: grayscale(0.7);
}
.pd-seat-no {
  width: clamp(46px, 4.4vw, 68px);
  height: clamp(46px, 4.4vw, 68px);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: clamp(24px, 2.6vw, 40px);
  font-weight: 900;
  color: #0b1020;
  background: linear-gradient(135deg, #ffd666, #ffa940);
}
.pd-seat-name {
  font-size: clamp(18px, 1.8vw, 28px);
  font-weight: 700;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pd-seat-badges {
  position: absolute;
  top: 8px;
  right: 10px;
  display: flex;
  gap: 4px;
  font-size: clamp(16px, 1.6vw, 24px);
}


/* 结算回顾 */
.pd-reveal {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: clamp(14px, 1.6vw, 26px);
  min-height: 0;
}
.pd-reveal-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: clamp(4px, 0.6vw, 10px);
  text-align: center;
}
.pd-reveal-emoji {
  font-size: clamp(34px, 4.2vw, 60px);
  filter: drop-shadow(0 6px 18px rgba(255, 190, 60, 0.35));
}
.pd-reveal-win {
  font-size: clamp(40px, 5.6vw, 84px);
  font-weight: 900;
  letter-spacing: 2px;
  background: linear-gradient(180deg, #fff2c4 0%, #ffd24d 55%, #f59e0b 100%);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  filter: drop-shadow(0 0 26px rgba(255, 186, 50, 0.45));
}
.pd-reveal-tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.pd-reveal-tag {
  font-size: clamp(14px, 1.5vw, 22px);
  font-weight: 700;
  padding: 3px 14px;
  border-radius: 999px;
  color: #ffe7a8;
  background: rgba(255, 190, 60, 0.14);
  border: 1px solid rgba(255, 190, 60, 0.32);
}
.pd-reveal-tag-muted {
  color: #aab6cc;
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.12);
  font-weight: 600;
}
.pd-reveal-body {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: clamp(14px, 1.6vw, 26px);
  align-items: start;
}
/* 结算：按阵营分行 */
.pd-reveal-groups {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 1vw, 14px);
  min-width: 0;
}
.pd-rg {
  display: flex;
  align-items: stretch;
  gap: clamp(10px, 1.2vw, 18px);
  padding: clamp(8px, 1vw, 14px) clamp(10px, 1.2vw, 18px);
  border-radius: 18px;
  background: rgba(18, 24, 40, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-left: 6px solid transparent;
}
.pd-rg.pd-camp-wolf { background: linear-gradient(90deg, rgba(255, 107, 107, 0.15), rgba(18, 24, 40, 0.5) 55%); }
.pd-rg.pd-camp-god { background: linear-gradient(90deg, rgba(180, 139, 255, 0.15), rgba(18, 24, 40, 0.5) 55%); }
.pd-rg.pd-camp-villager { background: linear-gradient(90deg, rgba(127, 176, 255, 0.15), rgba(18, 24, 40, 0.5) 55%); }
.pd-rg.pd-camp-third { background: linear-gradient(90deg, rgba(255, 214, 102, 0.15), rgba(18, 24, 40, 0.5) 55%); }
.pd-rg-label {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: clamp(56px, 6vw, 88px);
  padding-right: clamp(6px, 0.9vw, 12px);
}
.pd-rg-icon { font-size: clamp(20px, 2vw, 30px); }
.pd-rg-name {
  font-size: clamp(16px, 1.7vw, 26px);
  font-weight: 900;
  letter-spacing: 1px;
}
.pd-rg-count {
  font-size: clamp(11px, 1vw, 15px);
  color: #93a0b8;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
}
.pd-rg-seats {
  display: flex;
  flex-wrap: wrap;
  gap: clamp(8px, 1vw, 14px);
  flex: 1;
  align-content: center;
  min-width: 0;
}
.pd-rs {
  position: relative;
  display: flex;
  align-items: center;
  gap: clamp(8px, 1vw, 12px);
  min-width: clamp(120px, 13vw, 178px);
  padding: clamp(10px, 1.2vw, 16px) clamp(12px, 1.4vw, 18px);
  border-radius: 16px;
  background: rgba(26, 33, 52, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-left-width: 5px;
}
.pd-rs-no {
  flex: 0 0 auto;
  width: clamp(32px, 2.8vw, 44px);
  height: clamp(32px, 2.8vw, 44px);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 900;
  font-size: clamp(16px, 1.6vw, 24px);
  color: #0b1020;
  background: linear-gradient(135deg, #ffd666, #ffa940);
  box-shadow: 0 2px 10px rgba(255, 170, 40, 0.3);
}
.pd-rs-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pd-rs-name {
  font-weight: 700;
  font-size: clamp(15px, 1.4vw, 22px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pd-rs-role {
  font-size: clamp(13px, 1.2vw, 18px);
  color: #c7d0e2;
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.pd-rs-emoji { font-size: 1.05em; }
.pd-rs-badges {
  position: absolute;
  top: 5px;
  right: 8px;
  font-size: clamp(12px, 1.1vw, 16px);
  display: flex;
  gap: 4px;
}
.pd-rs-dead {
  opacity: 0.5;
  filter: grayscale(0.5);
}
.pd-camp-wolf { border-left-color: #ff6b6b; }
.pd-camp-god { border-left-color: #b48bff; }
.pd-camp-villager { border-left-color: #7fb0ff; }
.pd-camp-third { border-left-color: #ffd666; }

/* 技能回顾 */
.pd-reveal-skills {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 1vw, 14px);
  min-width: 0;
}
.pd-skills-title {
  font-size: clamp(14px, 1.4vw, 20px);
  font-weight: 800;
  color: #ffd666;
  letter-spacing: 1px;
}
.pd-skills-grid {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 0.9vw, 12px);
}
.pd-skill {
  padding: clamp(10px, 1.2vw, 16px) clamp(12px, 1.4vw, 18px);
  border-radius: 14px;
  background: rgba(20, 28, 46, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-left: 5px solid transparent;
}
.pd-skill-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.pd-skill-icon { font-size: clamp(18px, 1.8vw, 26px); }
.pd-skill-role {
  font-size: clamp(15px, 1.5vw, 22px);
  font-weight: 800;
}
.pd-skill-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pd-skill-line {
  font-size: clamp(13px, 1.25vw, 19px);
  color: #cfd6e6;
  line-height: 1.35;
}

/* 关键事件 */
.pd-reveal-events {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: clamp(8px, 1vw, 16px);
  padding: clamp(10px, 1.2vw, 16px) clamp(16px, 2vw, 28px);
  border-radius: 16px;
  background: rgba(20, 28, 46, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: clamp(14px, 1.4vw, 20px);
}
.pd-foot-label {
  color: #ffd666;
  font-weight: 800;
  white-space: nowrap;
}
.pd-event { white-space: nowrap; }
.pd-hl-wolf { color: #ff9a9a; }
.pd-hl-good { color: #8affb8; }
.pd-hl-neutral { color: #dfe5f2; }

@media (max-width: 1100px) {
  .pd-reveal-body { grid-template-columns: 1fr; }
}
</style>
