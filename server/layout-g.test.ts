import { describe, it, expect } from "bun:test"
import { gameRows as tsGameRows, leftBodySegments as tsLeftBodySegments } from "./recordBlock"
import type { SyncPayload } from "../src/api/feishuSync"

// eslint-disable-next-line @typescript-eslint/no-var-requires
const rb = require("../deploy/werewolf-sync/record-block.cjs") as {
  gameRows: (payload: unknown, layout: string) => string[][]
  leftBodySegments: (payload: unknown) => Array<{ text: string; type: string; segmentStyle?: { foreColor: string } }>
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require("../deploy/werewolf-sync/server.cjs") as {
  cellHasGameId: (cell: unknown, gameId: string) => boolean
  cellPlainText: (v: unknown) => string
  monthTabInsertIndex: (titles: string[], title: string) => number
}

const payload: Partial<SyncPayload> = {
  gameId: "真实·第3局 · 2026年12月28日",
  date: "2026/12/28 20:15:30",
  winner: "好人胜利",
  reason: "所有狼人已出局",
  judge: { name: "柴", score: 0.5 },
  players: [
    { no: 1, name: "A", role: "平民", camp: "平民", win: true, base: 3, skill: 0, vote: 0 },
    { no: 2, name: "B", role: "狼人", camp: "狼人", win: false, base: 0, skill: -2, vote: 0 },
    { no: 3, name: "C", role: "预言家", camp: "神职", win: true, base: 0, skill: 0, vote: 0 },
  ],
  logLines: ["🏆 本局结果：好人胜利（所有狼人已出局）", "1. 天亮"],
}

describe("布局 G 标题去重", () => {
  it("日期和局只出现一次，保留时分与 #gameId 标记", () => {
    const [titleRow, bodyRow] = rb.gameRows(payload, "G")
    const title = titleRow[0]
    expect(title).toContain("20:15:30")
    expect(title).toContain("🧑‍⚖️ 法官：柴  好人胜利")
    expect(title).toContain("｜ #真实·第3局 · 2026年12月28日")
    expect((title.match(/2026/g) || []).length).toBe(1)
    expect(title).not.toContain("  第3局  ")
    expect(svc.cellHasGameId(title, payload.gameId!)).toBe(true)
    expect(bodyRow[0]).toContain("🎯 玩家积分")
    expect(bodyRow[2]).toContain("🏆 本局结果：好人胜利（所有狼人已出局）")
  })

  it("TS 镜像与 CJS 输出一致", () => {
    expect(tsGameRows(payload as SyncPayload, "G")).toEqual(rb.gameRows(payload, "G"))
    expect(tsLeftBodySegments(payload as SyncPayload)).toEqual(rb.leftBodySegments(payload))
  })
})

describe("布局 G 正分玩家标绿", () => {
  it("仅正分玩家整行带绿色 segmentStyle，拼接文本与纯文本一致", () => {
    const segs = rb.leftBodySegments(payload)
    const joined = segs.map((s) => s.text).join("")
    expect(joined).toBe(rb.gameRows(payload, "G")[1][0])
    const green = segs.filter((s) => s.segmentStyle?.foreColor === "#00B050").map((s) => s.text)
    expect(green).toEqual([" 1.A(平民) +3.0\n"])
    expect(segs.some((s) => s.text.includes("2.B(狼人) -2.0") && s.segmentStyle)).toBe(false)
    expect(segs.some((s) => s.text.includes("3.C(预言家) +0.0") && s.segmentStyle)).toBe(false)
  })
})

describe("单元格纯文本拍平", () => {
  it("支持富文本片段数组与单段对象", () => {
    expect(svc.cellPlainText("abc")).toBe("abc")
    expect(svc.cellPlainText(null)).toBe("")
    expect(svc.cellPlainText([{ text: "a\n" }, { text: "b", segmentStyle: { foreColor: "#00B050" } }])).toBe("a\nb")
    expect(svc.cellPlainText({ text: "x" })).toBe("x")
  })
})

describe("月度 tab 倒序插入位置", () => {
  it("跨年按年倒序再按月倒序", () => {
    const titles = ["2026-11复盘", "2026-10复盘", "自定义tab"]
    expect(svc.monthTabInsertIndex(titles, "2026-12复盘")).toBe(0)
    expect(svc.monthTabInsertIndex(titles, "2027-01复盘")).toBe(0)
    expect(svc.monthTabInsertIndex(titles, "2026-09复盘")).toBe(2)
    expect(svc.monthTabInsertIndex(["2026-12复盘", "自定义tab"], "2026-11复盘")).toBe(1)
  })
})
