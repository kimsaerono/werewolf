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

const qrSrc = `${import.meta.env.BASE_URL}飞书20261225-152540.png`
const qrOpen = ref(false)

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

// 顶部居中的当前步骤徽标：白天取 view.step（如「报验人」），夜间取 view.night（如「预言家验人」）
const stepBanner = computed(() => {
  const v = props.view
  if (v.covered || v.reveal) return null
  if (v.night && d.value) return { emoji: v.night.emoji, label: v.night.label }
  if (v.mode !== "idle" && v.step) return { emoji: v.step.emoji, label: v.step.label }
  return null
})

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
  const padY = 16
  const availW = root.clientWidth
  const availH = root.clientHeight - padY
  if (!availW || !availH) return
  fit.style.width = ""
  fit.style.left = ""
  const baseH = fit.scrollHeight
  if (!baseH) return
  const scale = Math.min(1, availH / baseH)
  const logicalW = availW / scale
  const logicalLeft = (availW - logicalW) / 2
  fit.style.width = `${logicalW}px`
  fit.style.left = `${logicalLeft}px`
  const finalH = fit.scrollHeight
  const offsetY = Math.max(0, (availH - finalH * scale) / 2)
  fitStyle.value = {
    width: `${logicalW}px`,
    left: `${logicalLeft}px`,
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
      <div v-if="stepBanner" class="pd-step pd-step-top">
        <span class="pd-step-emoji">{{ stepBanner.emoji }}</span>
        <span class="pd-step-label">{{ stepBanner.label }}</span>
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
      <div class="pd-flow" :class="{ 'pd-flow-solo': view.covered || view.reveal || view.mode === 'idle' }">
      <div v-if="!view.reveal && !view.covered && view.mode !== 'idle' && view.boardGroups?.length" class="pd-board">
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
      <div class="pd-flow-main">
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
            <div class="pd-rand-label">🎲 开始发言</div>
            <div class="pd-rand-num">{{ view.randNo }} 号</div>
          </div>
          <div v-if="view.dawnDeaths.length" class="pd-rand pd-deaths">
            <div class="pd-deaths-label">☠️ 昨夜出局</div>
            <div class="pd-rand-num pd-deaths-num">
              <span v-for="(dd, i) in view.dawnDeaths" :key="dd.name" class="pd-death-item">
                {{ dd.no || "?" }} 号<span v-if="i < view.dawnDeaths.length - 1">、</span>
              </span>
            </div>
            <div class="pd-deaths-names">
              <span v-for="(dd, i) in view.dawnDeaths" :key="dd.name" class="pd-death-item">
                {{ dd.name }}<span v-if="i < view.dawnDeaths.length - 1">、</span>
              </span>
            </div>
          </div>
          <div v-else-if="view.dawnPeace" class="pd-rand pd-peace">
            <div class="pd-deaths-label pd-peace-label">🌅 昨夜</div>
            <div class="pd-rand-num pd-peace-num">平安夜</div>
          </div>
        </div>
      </template>
      </div>
      </div>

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
            <span v-if="s.sheriff && s.alive" class="pd-sheriff-badge">👑</span>
          </div>
          <div v-if="!s.alive" class="pd-seat-out">OUT</div>
        </div>
      </div>
    </main>
    </div>

    <div v-if="!view.covered" class="pd-join" @click="qrOpen = true">
      <img class="pd-join-qr" :src="qrSrc" alt="飞书群二维码" />
      <div class="pd-join-tip">📱 扫码加入飞书群</div>
    </div>

    <div v-if="qrOpen" class="pd-qr-modal" @click="qrOpen = false">
      <img class="pd-qr-modal-img" :src="qrSrc" alt="飞书群二维码大图" @click.stop />
      <div class="pd-qr-modal-tip">📱 扫码加入飞书群 · 点击任意处关闭</div>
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
/* 一屏铺满的内容层：左右贴边、底部留 16px；内容过高时由脚本整体等比缩小（见 applyFit） */
.pd-fit {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  min-height: calc(100% - 16px);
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
  font-size: clamp(28px, 3.92vw, 186px);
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
.pd-root.pd-theme-halloween .pd-seat { background: linear-gradient(180deg, #fff9f2, #ffe7d2); border-color: rgba(230, 130, 60, 0.45); }
.pd-root.pd-theme-christmas .pd-seat { background: linear-gradient(180deg, #fbfffc, #dff5e6); border-color: rgba(80, 190, 130, 0.45); }
.pd-root.pd-theme-halloween .pd-seat-no { background: linear-gradient(135deg, #ff9a3c, #ff5e1a); color: #1a0b12; }
.pd-root.pd-theme-christmas .pd-seat-no { background: linear-gradient(135deg, #4fd18a, #e05a5a); color: #0d1a12; }
.pd-root.pd-theme-christmas .pd-brand-logo { filter: drop-shadow(0 0 10px rgba(120, 220, 160, 0.35)); }
@media (prefers-reduced-motion: reduce) {
  .pd-snowflake, .pd-garland-item { animation: none !important; }
}

.pd-header {
  position: relative;
  flex-shrink: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: clamp(8px, 1vw, 40px);
  padding: clamp(8px, 1.1vw, 40px) clamp(8px, 1vw, 42px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 18px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.01));
  box-shadow: 0 10px 24px -18px rgba(0, 0, 0, 0.8);
  margin-bottom: clamp(6px, 0.9vw, 37px);
}
.pd-brand {
  grid-column: 1;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  white-space: nowrap;
  min-width: 0;
  gap: clamp(6px, 0.8vw, 32px);
  font-weight: 800;
  letter-spacing: 1px;
  font-size: clamp(28px, 3vw, 122px);
}
.pd-brand-logo {
  font-size: 1.25em;
  filter: drop-shadow(0 0 12px rgba(255, 170, 60, 0.5));
}
.pd-brand-text { white-space: nowrap; }
.pd-theme-badge {
  display: inline-flex;
  align-items: center;
  padding: 11px 24px;
  border-radius: 999px;
  font-size: clamp(24px, 2vw, 90px);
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
  gap: clamp(8px, 1vw, 40px);
  flex-wrap: nowrap;
  white-space: nowrap;
  color: #b9c2d6;
  font-size: clamp(24px, 2.2vw, 100px);
}
.pd-header-right {
  grid-column: 3;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-width: 0;
  gap: clamp(4px, 0.5vw, 20px);
}
/* 右上角：时间与赛季 */
.pd-corner {
  display: flex;
  align-items: center;
  gap: clamp(8px, 1vw, 40px);
  flex-wrap: nowrap;
  white-space: nowrap;
  color: #dbe3f4;
  font-size: clamp(24px, 2.2vw, 102px);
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
  padding: clamp(6px, 0.8vw, 29px) clamp(16px, 1.8vw, 74px);
  border-radius: 999px;
  font-weight: 900;
  font-size: clamp(18px, 1.5vw, 62px);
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

/* 流程区：板子（左） + 流程内容（右），统一面板与座位区分隔 */
.pd-flow {
  display: flex;
  align-items: stretch;
  gap: clamp(12px, 1.8vw, 74px);
  padding: clamp(10px, 1.4vw, 58px) clamp(12px, 1.6vw, 64px);
  border-radius: 22px;
  background: linear-gradient(135deg, rgba(34, 46, 74, 0.42), rgba(20, 28, 46, 0.32));
  border: 1px solid rgba(255, 255, 255, 0.07);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}
.pd-flow-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.pd-flow-solo {
  flex-direction: column;
}

/* 板子：按阵营分行展示 */
.pd-board {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: clamp(4px, 0.6vw, 26px);
}
.pd-board-row {
  width: auto;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 53px);
  padding: clamp(4px, 0.6vw, 21px) clamp(10px, 1.2vw, 42px);
  border-radius: 12px;
  border-left: 4px solid transparent;
  background: rgba(255, 255, 255, 0.03);
}
.pd-board-camp {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: clamp(96px, 9.5vw, 422px);
  font-weight: 900;
  font-size: clamp(33px, 3.27vw, 146px);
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
  gap: clamp(6px, 1vw, 42px);
}
.pd-board-role {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-size: clamp(33px, 3.27vw, 146px);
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
  gap: clamp(12px, 1.6vw, 64px);
  padding: clamp(6px, 1.1vw, 42px) 0 clamp(8px, 1.4vw, 58px);
}

/* 居中大屏（遮挡 / 结束 / 准备中） */
.pd-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(14px, 2vw, 74px);
  text-align: center;
}
.pd-big-emoji {
  font-size: clamp(85px, 13.08vw, 517px);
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
  font-size: clamp(44px, 6.98vw, 298px);
  font-weight: 900;
  letter-spacing: clamp(2px, 0.6vw, 26px);
  text-shadow: 0 6px 30px rgba(0, 0, 0, 0.6);
}
.pd-sub-text {
  font-size: clamp(20px, 2.18vw, 86px);
  color: #9aa6bf;
  letter-spacing: 2px;
}

/* 切步自动遮挡：瞬间满屏 → 保持到 2s → 2~2.5s 渐隐揭开下一角色面板 */
/* 飞书群二维码：固定右下角，不随主内容等比缩放 */
.pd-join {
  position: absolute;
  right: clamp(10px, 1.2vw, 58px);
  bottom: clamp(8px, 1vw, 48px);
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 6px;
  border-radius: 14px;
  background: rgba(10, 14, 26, 0.74);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(4px);
  cursor: pointer;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
}
.pd-join:hover {
  transform: scale(1.08);
  border-color: rgba(255, 210, 120, 0.55);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65), 0 0 22px rgba(255, 190, 80, 0.25);
}
.pd-join-qr {
  display: block;
  width: clamp(76px, 8vw, 338px);
  height: auto;
  border-radius: 8px;
  background: #fff;
}
.pd-join-tip {
  font-size: clamp(12px, 1.1vw, 42px);
  font-weight: 700;
  color: #ffe7b0;
  white-space: nowrap;
}
.pd-qr-modal {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 24px;
  background: rgba(4, 7, 14, 0.86);
  backdrop-filter: blur(8px);
  cursor: pointer;
}
.pd-qr-modal-img {
  display: block;
  width: min(70vh, 80vw);
  height: auto;
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.7);
  cursor: default;
}
.pd-qr-modal-tip {
  font-size: clamp(18px, 1.8vw, 74px);
  font-weight: 700;
  color: #ffe7b0;
}

.pd-autocover {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(14px, 2vw, 74px);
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
  font-size: clamp(50px, 7.63vw, 346px);
  font-weight: 900;
  color: #ffe08a;
  text-shadow: 0 0 34px rgba(255, 190, 60, 0.55), 0 6px 24px rgba(0, 0, 0, 0.6);
}
.pd-win-reason {
  font-size: clamp(20px, 2.18vw, 86px);
  color: #cfd6e6;
  max-width: 80vw;
}

/* 夜间步骤 */
.pd-night-step {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: clamp(10px, 1.4vw, 53px);
  padding: clamp(10px, 1.4vw, 53px) clamp(24px, 3vw, 126px);
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(255, 170, 60, 0.16), rgba(120, 90, 255, 0.14));
  border: 1px solid rgba(255, 200, 120, 0.35);
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.4);
}
.pd-night-emoji {
  font-size: clamp(31px, 3.71vw, 150px);
}
.pd-night-label {
  font-size: clamp(26px, 3.05vw, 126px);
  font-weight: 800;
  letter-spacing: 2px;
}
.pd-night-popup {
  align-self: center;
  width: min(1100px, 92vw);
  padding: clamp(10px, 1.4vw, 53px) clamp(14px, 2.2vw, 85px);
  border-radius: 24px;
  background: rgba(12, 18, 34, 0.72);
  border: 1px solid rgba(140, 170, 255, 0.2);
  box-shadow: 0 16px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(6px);
}
.pd-night-detail {
  min-height: clamp(80px, 11vh, 397px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(10px, 1.6vw, 58px);
  text-align: center;
}
.pd-night-big {
  font-size: clamp(48px, 7.63vw, 322px);
  font-weight: 900;
  white-space: nowrap;
  letter-spacing: clamp(1px, 0.4vw, 16px);
  text-shadow: 0 6px 26px rgba(0, 0, 0, 0.55);
}
.pd-night-line {
  font-size: clamp(24px, 3.05vw, 126px);
  color: #d7ddec;
  white-space: nowrap;
}
.pd-night-line b {
  color: #ffd666;
}
.pd-night-muted {
  font-size: clamp(24px, 2.83vw, 117px);
  color: #93a0b8;
  letter-spacing: 2px;
  white-space: nowrap;
}
.pd-night-note {
  font-size: clamp(20px, 2.18vw, 86px);
  color: #ff9a9a;
  white-space: nowrap;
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
  font-size: clamp(18px, 1.8vw, 74px);
  font-weight: 800;
  color: #7a4a10;
  text-shadow: 0 1px 0 rgba(255, 255, 255, 0.6);
}
.pd-seat-actor .pd-seat-name,
.pd-seat-actor .pd-seat-role {
  color: #fff;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.9);
}

.pd-witch-row {
  display: flex;
  gap: clamp(12px, 2vw, 74px);
  flex-wrap: wrap;
  justify-content: center;
}
.pd-pill {
  font-size: clamp(22px, 2.62vw, 102px);
  font-weight: 800;
  white-space: nowrap;
  padding: clamp(8px, 1.2vw, 42px) clamp(18px, 2.4vw, 94px);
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
  gap: clamp(10px, 1.4vw, 53px);
  padding: clamp(10px, 1.4vw, 53px) clamp(24px, 3vw, 126px);
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(255, 170, 60, 0.16), rgba(120, 90, 255, 0.14));
  border: 1px solid rgba(255, 200, 120, 0.35);
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.4);
}
.pd-step-emoji {
  font-size: clamp(31px, 3.71vw, 150px);
}
.pd-step-label {
  font-size: clamp(26px, 3.05vw, 126px);
  font-weight: 800;
  letter-spacing: 2px;
}
/* 顶部居中：当前步骤（白天「报验人」/ 夜间角色步骤）占网格中列，永不换行或遮挡两侧 */
.pd-step-top {
  grid-column: 2;
  justify-self: center;
  pointer-events: none;
  gap: clamp(6px, 0.8vw, 32px);
  padding: clamp(6px, 0.8vw, 30px) clamp(16px, 1.8vw, 74px);
  white-space: nowrap;
  backdrop-filter: blur(6px);
}
.pd-step-top .pd-step-emoji { font-size: clamp(22px, 2.4vw, 98px); }
.pd-step-top .pd-step-label { font-size: clamp(20px, 2vw, 82px); }

/* 计时区 */
.pd-timers {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: clamp(10px, 1.8vw, 74px);
  flex-wrap: wrap;
}
.pd-timer {
  min-width: clamp(200px, 22vw, 898px);
  padding: clamp(10px, 1.4vw, 58px) clamp(16px, 2.2vw, 90px);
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
  font-size: clamp(17px, 1.74vw, 74px);
  color: #b9c2d6;
  margin-bottom: 8px;
  white-space: nowrap;
}
.pd-timer-num {
  font-size: clamp(57px, 7.63vw, 346px);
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
  min-width: clamp(200px, 20vw, 845px);
  padding: clamp(10px, 1.4vw, 58px) clamp(16px, 2.2vw, 85px);
  border-radius: 22px;
  background: linear-gradient(135deg, rgba(255, 190, 70, 0.18), rgba(255, 120, 40, 0.12));
  border: 1px solid rgba(255, 190, 90, 0.4);
  text-align: center;
}
.pd-rand-label {
  font-size: clamp(28px, 2.9vw, 131px);
  color: #e6d3a4;
  white-space: nowrap;
}
.pd-rand-num {
  font-size: clamp(64px, 8vw, 338px);
  font-weight: 900;
  color: #ffd666;
  line-height: 1.1;
}

/* 死讯：并排在发言号码右侧，沿用发言号码卡片样式 */
.pd-deaths {
  background: linear-gradient(135deg, rgba(255, 90, 90, 0.18), rgba(160, 30, 40, 0.16));
  border-color: rgba(255, 110, 110, 0.42);
  text-align: center;
}
.pd-deaths-label {
  font-size: clamp(28px, 2.9vw, 131px);
  color: #ffb4b4;
  white-space: nowrap;
}
.pd-deaths-num {
  color: #ff9a9a;
}
.pd-deaths-names {
  font-size: clamp(18px, 1.9vw, 85px);
  font-weight: 700;
  color: #ffc8c8;
  margin-top: 4px;
  white-space: nowrap;
}
.pd-death-item {
  white-space: nowrap;
}

/* 平安夜：沿用发言/死讯号码卡片版式，绿色调表示无事发生 */
.pd-peace {
  background: linear-gradient(135deg, rgba(70, 200, 120, 0.18), rgba(30, 140, 90, 0.14));
  border-color: rgba(90, 220, 150, 0.42);
  text-align: center;
}
.pd-peace-label {
  color: #b6f0cf;
}
.pd-peace-num {
  color: #7df5b4;
  font-size: clamp(48px, 6vw, 250px);
  white-space: nowrap;
}

/* 座位墙 */
.pd-seats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(clamp(138px, 13.8vw, 544px), 1fr));
  gap: clamp(8px, 1.2vw, 42px);
  padding: clamp(10px, 1.4vw, 53px);
  border-radius: 22px;
  background: linear-gradient(135deg, rgba(16, 24, 42, 0.46), rgba(12, 18, 32, 0.36));
  border: 1px solid rgba(160, 190, 240, 0.09);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}
.pd-seat {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: clamp(13px, 1.9vw, 69px) clamp(10px, 1.2vw, 48px);
  border-radius: 20px;
  background: linear-gradient(180deg, #fffdf8, #f6f0e4);
  border: 1px solid #e5d8bd;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22), inset 0 0 0 1px rgba(255, 255, 255, 0.9);
  color: #1d2233;
}
.pd-seat.pd-sheriff {
  border-color: #ffd666;
  background: linear-gradient(180deg, #fff9e6, #ffebc0);
  box-shadow: 0 0 24px rgba(255, 200, 80, 0.45);
}
.pd-seat.pd-dead {
  opacity: 0.6;
  filter: none;
  background: #161a26;
  border-color: #2b3145;
  box-shadow: none;
  color: #aaa;
}
.pd-seat.pd-dead.pd-sheriff {
  border-color: #2b3145;
  box-shadow: none;
}
.pd-seat-out {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%) rotate(-25deg);
  width: auto;
  height: 90%;
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 30% 30%, #ff4d4f, #b80000);
  color: #fff;
  font-size: clamp(18px, 2.2vw, 88px);
  font-weight: 900;
  letter-spacing: 2px;
  text-transform: uppercase;
  border-radius: 50%;
  border: clamp(3px, 0.35vw, 12px) solid #fff;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.6), inset 0 -2px 8px rgba(0, 0, 0, 0.4);
  z-index: 3;
  pointer-events: none;
  text-shadow: 1px 1px 3px rgba(0, 0, 0, 0.8);
}
.pd-seat-no {
  width: clamp(54px, 5.2vw, 211px);
  height: clamp(54px, 5.2vw, 211px);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: clamp(30px, 3.25vw, 131px);
  font-weight: 900;
  color: #0b1020;
  background: linear-gradient(135deg, #ffd666, #ffa940);
  border: 2px solid rgba(190, 120, 20, 0.35);
  box-shadow: 0 3px 10px rgba(190, 120, 20, 0.25);
}
.pd-seat-name {
  font-size: clamp(23px, 2.25vw, 94px);
  font-weight: 700;
  color: #1d2233;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pd-seat.pd-dead .pd-seat-name,
.pd-seat.pd-dead .pd-seat-role {
  color: #aaa;
}
.pd-seat.pd-dead .pd-seat-no {
  background: linear-gradient(135deg, #3a4158, #252b3d);
  color: #8a92a8;
  border-color: #2b3145;
  box-shadow: none;
}
.pd-seat-badges {
  position: absolute;
  top: 8px;
  right: 10px;
  display: flex;
  gap: 4px;
  font-size: clamp(20px, 2vw, 80px);
}


/* 结算回顾 */
.pd-reveal {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: clamp(14px, 1.6vw, 69px);
  min-height: 0;
}
.pd-reveal-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: clamp(4px, 0.6vw, 26px);
  text-align: center;
}
.pd-reveal-emoji {
  font-size: clamp(37px, 4.58vw, 171px);
  filter: drop-shadow(0 6px 18px rgba(255, 190, 60, 0.35));
}
.pd-reveal-win {
  font-size: clamp(44px, 6.1vw, 243px);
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
  font-size: clamp(15px, 1.64vw, 64px);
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
  gap: clamp(14px, 1.6vw, 69px);
  align-items: start;
}
/* 结算：按阵营分行 */
.pd-reveal-groups {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 1vw, 37px);
  min-width: 0;
}
.pd-rg {
  display: flex;
  align-items: stretch;
  gap: clamp(10px, 1.2vw, 48px);
  padding: clamp(8px, 1vw, 37px) clamp(10px, 1.2vw, 48px);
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
  min-width: clamp(56px, 6vw, 232px);
  padding-right: clamp(6px, 0.9vw, 32px);
}
.pd-rg-icon { font-size: clamp(22px, 2.18vw, 86px); }
.pd-rg-name {
  font-size: clamp(17px, 1.85vw, 74px);
  font-weight: 900;
  letter-spacing: 1px;
}
.pd-rg-count {
  font-size: clamp(12px, 1.09vw, 42px);
  color: #93a0b8;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
}
.pd-rg-seats {
  display: flex;
  flex-wrap: wrap;
  gap: clamp(8px, 1vw, 37px);
  flex: 1;
  align-content: center;
  min-width: 0;
}
.pd-rs {
  position: relative;
  display: flex;
  align-items: center;
  gap: clamp(8px, 1vw, 32px);
  min-width: clamp(120px, 13vw, 470px);
  padding: clamp(10px, 1.2vw, 42px) clamp(12px, 1.4vw, 48px);
  border-radius: 16px;
  background: linear-gradient(180deg, rgba(74, 54, 32, 0.78), rgba(46, 34, 22, 0.8));
  border: 1px solid rgba(255, 196, 128, 0.14);
  border-left-width: 5px;
}
.pd-rs-no {
  flex: 0 0 auto;
  width: clamp(32px, 2.8vw, 117px);
  height: clamp(32px, 2.8vw, 117px);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 900;
  font-size: clamp(17px, 1.74vw, 69px);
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
  font-size: clamp(16px, 1.53vw, 64px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pd-rs-role {
  font-size: clamp(14px, 1.31vw, 53px);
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
  font-size: clamp(13px, 1.2vw, 45px);
  display: flex;
  gap: 4px;
}
.pd-rs-dead {
  opacity: 0.5;
  filter: grayscale(1) brightness(0.9);
  background: rgba(22, 28, 40, 0.68);
}
.pd-camp-wolf { border-left-color: #ff6b6b; }
.pd-camp-god { border-left-color: #b48bff; }
.pd-camp-villager { border-left-color: #7fb0ff; }
.pd-camp-third { border-left-color: #ffd666; }

/* 技能回顾 */
.pd-reveal-skills {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 1vw, 37px);
  min-width: 0;
}
.pd-skills-title {
  font-size: clamp(15px, 1.53vw, 58px);
  font-weight: 800;
  color: #ffd666;
  letter-spacing: 1px;
}
.pd-skills-grid {
  display: flex;
  flex-direction: column;
  gap: clamp(8px, 0.9vw, 32px);
}
.pd-skill {
  padding: clamp(10px, 1.2vw, 42px) clamp(12px, 1.4vw, 48px);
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
.pd-skill-icon { font-size: clamp(20px, 1.96vw, 74px); }
.pd-skill-role {
  font-size: clamp(16px, 1.64vw, 64px);
  font-weight: 800;
}
.pd-skill-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pd-skill-line {
  font-size: clamp(14px, 1.36vw, 56px);
  color: #cfd6e6;
  line-height: 1.35;
}

/* 关键事件 */
.pd-reveal-events {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: clamp(8px, 1vw, 42px);
  padding: clamp(10px, 1.2vw, 42px) clamp(16px, 2vw, 74px);
  border-radius: 16px;
  background: rgba(20, 28, 46, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: clamp(15px, 1.53vw, 58px);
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
