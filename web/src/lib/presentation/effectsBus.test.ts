import { describe, expect, it } from "vitest";
import type { PlayerEvent } from "../protocol/generated/PlayerEvent";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import { ALL_SEATS } from "../protocol/seats";
import {
  buildPiltoverImpactFrame,
  createPresentationEffectsBus,
  registerPiltoverImpactSubscriber,
  type EffectsBusMessage,
  type PiltoverImpactFrame,
} from "./effectsBus";
import {
  mapPlayerEventToSemanticEvent,
  type SemanticGameEvent,
  type SemanticMappingContext,
} from "./semanticEvents";

function makeSeats(): [SeatInfo, SeatInfo, SeatInfo, SeatInfo] {
  return ALL_SEATS.map((seat, idx) => ({
    seat,
    kind: idx === 0 ? "Human" : "Ai",
    nickname: `玩家 ${idx + 1}`,
    connected: true,
    ai_assisted: false,
    ai_difficulty: idx === 0 ? null : "Strong",
    ai_style: idx === 0 ? null : "Balanced",
    persona_id: null,
    mood: null,
    voice_pack_id: idx === 2 ? "arcane-hero-2" : null,
  })) as [SeatInfo, SeatInfo, SeatInfo, SeatInfo];
}

const ctx: SemanticMappingContext = {
  viewer: "East",
  seats: makeSeats(),
  wallRemaining: 30,
};

function toSemantic(event: PlayerEvent): SemanticGameEvent {
  return mapPlayerEventToSemanticEvent(event, ctx);
}

describe("PresentationEffectsBus", () => {
  it("supports multiple subscribers including v1 Piltover impact frame and v2 Cut-in / big-fan hook", () => {
    const bus = createPresentationEffectsBus();
    const piltoverFrames: PiltoverImpactFrame[] = [];
    let clearCount = 0;

    const unsubPiltover = registerPiltoverImpactSubscriber(bus, {
      onImpact: (frame) => piltoverFrames.push(frame),
      onClear: () => {
        clearCount += 1;
      },
    });

    const cutIns: Array<{ fan: number | null; voicePackId: string | null }> =
      [];
    const unsubV2 = bus.subscribe((msg: EffectsBusMessage) => {
      if (
        msg.type === "semantic_event" &&
        msg.event.type === "HandSettled" &&
        (msg.event.totalFan ?? 0) >= 4
      ) {
        cutIns.push({
          fan: msg.event.totalFan,
          voicePackId: msg.event.voicePackId,
        });
      }
    });

    // AddedKongAttempted must NOT trigger a big kong impact frame
    bus.emit(
      toSemantic({
        seq: 10,
        kind: { AddedKongAttempted: { seat: "West", tile: 27 } },
      }),
    );
    expect(piltoverFrames).toHaveLength(0);

    // MeldDeclared(AddedKong) triggers 补杠！ Piltover frame
    bus.emit(
      toSemantic({
        seq: 11,
        kind: {
          MeldDeclared: {
            seat: "West",
            meld: { AddedKong: { tile: 27, from_seat: "South", seq: 11 } },
            kong_score_deltas: [-1, -1, 3, -1],
          },
        },
      }),
      { durationMs: 700, skippable: false },
    );
    expect(piltoverFrames).toHaveLength(1);
    expect(piltoverFrames[0]).toMatchObject({
      kind: "kong",
      label: "补杠！",
      sublabel: "对门 · 玩家 3 · 东 · +3 杠分",
      speedlines: true,
      skewDeg: -7,
      dampedShake: true,
      warmFlash: true,
      seats: ["West"],
      durationMs: 700,
      skippable: false,
    });

    // Big-fan HandSettled triggers both Piltover frame and v2 Cut-in subscriber
    bus.emit(
      toSemantic({
        seq: 12,
        kind: {
          HandSettled: {
            settlement: {
              wind_round: "East",
              hand_number: 1,
              dealer_streak: 0,
              dealer: "East",
              outcome: {
                Win: {
                  discarder: null,
                  winning_tile: 31,
                  winners: [
                    {
                      seat: "West",
                      win_kind: "Tsumo",
                      total_fan: 4,
                      base_points: 16,
                      items: [{ code: "QingYiSe", label: "清一色", fan: 4 }],
                    },
                  ],
                },
              },
              kong_transfers: [],
              score_deltas: [-8, -8, 24, -8],
              new_scores: [-8, -8, 24, -8],
              revealed_hands: [
                { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
                { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
                { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
                { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
              ],
            },
          },
        },
      }),
      { durationMs: 1100, skippable: true },
    );
    expect(piltoverFrames).toHaveLength(2);
    expect(piltoverFrames[1]).toMatchObject({
      kind: "hu",
      label: "自摸！",
      sublabel: "对门 · 玩家 3 · 4 番 · 中",
      seats: ["West"],
      skippable: true,
    });
    expect(cutIns).toEqual([{ fan: 4, voicePackId: "arcane-hero-2" }]);

    bus.clear();
    expect(clearCount).toBe(1);

    unsubPiltover();
    unsubV2();
    bus.emit(
      toSemantic({
        seq: 13,
        kind: {
          MeldDeclared: {
            seat: "South",
            meld: { Pon: { tile: 0, from_seat: "East", seq: 13 } },
            kong_score_deltas: null,
          },
        },
      }),
    );
    expect(piltoverFrames).toHaveLength(2);
  });

  it("respects setReducedEffects(true) to suppress damped shake and warm flash while preserving stamp", () => {
    const bus = createPresentationEffectsBus();
    const frames: PiltoverImpactFrame[] = [];
    registerPiltoverImpactSubscriber(bus, {
      onImpact: (frame) => frames.push(frame),
    });

    bus.setReducedEffects(true);
    expect(bus.getReducedEffects()).toBe(true);

    bus.emit(
      toSemantic({
        seq: 20,
        kind: {
          MeldDeclared: {
            seat: "South",
            meld: { Pon: { tile: 12, from_seat: "East", seq: 20 } },
            kong_score_deltas: null,
          },
        },
      }),
    );

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "pon",
      tier: 1,
      emblemKey: "pon",
      label: "碰！",
      sublabel: "下家 · 玩家 2 · 四条",
      speedlines: false,
      particles: false,
      darkBackdrop: false,
      dampedShake: false,
      warmFlash: false,
      reducedEffects: true,
      seats: ["South"],
    });
  });

  it("formats 一炮多响 single combined stamp, 抢杠胡！, and 荒庄 frames", () => {
    const multiRon = toSemantic({
      seq: 30,
      kind: {
        HandSettled: {
          settlement: {
            wind_round: "East",
            hand_number: 1,
            dealer_streak: 0,
            dealer: "East",
            outcome: {
              Win: {
                discarder: "East",
                winning_tile: 9,
                winners: [
                  {
                    seat: "South",
                    win_kind: "Ron",
                    total_fan: 1,
                    base_points: 2,
                    items: [{ code: "DuanYao", label: "断幺", fan: 1 }],
                  },
                  {
                    seat: "North",
                    win_kind: "Ron",
                    total_fan: 2,
                    base_points: 4,
                    items: [{ code: "PengPeng", label: "碰碰胡", fan: 2 }],
                  },
                ],
              },
            },
            kong_transfers: [],
            score_deltas: [-6, 2, 0, 4],
            new_scores: [-6, 2, 0, 4],
            revealed_hands: [
              { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
              { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
              { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
              { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
            ],
          },
        },
      },
    });
    const multiFrame = buildPiltoverImpactFrame(multiRon, {
      id: 1,
      reducedEffects: false,
    });
    expect(multiFrame).toMatchObject({
      kind: "multi_ron",
      label: "一炮多响！",
      seats: ["South", "North"],
      speedlines: true,
      dampedShake: true,
      warmFlash: true,
    });

    const robKong = toSemantic({
      seq: 31,
      kind: {
        HandSettled: {
          settlement: {
            wind_round: "East",
            hand_number: 1,
            dealer_streak: 0,
            dealer: "East",
            outcome: {
              Win: {
                discarder: "West",
                winning_tile: 27,
                winners: [
                  {
                    seat: "East",
                    win_kind: "RobKongHu",
                    total_fan: 2,
                    base_points: 4,
                    items: [{ code: "RobKongHu", label: "抢杠胡", fan: 1 }],
                  },
                ],
              },
            },
            kong_transfers: [],
            score_deltas: [12, 0, -12, 0],
            new_scores: [12, 0, -12, 0],
            revealed_hands: [
              { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
              { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
              { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
              { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
            ],
          },
        },
      },
    });
    const robFrame = buildPiltoverImpactFrame(robKong, {
      id: 2,
      reducedEffects: false,
    });
    expect(robFrame).toMatchObject({
      kind: "rob_kong",
      label: "抢杠胡！",
      sublabel: "自家 · 玩家 1 · 2 番 · 东",
      seats: ["East"],
    });

    const viewerlessWin = mapPlayerEventToSemanticEvent(
      {
        seq: 33,
        kind: {
          HandSettled: {
            settlement: {
              wind_round: "East",
              hand_number: 1,
              dealer_streak: 0,
              dealer: "East",
              outcome: {
                Win: {
                  discarder: "West",
                  winning_tile: 27,
                  winners: [
                    {
                      seat: "East",
                      win_kind: "Ron",
                      total_fan: 2,
                      base_points: 4,
                      items: [{ code: "DuiDuiHu", label: "对对胡", fan: 2 }],
                    },
                  ],
                },
              },
              kong_transfers: [],
              score_deltas: [12, 0, -12, 0],
              new_scores: [12, 0, -12, 0],
              revealed_hands: [
                { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
                { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
                { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
                { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
              ],
            },
          },
        },
      },
      { viewer: null, seats: null, wallRemaining: 30 },
    );
    const viewerlessFrame = buildPiltoverImpactFrame(viewerlessWin, {
      id: 4,
      reducedEffects: false,
    });
    expect(viewerlessFrame?.sublabel).toBe("1号位 · 2 番 · 东");
    expect(viewerlessFrame?.sublabel).not.toMatch(/东座|南座|西座|北座/);

    const drawGame = toSemantic({
      seq: 32,
      kind: {
        HandSettled: {
          settlement: {
            wind_round: "East",
            hand_number: 1,
            dealer_streak: 0,
            dealer: "East",
            outcome: "DrawGame",
            kong_transfers: [],
            score_deltas: [0, 0, 0, 0],
            new_scores: [0, 0, 0, 0],
            revealed_hands: [
              { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
              { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
              { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
              { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
            ],
          },
        },
      },
    });
    const drawFrame = buildPiltoverImpactFrame(drawGame, {
      id: 3,
      reducedEffects: false,
    });
    expect(drawFrame).toMatchObject({
      kind: "draw_game",
      tier: 1,
      emblemKey: "draw_game",
      label: "荒庄",
      speedlines: false,
      particles: false,
      darkBackdrop: false,
      dampedShake: false,
      warmFlash: false,
      reducedEffects: false,
      actorCutIn: { mode: "none" },
      seats: [],
    });
  });

  it("maps all 9 calligraphy emblem keys and 3-tier Hu intensity scaling (0-1 / 2-3 / 4封顶 or 抢杠胡 or 一炮多响)", () => {
    const seats = makeSeats();
    seats[1] = {
      ...seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Smug",
    };
    const personaCtx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 20,
    };

    const makeWinEvent = (
      winKind: "Tsumo" | "Ron" | "RobKongHu",
      totalFan: number,
      winnerSeat: "East" | "South" = "South",
    ): SemanticGameEvent =>
      mapPlayerEventToSemanticEvent(
        {
          seq: 100,
          kind: {
            HandSettled: {
              settlement: {
                wind_round: "East",
                hand_number: 1,
                dealer_streak: 0,
                dealer: "East",
                outcome: {
                  Win: {
                    discarder: winKind === "Tsumo" ? null : "West",
                    winning_tile: 31,
                    winners: [
                      {
                        seat: winnerSeat,
                        win_kind: winKind,
                        total_fan: totalFan,
                        base_points: Math.pow(2, totalFan),
                        items: [],
                      },
                    ],
                  },
                },
                kong_transfers: [],
                score_deltas: [0, 0, 0, 0],
                new_scores: [0, 0, 0, 0],
                revealed_hands: [
                  { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
                  { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
                  { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
                  { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
                ],
              },
            },
          },
        },
        personaCtx,
      );

    // Meld emblem keys & tier 1
    const exposedKong = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 101,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { ExposedKong: { tile: 0, from_seat: "East", seq: 101 } },
              kong_score_deltas: [-3, 3, 0, 0],
            },
          },
        },
        personaCtx,
      ),
      { id: 1, reducedEffects: false },
    );
    expect(exposedKong).toMatchObject({
      tier: 1,
      emblemKey: "exposed_kong",
      durationMs: 700,
      particles: true,
      darkBackdrop: false,
    });

    const addedKong = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 102,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { AddedKong: { tile: 0, from_seat: "East", seq: 102 } },
              kong_score_deltas: [-1, 3, -1, -1],
            },
          },
        },
        personaCtx,
      ),
      { id: 2, reducedEffects: false },
    );
    expect(addedKong).toMatchObject({
      tier: 1,
      emblemKey: "added_kong",
    });

    // Hu 0 番 & 1 番 -> tier 1
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Ron", 0), {
        id: 3,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 1,
      emblemKey: "hu_ron",
      darkBackdrop: false,
      particles: true,
      durationMs: 1100,
      skippable: true,
    });
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Tsumo", 1), {
        id: 4,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 1,
      emblemKey: "hu_zimo",
      darkBackdrop: false,
    });

    // Hu 2 番 & 3 番 -> tier 2
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Ron", 2), {
        id: 5,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 2,
      emblemKey: "hu_ron",
      darkBackdrop: false,
      particles: true,
    });
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Tsumo", 3), {
        id: 6,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 2,
      emblemKey: "hu_zimo",
      darkBackdrop: false,
    });

    // Hu 4 番封顶 -> tier 3 + darkBackdrop
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Tsumo", 4), {
        id: 7,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 3,
      emblemKey: "hu_zimo",
      darkBackdrop: true,
      particles: true,
      warmFlash: true,
      dampedShake: true,
    });

    // RobKongHu even at 1 番 -> tier 3 + rob_kong emblem
    expect(
      buildPiltoverImpactFrame(makeWinEvent("RobKongHu", 1), {
        id: 8,
        reducedEffects: false,
      }),
    ).toMatchObject({
      tier: 3,
      emblemKey: "rob_kong",
      darkBackdrop: true,
    });

    // Tier 3 under reducedEffects suppresses flash/shake/particles/speedlines/darkBackdrop
    expect(
      buildPiltoverImpactFrame(makeWinEvent("Tsumo", 4), {
        id: 9,
        reducedEffects: true,
      }),
    ).toMatchObject({
      tier: 3,
      emblemKey: "hu_zimo",
      darkBackdrop: false,
      particles: false,
      speedlines: false,
      warmFlash: false,
      dampedShake: false,
      reducedEffects: true,
    });
  });

  it("selects AI persona Cut-in, human/AI 托管 nameplate banner, and multi-ron badges without leaking portraits", () => {
    const seats = makeSeats();
    seats[0] = {
      ...seats[0],
      kind: "Human",
      nickname: "小林",
      ai_assisted: false,
      persona_id: null,
      mood: null,
    };
    seats[1] = {
      ...seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Tilted",
    };
    seats[2] = {
      ...seats[2],
      kind: "Ai",
      nickname: "小晚",
      persona_id: "TeaSarcasm",
      mood: null,
    };
    seats[3] = {
      ...seats[3],
      kind: "Human",
      nickname: "阿华",
      ai_assisted: true,
      persona_id: null,
      mood: null,
    };
    const tableCtx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 18,
    };

    // AI with explicit mood -> ai_portrait with accentHex
    const aiFrame = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 200,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { Pon: { tile: 10, from_seat: "East", seq: 200 } },
              kong_score_deltas: null,
            },
          },
        },
        tableCtx,
      ),
      { id: 1, reducedEffects: false },
    );
    expect(aiFrame?.actorCutIn).toEqual({
      mode: "ai_portrait",
      seat: "South",
      personaId: "QuickHothead",
      mood: "Tilted",
      displayName: "下家 · 大川",
      accentColor: "#E85D3F",
    });

    // AI with null mood -> falls back to persona initialMood ("Mocking" for TeaSarcasm)
    const aiFallbackMood = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 201,
          kind: {
            MeldDeclared: {
              seat: "West",
              meld: { Pon: { tile: 11, from_seat: "South", seq: 201 } },
              kong_score_deltas: null,
            },
          },
        },
        tableCtx,
      ),
      { id: 2, reducedEffects: false },
    );
    expect(aiFallbackMood?.actorCutIn).toEqual({
      mode: "ai_portrait",
      seat: "West",
      personaId: "TeaSarcasm",
      mood: "Mocking",
      displayName: "对门 · 小晚",
      accentColor: "#3DB88E",
    });

    // Self human player -> human_banner with isSelf=true, aiAssisted=false
    const selfHumanFrame = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 202,
          kind: {
            MeldDeclared: {
              seat: "East",
              meld: { Pon: { tile: 12, from_seat: "North", seq: 202 } },
              kong_score_deltas: null,
            },
          },
        },
        tableCtx,
      ),
      { id: 3, reducedEffects: false },
    );
    expect(selfHumanFrame?.actorCutIn).toEqual({
      mode: "human_banner",
      seat: "East",
      displayName: "自家 · 小林",
      isSelf: true,
      aiAssisted: false,
    });

    // Human under AI 托管 (even if persona_id were defensively present) -> human_banner, NEVER ai_portrait
    const assistedHumanEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 203,
        kind: {
          MeldDeclared: {
            seat: "North",
            meld: { Pon: { tile: 13, from_seat: "West", seq: 203 } },
            kong_score_deltas: null,
          },
        },
      },
      tableCtx,
    );
    const assistedHumanFrame = buildPiltoverImpactFrame(
      {
        ...assistedHumanEvent,
        actor: {
          ...assistedHumanEvent.actor!,
          personaId: "TiltedMaster",
        },
      },
      { id: 4, reducedEffects: false },
    );
    expect(assistedHumanFrame?.actorCutIn).toEqual({
      mode: "human_banner",
      seat: "North",
      displayName: "上家 · 阿华",
      isSelf: false,
      aiAssisted: true,
    });

    // Multi-Ron with 1 AI winner + 1 human (AI 托管) winner -> mode: "multi_ron", tier 3, never stacked banners
    const multiRonFrame = buildPiltoverImpactFrame(
      mapPlayerEventToSemanticEvent(
        {
          seq: 204,
          kind: {
            HandSettled: {
              settlement: {
                wind_round: "East",
                hand_number: 1,
                dealer_streak: 0,
                dealer: "East",
                outcome: {
                  Win: {
                    discarder: "East",
                    winning_tile: 5,
                    winners: [
                      {
                        seat: "South",
                        win_kind: "Ron",
                        total_fan: 1,
                        base_points: 2,
                        items: [],
                      },
                      {
                        seat: "North",
                        win_kind: "Ron",
                        total_fan: 1,
                        base_points: 2,
                        items: [],
                      },
                    ],
                  },
                },
                kong_transfers: [],
                score_deltas: [-4, 2, 0, 2],
                new_scores: [-4, 2, 0, 2],
                revealed_hands: [
                  { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
                  { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
                  { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
                  { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
                ],
              },
            },
          },
        },
        tableCtx,
      ),
      { id: 5, reducedEffects: false },
    );
    expect(multiRonFrame).toMatchObject({
      tier: 3,
      emblemKey: "multi_ron",
      darkBackdrop: true,
      actorCutIn: {
        mode: "multi_ron",
        winners: [
          {
            seat: "South",
            displayName: "下家 · 大川",
            seatKind: "Ai",
            aiAssisted: false,
            personaId: "QuickHothead",
            mood: "Tilted",
            accentColor: "#E85D3F",
          },
          {
            seat: "North",
            displayName: "上家 · 阿华",
            seatKind: "Human",
            aiAssisted: true,
            personaId: null,
            mood: null,
            accentColor: null,
          },
        ],
      },
    });
  });

  it("strictly hides tile name on opponent ConcealedKong while showing it on self ConcealedKong", () => {
    const seats = makeSeats();
    seats[2] = {
      ...seats[2],
      kind: "Ai",
      nickname: "老陈",
      persona_id: "TiltedMaster",
      mood: "Plotting",
    };
    const tableCtx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 28,
    };

    // Opponent ConcealedKong with null tile
    const oppNullEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 300,
        kind: {
          MeldDeclared: {
            seat: "West",
            meld: { ConcealedKong: { tile: null, seq: 300 } },
            kong_score_deltas: [-2, -2, 6, -2],
          },
        },
      },
      tableCtx,
    );
    const oppNullFrame = buildPiltoverImpactFrame(oppNullEvent, {
      id: 1,
      reducedEffects: false,
    });
    expect(oppNullFrame).toMatchObject({
      kind: "kong",
      tier: 1,
      emblemKey: "concealed_kong",
      label: "暗杠！",
      sublabel: "对门 · 老陈 · +6 杠分",
    });

    // Defensive guard: even if SemanticGameEvent somehow still carried tile=31 ("中") for opponent ConcealedKong
    const oppLeakedFrame = buildPiltoverImpactFrame(
      { ...oppNullEvent, tile: 31 },
      { id: 2, reducedEffects: false },
    );
    expect(oppLeakedFrame?.sublabel).toBe("对门 · 老陈 · +6 杠分");
    expect(oppLeakedFrame?.sublabel).not.toContain("中");

    // Self ConcealedKong still displays tile label ("中") + 杠分
    const selfKongEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 301,
        kind: {
          MeldDeclared: {
            seat: "East",
            meld: { ConcealedKong: { tile: 31, seq: 301 } },
            kong_score_deltas: [6, -2, -2, -2],
          },
        },
      },
      tableCtx,
    );
    const selfKongFrame = buildPiltoverImpactFrame(selfKongEvent, {
      id: 3,
      reducedEffects: false,
    });
    expect(selfKongFrame).toMatchObject({
      kind: "kong",
      emblemKey: "concealed_kong",
      sublabel: "自家 · 玩家 1 · 中 · +6 杠分",
      actorCutIn: {
        mode: "human_banner",
        seat: "East",
        isSelf: true,
        aiAssisted: false,
      },
    });
  });

  it("builds a lightweight typographic 报听！ impact frame reusing AI slash portrait or human banner and degrades under reducedEffects", () => {
    const seats = makeSeats();
    seats[1] = {
      ...seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Smug",
    };
    const tableCtx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 24,
    };

    const aiBaotingEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 310,
        kind: {
          TileDiscarded: {
            seat: "South",
            tile: 18,
            is_tsumogiri: false,
            is_baoting: true,
          },
        },
      },
      tableCtx,
    );
    const aiFrame = buildPiltoverImpactFrame(aiBaotingEvent, {
      id: 10,
      reducedEffects: false,
    });
    expect(aiFrame).toMatchObject({
      kind: "baoting",
      tier: 1,
      emblemKey: null,
      label: "报听！",
      sublabel: "下家 · 大川 · 一筒",
      accentColor: "#F5BE58",
      speedlines: true,
      particles: true,
      dampedShake: true,
      warmFlash: true,
      darkBackdrop: false,
      skippable: false,
      seats: ["South"],
      actorCutIn: {
        mode: "ai_portrait",
        seat: "South",
        personaId: "QuickHothead",
        mood: "Smug",
      },
    });

    const humanBaotingEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 311,
        kind: {
          TileDiscarded: {
            seat: "East",
            tile: 0,
            is_tsumogiri: false,
            is_baoting: true,
          },
        },
      },
      tableCtx,
    );
    const reducedHumanFrame = buildPiltoverImpactFrame(humanBaotingEvent, {
      id: 11,
      reducedEffects: true,
    });
    expect(reducedHumanFrame).toMatchObject({
      kind: "baoting",
      tier: 1,
      emblemKey: null,
      label: "报听！",
      sublabel: "自家 · 玩家 1 · 一万",
      speedlines: false,
      particles: false,
      dampedShake: false,
      warmFlash: false,
      darkBackdrop: false,
      reducedEffects: true,
      actorCutIn: {
        mode: "human_banner",
        seat: "East",
        isSelf: true,
        aiAssisted: false,
      },
    });
  });
});
