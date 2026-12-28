import { describe, it, expect } from "bun:test"
import { defaultState, newPlayer, renumberPlayers, type GameState } from "./logic"
import { buildPublicView, type LiveStageLike } from "./publicView"

/**
 * 玩家公屏数据安全护栏：
 * - 白名单渲染，绝不能泄露角色/情侣/第三方/夜间目标/分数明细等隐藏信息；
 * - 夜间必须整屏遮罩（不泄露步骤与死讯）。
 */

const emptyLive: LiveStageLike = {
  speechRunning: false,
  speechLeft: 0,
  randNo: null,
  lastWordsShow: false,
  lastWordsRunning: false,
  lastWordsLeft: 0,
  lastWordsName: "",
  lastDawnDeaths: [],
}

function mk(names: string[], roles: string[], over: Partial<GameState> = {}): GameState {
  const s = defaultState()
  s.board = "custom"
  s.boardRoles = roles
  s.players = names.map((n) => newPlayer(n))
  renumberPlayers(s)
  s.players.forEach((p, i) => (p.role = roles[i] ?? "平民"))
  Object.assign(s, over)
  return s
}

describe("buildPublicView · 安全白名单", () => {
  it("座位只含公开字段，绝不携带 role/mark/scoreDetail", () => {
    const s = mk(["A", "B", "C", "D"], ["狼人", "预言家", "女巫", "平民"], {
      lovers: ["A", "C"],
      jingHui: "B",
      phase: "day",
    })
    s.players[0].scoreDetail = ["秘密加分"]
    s.players[0].mark.prophetCheckWolf = 1

    const view = buildPublicView(s, emptyLive, "classic")

    for (const seat of view.seats) {
      expect(Object.keys(seat).sort()).toEqual(["alive", "name", "no", "sheriff"])
      expect("role" in seat).toBe(false)
      expect("mark" in seat).toBe(false)
      expect("scoreDetail" in seat).toBe(false)
    }
    expect("players" in view).toBe(false)
    expect("lovers" in view).toBe(false)
    expect("thirdMembers" in view).toBe(false)
    // 序列化后也不应出现隐藏字段名
    const json = JSON.stringify(view)
    expect(json.includes("scoreDetail")).toBe(false)
    expect(json.includes("prophetCheckWolf")).toBe(false)
  })

  it("警长标记为公开信息", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"], { jingHui: "B", phase: "day" })
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.seats.find((x) => x.name === "B")?.sheriff).toBe(true)
    expect(view.seats.find((x) => x.name === "A")?.sheriff).toBe(false)
  })
})

describe("buildPublicView · 板子标签", () => {
  it("自定义角色组合时显示自定义标签，而不是残留的旧预设 key", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"])
    s.board = "6a"
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.boardLabel).toContain("自定义")
    expect(view.boardLabel).not.toContain("6人竞技")
    expect(view.boardLabel).toContain("狼×1")
  })

  it("无自定义角色时回退预设标签", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"])
    s.board = "9"
    s.boardRoles = null
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.boardLabel).toBe("9人标准预女猎｜3狼+预+巫+猎+3民")
  })
})

describe("buildPublicView · 阶段", () => {
  it("夜晚：不整屏遮罩，改为输出当前夜间步骤详情；隐藏白天步骤/死讯/遗言", () => {
    const s = mk(["A", "B", "C"], ["狼人", "平民", "平民"], { phase: "night", round: 2 })
    s.nightWolfKill = "B"
    const live: LiveStageLike = {
      ...emptyLive,
      lastWordsShow: true,
      lastWordsName: "A",
      lastDawnDeaths: ["B"],
    }
    const view = buildPublicView(s, live, "classic")
    expect(view.nightMask).toBe(false)
    expect(view.step).toBeNull()
    expect(view.night?.activeKey).toBe("wolf")
    expect(view.night?.detail).toEqual({ kind: "target", targetNo: 2, note: "" })
    expect(view.night?.actors).toEqual([{ no: 1, role: "狼人" }])
    expect(view.dawnDeaths).toEqual([])
    expect(view.lastWords.show).toBe(false)
  })

  it("狼人步骤：仅在座位叠加狼队背景，排除隐狼/石像鬼，含黑化野孩子与出局狼", () => {
    const s = mk(
      ["A", "B", "C", "D", "E"],
      ["狼人", "隐狼", "石像鬼", "野孩子", "狼人"],
      { phase: "night", round: 2 },
    )
    s.players[3].mark.isTransform = true // 野孩子黑化
    s.players[0].alive = false // 狼人出局
    s.nightSteps.gargoyle = true // 石像鬼查验已完成，让狼人步骤成为当前步骤
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.night?.activeKey).toBe("wolf")
    // 仅当前狼队座位叠加背景：隐狼(2)、石像鬼(3) 被排除；黑化野孩子(4)、出局狼(1) 仍显示
    expect(view.night?.actors).toEqual([
      { no: 1, role: "狼人" },
      { no: 4, role: "野孩子" },
      { no: 5, role: "狼人" },
    ])
  })

  it("夜晚·预言家步骤：显示查验对象与结论", () => {
    const s = mk(["A", "B"], ["预言家", "平民"], { phase: "night", round: 2 })
    s.nightProphetTarget = "B"
    s.nightProphetResult = "wolf"
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.night?.activeKey).toBe("prophet")
    expect(view.night?.detail).toEqual({ kind: "check", targetNo: 2, verdict: "wolf" })
  })

  it("一键遮挡：nightMask=true，隐藏夜间详情与回顾", () => {
    const s = mk(["A", "B"], ["狼人", "平民"], { phase: "night", round: 2 })
    s.nightWolfKill = "B"
    const view = buildPublicView(s, emptyLive, "classic", { covered: true })
    expect(view.covered).toBe(true)
    expect(view.nightMask).toBe(true)
    expect(view.night).toBeNull()
    expect(view.reveal).toBeNull()
  })

  it("白天：输出当前步骤、随机发言号、发言倒计时、天亮出局", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"], { phase: "day", round: 2 })
    const live: LiveStageLike = {
      ...emptyLive,
      speechRunning: true,
      speechLeft: 12,
      randNo: 3,
      lastDawnDeaths: ["C"],
    }
    const view = buildPublicView(s, live, "classic")
    expect(view.nightMask).toBe(false)
    expect(view.step?.key).toBe("speech")
    expect(view.speech).toEqual({ running: true, left: 12 })
    expect(view.randNo).toBe(3)
    expect(view.dawnDeaths).toEqual([{ no: 3, name: "C" }])
  })

  it("结束：输出胜方与原因，phase=finished", () => {
    const s = mk(["A", "B"], ["狼人", "平民"], {
      finished: true,
      winCamp: "wolf",
      winReason: "屠边",
    })
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.phase).toBe("finished")
    expect(view.finished).toBe(true)
    expect(view.win?.text).toBe("狼人胜利")
    expect(view.win?.reason).toBe("屠边")
  })

  it("好人阵营统一显示「好人胜利」（与结算弹窗一致）", () => {
    const s = mk(["A", "B"], ["预言家", "平民"], { finished: true, winCamp: "god", winReason: "x" })
    expect(buildPublicView(s, emptyLive, "classic").win?.text).toBe("好人胜利")
  })
})

describe("buildPublicView · 平安夜", () => {
  it("白天 + 最近天亮无死亡 → dawnPeace=true、dawnDeaths 为空", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"], {
      phase: "day",
      round: 2,
      flow: [{ night: 2, label: "天亮", target: "", detail: "平安夜" }],
    })
    const view = buildPublicView(s, emptyLive, "classic")
    expect(view.dawnPeace).toBe(true)
    expect(view.dawnDeaths).toEqual([])
  })

  it("白天 + 最近天亮有死亡 → dawnPeace=false、dawnDeaths 正常", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"], {
      phase: "day",
      round: 2,
      flow: [{ night: 2, label: "天亮", target: "C" }],
    })
    const live: LiveStageLike = { ...emptyLive, lastDawnDeaths: ["C"] }
    const view = buildPublicView(s, live, "classic")
    expect(view.dawnPeace).toBe(false)
    expect(view.dawnDeaths).toEqual([{ no: 3, name: "C" }])
  })

  it("夜晚 → dawnPeace=false", () => {
    const s = mk(["A", "B"], ["狼人", "平民"], {
      phase: "night",
      round: 1,
      flow: [{ night: 1, label: "天亮", target: "", detail: "平安夜" }],
    })
    expect(buildPublicView(s, emptyLive, "classic").dawnPeace).toBe(false)
  })

  it("取最近一次天亮：旧的平安夜不影响后续有死亡的白天", () => {
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "平民"], {
      phase: "day",
      round: 3,
      flow: [
        { night: 1, label: "天亮", target: "", detail: "平安夜" },
        { night: 2, label: "天亮", target: "C" },
      ],
    })
    expect(buildPublicView(s, emptyLive, "classic").dawnPeace).toBe(false)
  })
})

describe("buildPublicView · 结算回顾", () => {
  it("由历史记录输出胜负 / 座位阵营 / 女巫用药 / 验人", () => {
    const rec = {
      board: "custom",
      winner: "狼人胜利",
      reason: "屠边",
      players: [
        { no: 1, name: "A", role: "狼人", alive: true },
        { no: 2, name: "B", role: "预言家", alive: false },
        { no: 3, name: "C", role: "女巫", alive: true },
      ],
      lovers: [],
      chain: "" as const,
      flow: [
        { night: 1, label: "预言家验人", target: "A", detail: "狼" },
        { night: 1, label: "女巫解药", target: "B", detail: "" },
        { night: 2, label: "放逐", target: "B", detail: "好人" },
      ],
    }
    const s = mk(["A", "B", "C"], ["狼人", "预言家", "女巫"], {
      finished: true,
      winCamp: "wolf",
      winReason: "屠边",
    })
    const view = buildPublicView(s, emptyLive, "classic", { lastRecord: rec })
    expect(view.reveal?.winner).toBe("狼人胜利")
    expect(view.reveal?.seats.find((x) => x.name === "A")?.camp).toBe("wolf")
    expect(view.reveal?.seats.find((x) => x.name === "B")?.camp).toBe("god")
    expect(view.reveal?.witch).toContain("解药")
    expect(view.reveal?.checks.some((c) => c.includes("1号"))).toBe(true)
  })

  it("技能回顾：汇总预言家验人 / 女巫双药 / 功能狼过程与结果，且神职排在狼前", () => {
    const rec = {
      board: "custom",
      winner: "狼人胜利",
      reason: "屠边",
      players: [
        { no: 1, name: "A", role: "狼人", alive: true },
        { no: 2, name: "B", role: "预言家", alive: false },
        { no: 3, name: "C", role: "女巫", alive: true },
        { no: 4, name: "D", role: "狼美人", alive: true },
      ],
      lovers: [],
      chain: "" as const,
      flow: [
        { night: 1, label: "预言家验人", target: "A", detail: "狼" },
        { night: 1, label: "狼美人魅惑", target: "B", detail: "" },
        { night: 1, label: "女巫解药", target: "B", detail: "" },
      ],
    }
    const s = mk(["A", "B", "C", "D"], ["狼人", "预言家", "女巫", "狼美人"], {
      finished: true,
      winCamp: "wolf",
      winReason: "屠边",
    })
    const view = buildPublicView(s, emptyLive, "classic", { lastRecord: rec })
    const skills = view.reveal?.skills ?? []

    const prophet = skills.find((x) => x.role === "预言家")
    expect(prophet?.lines.some((l) => l.includes("1号") && l.includes("🐺"))).toBe(true)

    const witch = skills.find((x) => x.role === "女巫")
    expect(witch?.lines.some((l) => l.includes("解药") && l.includes("2号"))).toBe(true)
    expect(witch?.lines.some((l) => l.includes("毒药未使用"))).toBe(true)

    const beauty = skills.find((x) => x.role === "狼美人")
    expect(beauty?.lines.some((l) => l.includes("魅惑") && l.includes("2号"))).toBe(true)

    expect(skills.findIndex((x) => x.camp === "god")).toBeLessThan(
      skills.findIndex((x) => x.camp === "wolf"),
    )
  })

  it("重置/开下一局后（idle + 历史）不再展示上一局结算回顾", () => {
    const rec = {
      board: "custom",
      winner: "狼人胜利",
      reason: "屠边",
      players: [{ no: 1, name: "A", role: "狼人", alive: true }],
      lovers: [],
      chain: "" as const,
      flow: [],
    }
    const s = mk(["A", "B"], ["狼人", "平民"], { finished: false, phase: "idle" })
    const view = buildPublicView(s, emptyLive, "classic", { lastRecord: rec })
    expect(view.mode).toBe("idle")
    expect(view.reveal).toBeNull()
  })
})
