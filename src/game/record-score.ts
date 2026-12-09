import {
  defaultState,
  newPlayer,
  recalcScore,
  isWolfRole,
  GOD_LIST,
  type WinCamp,
} from "./logic"
import { getRoleInstance } from "./roles/builtin"

/** 修改对局时需要的最小状态快照（来自 GameRecord） */
export interface ScoreSnapshot {
  players: { name: string; role: string; alive: boolean; mark?: Record<string, unknown> }[]
  lovers?: string[]
  winningThird?: "WG" | "bomber" | ""
  bombVictory?: boolean
  jingHui?: string
  witchSaveUsed?: boolean
  witchPoisonUsed?: boolean
}

/** 中文胜负文案 → recalcScore 的 winCamp */
export function winnerToCamp(winner: string): Exclude<WinCamp, null> {
  if (winner.includes("狼人")) return "wolf"
  if (winner.includes("第三方")) return "third"
  if (winner.includes("平局")) return "draw"
  return "god"
}

/**
 * 用结算时保存快照重建状态并调用真实 recalcScore，得到与「正常同步」完全一致的逐人本轮分。
 * 会带上当前选择的荣誉（mvp/svp/beiguo）。
 */
export function recomputeScoresFromSnapshot(
  snap: ScoreSnapshot,
  winner: string,
  mvp: string,
  svp: string,
  beiguo: string,
): Record<string, number> {
  const fake = defaultState()
  fake.players = snap.players.map((p) => {
    const np = newPlayer(p.name)
    np.role = p.role
    np.alive = p.alive
    Object.assign(np.mark, p.mark || {})
    return np
  })
  fake.winCamp = winnerToCamp(winner)
  fake.winningThird = snap.winningThird || ""
  fake.bombVictory = !!snap.bombVictory
  fake.jingHui = snap.jingHui || ""
  fake.witchSaveUsed = !!snap.witchSaveUsed
  fake.witchPoisonUsed = !!snap.witchPoisonUsed
  fake.lovers = [...(snap.lovers || [])]
  fake.mvp = mvp
  fake.svp = svp
  fake.beiguo = beiguo
  recalcScore(fake)
  const out: Record<string, number> = {}
  for (const p of fake.players) out[p.name] = p.scoreRound
  return out
}

/** 荣誉分增量：MVP +1、SVP +0.5、背锅侠 -0.5 */
function honorDelta(mvp: string, svp: string, beiguo: string): Record<string, number> {
  const d: Record<string, number> = {}
  if (mvp) d[mvp] = (d[mvp] || 0) + 1
  if (svp) d[svp] = (d[svp] || 0) + 0.5
  if (beiguo) d[beiguo] = (d[beiguo] || 0) - 0.5
  return d
}

/** 从明细里提取「技能分」：排除胜负基础分（含「胜利」）与荣誉分（MVP/SVP/背锅） */
export function skillScoreFromDetail(detail: string[]): number {
  let sum = 0
  for (const line of detail || []) {
    if (!line) continue
    if (line.includes("胜利")) continue
    if (/^(MVP|SVP|背锅)/.test(line)) continue
    const m = line.match(/([+-]\d+(?:\.\d+)?)\s*$/)
    if (m) sum += Number(m[1])
  }
  return Math.round(sum * 10) / 10
}

/** 老记录回退：胜负基础分 + 荣誉分 + 原明细中的技能分 */
export function fallbackScores(
  snap: ScoreSnapshot,
  winner: string,
  mvp: string,
  svp: string,
  beiguo: string,
  skillBy: Record<string, number> = {},
): Record<string, number> {
  const winWolf = winner.includes("狼人")
  const winThird = winner.includes("第三方")
  const hd = honorDelta(mvp, svp, beiguo)
  const lovers = snap.lovers || []
  const out: Record<string, number> = {}
  for (const p of snap.players) {
    const role = getRoleInstance(p.role)
    const wolf = isWolfRole(p.role)
    const god = GOD_LIST.includes(p.role)
    const isCivil = role && role.def.camp === "villager"
    const isCupid = role && role.def.id === "丘比特"
    const thirdWin = winThird && (isCupid || lovers.includes(p.name))
    const win = thirdWin ? true : winThird ? false : wolf ? winWolf : !winWolf
    const base = win ? (wolf ? 3 : god ? 3 : isCivil ? 2 : 3) : 0
    out[p.name] = Math.round((base + (hd[p.name] || 0) + (skillBy[p.name] || 0)) * 10) / 10
  }
  return out
}
