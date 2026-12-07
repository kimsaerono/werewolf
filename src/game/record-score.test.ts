import { describe, it, expect } from "bun:test"
import { recomputeScoresFromSnapshot, fallbackScores, skillScoreFromDetail, type ScoreSnapshot } from "./record-score"

function snap(players: ScoreSnapshot["players"], extra: Partial<ScoreSnapshot> = {}): ScoreSnapshot {
  return { players, ...extra }
}

describe("recomputeScoresFromSnapshot（修改对局完整重算）", () => {
  it("石像鬼狼胜且存活：3（狼胜）+0.5（存活）=3.5", () => {
    const out = recomputeScoresFromSnapshot(
      snap([
        { name: "狼", role: "狼人", alive: true },
        { name: "鬼", role: "石像鬼", alive: true },
        { name: "预", role: "预言家", alive: false },
      ]),
      "狼人胜利",
      "",
      "",
      "",
    )
    expect(out["鬼"]).toBe(3.5)
  })

  it("女巫首夜自救（witchSaveGood）：救对好人 +0.5", () => {
    const out = recomputeScoresFromSnapshot(
      snap([
        { name: "狼", role: "狼人", alive: true },
        { name: "巫", role: "女巫", alive: true, mark: { witchSaveGood: true } },
      ]),
      "狼人胜利",
      "",
      "",
      "",
    )
    expect(out["巫"]).toBe(0.5)
  })

  it("荣誉替换：好人胜平民基础 2 + MVP +1 = 3", () => {
    const out = recomputeScoresFromSnapshot(
      snap([
        { name: "民", role: "平民", alive: true },
        { name: "预", role: "预言家", alive: true },
      ]),
      "好人胜利",
      "民",
      "",
      "",
    )
    expect(out["民"]).toBe(3)
  })

  it("改胜负后，依赖胜负的技能分随之消失", () => {
    const out = recomputeScoresFromSnapshot(
      snap([
        { name: "狼", role: "狼人", alive: true },
        { name: "鬼", role: "石像鬼", alive: true },
      ]),
      "好人胜利",
      "",
      "",
      "",
    )
    expect(out["鬼"]).toBe(0)
  })
})

describe("skillScoreFromDetail（老记录回退：提取技能分）", () => {
  it("排除胜负与荣誉，保留角色技能分", () => {
    const detail = ["狼人胜利+3", "石像鬼存活至狼胜+0.5", "MVP+1", "救对好人+0.5"]
    expect(skillScoreFromDetail(detail)).toBe(1)
  })

  it("无技能分返回 0", () => {
    expect(skillScoreFromDetail(["狼人胜利+3", "SVP+0.5"])).toBe(0)
  })
})

describe("fallbackScores（老记录回退：基础分 + 技能分 + 荣誉分）", () => {
  it("石像鬼狼胜：基础 3 + 原技能 0.5 = 3.5", () => {
    const out = fallbackScores(
      snap([
        { name: "狼", role: "狼人", alive: true },
        { name: "鬼", role: "石像鬼", alive: true },
      ]),
      "狼人胜利",
      "",
      "",
      "",
      { 狼: 0, 鬼: 0.5 },
    )
    expect(out["鬼"]).toBe(3.5)
  })
})
