/** 赛季命名与季度计算（前端展示与本地桥接共用的唯一命名源）
 *
 * 赛季判定：自然季度（1-3/4-6/7-9/10-12 月），key 形如 2026-Q3。
 * 命名库按季度映射，无映射回退 YYYY年Qn。
 */

export const SEASON_DISPLAY_MAP: Record<string, string> = {
  "2026-Q3": "S1 初见·月下",
  "2026-Q4": "S2 迷雾·深林",
  "2027-Q1": "S3 破晓·刀光",
  "2027-Q2": "S4 春风·真相",
  "2027-Q3": "S5 赤月·狼烟",
  "2027-Q4": "S6 幽梦·剧场",
  "2028-Q1": "S7 寒夜·守望",
  "2028-Q2": "S8 曙光·裁决",
  "2028-Q3": "S9 星河·誓约",
  "2028-Q4": "S10 终局·传说",
}

/** 季度 key：YYYY-Qn（空/解析失败返回 ""） */
export function quarterKeyOf(date: string | Date): string {
  const d = date instanceof Date ? date : new Date(date)
  if (isNaN(d.getTime())) return ""
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`
}

/** 季度展示文案：优先查映射表，无则回退 YYYY年Qn */
export function quarterLabel(key: string): string {
  return SEASON_DISPLAY_MAP[key] ?? (() => {
    const m = key.match(/^(\d{4})-Q([1-4])$/)
    return m ? `${m[1]}年Q${m[2]}` : key || "-"
  })()
}

/** 赛季展示名（同 quarterLabel 语义，语义化别名） */
export function seasonDisplayName(key: string): string {
  return quarterLabel(key)
}

export interface SeasonInfo {
  key: string
  label: string
}

/** 当前赛季（默认取今天） */
export function currentSeason(now: Date | string = new Date()): SeasonInfo {
  const key = quarterKeyOf(now)
  return { key, label: seasonDisplayName(key) }
}
