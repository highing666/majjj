import { describe, expect, it } from "vitest";
import type { PlayerEvent } from "../protocol/generated/PlayerEvent";
import type { Seat } from "../protocol/generated/Seat";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import { ALL_SEATS } from "../protocol/seats";
import {
  createUiActionPromptedEvent,
  mapLocalUiActionToSemanticEvent,
  mapPlayerEventToSemanticEvent,
  mapQuickEmoteBroadcastToSemanticEvent,
  mapTableChatBroadcastToSemanticEvent,
  type SemanticMappingContext,
} from "./semanticEvents";

function makeSeats(): [SeatInfo, SeatInfo, SeatInfo, SeatInfo] {
  return ALL_SEATS.map((seat, idx) => ({
    seat,
    kind: idx === 0 ? "Human" : "Ai",
    nickname: idx === 0 ? "房主" : `AI ${idx}`,
    connected: true,
    ai_assisted: false,
    ai_difficulty: idx === 0 ? null : "Strong",
    ai_style: idx === 0 ? null : "Balanced",
    persona_id: null,
    mood: null,
    voice_pack_id: idx === 1 ? "pack-south" : idx === 2 ? "pack-west" : null,
  })) as [SeatInfo, SeatInfo, SeatInfo, SeatInfo];
}

function makeContext(
  viewer: Seat | null = "East",
  wallRemaining = 24,
): SemanticMappingContext {
  return {
    viewer,
    seats: makeSeats(),
    wallRemaining,
  };
}

describe("semanticEvents", () => {
  it("maps TileDiscarded with relativeRole, isTsumogiri, wallRemaining, and voicePackId", () => {
    const event: PlayerEvent = {
      seq: 12,
      kind: {
        TileDiscarded: {
          seat: "South",
          tile: 15,
          is_tsumogiri: true,
          is_baoting: false,
        },
      },
    };

    const mapped = mapPlayerEventToSemanticEvent(event, makeContext("East", 24));
    expect(mapped).toMatchObject({
      type: "TileDiscarded",
      seq: 12,
      seat: "South",
      relativeRole: "下家",
      actor: { displayName: "下家 · AI 1" },
      voicePackId: "pack-south",
      wallRemaining: 24,
      isTsumogiri: true,
      tile: 15,
      totalFan: null,
      winKind: null,
      winners: [],
      meldKind: null,
    });
  });

  it("maps AddedKongAttempted and MeldDeclared with meldKind and kongScoreDeltas", () => {
    const attempt: PlayerEvent = {
      seq: 20,
      kind: {
        AddedKongAttempted: {
          seat: "West",
          tile: 27,
        },
      },
    };
    const mappedAttempt = mapPlayerEventToSemanticEvent(
      attempt,
      makeContext("East", 31),
    );
    expect(mappedAttempt).toMatchObject({
      type: "AddedKongAttempted",
      seat: "West",
      relativeRole: "对门",
      actor: { displayName: "对门 · AI 2" },
      voicePackId: "pack-west",
      wallRemaining: 31,
      meldKind: "AddedKong",
      tile: 27,
    });

    const declared: PlayerEvent = {
      seq: 21,
      kind: {
        MeldDeclared: {
          seat: "North",
          meld: { Pon: { tile: 8, from_seat: "West", seq: 21 } },
          kong_score_deltas: null,
        },
      },
    };
    const mappedMeld = mapPlayerEventToSemanticEvent(
      declared,
      makeContext("East", 31),
    );
    expect(mappedMeld).toMatchObject({
      type: "MeldDeclared",
      seat: "North",
      relativeRole: "上家",
      actor: { displayName: "上家 · AI 3" },
      voicePackId: null,
      meldKind: "Pon",
      tile: 8,
    });
  });

  it("maps HandSettled for single win, multi-ron 一炮多响, and DrawGame", () => {
    const multiRon: PlayerEvent = {
      seq: 55,
      kind: {
        HandSettled: {
          settlement: {
            wind_round: "East",
            hand_number: 1,
            dealer_streak: 0,
            dealer: "East",
            outcome: {
              Win: {
                discarder: "North",
                winning_tile: 18,
                winners: [
                  {
                    seat: "South",
                    win_kind: "Ron",
                    total_fan: 2,
                    base_points: 4,
                    items: [{ code: "DuiDuiHu", label: "对对胡", fan: 2 }],
                  },
                  {
                    seat: "West",
                    win_kind: "Ron",
                    total_fan: 4,
                    base_points: 16,
                    items: [{ code: "QingYiSe", label: "清一色", fan: 4 }],
                  },
                ],
              },
            },
            kong_transfers: [],
            score_deltas: [0, 4, 16, -20],
            new_scores: [0, 4, 16, -20],
            revealed_hands: [
              { seat: "East", closed_tiles: [0], drawn_tile: null, melds: [] },
              { seat: "South", closed_tiles: [1], drawn_tile: null, melds: [] },
              { seat: "West", closed_tiles: [2], drawn_tile: null, melds: [] },
              { seat: "North", closed_tiles: [3], drawn_tile: null, melds: [] },
            ],
          },
        },
      },
    };

    const mappedWin = mapPlayerEventToSemanticEvent(
      multiRon,
      makeContext("East", 12),
    );
    expect(mappedWin).toMatchObject({
      type: "HandSettled",
      seat: "South",
      relativeRole: "下家",
      actor: { displayName: "下家 · AI 1" },
      voicePackId: "pack-south",
      wallRemaining: 12,
      totalFan: 4,
      winKind: "Ron",
      isMultiRon: true,
      isDrawGame: false,
      discarder: "North",
      tile: 18,
    });
    expect(mappedWin.winners).toEqual([
      {
        seat: "South",
        relativeRole: "下家",
        actor: {
          displayName: "下家 · AI 1",
          seatKind: "Ai",
          aiAssisted: false,
          personaId: null,
          mood: null,
        },
        winKind: "Ron",
        totalFan: 2,
        voicePackId: "pack-south",
      },
      {
        seat: "West",
        relativeRole: "对门",
        actor: {
          displayName: "对门 · AI 2",
          seatKind: "Ai",
          aiAssisted: false,
          personaId: null,
          mood: null,
        },
        winKind: "Ron",
        totalFan: 4,
        voicePackId: "pack-west",
      },
    ]);

    const viewerlessWin = mapPlayerEventToSemanticEvent(
      multiRon,
      makeContext(null, 12),
    );
    expect(viewerlessWin.actor?.displayName).toBe("AI 1");
    expect(viewerlessWin.winners.map((w) => w.actor.displayName)).toEqual([
      "AI 1",
      "AI 2",
    ]);

    const drawGame: PlayerEvent = {
      seq: 56,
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
    };
    const mappedDraw = mapPlayerEventToSemanticEvent(
      drawGame,
      makeContext("East", 0),
    );
    expect(mappedDraw).toMatchObject({
      type: "HandSettled",
      seat: null,
      relativeRole: null,
      actor: null,
      wallRemaining: 0,
      totalFan: null,
      winKind: null,
      winners: [],
      isDrawGame: true,
      isMultiRon: false,
    });
  });

  it("maps local UI actions with viewer context", () => {
    const hover = mapLocalUiActionToSemanticEvent(
      { type: "UiTileHover", tile: 4, fromDrawn: false },
      makeContext("East", 42),
    );
    expect(hover).toMatchObject({
      type: "UiTileHover",
      seat: "East",
      relativeRole: "自家",
      tile: 4,
      fromDrawn: false,
      wallRemaining: 42,
    });

    const select = mapLocalUiActionToSemanticEvent(
      { type: "UiTileSelect", tile: 7, fromDrawn: true },
      makeContext("East", 42),
    );
    expect(select).toMatchObject({
      type: "UiTileSelect",
      seat: "East",
      relativeRole: "自家",
      tile: 7,
      fromDrawn: true,
    });

    const pass = mapLocalUiActionToSemanticEvent(
      { type: "UiPassClicked" },
      makeContext("East", 42),
    );
    expect(pass.type).toBe("UiPassClicked");

    const confirm = mapLocalUiActionToSemanticEvent(
      { type: "UiConfirmNextHand" },
      makeContext("East", 0),
    );
    expect(confirm.type).toBe("UiConfirmNextHand");
  });

  it("emits UiActionPrompted strictly only when local viewer gains newly actionable legal prompt actions", () => {
    const ctx = makeContext("East", 40);

    // Discard-only turn does not trigger UiActionPrompted
    expect(
      createUiActionPromptedEvent(
        [],
        [{ Discard: { tile: 0, from_drawn: false } }],
        "Playing",
        ctx,
      ),
    ).toBeNull();

    // BetweenHands ConfirmNextHand does not trigger UiActionPrompted
    expect(
      createUiActionPromptedEvent([], ["ConfirmNextHand"], "BetweenHands", ctx),
    ).toBeNull();

    // Pass alone does not trigger UiActionPrompted
    expect(
      createUiActionPromptedEvent([], ["Pass"], "Playing", ctx),
    ).toBeNull();

    // Spectator (viewer === null) never triggers UiActionPrompted
    expect(
      createUiActionPromptedEvent(
        [],
        [{ Pon: { tile: 5 } }, "Pass"],
        "Playing",
        makeContext(null, 40),
      ),
    ).toBeNull();

    // Gaining Pon triggers UiActionPrompted
    const firstPrompt = createUiActionPromptedEvent(
      [{ Discard: { tile: 0, from_drawn: false } }],
      [{ Pon: { tile: 5 } }, "Pass"],
      "Playing",
      ctx,
    );
    expect(firstPrompt).toMatchObject({
      type: "UiActionPrompted",
      seat: "East",
      relativeRole: "自家",
      actions: [{ Pon: { tile: 5 } }],
    });

    // Re-receiving the exact same prompt actions does NOT re-emit
    expect(
      createUiActionPromptedEvent(
        [{ Pon: { tile: 5 } }, "Pass"],
        [{ Pon: { tile: 5 } }, "Pass"],
        "Playing",
        ctx,
      ),
    ).toBeNull();

    // Gaining an additional prompt action (e.g., Ron added) emits again
    const upgradedPrompt = createUiActionPromptedEvent(
      [{ Pon: { tile: 5 } }, "Pass"],
      [{ Pon: { tile: 5 } }, { Ron: { tile: 5 } }, "Pass"],
      "Playing",
      ctx,
    );
    expect(upgradedPrompt).toMatchObject({
      type: "UiActionPrompted",
      actions: [{ Pon: { tile: 5 } }, { Ron: { tile: 5 } }],
    });
  });

  it("maps QuickEmoteBroadcast with seat, quickEmote, relativeRole, and voicePackId", () => {
    const mapped = mapQuickEmoteBroadcastToSemanticEvent(
      { seat: "South", emote: "DealerRigged", text: "什么破手气" },
      makeContext("East", 36),
    );
    expect(mapped).toMatchObject({
      type: "QuickEmoteBroadcast",
      seat: "South",
      relativeRole: "下家",
      voicePackId: "pack-south",
      quickEmote: "DealerRigged",
    });
  });

  it("populates actor seat identity fields (kind, aiAssisted, personaId, mood) and strips opponent ConcealedKong tile", () => {
    const seats = makeSeats();
    seats[0] = {
      ...seats[0],
      kind: "Human",
      nickname: "桌主",
      ai_assisted: true,
    };
    seats[1] = {
      ...seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Smug",
    };
    seats[2] = {
      ...seats[2],
      kind: "Ai",
      nickname: "小晚",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
    };
    const richCtx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 22,
    };

    // AI actor Pon carries persona identity
    const aiPon = mapPlayerEventToSemanticEvent(
      {
        seq: 60,
        kind: {
          MeldDeclared: {
            seat: "South",
            meld: { Pon: { tile: 4, from_seat: "East", seq: 60 } },
            kong_score_deltas: null,
          },
        },
      },
      richCtx,
    );
    expect(aiPon).toMatchObject({
      actor: {
        seatKind: "Ai",
        aiAssisted: false,
        personaId: "QuickHothead",
        mood: "Smug",
      },
    });

    // Human actor under AI 托管 preserves kind="Human" and aiAssisted=true
    const humanSelfKong = mapPlayerEventToSemanticEvent(
      {
        seq: 61,
        kind: {
          MeldDeclared: {
            seat: "East",
            meld: { ConcealedKong: { tile: 31, seq: 61 } },
            kong_score_deltas: [6, -2, -2, -2],
          },
        },
      },
      richCtx,
    );
    expect(humanSelfKong).toMatchObject({
      actor: {
        seatKind: "Human",
        aiAssisted: true,
        personaId: null,
        mood: null,
      },
      meldKind: "ConcealedKong",
      tile: 31,
    });

    // Opponent ConcealedKong strips tile even if defensively non-null
    const opponentKong = mapPlayerEventToSemanticEvent(
      {
        seq: 62,
        kind: {
          MeldDeclared: {
            seat: "West",
            meld: { ConcealedKong: { tile: 31, seq: 62 } },
            kong_score_deltas: [-2, -2, 6, -2],
          },
        },
      },
      richCtx,
    );
    expect(opponentKong).toMatchObject({
      actor: {
        seatKind: "Ai",
        personaId: "TeaSarcasm",
        mood: "Mocking",
      },
      meldKind: "ConcealedKong",
      tile: null,
    });

    // Spectator ConcealedKong also strips tile
    const spectatorKong = mapPlayerEventToSemanticEvent(
      {
        seq: 63,
        kind: {
          MeldDeclared: {
            seat: "East",
            meld: { ConcealedKong: { tile: 31, seq: 63 } },
            kong_score_deltas: [6, -2, -2, -2],
          },
        },
      },
      { viewer: null, seats, wallRemaining: 22 },
    );
    expect(spectatorKong.tile).toBeNull();
  });

  it("maps TileDiscarded with is_baoting=true to BaotingDeclared while keeping normal discards as TileDiscarded", () => {
    const seats = makeSeats();
    seats[1] = {
      ...seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Smug",
    };
    const ctx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 31,
    };

    const baotingEvent = mapPlayerEventToSemanticEvent(
      {
        seq: 70,
        kind: {
          TileDiscarded: {
            seat: "South",
            tile: 12,
            is_tsumogiri: false,
            is_baoting: true,
          },
        },
      },
      ctx,
    );
    expect(baotingEvent).toMatchObject({
      type: "BaotingDeclared",
      seq: 70,
      seat: "South",
      relativeRole: "下家",
      tile: 12,
      isTsumogiri: false,
      wallRemaining: 31,
      actor: {
        displayName: "下家 · 大川",
        seatKind: "Ai",
        personaId: "QuickHothead",
        mood: "Smug",
      },
    });
  });

  it("maps TableChatBroadcast with speaker seat, relative role, and actor identity", () => {
    const seats = makeSeats();
    seats[0] = {
      ...seats[0],
      kind: "Human",
      nickname: "小王",
      voice_pack_id: "human_male",
    };
    seats[2] = {
      ...seats[2],
      kind: "Human",
      nickname: "老周",
      voice_pack_id: "human_female",
    };
    const ctx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 35,
    };

    const mapped = mapTableChatBroadcastToSemanticEvent(
      { seat: "West", text: "这手牌太顺了！" },
      ctx,
    );
    expect(mapped).toMatchObject({
      type: "TableChatBroadcast",
      seat: "West",
      relativeRole: "对门",
      quickEmote: null,
      actor: {
        displayName: "对门 · 老周",
        seatKind: "Human",
      },
    });
  });
});
