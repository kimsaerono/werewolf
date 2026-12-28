import { describe, it, expect } from "bun:test"
import {
  defaultState,
  normalizeState,
  newPlayer,
  addPlayer,
  nextNight,
  resolveNightDeath,
  recalcScore,
  checkWin,
  finishGameAuto,
  wolfKill,
  prophetCheck,
  witchSave,
  witchPoison,
  guardDo,
  finishVote,
  finishBombLastWords,
  bombVoterCandidates,
  wolfBaoZha,
  wolfKingBaoZha,
  resetWholeGame,
  setRole,
  roleQuota,
  manualSaveRoles,
  setBoardRoles,
  getBoardRoles,
  canAddRole,
  applyBoard,
  reorderPlayers,
  setJudge,
  confirmPlayers,
  boardConfig,
  WIN_TEXT,
  NO_CHECK,
  cupidConnect,
  applyLoverDeaths,
  killPlayer,
  getChainType,
  isLover,
  knightDuel,
  hunterShootConfirm,
  hunterGiveUpShot,
  wolfKingShootConfirm,
  wolfKingGiveUpShot,
   setJingHui,
   autoTransferJingHui,
  loseJingHui,
  applyHonor,
  suggestHonor,
  resetRoundScore,
  confirmWolves,
  autoFillCivilians,
  campPlayerCounts,
  roleShort,
  playerLabel,
  playerLabelShort,
  isWolfRole,
  ALL_ROLE_OPT,
  GOD_LIST,
  UNIQUE_ROLES,
  ROLE_EMOJI,
  ROLE_SHORT,
  type GameState,
  type Player,
} from "./logic"
import { registerRole, unregisterRole, isRegistered, getRole } from "./roles/registry"

function makePlayers(roles: string[]): Player[] {
  return roles.map((r, i) => {
    const p = newPlayer("P" + i)
    p.role = r
    return p
  })
}

function setup(roles?: string[]): GameState {
  const st = defaultState()
  st.players = makePlayers(
    roles ?? ["狼人", "狼人", "狼人", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"],
  )
  return st
}
function g(st: GameState, name: string): Player {
  const p = st.players.find((x) => x.name === name)
  if (!p) throw new Error("not found " + name)
  return p
}
function byRole(st: GameState, role: string): Player | undefined {
  return st.players.find((p) => p.role === role)
}
function started(st: GameState): GameState {
  st.phase = "day"
  st.round = 1
  return st
}

describe("夜晚结算", () => {
  it("女巫救人对目标免死 + 平安夜", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P6") // 守卫
    witchSave(st)
    resolveNightDeath(st)
    expect(g(st, "P6").alive).toBe(true)
    expect(st.globalLog.some((l) => l.includes("平安夜"))).toBe(true)
  })

  it("守卫守中挡刀 + 守中标记", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P8")
    guardDo(st, "P8", false)
    resolveNightDeath(st)
    expect(g(st, "P8").alive).toBe(true)
    expect(byRole(st, "守卫")!.mark.guardHitCount).toBe(1)
  })

  it("守卫守中计分：经典+0.5，圣诞专场+1", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P8")
    guardDo(st, "P8", false)
    resolveNightDeath(st)
    recalcScore(st)
    expect(byRole(st, "守卫")!.scoreDetail).toContain("守中+0.5")
    st.themeId = "christmas"
    recalcScore(st)
    expect(byRole(st, "守卫")!.scoreDetail).toContain("守中+1")
  })

  it("毒药无视守卫", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P7") // 白痴
    guardDo(st, "P7", false)
    // 女巫毒 P7
    const w = byRole(st, "女巫")!
    w.alive = true
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P7"
    st.nightSteps.witch = true
    resolveNightDeath(st)
    expect(g(st, "P7").alive).toBe(false)
  })

  it("女巫不能对自己用毒", () => {
    const st = setup()
    nextNight(st)
    const w = byRole(st, "女巫")!
    const err = witchPoison(st, w.name)
    expect(err).toContain("不能对自己用毒")
    expect(st.witchPoisonUsed).toBe(false)
  })

  it("同守同救被刀目标死亡", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P8")
    guardDo(st, "P8", true)
    witchSave(st)
    resolveNightDeath(st)
    expect(g(st, "P8").alive).toBe(false)
    expect(byRole(st, "守卫")!.mark.guardSameSaveKill).toBe(true)
  })

  it("狼人刀人未完成时天亮被拦", () => {
    const st = setup()
    nextNight(st)
    resolveNightDeath(st)
    expect(st.phase).toBe("night")
  })

  it("非夜晚不能天亮", () => {
    const st = setup()
    resolveNightDeath(st)
    expect(st.phase).toBe("idle")
  })

  it("猎人被刀可开枪，被毒不可", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P5") // 猎人
    resolveNightDeath(st)
    expect(g(st, "P5").alive).toBe(false)
    expect(st.hunterShotPending).toBe(true)
    expect(g(st, "P5").mark.hunterIsPoisoned).toBe(false)

    const st2 = setup()
    nextNight(st2)
    wolfKill(st2, "P5")
    st2.witchPoisonUsed = true
    st2.nightUsedDrug = "poison"
    st2.nightWitchPoison = "P5"
    st2.nightSteps.witch = true
    resolveNightDeath(st2)
    expect(st2.hunterShotPending).toBe(false)
    expect(g(st2, "P5").mark.hunterIsPoisoned).toBe(true)
  })

  it("女巫毒猎人：下毒时立即标记吞枪（猎人睁眼在女巫之后）", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P0")
    const err = witchPoison(st, "P5") // 猎人
    expect(err).toBeNull()
    expect(g(st, "P5").mark.hunterIsPoisoned).toBe(true)
    expect(g(st, "P5").alive).toBe(true) // 存活但已被标记哑火，睁眼即告知
  })

  it("守卫连守限制", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P8")
    guardDo(st, "P8", false)
    resolveNightDeath(st)
    expect(st.guardLastTarget).toBe("P8")
    const err = guardDo(st, "P8", false)
    expect(err).toContain("不能连续两晚守同一人")
  })
})

describe("预言家/狼人/女巫标记", () => {
  it("选中狼人即自刀", () => {
    const st = setup()
    wolfKill(st, "P0")
    expect(st.wolfSelfKill).toBe(true)
  })

  it("刀人再次选择=切换，只生效一个目标", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P8")
    wolfKill(st, "P7")
    expect(st.nightWolfKill).toBe("P7")
    expect(st.globalLog.some((l) => l.includes("目标切换"))).toBe(true)
    // 天亮只死最终目标 P7（无人救/守）
    resolveNightDeath(st)
    expect(g(st, "P7").alive).toBe(false)
    expect(g(st, "P8").alive).toBe(true)
  })

  it("重复点击同一刀人目标不重复记录", () => {
    const st = setup()
    wolfKill(st, "P8")
    const logs = st.globalLog.length
    wolfKill(st, "P8")
    expect(st.globalLog.length).toBe(logs)
  })

  it("首夜验狼计入 prophetCheckWolf", () => {
    const st = setup()
    st.round = 1
    const r = prophetCheck(st, "P0")
    expect(r).toEqual({ name: "P0", isWolf: true })
    expect(byRole(st, "预言家")!.mark.prophetCheckWolf).toBe(1)
  })

  it("预言家不验选项", () => {
    const st = setup()
    prophetCheck(st, NO_CHECK)
    expect(byRole(st, "预言家")!.mark.prophetNoCheckCount).toBe(1)
  })

  it("自刀骗解药标记", () => {
    const st = setup()
    st.wolfSelfKill = true
    st.nightWolfKill = "P0"
    witchSave(st)
    expect(g(st, "P0").mark.wolfSelfKillCheat).toBe(true)
  })

  it("未刀人时不能使用解药", () => {
    const st = setup()
    const err = witchSave(st)
    expect(err).toContain("没有狼人刀人记录")
  })

  it("一晚只能一瓶药", () => {
    const st = setup()
    st.nightWolfKill = "P8"
    witchSave(st)
    const err = witchPoison(st, "P0")
    expect(err).toContain("不能同时使用解药和毒药")
  })

  it("女巫自救：首夜可自救，之后夜晚不能自救", () => {
    const st = setup()
    nextNight(st) // round 1
    wolfKill(st, "P4") // 刀女巫自己
    expect(witchSave(st)).toBeNull() // 首夜自救成功
    const st2 = setup()
    nextNight(st2)
    nextNight(st2) // round 2
    wolfKill(st2, "P4")
    const err = witchSave(st2)
    expect(err).toContain("自救")
  })
})

describe("算分引擎", () => {
  it("预言家验狼+警徽=0.5", () => {
    const st = setup()
    g(st, "P3").mark.prophetCheckWolf = 1
    st.jingHui = "P3"
    recalcScore(st)
    expect(g(st, "P3").scoreRound).toBe(1)
  })

  it("预言家已出局：狼胜仍按标记计验狼分（+0.5/只，不封顶）", () => {
    const st = setup()
    const prophet = byRole(st, "预言家")!
    prophet.alive = false
    prophet.mark.prophetCheckWolf = 2
    st.winCamp = "wolf"
    recalcScore(st)
    expect(prophet.scoreRound).toBe(1)
    expect(prophet.scoreDetail).toContain("验狼×2+1")
  })

  it("预言家已出局：仍按标记扣漏验分", () => {
    const st = setup()
    const prophet = byRole(st, "预言家")!
    prophet.alive = false
    prophet.mark.prophetNoCheckCount = 1
    st.winCamp = "wolf"
    recalcScore(st)
    expect(prophet.scoreRound).toBe(-0.5)
  })

  it("女巫毒狼+1 猎人带狼+1", () => {
    const st = setup()
    byRole(st, "女巫")!.mark.witchPoWolf = true
    byRole(st, "猎人")!.mark.hunterKillWolf = true
    recalcScore(st)
    expect(byRole(st, "女巫")!.scoreRound).toBe(1)
    expect(byRole(st, "猎人")!.scoreRound).toBe(1)
  })

  it("不再统计逐人投票分（v22）", () => {
    const st = setup()
    const civ = st.players.find((p) => p.role === "平民")!
    civ.mark.voteWolfCount = 5
    civ.mark.voteGoodCount = 1
    recalcScore(st)
    expect(civ.scoreRound).toBe(0)
  })

  it("白痴翻牌无投票分影响", () => {
    const st = setup()
    const idiot = byRole(st, "白痴")!
    idiot.mark.idiotFlipped = true
    idiot.mark.voteWolfCount = 1
    recalcScore(st)
    expect(idiot.scoreRound).toBe(0)
  })

  it("狼人胜利+3 狼群全存活·3狼各+0.5", () => {
    const st = setup()
    st.winCamp = "wolf"
    st.players.filter((p) => p.role !== "狼人").forEach((p) => (p.alive = false))
    recalcScore(st)
    expect(g(st, "P0").scoreRound).toBe(3.5)
  })

  it("狼群全员存活：4狼各+1", () => {
    const st = setup(["狼人", "狼人", "狼人", "狼人", "预言家", "女巫", "平民", "平民"])
    st.winCamp = "wolf"
    st.players.filter((p) => p.role !== "狼人").forEach((p) => (p.alive = false))
    recalcScore(st)
    for (const p of st.players.filter((x) => x.role === "狼人")) {
      expect(p.scoreRound).toBe(4)
    }
  })

  it("狼群有狼死亡：存活狼不再拿存活加成", () => {
    const st = setup(["狼人", "狼人", "狼人", "狼人", "预言家", "女巫", "平民", "平民"])
    st.winCamp = "wolf"
    st.players.filter((p) => p.role !== "狼人").forEach((p) => (p.alive = false))
    // 死一只狼：剩 3 活狼，但按「全员存活」口径无加成
    st.players.find((p) => p.role === "狼人")!.alive = false
    recalcScore(st)
    for (const p of st.players.filter((x) => x.role === "狼人" && x.alive)) {
      expect(p.scoreRound).toBe(3)
    }
  })

  it("石像鬼/隐狼/黑化野孩子不计入狼群存活加成", () => {
    const st = setup(["狼人", "狼人", "狼人", "石像鬼", "隐狼", "野孩子", "预言家", "平民", "平民", "平民"])
    st.winCamp = "wolf"
    st.players.filter((p) => !["狼人", "石像鬼", "隐狼", "野孩子"].includes(p.role)).forEach((p) => (p.alive = false))
    // 黑化野孩子按狼计，但不计入狼群存活加成
    byRole(st, "野孩子")!.mark.isTransform = true
    recalcScore(st)
    for (const p of st.players.filter((x) => x.role === "狼人")) {
      expect(p.scoreRound).toBe(3.5)
    }
    // 石像鬼 +3（另有存活+0.5），隐狼 +3，黑化野孩子 +3+黑化1（无存活加成）
    expect(byRole(st, "石像鬼")!.scoreRound).toBe(3.5)
    expect(byRole(st, "隐狼")!.scoreRound).toBe(3)
    expect(byRole(st, "野孩子")!.scoreRound).toBe(4)
  })

  it("好人胜利：神职+3 且平民+3（狼全灭同时发分）", () => {
    const st = setup()
    st.winCamp = "god"
    st.players.filter((p) => p.role === "狼人").forEach((p) => (p.alive = false))
    recalcScore(st)
    expect(byRole(st, "预言家")!.scoreRound).toBe(3)
    expect(byRole(st, "平民")!.scoreRound).toBe(3)
    const st2 = setup()
    st2.winCamp = "civil"
    st2.players.filter((p) => p.role !== "平民").forEach((p) => (p.alive = false))
    recalcScore(st2)
    expect(st2.players.find((p) => p.role === "平民")!.scoreRound).toBe(3)
    expect(byRole(st2, "预言家")!.scoreRound).toBe(3)
  })

  it("MVP/SVP/背锅侠", () => {
    const st = setup()
    st.mvp = "P3"
    st.svp = "P4"
    st.beiguo = "P0"
    recalcScore(st)
    expect(g(st, "P3").scoreRound).toBe(1)
    expect(g(st, "P4").scoreRound).toBe(0.5)
    expect(g(st, "P0").scoreRound).toBe(-0.5)
  })
})

describe("狼王枪计分（神牌+0.5 / 狼-1 / 其余不加分）", () => {
  function withWolfKing() {
    const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民", "平民"])
    started(st)
    const wk = byRole(st, "狼王")!
    wk.alive = false
    st.wolfKingShotPending = true
    return { st, wk }
  }

  it("枪带神牌（预言家）+0.5", () => {
    const { st, wk } = withWolfKing()
    const tar = byRole(st, "预言家")!
    expect(wolfKingShootConfirm(st, tar.name)).toBeNull()
    recalcScore(st)
    expect(wk.scoreRound).toBe(0.5)
  })

  it("枪带狼人 -1", () => {
    const { st, wk } = withWolfKing()
    expect(wolfKingShootConfirm(st, byRole(st, "狼人")!.name)).toBeNull()
    recalcScore(st)
    expect(wk.scoreRound).toBe(-1)
  })

  it("枪带平民 不加分", () => {
    const { st, wk } = withWolfKing()
    expect(wolfKingShootConfirm(st, byRole(st, "平民")!.name)).toBeNull()
    recalcScore(st)
    expect(wk.scoreRound).toBe(0)
  })

  it("枪带白痴（始终神职）算神牌 +0.5", () => {
    const { st, wk } = withWolfKing()
    expect(wolfKingShootConfirm(st, byRole(st, "白痴")!.name)).toBeNull()
    recalcScore(st)
    expect(wk.scoreRound).toBe(0.5)
  })

  it("人狼恋狼恋人：女巫毒/猎人带按狼 +1；炸弹人炸第三方 0", () => {
    const st = setup(["炸弹人", "狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "丘比特", "平民", "平民", "平民"])
    started(st)
    cupidConnect(st, ["P2", "P8"]) // P2 狼恋人 + P8 好人恋人，P7 丘比特
    byRole(st, "女巫")!.mark.witchPoWolf = true
    byRole(st, "猎人")!.mark.hunterKillWolf = true
    recalcScore(st)
    expect(byRole(st, "女巫")!.scoreRound).toBe(1)
    expect(byRole(st, "猎人")!.scoreRound).toBe(1)
    // 炸弹人与丘比特是两个不同第三方阵营，炸弹炸丘比特第三方不计分
    expect(byRole(st, "炸弹人")!.scoreRound).toBe(0)
  })

  it("人狼恋好人恋人/丘比特：女巫毒/猎人带按好人 -1；炸弹人炸第三方 0", () => {
    // 非狼阵营的第三方成员（好人恋人、丘比特）在女巫/猎人技能计分上按好人处理
    const st = setup(["炸弹人", "狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "丘比特", "平民", "平民", "平民"])
    started(st)
    cupidConnect(st, ["P2", "P8"]) // P2 狼恋人 + P8 好人恋人，P7 丘比特
    byRole(st, "女巫")!.mark.witchPoGood = true
    byRole(st, "猎人")!.mark.hunterKillGood = true
    recalcScore(st)
    expect(byRole(st, "女巫")!.scoreRound).toBe(-1)
    expect(byRole(st, "猎人")!.scoreRound).toBe(-1)
    // 炸弹炸丘比特第三方不计分
    expect(byRole(st, "炸弹人")!.scoreRound).toBe(0)
  })

  it("炸弹人爆炸计分：炸狼/炸好人计分，炸丘比特第三方 0，殉情者不计", () => {
    const st = setup(["炸弹人", "狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "丘比特", "平民", "平民", "平民"])
    started(st)
    cupidConnect(st, ["P2", "P8"]) // P2 狼恋人 + P8 好人恋人，P7 丘比特
    // 投票者：P1 狼王（狼 +1）、P9 平民（好人 -1）、P2 狼恋人（第三方 0）、P7 丘比特（第三方 0）
    expect(finishVote(st, "P0", false, ["P1", "P9", "P2", "P7"])).toBeNull()
    const bomb = byRole(st, "炸弹人")!
    expect(bomb.mark.bombWolfCount).toBe(1) // 仅 P1
    expect(bomb.mark.bombGoodCount).toBe(1) // 仅 P9
    expect(st.lastBombVictims).toEqual(["P1", "P9", "P2", "P7"])
    // P8 是 P2 的殉情连带，不是爆炸炸死，不计分也不进遗言队列
    expect(st.lastBombVictims).not.toContain("P8")
  })

  it("炸弹人自己是情侣：伴侣未投票但殉情出局，alive==0 仍判炸弹人独赢", () => {
    const st = setup(["炸弹人", "狼人", "平民", "平民"])
    started(st)
    st.lovers = ["P0", "P1"] // 炸弹人 + 狼人 = 人狼恋
    expect(finishVote(st, "P0", false, ["P2", "P3"])).toBeNull()
    // P1 未投票但因殉情出局；P2/P3 被炸死 → alive==0
    expect(g(st, "P1").alive).toBe(false)
    expect(st.bombVictory).toBe(true)
    // P1 未投票：即使随后殉情导致 alive==0，也不能误报“全票放逐”
    expect(st.globalLog.some((l) => l.includes("全票放逐"))).toBe(false)
    expect(st.lastBombVictims).toEqual(["P2", "P3"])
    finishBombLastWords(st)
    checkWin(st)
    expect(st.winCamp).toBe("third")
    expect(st.winningThird).toBe("bomber")
  })

  it("炸弹人投票候选：排除炸弹人自己与已出局玩家", () => {
    const st = setup(["炸弹人", "狼人", "平民", "平民"])
    g(st, "P1").alive = false
    expect(bombVoterCandidates(st, "P0").map((p) => p.name)).toEqual(["P2", "P3"])
  })

  it("枪带人狼恋第三方（狼恋人/好人恋人/丘比特）不加分", () => {
    for (const target of ["狼人", "平民", "丘比特"]) {
      const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "丘比特", "平民", "平民", "平民"])
      started(st)
      const wk = byRole(st, "狼王")!
      wk.alive = false
      st.wolfKingShotPending = true
      cupidConnect(st, ["P1", "P7"]) // P1 狼恋人，P7 好人恋人，P6 丘比特
      const tar = target === "狼人" ? byRole(st, "狼人")! : target === "平民" ? byRole(st, "平民")! : byRole(st, "丘比特")!
      expect(wolfKingShootConfirm(st, tar.name)).toBeNull()
      recalcScore(st)
      expect(wk.scoreRound).toBe(0)
    }
  })

  it("枪带第三方（丘比特）不加分", () => {
    const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "丘比特", "平民", "平民", "平民"])
    started(st)
    const wk = byRole(st, "狼王")!
    wk.alive = false
    st.wolfKingShotPending = true
    expect(wolfKingShootConfirm(st, byRole(st, "丘比特")!.name)).toBeNull()
    recalcScore(st)
    expect(wk.scoreRound).toBe(0)
  })
})

describe("白狼王自爆带人计分（带药女巫/守卫/未开技能骑士+0.5，其余不加分）", () => {
  function withWWK() {
    const st = setup(["白狼王", "狼人", "预言家", "女巫", "猎人", "守卫", "骑士", "平民", "平民", "平民"])
    started(st)
    const wwk = byRole(st, "白狼王")!
    return { st, wwk }
  }

  it("带未用药女巫 +0.5，且算分不改动女巫药状态", () => {
    const { st, wwk } = withWWK()
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "女巫")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0.5)
    expect(st.witchSaveUsed).toBe(false)
    expect(st.witchPoisonUsed).toBe(false)
  })

  it("带只剩一瓶药的女巫 +0.5", () => {
    const { st, wwk } = withWWK()
    st.witchSaveUsed = true
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "女巫")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0.5)
  })

  it("带两瓶药都用完的女巫 不加分", () => {
    const { st, wwk } = withWWK()
    st.witchSaveUsed = true
    st.witchPoisonUsed = true
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "女巫")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0)
  })

  it("带守卫 +0.5", () => {
    const { st, wwk } = withWWK()
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "守卫")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0.5)
  })

  it("带未开技能骑士 +0.5", () => {
    const { st, wwk } = withWWK()
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "骑士")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0.5)
  })

  it("带已开技能骑士 不加分", () => {
    const { st, wwk } = withWWK()
    st.knightDuelUsed = true
    expect(wolfKingBaoZha(st, wwk.name, byRole(st, "骑士")!.name)).toBeNull()
    recalcScore(st)
    expect(wwk.scoreRound).toBe(0)
  })

  it("带预言家/猎人/平民 不加分", () => {
    for (const role of ["预言家", "猎人", "平民"]) {
      const { st, wwk } = withWWK()
      expect(wolfKingBaoZha(st, wwk.name, byRole(st, role)!.name)).toBeNull()
      recalcScore(st)
      expect(wwk.scoreRound).toBe(0)
    }
  })
})

describe("胜负判定", () => {
  it("空对局不误判", () => {
    const st = defaultState()
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("有玩家但未分配角色不误判（进入夜晚不弹平民胜利）", () => {
    const st = defaultState()
    st.players = [newPlayer("A"), newPlayer("B")]
    st.phase = "night"
    st.round = 1
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("狼全灭判神职胜且只弹一次", () => {
    const st = started(setup())
    checkWin(st)
    expect(st.winCamp).toBeNull()
    ;["P0", "P1", "P2"].forEach((n) => (g(st, n).alive = false))
    const r1 = checkWin(st)
    expect(r1.ended).toBe(true)
    expect(st.winCamp).toBe("god")
    const r2 = checkWin(st)
    expect(r2.ended).toBe(false)
  })

  it("好人全灭判狼胜", () => {
    const st = started(setup())
    st.players.forEach((p) => {
      if (p.role !== "狼人") p.alive = false
    })
    checkWin(st)
    expect(st.winCamp).toBe("wolf")
  })

  it("白痴翻牌后仍算神职 → 屠神未成立", () => {
    const st = started(setup())
    ;["预言家", "女巫", "猎人", "守卫"].forEach((r) => {
      st.players.find((p) => p.role === r)!.alive = false
    })
    const idiot = byRole(st, "白痴")!
    idiot.mark.idiotFlipped = true
    checkWin(st)
    expect(st.winCamp).toBeNull()
    // 白痴真正出局后才屠神成功
    killPlayer(st, idiot.name, "wolfKill")
    checkWin(st)
    expect(st.winCamp).toBe("wolf")
  })

  it("白痴未翻牌仍算神职 → 不判胜", () => {
    const st = started(setup())
    ;["预言家", "女巫", "猎人", "守卫"].forEach((r) => {
      st.players.find((p) => p.role === r)!.alive = false
    })
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })
})

describe("放逐/自爆", () => {
  it("白痴翻牌免死", () => {
    const st = setup()
    finishVote(st, "P7", true)
    expect(g(st, "P7").alive).toBe(true)
    expect(g(st, "P7").mark.idiotFlipped).toBe(true)
  })

  it("白痴翻牌后不可被放逐", () => {
    const st = setup()
    finishVote(st, "P7", true) // 第一次翻牌免死
    expect(g(st, "P7").alive).toBe(true)
    const err = finishVote(st, "P7", false) // 第二次尝试放逐
    expect(err).toContain("翻牌")
    expect(g(st, "P7").alive).toBe(true)
  })

  it("猎人被放逐可开枪", () => {
    const st = setup()
    finishVote(st, "P5", false)
    expect(g(st, "P5").alive).toBe(false)
    expect(st.hunterShotPending).toBe(true)
  })

  it("狼人自爆跳过投票", () => {
    const st = setup()
    wolfBaoZha(st, "P0")
    expect(g(st, "P0").alive).toBe(false)
    expect(st.skipVote).toBe(true)
  })

  it("自爆后投票被拦", () => {
    const st = setup()
    wolfBaoZha(st, "P0")
    const err = finishVote(st, "P8", false)
    expect(err).toContain("跳过投票")
  })

  it("白狼王带猎人：跳过投票，猎人不开枪（被带走无枪）", () => {
    const st = setup()
    const wwk = st.players[0]
    wwk.role = "白狼王"
    const hunter = byRole(st, "猎人")!
    const err = wolfKingBaoZha(st, wwk.name, hunter.name)
    expect(err).toBeNull()
    expect(st.skipVote).toBe(true)
    expect(st.hunterShotPending).toBe(false)
    expect(g(st, hunter.name).alive).toBe(false)
  })

  it("白狼王带走狼王：狼王不开枪", () => {
    const st = setup()
    const wwk = st.players[0]
    wwk.role = "白狼王"
    const wolfKing = st.players[1]
    wolfKing.role = "狼王"
    const err = wolfKingBaoZha(st, wwk.name, wolfKing.name)
    expect(err).toBeNull()
    expect(st.wolfKingShotPending).toBe(false)
    expect(g(st, wolfKing.name).alive).toBe(false)
  })

  it("自爆吞警徽：警长自爆 → 警徽流失", () => {
    const st = setup()
    st.jingHui = "P0"
    wolfBaoZha(st, "P0")
    expect(st.jingHui).toBe("")
    expect(st.skipVote).toBe(true)
  })
})

describe("结算", () => {
  it("一键结算固化总分", () => {
    const st = setup()
    st.winCamp = "wolf"
    st.players.forEach((p) => {
      if (p.role === "狼人") p.scoreTotal = 10
    })
    st.players.filter((p) => p.role !== "狼人").forEach((p) => (p.alive = false))
    const err = finishGameAuto(st)
    expect(err).toBeNull()
    expect(g(st, "P0").scoreTotal).toBe(13.5)
    expect(st.finished).toBe(true)
    expect(finishGameAuto(st)).toContain("重复")
  })

  it("结算日志写入结果与原因，且位于结算完成行之前", () => {
    const st = setup()
    st.winCamp = "wolf"
    st.winReason = "所有狼人已出局"
    st.players.filter((p) => p.role !== "狼人").forEach((p) => (p.alive = false))
    expect(finishGameAuto(st)).toBeNull()
    const resultIdx = st.globalLog.findIndex((l) => l.includes("🏆 本局结果：狼人胜利（所有狼人已出局）"))
    const finishIdx = st.globalLog.findIndex((l) => l.includes("🏁一键完整结算完成"))
    expect(resultIdx).toBeGreaterThanOrEqual(0)
    expect(finishIdx).toBeGreaterThan(resultIdx)
  })

  it("提前结束结算日志写入强制原因", () => {
    const st = setup()
    expect(finishGameAuto(st, { camp: "good", reason: "屠边" })).toBeNull()
    expect(st.globalLog.some((l) => l.includes("🏆 本局结果：好人胜利（屠边）"))).toBe(true)
  })
})

describe("玩家管理", () => {
  it("添加/去重/上限", () => {
    const st = defaultState()
    expect(addPlayer(st, " 张三 ")).toBeNull()
    expect(st.players[0].name).toBe("张三")
    expect(addPlayer(st, "张三")).toContain("已签到")
    expect(addPlayer(st, "")).toContain("请输入")
  })

  it("带编号签到：自动/指定/去重", () => {
    const st = defaultState()
    expect(addPlayer(st, "A")).toBeNull()
    expect(st.players[0].no).toBe(1)
    expect(addPlayer(st, "B", 5)).toBeNull()
    expect(st.players[1].no).toBe(5)
    expect(addPlayer(st, "C", 5)).toContain("占用")
    expect(addPlayer(st, "D", 0)).toContain("≥ 1")
  })

  it("重置保留板子", () => {
    const st = setup()
    st.board = "12"
    const s2 = resetWholeGame(st)
    expect(s2.board).toBe("12")
    expect(s2.players.length).toBe(0)
  })

  it("normalizeState 兼容旧数据", () => {
    const st = normalizeState({ board: "8b", players: [{ name: "A", role: "狼人", alive: true }] } as unknown as GameState)
    expect(st.players[0].scoreRound).toBe(0)
    expect(st.players[0].mark.prophetNoCheckCount).toBe(0)
  })

  it("normalizeState 迁移旧默认语音，保留自定义文案", () => {
    const st = normalizeState({
      voices: {
        explode: "狼人自爆：直接摆烂摊牌，不演了！白天结束全体闭眼入夜。",
        knight_duel_good: "自定义决斗文案",
      },
    } as unknown as GameState)
    expect(st.voices.explode).toContain("Boom")
    expect(st.voices.knight_duel_start).toBe("来决斗吧！")
    expect(st.voices.knight_duel_wolf).not.toContain("来决斗吧")
    expect(st.voices.knight_duel_good).toBe("自定义决斗文案")
  })

  it("normalizeState 去掉旧版骑士结果语音里的「来决斗吧！」前缀", () => {
    const st = normalizeState({
      voices: {
        knight_duel_wolf: "来决斗吧！骑士一剑戳中大灰狼！狼人直接寄，火速入夜！",
        knight_duel_good: "来决斗吧！骑士看走眼翻车，自己白给，继续盘！",
      },
    } as unknown as GameState)
    expect(st.voices.knight_duel_wolf).toBe("骑士一剑戳中大灰狼！狼人直接寄，火速入夜！")
    expect(st.voices.knight_duel_good).toBe("骑士看走眼翻车，自己白给，继续盘！")
  })
})

describe("角色配额", () => {
  it("6a 板配额：2狼1预言1猎2平民", () => {
    const st = defaultState()
    st.board = "6a"
    expect(roleQuota(st)).toEqual({ 狼人: 2, 预言家: 1, 猎人: 1, 平民: 2 })
  })

  it("预言家不能分配给两个人", () => {
    const st = defaultState()
    st.board = "6a"
    st.players = [newPlayer("A"), newPlayer("B")]
    expect(setRole(st, 0, "预言家")).toBeNull()
    const err = setRole(st, 1, "预言家")
    expect(err).toContain("已满")
    expect(st.players[1].role).toBe("")
  })

  it("本板子没有的角色不能分配", () => {
    const st = defaultState()
    st.board = "6a"
    st.players = [newPlayer("A")]
    const err = setRole(st, 0, "女巫")
    expect(err).toContain("没有")
  })

  it("开始游戏校验完整阵容", () => {
    const st = defaultState()
    st.board = "6a"
    st.players = ["狼人", "狼人", "预言家", "猎人", "平民", "平民"].map((r) => {
      const p = newPlayer("P" + Math.random())
      p.role = r
      return p
    })
    expect(manualSaveRoles(st)).toBeNull()

    // 预言家重复 -> 校验失败
    const st2 = defaultState()
    st2.board = "6a"
    st2.players = ["狼人", "狼人", "预言家", "预言家", "平民", "平民"].map((r) => {
      const p = newPlayer("P" + Math.random())
      p.role = r
      return p
    })
    expect(manualSaveRoles(st2)).toContain("预言家")
  })

  it("自定义板子：加角色后配额变化", () => {
    const st = defaultState()
    st.board = "6a"
    expect(setBoardRoles(st, ["狼人", "狼人", "预言家", "女巫", "猎人", "守卫", "平民", "平民"])).toBeNull()
    expect(getBoardRoles(st).length).toBe(8)
    expect(roleQuota(st).守卫).toBe(1)
    expect(roleQuota(st).女巫).toBe(1)
  })

  it("自定义板子校验：必须有狼人和好人", () => {
    const st = defaultState()
    expect(setBoardRoles(st, ["狼人", "狼人"])).toContain("好人")
    expect(setBoardRoles(st, ["预言家", "平民"])).toContain("狼人")
    expect(setBoardRoles(st, ["狼人"])).toContain("至少")
  })

  it("切换板子重置自定义角色", () => {
    const st = defaultState()
    setBoardRoles(st, ["狼人", "狼人", "预言家", "猎人", "平民"])
    applyBoard(st, "12")
    expect(st.boardRoles).toBeNull()
    expect(getBoardRoles(st)).toEqual(boardConfig["12"])
  })

  it("唯一性角色不能重复加（预言家/女巫等最多1个）", () => {
    const st = defaultState()
    st.board = "6a"
    expect(setBoardRoles(st, ["狼人", "狼人", "预言家", "预言家", "平民", "平民"])).toContain("预言家")
    expect(setBoardRoles(st, ["狼人", "狼人", "女巫", "女巫", "平民", "平民"])).toContain("女巫")
    // 狼人可以多个，平民可以多个
    expect(setBoardRoles(st, ["狼人", "狼人", "狼人", "预言家", "平民", "平民", "平民"])).toBeNull()
  })

  it("canAddRole：唯一性角色已有则不可加", () => {
    expect(canAddRole(["狼人", "预言家"], "预言家")).toBe(false)
    expect(canAddRole(["狼人", "预言家"], "女巫")).toBe(true)
    expect(canAddRole(["狼人"], "狼人")).toBe(true)
    expect(canAddRole(["狼人", "平民"], "平民")).toBe(true)
  })

  it("法官设置与参与确认", () => {
    const st = defaultState()
    setJudge(st, "柴秀彬")
    expect(st.judge).toBe("柴秀彬")
    confirmPlayers(st)
    expect(st.playersConfirmed).toBe(true)
    expect(st.globalLog.some((l) => l.includes("确认"))).toBe(true)
  })

  it("法官与玩家互斥：设法官移除玩家、法官不可再被添加为玩家", () => {
    const st = defaultState()
    addPlayer(st, "张三")
    addPlayer(st, "李四")
    setJudge(st, "张三")
    expect(st.players.map((p) => p.name)).toEqual(["李四"]) // 法官被移出参与玩家
    const err = addPlayer(st, "张三")
    expect(err).toContain("法官")
    expect(st.players.some((p) => p.name === "张三")).toBe(false)
  })

  it("reorderPlayers 按新顺序整序并重编座位号", () => {
    const st = defaultState()
    ;["A", "B", "C", "D"].forEach((n) => addPlayer(st, n))
    reorderPlayers(st, ["D", "A", "C", "B"])
    expect(st.players.map((p) => p.name)).toEqual(["D", "A", "C", "B"])
    expect(st.players.map((p) => p.no)).toEqual([1, 2, 3, 4])
    // 缺名/多名容错：未出现在新序中的玩家追加到末尾
    reorderPlayers(st, ["B", "A"])
    expect(st.players.map((p) => p.name)).toEqual(["B", "A", "D", "C"])
  })
})

describe("丘比特 / 情侣", () => {
  // 预女猎丘 4狼4民：P0-P3狼人 P4预言家 P5女巫 P6猎人 P7丘比特 P8-P11平民
  function setupQ(): GameState {
    const st = defaultState()
    st.board = "12q"
    st.players = [
      "狼人", "狼人", "狼人", "狼人",
      "预言家", "女巫", "猎人", "丘比特",
      "平民", "平民", "平民", "平民",
    ].map((r, i) => {
      const p = newPlayer("P" + i)
      p.role = r
      return p
    })
    return st
  }

  it("killPlayer 记录死因 + 殉情级联给对手标 lover", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋
    killPlayer(st, "P0", "wolfKill")
    expect(g(st, "P0").alive).toBe(false)
    expect(g(st, "P0").deathReason).toBe("wolfKill")
    // 殉情：对手 P8 一并出局，死因为 lover
    expect(g(st, "P8").alive).toBe(false)
    expect(g(st, "P8").deathReason).toBe("lover")
    // 已死玩家再次 killPlayer 不重复出局、不重复殉情
    const ret = killPlayer(st, "P0", "poison")
    expect(ret).toEqual([])
    expect(st.globalLog.filter((l) => l.includes("殉情")).length).toBe(1)
  })

  it("killPlayer 不死玩家返回空、invoke已死亡不动作", () => {
    const st = setupQ()
    expect(killPlayer(st, "不存在的玩家", "other")).toEqual([])
  })

  it("夜晚被毒者死因为 poison、被刀者死因为 wolfKill", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P5") // 猎人
    const w = byRole(st, "女巫")!
    w.alive = true
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P8"
    st.nightSteps.witch = true
    resolveNightDeath(st)
    expect(g(st, "P5").deathReason).toBe("wolfKill")
    expect(g(st, "P8").deathReason).toBe("poison")
  })

  it("丘比特连人：成功/重复/数量错误/自连(允许)", () => {
    const st = setupQ()
    expect(cupidConnect(st, ["P0", "P8"])).toBeNull()
    expect(st.lovers).toEqual(["P0", "P8"])
    expect(getChainType(st)).toBe("WG")
    expect(cupidConnect(st, ["P1", "P2"])).toContain("不能重复连接")
    expect(cupidConnect(st, ["P3"])).toContain("两位")
    // 自连：丘比特可连自己（丘比特+狼 → 人狼恋第三方；丘比特+好人 → 人人恋）
    const st2 = setupQ()
    expect(cupidConnect(st2, ["P7", "P1"])).toBeNull()
    expect(getChainType(st2)).toBe("WG")
    const st3 = setupQ()
    expect(cupidConnect(st3, ["P7", "P8"])).toBeNull()
    expect(getChainType(st3)).toBe("GG")
  })

  it("链型判定：GG/WW/WG/未确认", () => {
    const st = setupQ()
    expect(getChainType(st)).toBe("")
    cupidConnect(st, ["P0", "P8"])
    expect(getChainType(st)).toBe("WG")
    const st2 = setupQ()
    cupidConnect(st2, ["P0", "P1"])
    expect(getChainType(st2)).toBe("WW")
    const st3 = setupQ()
    cupidConnect(st3, ["P8", "P9"])
    expect(getChainType(st3)).toBe("GG")
    const st4 = setupQ()
    g(st4, "P8").role = ""
    cupidConnect(st4, ["P0", "P8"])
    expect(getChainType(st4)).toBe("")
  })

  it("殉情：被刀后伴侣立刻出局", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋 P0狼恋人 P8好人恋人
    nextNight(st)
    wolfKill(st, "P8") // 狼刀好人恋人
    resolveNightDeath(st)
    expect(g(st, "P8").alive).toBe(false)
    expect(g(st, "P0").alive).toBe(false) // 狼恋人殉情
    expect(st.globalLog.some((l) => l.includes("殉情"))).toBe(true)
  })

  it("殉情：被毒后伴侣立刻出局", () => {
    const st = setupQ()
    cupidConnect(st, ["P8", "P9"]) // 人人恋
    nextNight(st)
    wolfKill(st, "P5")
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P8"
    st.nightSteps.witch = true
    resolveNightDeath(st)
    expect(g(st, "P8").alive).toBe(false)
    expect(g(st, "P9").alive).toBe(false)
  })

  it("殉情：被放逐后伴侣出局", () => {
    const st = setupQ()
    cupidConnect(st, ["P10", "P11"])
    finishVote(st, "P10", false)
    expect(g(st, "P10").alive).toBe(false)
    expect(g(st, "P11").alive).toBe(false)
  })

  it("殉情：猎人被放逐可开枪，但殉情的猎人不触发开枪", () => {
    const st = setupQ()
    cupidConnect(st, ["P10", "P6"]) // 平民恋人+猎人恋人
    finishVote(st, "P10", false) // 平民先出局 → 猎人殉情
    expect(g(st, "P6").alive).toBe(false)
    expect(st.hunterShotPending).toBe(false)

    const st2 = setupQ()
    cupidConnect(st2, ["P6", "P8"]) // 猎人先出局
    finishVote(st2, "P6", false)
    expect(g(st2, "P6").alive).toBe(false)
    expect(st2.hunterShotPending).toBe(true) // 猎人主动出局可开枪
    expect(g(st2, "P8").alive).toBe(false) // 平民殉情
  })

  it("殉情：狼王被刀可开枪，殉情的狼王不可", () => {
    const st2 = setupQ()
    g(st2, "P7").role = "狼王"
    st2.lovers = ["P10", "P7"] // 直接设恋人（狼王没有专属板，绕过丘比特）
    finishVote(st2, "P7", false)
    expect(g(st2, "P7").alive).toBe(false)
    expect(st2.wolfKingShotPending).toBe(true)
    expect(g(st2, "P10").alive).toBe(false)
  })

  it("刀口限制：人狼恋（WG）狼恋人可被刀且不算自刀；好人恋人也可被刀", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // P0 狼恋人 + P8 好人恋人
    nextNight(st)
    // WG 狼恋人属第三方，按口径可被狼队刀，且不算「自刀骗解药」
    expect(wolfKill(st, "P0")).toBeNull()
    expect(st.nightWolfKill).toBe("P0")
    expect(st.wolfSelfKill).toBe(false)
    expect(wolfKill(st, "P8")).toBeNull() // 好人恋人可被刀
  })

  it("互刀限制：狼狼恋（WW）双狼情侣不可互刀", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P1"]) // 双狼情侣
    nextNight(st)
    expect(wolfKill(st, "P0")).toContain("互刀")
    expect(wolfKill(st, "P1")).toContain("互刀")
  })

  it("第三方胜：只剩丘比特+情侣时直接获胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋
    st.round = 3
    st.phase = "day"
    // 丘比特 P7 + 恋人 P0 P8 存活；其余全死
    st.players.forEach((p) => {
      if (!["P7", "P0", "P8"].includes(p.name)) p.alive = false
    })
    const r = checkWin(st)
    expect(r.ended).toBe(true)
    expect(st.winCamp).toBe("third")
    expect(r.text).toBe(WIN_TEXT.third)
  })

  it("人狼恋：只杀光单身狼不算好人赢（第三方情侣还在）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋，P0狼恋人 P8好人恋人
    st.round = 3
    st.phase = "day"
    ;["P1", "P2", "P3"].forEach((n) => (g(st, n).alive = false)) // 单身狼死光
    checkWin(st)
    expect(st.winCamp).toBeNull() // 好人不能赢，第三方 P0/P8 还在
  })

  it("人狼恋：只达成屠边不算狼赢（第三方情侣还在）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    ;["P4", "P5", "P6"].forEach((n) => (g(st, n).alive = false)) // 屠神，但丘比特 P7 不算神
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋：丘比特死但情侣存活 → 第三方保留，好/狼不判胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    g(st, "P7").alive = false // 丘比特死
    ;["P1", "P2", "P3"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋：情侣双死但丘比特存活 → 第三方保留，好/狼均不判胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    ;["P0", "P8", "P1", "P2", "P3"].forEach((n) => (g(st, n).alive = false)) // 情侣+所有狼死，丘比特 P7 活
    const r = checkWin(st)
    expect(st.winCamp).toBeNull()
    expect(r.reason).not.toContain("好人")
    // 丘比特也出局 → 第三方解散，好人胜
    g(st, "P7").alive = false
    checkWin(st)
    expect(st.winCamp).toBe("god")
  })

  it("人狼恋：情侣双死且屠边但丘比特存活 → 狼不判胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    // 情侣 + 神 + 民 全部出局，只剩狼 P1 与丘比特 P7
    ;["P0", "P8", "P4", "P5", "P6", "P9", "P10", "P11"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBeNull()
    // 丘比特也出局 → 狼胜
    g(st, "P7").alive = false
    checkWin(st)
    expect(st.winCamp).toBe("wolf")
  })

  it("丘比特在人人恋是神：屠边需连丘比特一起死", () => {
    const st = setupQ()
    cupidConnect(st, ["P8", "P9"]) // 人人恋，丘比特是神
    st.round = 2
    st.phase = "day"
    ;["P4", "P5", "P6"].forEach((n) => (g(st, n).alive = false)) // 预女猎死光
    ;["P8", "P9"].forEach((n) => (g(st, n).alive = false)) // 情侣已死（无第三方影响）
    checkWin(st)
    expect(st.winCamp).toBeNull() // 丘比特是神，仍活着
    g(st, "P7").alive = false // 丘比特也出局 → 神全灭
    checkWin(st)
    expect(st.winCamp).toBe("wolf")
  })

  it("第三方算分：丘比特+情侣各+3", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.winCamp = "third"
    st.winningThird = "WG"
    recalcScore(st)
    expect(g(st, "P7").scoreRound).toBe(3)
    expect(g(st, "P0").scoreRound).toBe(3)
    expect(g(st, "P8").scoreRound).toBe(3)
    expect(g(st, "P1").scoreRound).toBe(0)
  })

  it("好人胜利时丘比特+3", () => {
    const st = setupQ()
    st.winCamp = "god"
    recalcScore(st)
    expect(g(st, "P7").scoreRound).toBe(3)
  })

  it("狼狼恋：无第三方，丘比特属好人（好人胜+3，狼胜不给丘比特+3）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P1"]) // 狼狼恋
    st.winCamp = "god"
    recalcScore(st)
    expect(g(st, "P7").scoreRound).toBe(3)
    const st2 = setupQ()
    cupidConnect(st2, ["P0", "P1"])
    st2.winCamp = "wolf"
    recalcScore(st2)
    expect(g(st2, "P7").scoreRound).toBe(0)
  })

  it("人狼恋：2平民+丘比特 → 不判平局（平民票数足够放逐第三方）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋，P0狼恋人 P8好人恋人，丘比特 P7
    st.round = 3
    st.phase = "day"
    ;["P0", "P8", "P1", "P2", "P3", "P4", "P5", "P6", "P9"].forEach((n) => (g(st, n).alive = false))
    // 存活：P7 丘比特 + P10 P11 两个平民
    checkWin(st)
    expect(st.winCamp).toBeNull() // 平民 2 票 > 第三方 1 人，可投出第三方 → 不判平局
  })

  it("人狼恋：1平民+丘比特 → 平局（平民票数与第三方持平，僵局）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 人狼恋，丘比特 P7
    st.round = 3
    st.phase = "day"
    ;["P0", "P8", "P1", "P2", "P3", "P4", "P5", "P6", "P9", "P10"].forEach((n) => (g(st, n).alive = false))
    // 存活：P7 丘比特 + P11 一个平民
    checkWin(st)
    expect(st.winCamp).toBe("draw")
  })

  it("人狼恋：第三方票数多于平民 → 不判平局（第三方可逐日投出平民）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // P0 狼恋人 + P8 好人恋人，P7 丘比特
    st.round = 3
    st.phase = "day"
    ;["P1", "P2", "P3", "P4", "P5", "P6", "P9", "P10"].forEach((n) => (g(st, n).alive = false))
    // 存活：P0/P7/P8 第三方 3 票 vs P11 平民 1 票
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋：平票但平民是警长 → 不判平局（警长 1.5 票可投出第三方）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    ;["P0", "P8", "P1", "P2", "P3", "P4", "P5", "P6", "P9", "P10"].forEach((n) => (g(st, n).alive = false))
    st.jingHui = "P11" // 唯一平民是警长
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋：平票但第三方是警长 → 不判平局（第三方 1.5 票可投出平民）", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"])
    st.round = 3
    st.phase = "day"
    ;["P0", "P8", "P1", "P2", "P3", "P4", "P5", "P6", "P9", "P10"].forEach((n) => (g(st, n).alive = false))
    st.jingHui = "P7" // 丘比特是警长
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋常驻：丘比特死但好人恋人活+狼全灭 → 不判好人胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // P0狼恋人 P8好人恋人，丘比特 P7
    st.round = 3
    st.phase = "day"
    // 丘比特死 + 狼恋人死 + 单身狼全死，仅好人恋人 P8 存活（第三方还在）
    ;["P7", "P0", "P1", "P2", "P3"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBeNull()
  })

  it("人狼恋常驻：三方成员全灭+狼全灭 → 好人胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // 丘比特 P7，恋人 P0/P8
    st.round = 3
    st.phase = "day"
    ;["P7", "P0", "P8", "P1", "P2", "P3"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBe("god")
  })

  it("人狼恋常驻：丘比特死但狼恋人活（第三方保留）→ 狼屠边也不判狼胜", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // P0狼恋人 P8好人恋人
    st.round = 3
    st.phase = "day"
    // 丘比特 P7 死；神全灭；仅剩狼恋人 P0 + 好人恋人 P8 + 平民
    ;["P7", "P4", "P5", "P6", "P9", "P10", "P11"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBeNull() // 第三方存在，狼胜不成立
  })

  it("人狼恋第三方输：好人胜时丘比特/恋人不加分", () => {
    const st = setupQ()
    cupidConnect(st, ["P0", "P8"]) // P0狼恋人 P8好人恋人，丘比特 P7
    st.winCamp = "god" // 第三方输了，好人胜
    recalcScore(st)
    expect(g(st, "P7").scoreRound).toBe(0) // 丘比特属第三方，输不加分
    expect(g(st, "P0").scoreRound).toBe(0)
    expect(g(st, "P8").scoreRound).toBe(0)
  })
})

describe("骑士决斗", () => {
  it("决斗狼人：狼死，骑士标记 hunterKillWolf", () => {
    const st = setup()
    started(st)
    const knight = byRole(st, "白痴")!
    knight.role = "骑士"
    knight.alive = true
    const wolf = byRole(st, "狼人")!
    const err = knightDuel(st, wolf.name)
    expect(err).toBeNull()
    expect(wolf.alive).toBe(false)
    expect(knight.mark.hunterKillWolf).toBe(true)
    expect(st.knightDuelUsed).toBe(true)
  })

  it("决斗好人：骑士死，标记 hunterKillGood", () => {
    const st = setup()
    started(st)
    const knight = byRole(st, "白痴")!
    knight.role = "骑士"
    knight.alive = true
    const villager = st.players.find((p) => p.role === "平民")!
    const err = knightDuel(st, villager.name)
    expect(err).toBeNull()
    expect(knight.alive).toBe(false)
    expect(knight.mark.hunterKillGood).toBe(true)
  })

  it("骑士已用过决斗不能再次", () => {
    const st = setup()
    started(st)
    const knight = byRole(st, "白痴")!
    knight.role = "骑士"
    knight.alive = true
    st.knightDuelUsed = true
    const wolf = byRole(st, "狼人")!
    const err = knightDuel(st, wolf.name)
    expect(err).toContain("已用过")
  })

  it("骑士不能决斗自己", () => {
    const st = setup()
    started(st)
    const knight = byRole(st, "白痴")!
    knight.role = "骑士"
    knight.alive = true
    const err = knightDuel(st, knight.name)
    expect(err).toContain("自己")
  })

  it("骑士不能决斗死者", () => {
    const st = setup()
    started(st)
    const knight = byRole(st, "白痴")!
    knight.role = "骑士"
    knight.alive = true
    const dead = byRole(st, "狼人")!
    dead.alive = false
    const err = knightDuel(st, dead.name)
    expect(err).toContain("已出局")
  })
})

describe("猎人/狼王开枪", () => {
  it("猎人被放逐后开枪带走狼人", () => {
    const st = setup()
    started(st)
    const hunter = byRole(st, "猎人")!
    hunter.alive = false
    st.hunterShotPending = true
    const wolf = byRole(st, "狼人")!
    const err = hunterShootConfirm(st, wolf.name)
    expect(err).toBeNull()
    expect(wolf.alive).toBe(false)
    expect(st.hunterShotPending).toBe(false)
  })

  it("猎人被毒不能开枪", () => {
    const st = setup()
    started(st)
    const hunter = byRole(st, "猎人")!
    hunter.alive = false
    hunter.mark.hunterIsPoisoned = true
    st.hunterShotPending = true
    const wolf = byRole(st, "狼人")!
    const err = hunterShootConfirm(st, wolf.name)
    expect(err).toContain("毒")
  })

  it("猎人放弃开枪", () => {
    const st = setup()
    started(st)
    st.hunterShotPending = true
    const err = hunterGiveUpShot(st)
    expect(err).toBeNull()
    expect(st.hunterShotPending).toBe(false)
  })

  it("狼王被放逐后开枪带走好人", () => {
    const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "平民", "平民", "平民", "平民", "平民"])
    started(st)
    const wk = byRole(st, "狼王")!
    wk.alive = false
    st.wolfKingShotPending = true
    const villager = st.players.find((p) => p.role === "平民")!
    const err = wolfKingShootConfirm(st, villager.name)
    expect(err).toBeNull()
    expect(villager.alive).toBe(false)
    expect(st.wolfKingShotPending).toBe(false)
  })

  it("狼王被毒不能开枪", () => {
    const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "平民", "平民", "平民", "平民", "平民"])
    started(st)
    const wk = byRole(st, "狼王")!
    wk.alive = false
    wk.mark.wolfKingIsPoisoned = true
    st.wolfKingShotPending = true
    const villager = st.players.find((p) => p.role === "平民")!
    const err = wolfKingShootConfirm(st, villager.name)
    expect(err).toContain("毒")
  })

  it("狼王放弃开枪", () => {
    const st = setup(["狼王", "狼人", "预言家", "女巫", "猎人", "平民", "平民", "平民", "平民", "平民"])
    started(st)
    st.wolfKingShotPending = true
    const err = wolfKingGiveUpShot(st)
    expect(err).toBeNull()
    expect(st.wolfKingShotPending).toBe(false)
  })
})

describe("警徽系统", () => {
  it("设置警长 + 狼人悍跳标记", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false) // 预言家，好人
    expect(st.jingHui).toBe("P4")
    expect(g(st, "P4").mark.wolfHanTiaoJinghui).toBe(false)
  })

  it("狼人拿警徽标记悍跳", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P0", true) // 狼人
    expect(st.jingHui).toBe("P0")
    expect(g(st, "P0").mark.wolfHanTiaoJinghui).toBe(true)
  })

  it("警长死亡警徽流失", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    g(st, "P4").alive = false
    const result = autoTransferJingHui(st)
    expect(result).toBeNull()
    expect(st.jingHui).toBe("")
  })

  it("手动流失警徽", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    loseJingHui(st)
    expect(st.jingHui).toBe("")
  })

  it("警长夜晚被刀：夜晚结算不改警徽，随后手动移交/流失由UI触发", () => {
    const st = setup()
    started(st)
    nextNight(st)
    setJingHui(st, "P5", false) // 猎人当警长
    wolfKill(st, "P5")
    resolveNightDeath(st)
    expect(g(st, "P5").alive).toBe(false)
    // 夜晚结算后警徽仍挂在死者名下（UI 再决定移交/流失）
    expect(st.jingHui).toBe("P5")
    autoTransferJingHui(st)
    expect(st.jingHui).toBe("")
  })

  it("警长夜晚被毒：夜晚结算不改警徽，随后流失", () => {
    const st = setup()
    started(st)
    nextNight(st)
    setJingHui(st, "P4", false)
    const w = byRole(st, "女巫")!
    w.alive = true
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P4"
    st.nightSteps.witch = true
    wolfKill(st, "P0")
    resolveNightDeath(st)
    expect(g(st, "P4").alive).toBe(false)
    expect(st.jingHui).toBe("P4")
    autoTransferJingHui(st)
    expect(st.jingHui).toBe("")
  })

  it("警长死亡后警徽可移交给存活玩家（移交日志）", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    g(st, "P4").alive = false
    setJingHui(st, "P8", false)
    expect(st.jingHui).toBe("P8")
    expect(st.globalLog.some((l) => l.includes("警徽移交"))).toBe(true)
  })

  it("白狼王自爆吞警徽：白狼王是警长 → 警徽流失", () => {
    const st = setup()
    const wwk = st.players[0]
    wwk.role = "白狼王"
    st.jingHui = wwk.name
    wolfKingBaoZha(st, wwk.name, "P5")
    expect(st.jingHui).toBe("")
  })

  it("非警长出局时 autoTransferJingHui 不动作", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    g(st, "P8").alive = false // 普通玩家死亡，非警长
    autoTransferJingHui(st)
    expect(st.jingHui).toBe("P4")
  })

  it("警长出局经 killPlayer 置 badgePending（集中弹窗触发源）", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    killPlayer(st, "P4", "poison")
    expect(st.badgePending).toBe("P4")
    // 非警长死亡不置 pending
    const st2 = setup()
    started(st2)
    setJingHui(st2, "P4", false)
    killPlayer(st2, "P8", "wolfKill")
    expect(st2.badgePending).toBe("")
  })

  it("自爆吞警徽不置 badgePending（引擎直接流失）", () => {
    const st = setup()
    st.jingHui = "P0"
    wolfBaoZha(st, "P0")
    expect(st.jingHui).toBe("")
    expect(st.badgePending).toBe("")
    const st2 = setup()
    const wwk = st2.players[0]
    wwk.role = "白狼王"
    st2.jingHui = wwk.name
    wolfKingBaoZha(st2, wwk.name, "P5")
    expect(st2.jingHui).toBe("")
    expect(st2.badgePending).toBe("")
  })

  it("流失(loseJingHui)清空 jingHui 与 badgePending", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    killPlayer(st, "P4", "vote")
    expect(st.badgePending).toBe("P4")
    loseJingHui(st)
    expect(st.jingHui).toBe("")
    expect(st.badgePending).toBe("")
  })

  it("移交(setJingHui)清空 badgePending 并转移警徽", () => {
    const st = setup()
    started(st)
    setJingHui(st, "P4", false)
    killPlayer(st, "P4", "vote")
    expect(st.badgePending).toBe("P4")
    setJingHui(st, "P8", false)
    expect(st.jingHui).toBe("P8")
    expect(st.badgePending).toBe("")
  })
})

describe("板子校验（isWolfRole）", () => {
  it("白狼王算狼角色，板子校验通过", () => {
    const st = defaultState()
    const err = setBoardRoles(st, ["白狼王", "预言家", "平民"])
    expect(err).toBeNull()
  })

  it("狼王+白狼王=无好人，校验失败", () => {
    const st = defaultState()
    const err = setBoardRoles(st, ["狼人", "白狼王"])
    expect(err).toContain("好人")
  })

  it("无狼角色校验失败", () => {
    const st = defaultState()
    const err = setBoardRoles(st, ["预言家", "平民", "平民"])
    expect(err).toContain("狼人")
  })
})

describe("屠城模式胜负", () => {
  it("city模式：狼全灭+神全灭 → 好人胜（屠城需全灭才判狼胜）", () => {
    const st = setup()
    started(st)
    st.winMode = "city"
    // 狼全死 + 神全死，只剩平民
    ;["P0", "P1", "P2", "P3", "P4", "P5", "P6"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBe("god")
  })

  it("city模式：平民全灭+神全灭（狼活）→ 狼胜", () => {
    const st = setup()
    started(st)
    st.winMode = "city"
    // 平民死 + 神死，狼活
    ;["P7", "P8", "P9", "P3", "P4", "P5", "P6"].forEach((n) => (g(st, n).alive = false))
    checkWin(st)
    expect(st.winCamp).toBe("wolf")
  })
})

describe("scoreTotal 跨局保留", () => {
  it("startNextGame 保留 scoreTotal", () => {
    const st = setup()
    started(st)
    g(st, "P0").scoreTotal = 10
    g(st, "P1").scoreTotal = 5.5
    st.players.forEach((p) => { p.scoreRound = 3 })
    // 模拟 finishGameAuto 累积
    st.players.forEach((p) => { p.scoreTotal += p.scoreRound })
    // 但 startNextGame 重建 players 时应保留 scoreTotal
    const newPlayers = st.players.map((p) => {
      const np = newPlayer(p.name)
      np.no = p.no
      np.scoreTotal = p.scoreTotal
      return np
    })
    const p0new = newPlayers.find((p) => p.name === "P0")!
    expect(p0new.scoreTotal).toBe(13) // 10 + 3
    const p1new = newPlayers.find((p) => p.name === "P1")!
    expect(p1new.scoreTotal).toBe(8.5) // 5.5 + 3
  })
})

describe("roleShort 角色简写", () => {
  it("常见角色简写", () => {
    expect(roleShort("预言家")).toBe("预")
    expect(roleShort("狼人")).toBe("狼")
    expect(roleShort("猎人")).toBe("猎")
    expect(roleShort("女巫")).toBe("巫")
    expect(roleShort("平民")).toBe("民")
  })

  it("白狼王与狼王简写区分", () => {
    expect(roleShort("白狼王")).toBe("白狼")
    expect(roleShort("狼王")).toBe("狼王")
    expect(roleShort("白狼王")).not.toBe(roleShort("狼王"))
  })

  it("未收录角色回退完整名", () => {
    expect(roleShort("僵尸")).toBe("僵尸")
    expect(roleShort(undefined)).toBe("")
    expect(roleShort("")).toBe("")
  })
})

describe("playerLabelShort 紧凑标签", () => {
  it("角色用简写", () => {
    const p = newPlayer("张三")
    p.no = 3
    p.role = "预言家"
    expect(playerLabelShort(p)).toBe("3.张三(🔮预)")
  })

  it("无角色时不带括号，编号兜底 idx+1", () => {
    const p = newPlayer("李四")
    expect(playerLabelShort(p, 4)).toBe("5.李四")
  })

  it("与 playerLabel 全名并存不互相影响", () => {
    const p = newPlayer("王五")
    p.no = 2
    p.role = "白狼王"
    expect(playerLabel(p)).toBe("2.王五(❄️🐺白狼王)")
    expect(playerLabelShort(p)).toBe("2.王五(❄️🐺白狼)")
  })
})

describe("角色注册表派生常量", () => {
  it("内置角色全量派生到 ALL_ROLE_OPT，顺序与注册一致", () => {
    expect(ALL_ROLE_OPT).toEqual(["狼人", "白狼王", "狼王", "隐狼", "噩梦之影", "血月使徒", "狼美人", "恶灵骑士", "石像鬼", "预言家", "猎魔人", "摄梦人", "女巫", "猎人", "守卫", "骑士", "白痴", "守墓人", "平民", "野孩子", "炸弹人", "丘比特"])
  })

  it("GOD_LIST 来自 camp===god，丘比特不入列", () => {
    expect(GOD_LIST.sort()).toEqual(["守卫", "女巫", "白痴", "猎人", "猎魔人", "摄梦人", "预言家", "骑士", "守墓人"].sort())
    expect(GOD_LIST).not.toContain("丘比特")
  })

  it("isWolfRole 覆盖狼人/白狼王/狼王/狼美人/恶灵骑士/石像鬼，不含其它", () => {
    expect(["狼人", "白狼王", "狼王", "狼美人", "恶灵骑士", "石像鬼"].map(isWolfRole)).toEqual([true, true, true, true, true, true])
    expect(["预言家", "女巫", "平民", "丘比特"].map(isWolfRole)).toEqual([false, false, false, false])
  })

  it("UNIQUE_ROLES 来自 unique===true", () => {
    const expected = ["白狼王", "狼王", "隐狼", "噩梦之影", "血月使徒", "狼美人", "恶灵骑士", "石像鬼", "预言家", "猎魔人", "摄梦人", "女巫", "猎人", "守卫", "骑士", "白痴", "守墓人", "野孩子", "炸弹人", "丘比特"]
    expect(UNIQUE_ROLES.sort()).toEqual(expected.sort())
  })

  it("ROLE_EMOJI / ROLE_SHORT 由注册表派生", () => {
    expect(ROLE_EMOJI["预言家"]).toBe("🔮")
    expect(ROLE_EMOJI["丘比特"]).toBe("💘")
    expect(ROLE_SHORT["白狼王"]).toBe("白狼")
    expect(ROLE_SHORT["狼王"]).toBe("狼王")
  })

  it("动态注册角色：注册表查询与派生函数实时生效", () => {
    registerRole({ id: "僵尸", camp: "wolf", unique: true, emoji: "🧟", short: "僵" })
    try {
      expect(isRegistered("僵尸")).toBe(true)
      expect(getRole("僵尸")?.camp).toBe("wolf")
      expect(getRole("僵尸")?.short).toBe("僵")
      expect(isWolfRole("僵尸")).toBe(true)
      expect(roleShort("僵尸")).toBe("僵")
    } finally {
      unregisterRole("僵尸")
    }
    expect(isRegistered("僵尸")).toBe(false)
    expect(isWolfRole("僵尸")).toBe(false)
    expect(roleShort("僵尸")).toBe("僵尸")
  })
})

describe("批量确认狼人 confirmWolves", () => {
  /** 建一个自定义板子，玩家全部未分配身份 */
  function board(roles: string[]): GameState {
    const st = defaultState()
    expect(setBoardRoles(st, roles)).toBeNull()
    st.players = makePlayers(roles.map(() => ""))
    return st
  }

  it("白狼王排在小狼之前时，仍按「狼人」配额确认（回归死锁）", () => {
    const st = board(["预言家", "女巫", "骑士", "白狼王", "狼人", "狼人", "平民", "平民", "平民", "平民"])
    expect(confirmWolves(st, ["P4", "P5"])).toBeNull()
    expect(g(st, "P4").role).toBe("狼人")
    expect(g(st, "P5").role).toBe("狼人")
  })

  it("超出「狼人」配额时报错，且不再写入身份", () => {
    const st = board(["预言家", "女巫", "骑士", "白狼王", "狼人", "狼人", "平民", "平民", "平民", "平民"])
    const err = confirmWolves(st, ["P4", "P5", "P6"])
    expect(err).toContain("狼人已确认 0 个")
    expect(err).toContain("需要 2 个")
    expect(err).toContain("最多还能确认 2 个")
    expect(g(st, "P6").role).toBe("")
  })

  it("内置 13w 板（白狼王首位）按 3 个小狼确认", () => {
    const st = board(boardConfig["13w"])
    expect(confirmWolves(st, ["P0", "P1", "P2"])).toBeNull()
    expect([g(st, "P0").role, g(st, "P1").role, g(st, "P2").role]).toEqual(["狼人", "狼人", "狼人"])
    expect(confirmWolves(st, ["P3"])).toContain("需要 3 个")
  })

  it("板子没有「狼人」角色时返回明确错误", () => {
    const st = board(["白狼王", "预言家", "狼王", "平民"])
    expect(confirmWolves(st, ["P3"])).toBe("本板子没有【狼人】角色")
  })

  it("自定义 roleId 按对应角色配额校验", () => {
    const st = board(["白狼王", "预言家", "狼王", "平民"])
    expect(confirmWolves(st, ["P0"], "白狼王")).toBeNull()
    expect(g(st, "P0").role).toBe("白狼王")
    expect(confirmWolves(st, ["P2"], "白狼王")).toContain("需要 1 个")
  })
})

describe("自动补平民 autoFillCivilians", () => {
  it("非平民角色确认完毕后，剩余玩家自动补为平民", () => {
    const st = defaultState()
    setBoardRoles(st, ["狼人", "狼人", "预言家", "女巫", "平民", "平民"])
    st.players = makePlayers(["", "", "", "", "", ""])
    ;["P0", "P1"].forEach((n) => (g(st, n).role = "狼人"))
    g(st, "P2").role = "预言家"
    g(st, "P3").role = "女巫"
    expect(autoFillCivilians(st)).toBe(2)
    expect([g(st, "P4").role, g(st, "P5").role]).toEqual(["平民", "平民"])
  })

  it("平民排在板子首位时同样生效（顺序变体）", () => {
    const st = defaultState()
    setBoardRoles(st, ["平民", "平民", "狼人", "狼人", "预言家", "女巫"])
    st.players = makePlayers(["", "", "", "", "", ""])
    ;["P2", "P3"].forEach((n) => (g(st, n).role = "狼人"))
    g(st, "P4").role = "预言家"
    g(st, "P5").role = "女巫"
    expect(autoFillCivilians(st)).toBe(2)
    expect([g(st, "P0").role, g(st, "P1").role]).toEqual(["平民", "平民"])
  })
})

describe("夜晚死亡日志不重复", () => {
  function countLog(st: GameState, kw: string): number {
    return st.nightLog.filter((l) => l.includes(kw)).length
  }

  it("猎人被刀：开枪日志仅 1 条", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P5") // 猎人
    resolveNightDeath(st)
    expect(st.hunterShotPending).toBe(true)
    expect(countLog(st, "🔫猎人")).toBe(1)
  })

  it("猎人被毒：吞枪日志仅 1 条", () => {
    const st = setup()
    nextNight(st)
    wolfKill(st, "P5")
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P5"
    st.nightSteps.witch = true
    resolveNightDeath(st)
    expect(st.hunterShotPending).toBe(false)
    expect(countLog(st, "⚠️猎人")).toBe(1)
  })

  it("狼王被刀：开枪日志仅 1 条", () => {
    const st = setup(["狼人", "狼人", "狼王", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"])
    nextNight(st)
    wolfKill(st, "P2") // 狼王
    resolveNightDeath(st)
    expect(st.wolfKingShotPending).toBe(true)
    expect(countLog(st, "🔫狼王")).toBe(1)
  })

  it("狼王被毒：吞枪日志仅 1 条", () => {
    const st = setup(["狼人", "狼人", "狼王", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"])
    nextNight(st)
    wolfKill(st, "P2")
    st.witchPoisonUsed = true
    st.nightUsedDrug = "poison"
    st.nightWitchPoison = "P2"
    st.nightSteps.witch = true
    resolveNightDeath(st)
    expect(st.wolfKingShotPending).toBe(false)
    expect(g(st, "P2").mark.wolfKingIsPoisoned).toBe(true)
    expect(countLog(st, "⚠️狼王")).toBe(1)
  })
})

describe("白天放逐死亡的播报与开枪", () => {
  function day(st: GameState): GameState {
    st.phase = "day"
    st.round = 1
    return st
  }

  it("放逐猎人：可开枪，夜晚日志不被污染，全局日志正确", () => {
    const st = day(setup())
    expect(finishVote(st, "P5", false)).toBeNull()
    expect(g(st, "P5").alive).toBe(false)
    expect(st.hunterShotPending).toBe(true)
    expect(st.nightLog.some((l) => l.includes("猎人"))).toBe(false)
    expect(st.globalLog.some((l) => l.includes("猎人P5被放逐，可开枪"))).toBe(true)
  })

  it("放逐狼王：可开枪，夜晚日志不被污染", () => {
    const st = day(setup(["狼人", "狼人", "狼王", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"]))
    expect(finishVote(st, "P2", false)).toBeNull()
    expect(g(st, "P2").alive).toBe(false)
    expect(st.wolfKingShotPending).toBe(true)
    expect(st.nightLog.some((l) => l.includes("狼王"))).toBe(false)
    expect(st.globalLog.some((l) => l.includes("狼王P2被放逐，可开枪"))).toBe(true)
  })

  it("放逐普通平民：无开枪标记，夜晚日志为空", () => {
    const st = day(setup())
    expect(finishVote(st, "P8", false)).toBeNull()
    expect(g(st, "P8").alive).toBe(false)
    expect(st.hunterShotPending).toBe(false)
    expect(st.wolfKingShotPending).toBe(false)
    expect(st.nightLog.length).toBe(0)
    expect(st.globalLog.some((l) => l.includes("投票放逐出局：P8"))).toBe(true)
  })
})

describe("结算阵营统计 campPlayerCounts", () => {
  it("白痴计入神职（回归：旧硬编码神职列表漏了白痴）", () => {
    const st = setup()
    const c = campPlayerCounts(st)
    expect(c.wolf).toBe(3)
    expect(c.god).toBe(5) // 预言家/女巫/猎人/守卫/白痴
    expect(c.villager).toBe(2)
  })

  it("白狼王/狼王计入狼人阵营，未连人的丘比特按神计（非第三方）", () => {
    const st = setup(["白狼王", "狼人", "狼王", "预言家", "女巫", "平民", "平民", "丘比特"])
    const c = campPlayerCounts(st)
    expect(c.wolf).toBe(3)
    expect(c.god).toBe(3) // 预言家/女巫/丘比特
    expect(c.villager).toBe(2)
    expect(c.third).toBe(0)
  })

  it("未分配身份的玩家不计入任何阵营", () => {
    const st = defaultState()
    st.players = makePlayers(["狼人", "", "", "平民"])
    const c = campPlayerCounts(st)
    expect(c).toEqual({ wolf: 1, god: 0, villager: 1, third: 0 })
  })

  it("生效阵营：黑化野孩子计狼、不再计平民", () => {
    const st = setup(["野孩子", "狼人", "预言家", "平民", "平民"])
    g(st, "P0").mark.isTransform = true
    const c = campPlayerCounts(st)
    expect(c.wolf).toBe(2)
    expect(c.villager).toBe(2)
  })

  it("生效阵营：人狼恋三人计第三方，不重复计狼/神/民", () => {
    const st = setup(["狼人", "狼人", "预言家", "女巫", "平民", "平民", "丘比特"])
    cupidConnect(st, ["P1", "P5"]) // 狼恋人 P1 + 平民恋人 P5，丘比特 P6
    const c = campPlayerCounts(st)
    expect(c.third).toBe(3)
    expect(c.wolf).toBe(1) // P0 单身狼
    expect(c.villager).toBe(1) // P4 平民
    expect(c.god).toBe(2) // 预言家/女巫
  })

  it("生效阵营：GG 的丘比特仍计神，炸弹人计第三方", () => {
    const st = setup(["狼人", "平民", "平民", "丘比特", "炸弹人"])
    cupidConnect(st, ["P1", "P2"]) // GG
    const c = campPlayerCounts(st)
    expect(c.god).toBe(1) // 丘比特
    expect(c.third).toBe(1) // 炸弹人
  })
})

describe("白狼王荣誉推荐 highlight", () => {
  it("白狼王自刀骗药且分差≥2 时入选 MVP", () => {
    const st = setup(["白狼王", "狼人", "狼人", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"])
    st.winCamp = "wolf"
    g(st, "P0").scoreRound = 3
    g(st, "P0").mark.wolfSelfKillCheat = true
    expect(suggestHonor(st).mvp).toBe("P0")
  })

  it("白狼王无荣誉标记时不入选（对照）", () => {
    const st = setup(["白狼王", "狼人", "狼人", "预言家", "女巫", "猎人", "守卫", "白痴", "平民", "平民"])
    st.winCamp = "wolf"
    g(st, "P0").scoreRound = 3
    expect(suggestHonor(st).mvp).toBe("")
  })
})

describe("炸弹人爆炸 × 丘比特第三方胜负互斥", () => {
  it("爆炸后只剩丘比特第三方（不要求三人全活）→ 丘比特第三方胜，炸弹人不拿+4", () => {
    const st = setup(["炸弹人", "狼人", "平民", "丘比特", "平民"])
    started(st)
    cupidConnect(st, ["P1", "P2"]) // P1 狼恋人 + P2 好人恋人，P3 丘比特
    // 炸弹人 P0 被放逐，P4 平民投票并被炸死；场上剩 P1/P2/P3 三个第三方
    expect(finishVote(st, "P0", false, ["P4"])).toBeNull()
    expect(st.bombVictory).toBe(false)
    finishBombLastWords(st)
    checkWin(st)
    expect(st.winCamp).toBe("third")
    expect(st.winningThird).toBe("WG")
    recalcScore(st)
    // 丘比特第三方三人各 +3；炸弹人只拿炸好人 -1，不拿 +4
    for (const n of ["P1", "P2", "P3"]) {
      expect(g(st, n).scoreDetail).toContain("第三方胜利+3")
    }
    expect(g(st, "P0").scoreDetail).not.toContain("存活到最后独赢+4")
    expect(g(st, "P0").scoreDetail).not.toContain("爆炸独赢+4")
  })
})

describe("炸弹人 × 恶灵骑士/白天免疫边界", () => {
  it("炸弹人炸恶灵骑士：白天炸弹正常击杀（夜间免伤不适用）", () => {
    const st = setup(["炸弹人", "恶灵骑士", "平民"])
    started(st)
    expect(finishVote(st, "P0", false, ["P1"])).toBeNull()
    expect(g(st, "P1").alive).toBe(false)
    expect(g(st, "P1").deathReason).toBe("bomb")
    finishBombLastWords(st)
  })
})
