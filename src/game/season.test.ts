import { describe, expect, it } from "bun:test"
import { currentSeason, quarterKeyOf, quarterLabel, seasonDisplayName } from "./season"

describe("quarterKeyOf", () => {
  it("字符串日期按自然季度", () => {
    expect(quarterKeyOf("2026/9/28")).toBe("2026-Q3")
    expect(quarterKeyOf("2026/10/1")).toBe("2026-Q4")
    expect(quarterKeyOf("2027/1/1")).toBe("2027-Q1")
  })

  it("Date 对象按自然季度", () => {
    expect(quarterKeyOf(new Date(2026, 11, 4))).toBe("2026-Q4")
    expect(quarterKeyOf(new Date(2026, 2, 31))).toBe("2026-Q1")
  })

  it("非法日期返回空串", () => {
    expect(quarterKeyOf("not-a-date")).toBe("")
  })
})

describe("quarterLabel / seasonDisplayName", () => {
  it("命中命名库", () => {
    expect(quarterLabel("2026-Q4")).toBe("S2 迷雾·深林")
    expect(seasonDisplayName("2026-Q3")).toBe("S1 初见·月下")
  })

  it("无映射回退 YYYY年Qn", () => {
    expect(quarterLabel("2029-Q1")).toBe("2029年Q1")
  })

  it("非法 key 回退原值或 -", () => {
    expect(quarterLabel("bad")).toBe("bad")
    expect(quarterLabel("")).toBe("-")
  })
})

describe("currentSeason", () => {
  it("默认按今天算（2026-12-04 → S2）", () => {
    const s = currentSeason(new Date(2026, 11, 4))
    expect(s.key).toBe("2026-Q4")
    expect(s.label).toBe("S2 迷雾·深林")
  })
})
