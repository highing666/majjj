import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HandSettlement } from "../protocol/generated/HandSettlement";
import type { LobbyConfig } from "../protocol/generated/LobbyConfig";
import type { PlayerView } from "../protocol/generated/PlayerView";
import type { PublicSeatView } from "../protocol/generated/PublicSeatView";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import type { ServerMessage } from "../protocol/generated/ServerMessage";
import type { TablePace } from "../protocol/generated/TablePace";
import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
import { ALL_SEATS } from "../protocol/seats";
import { shouldShowBubbleText } from "../table/banterVisibility";
import { createPresentationEffectsBus } from "./effectsBus";
import {
  createPresentationQueue,
  type PresentationState,
} from "./presentationQueue";
import type { SemanticGameEvent } from "./semanticEvents";

function makeLobbyConfig(pace: TablePace = "Standard"): LobbyConfig {
  return {
    mode: "EastOnly",
    seating: "Random",
    ai_difficulty: "Strong",
    pace,
    require_baoting: true,
  };
}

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
    voice_pack_id: idx === 1 ? "vo-south" : null,
  })) as [SeatInfo, SeatInfo, SeatInfo, SeatInfo];
}

function makePlayerView(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    viewer: "East",
    mode: "EastOnly",
    rule_profile: {
      name: "推倒胡",
      allow_chi: false,
      allow_four_of_kind_seven_pairs: true,
      allow_multi_ron: true,
      require_baoting: false,
      fan_cap: 4,
      wall_size: 136,
      dead_wall_size: 14,
      starting_scores_east_only: [0, 0, 0, 0],
      starting_scores_free_table: [0, 0, 0, 0],
    },
    phase: "Playing",
    hand: {
      closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
      drawn_tile: null,
    },
    seats: ALL_SEATS.map((seat) => ({
      seat,
      score: 0,
      hand_count: 13,
      river: [],
      melds: [],
      last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
    })) as unknown as [
      PublicSeatView,
      PublicSeatView,
      PublicSeatView,
      PublicSeatView,
    ],
    wall_remaining: 69,
    turn: {
      wind_round: "East",
      hand_number: 1,
      dealer_streak: 0,
      dealer: "East",
      active_seat: "East",
    },
    legal_actions: [],
    last_settlement: null,
    ready_seats: null,
    match_summary: null,
    seq: 1,
    ...overrides,
  };
}

function makeSnapshot(
  seq = 1,
  pace: TablePace = "Standard",
  viewOverrides: Partial<PlayerView> = {},
): TableSnapshot {
  return {
    table_id: "table-1",
    server_version: "0.1.0",
    seq,
    phase: "InMatch",
    config: makeLobbyConfig(pace),
    pace,
    slow_think_nudge_enabled: true,
    your_seat: "East",
    seat_token: "tok-east",
    seats: makeSeats(),
    player_view: makePlayerView({ seq, ...viewOverrides }),
    pending_destructive_op: null,
    lan_urls: {
      preferred_ipv4_url: null,
      ipv4_urls: [],
      local_hostname_url: null,
    },
    host_is_loopback: true,
    client_is_remote: false,
  };
}

function makeSettlement(
  outcome: HandSettlement["outcome"],
  scoreDeltas: [number, number, number, number] = [0, 0, 0, 0],
): HandSettlement {
  return {
    wind_round: "East",
    hand_number: 1,
    dealer_streak: 0,
    dealer: "East",
    outcome,
    kong_transfers: [],
    score_deltas: scoreDeltas,
    new_scores: scoreDeltas,
    revealed_hands: ALL_SEATS.map((seat) => ({
      seat,
      closed_tiles: [0, 1, 2],
      drawn_tile: null,
      melds: [],
    })) as unknown as HandSettlement["revealed_hands"],
  };
}

describe("PresentationQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays EventBatch items serially at Standard (1.0x) and Fast (0.6x) pace", () => {
    const queue = createPresentationQueue();
    const states: PresentationState[] = [];
    queue.subscribe((s) => states.push(s));

    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(1, "Standard") });
    expect(queue.getState().snapshot?.seq).toBe(1);
    expect(queue.getState().isPlaying).toBe(false);

    // Feed draw (140ms) + discard (180ms) in one batch
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 3,
        events: [
          {
            seq: 2,
            kind: {
              TileDrawn: {
                seat: "South",
                tile: null,
                is_replacement: false,
                wall_remaining: 68,
              },
            },
          },
          {
            seq: 3,
            kind: {
              TileDiscarded: { seat: "South", tile: 5, is_tsumogiri: false, is_baoting: false },
            },
          },
        ],
        updated_legal_actions: [{ Pon: { tile: 5 } }, "Pass"],
      },
    });

    // At t = 0: first item (TileDrawn) is presented, second is still queued
    expect(queue.getState().snapshot?.seq).toBe(2);
    expect(queue.getState().snapshot?.player_view?.wall_remaining).toBe(68);
    expect(queue.getState().snapshot?.player_view?.legal_actions).toEqual([]);
    expect(queue.getState().isPlaying).toBe(true);
    expect(queue.getState().queueLength).toBe(1);

    // At t = 139ms: still on TileDrawn
    vi.advanceTimersByTime(139);
    expect(queue.getState().snapshot?.seq).toBe(2);

    // At t = 140ms: advances to TileDiscarded (180ms) and applies final legal_actions
    vi.advanceTimersByTime(1);
    expect(queue.getState().snapshot?.seq).toBe(3);
    expect(queue.getState().snapshot?.player_view?.seats[1].river).toHaveLength(
      1,
    );
    expect(queue.getState().snapshot?.player_view?.legal_actions).toEqual([
      { Pon: { tile: 5 } },
      "Pass",
    ]);
    expect(queue.getState().isPlaying).toBe(true);

    // At t = 140 + 180ms: queue finishes
    vi.advanceTimersByTime(180);
    expect(queue.getState().isPlaying).toBe(false);
    expect(queue.getState().queueLength).toBe(0);

    // Switch pace to Fast (0.6x) via LobbyUpdated
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "InMatch",
        config: makeLobbyConfig("Fast"),
        seats: makeSeats(),
        slow_think_nudge_enabled: true,
      },
    });
    expect(queue.getState().pace).toBe("Fast");

    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 4,
        to_seq: 4,
        events: [
          {
            seq: 4,
            kind: {
              TileDrawn: {
                seat: "West",
                tile: null,
                is_replacement: false,
                wall_remaining: 67,
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });
    // 140 * 0.6 = 84ms
    vi.advanceTimersByTime(83);
    expect(queue.getState().isPlaying).toBe(true);
    vi.advanceTimersByTime(1);
    expect(queue.getState().isPlaying).toBe(false);

    queue.dispose();
  });

  it("accelerates backlog >= 3 regular items by 1.6x and hard-cuts on TableSnapshot", () => {
    const queue = createPresentationQueue();
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(1, "Standard") });

    // Enqueue 4 regular items (backlog >= 3 -> first two run at /1.6: 88ms, 113ms)
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 5,
        events: [
          {
            seq: 2,
            kind: {
              TileDrawn: {
                seat: "South",
                tile: null,
                is_replacement: false,
                wall_remaining: 68,
              },
            },
          },
          {
            seq: 3,
            kind: {
              TileDiscarded: { seat: "South", tile: 1, is_tsumogiri: true, is_baoting: false },
            },
          },
          {
            seq: 4,
            kind: {
              TileDrawn: {
                seat: "West",
                tile: null,
                is_replacement: false,
                wall_remaining: 67,
              },
            },
          },
          {
            seq: 5,
            kind: {
              TileDiscarded: { seat: "West", tile: 2, is_tsumogiri: false, is_baoting: false },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });

    // Item 1 (TileDrawn): round(140 / 1.6) = 88ms
    expect(queue.getState().snapshot?.seq).toBe(2);
    vi.advanceTimersByTime(87);
    expect(queue.getState().snapshot?.seq).toBe(2);
    vi.advanceTimersByTime(1);
    expect(queue.getState().snapshot?.seq).toBe(3);

    // Item 2 (TileDiscarded, still 3 items were waiting before pop): round(180 / 1.6) = 113ms
    vi.advanceTimersByTime(113);
    expect(queue.getState().snapshot?.seq).toBe(4);

    // TableSnapshot arrives mid-backlog -> immediately clears queue, cancels active timer, hard-cuts
    queue.enqueueServerMessage({
      TableSnapshot: makeSnapshot(20, "Standard", { wall_remaining: 50 }),
    });
    expect(queue.getState().snapshot?.seq).toBe(20);
    expect(queue.getState().snapshot?.player_view?.wall_remaining).toBe(50);
    expect(queue.getState().queueLength).toBe(0);
    expect(queue.getState().isPlaying).toBe(false);
    expect(queue.getState().activeImpact).toBeNull();

    vi.advanceTimersByTime(2000);
    expect(queue.getState().snapshot?.seq).toBe(20);
    queue.dispose();
  });

  it("handles two-stage AddedKongAttempted -> RobKongHu vs AddedKong without premature impact or score jump", () => {
    const effectsBus = createPresentationEffectsBus();
    const queue = createPresentationQueue({ effectsBus });
    const semanticEvents: SemanticGameEvent[] = [];
    queue.onSemanticEvent((ev) => semanticEvents.push(ev));

    const ponView = makePlayerView({
      seq: 10,
      seats: ALL_SEATS.map((seat) => ({
        seat,
        score: 0,
        hand_count: seat === "West" ? 11 : 13,
        river: [],
        melds:
          seat === "West"
            ? [{ Pon: { tile: 27, from_seat: "South", seq: 6 } }]
            : [],
        last_draw_or_meld_seq: 0,
      })) as unknown as PlayerView["seats"],
    });
    queue.enqueueServerMessage({
      TableSnapshot: {
        ...makeSnapshot(10, "Standard"),
        player_view: ponView,
      },
    });

    // Stage 1: AddedKongAttempted -> pendingAddedKong hover + metallic suspense semantic event, NO big kong impact
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 11,
        to_seq: 11,
        events: [
          { seq: 11, kind: { AddedKongAttempted: { seat: "West", tile: 27 } } },
        ],
        updated_legal_actions: [{ RobKongHu: { tile: 27 } }, "Pass"],
      },
    });

    expect(queue.getState().pendingAddedKong).toEqual({
      seat: "West",
      tile: 27,
    });
    expect(queue.getState().activeImpact).toBeNull();
    expect(
      queue.getState().snapshot?.player_view?.seats.map((s) => s.score),
    ).toEqual([0, 0, 0, 0]);
    expect(
      semanticEvents.some(
        (ev) => ev.type === "AddedKongAttempted" && ev.meldKind === "AddedKong",
      ),
    ).toBe(true);

    // Branch A: RobKongHu settles immediately with "抢杠胡！"
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 12,
        to_seq: 12,
        events: [
          {
            seq: 12,
            kind: {
              HandSettled: {
                settlement: makeSettlement(
                  {
                    Win: {
                      discarder: "West",
                      winning_tile: 27,
                      winners: [
                        {
                          seat: "East",
                          win_kind: "RobKongHu",
                          total_fan: 2,
                          base_points: 4,
                          items: [
                            { code: "RobKongHu", label: "抢杠胡", fan: 1 },
                          ],
                        },
                      ],
                    },
                  },
                  [12, 0, -12, 0],
                ),
              },
            },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });

    // Advance past AddedKongAttempted 180ms beat
    vi.advanceTimersByTime(180);
    expect(queue.getState().pendingAddedKong).toBeNull();
    expect(queue.getState().activeImpact?.label).toBe("抢杠胡！");
    expect(queue.getState().settlementVisible).toBe(false);

    // Now test Branch B on a fresh snapshot: AddedKongAttempted -> MeldDeclared(AddedKong) -> "补杠！" impact (700ms)
    queue.enqueueServerMessage({
      TableSnapshot: {
        ...makeSnapshot(20, "Standard"),
        player_view: { ...ponView, seq: 20 },
      },
    });
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 21,
        to_seq: 21,
        events: [
          { seq: 21, kind: { AddedKongAttempted: { seat: "West", tile: 27 } } },
        ],
        updated_legal_actions: [],
      },
    });
    vi.advanceTimersByTime(180);
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 22,
        to_seq: 22,
        events: [
          {
            seq: 22,
            kind: {
              MeldDeclared: {
                seat: "West",
                meld: { AddedKong: { tile: 27, from_seat: "South", seq: 22 } },
                kong_score_deltas: [-1, -1, 3, -1],
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });
    expect(queue.getState().pendingAddedKong).toBeNull();
    expect(queue.getState().activeImpact).toMatchObject({
      kind: "kong",
      label: "补杠！",
      seats: ["West"],
    });
    vi.advanceTimersByTime(700);
    expect(queue.getState().activeImpact).toBeNull();

    queue.dispose();
  });

  it("combines 一炮多响 into a single impact, gates settlement modal until win/荒庄 impact finishes, and supports skipActiveImpact()", () => {
    const queue = createPresentationQueue();
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(1, "Standard") });

    // Multi-ron HandSettled -> 1100ms impact, settlementVisible = false until impact completes
    const multiRonBatch: ServerMessage = {
      EventBatch: {
        from_seq: 2,
        to_seq: 2,
        events: [
          {
            seq: 2,
            kind: {
              HandSettled: {
                settlement: makeSettlement(
                  {
                    Win: {
                      discarder: "East",
                      winning_tile: 5,
                      winners: [
                        {
                          seat: "South",
                          win_kind: "Ron",
                          total_fan: 2,
                          base_points: 4,
                          items: [{ code: "DuiDui", label: "对对胡", fan: 2 }],
                        },
                        {
                          seat: "North",
                          win_kind: "Ron",
                          total_fan: 4,
                          base_points: 16,
                          items: [{ code: "QingYiSe", label: "清一色", fan: 4 }],
                        },
                      ],
                    },
                  },
                  [-20, 4, 0, 16],
                ),
              },
            },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    };
    queue.enqueueServerMessage(multiRonBatch);

    expect(queue.getState().activeImpact).toMatchObject({
      kind: "multi_ron",
      label: "一炮多响！",
      seats: ["South", "North"],
      skippable: true,
    });
    expect(queue.getState().settlementVisible).toBe(false);

    // Wait 1099ms -> still playing impact, modal still gated
    vi.advanceTimersByTime(1099);
    expect(queue.getState().settlementVisible).toBe(false);
    expect(queue.getState().activeImpact).not.toBeNull();

    // At 1100ms -> impact clears, settlementVisible = true
    vi.advanceTimersByTime(1);
    expect(queue.getState().activeImpact).toBeNull();
    expect(queue.getState().settlementVisible).toBe(true);

    // Now test skipActiveImpact() on another win
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(10, "Standard") });
    expect(queue.getState().settlementVisible).toBe(false);
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 11,
        to_seq: 11,
        events: [
          {
            seq: 11,
            kind: {
              HandSettled: {
                settlement: makeSettlement("DrawGame"),
              },
            },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });

    expect(queue.getState().activeImpact).toMatchObject({
      kind: "draw_game",
      label: "荒庄",
      skippable: true,
    });
    expect(queue.getState().settlementVisible).toBe(false);

    // Tap/click skip immediately clears impact and shows settlement
    expect(queue.skipActiveImpact()).toBe(true);
    expect(queue.getState().activeImpact).toBeNull();
    expect(queue.getState().settlementVisible).toBe(true);
    expect(queue.getState().isPlaying).toBe(false);

    // NextHandConfirmed during BetweenHands keeps settlementVisible = true
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 12,
        to_seq: 12,
        events: [
          {
            seq: 12,
            kind: { NextHandConfirmed: { seat: "South" } },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });
    expect(queue.getState().settlementVisible).toBe(true);
    expect(queue.getState().snapshot?.player_view?.ready_seats).toEqual([
      false,
      true,
      false,
      false,
    ]);

    queue.dispose();
  });

  it("plays final-hand HandSettled impact while keeping presentedSnapshot.phase at InMatch before transitioning to Finished on MatchFinished or skipActiveImpact()", () => {
    const queue = createPresentationQueue();
    const states: PresentationState[] = [];
    queue.subscribe((s) => states.push(s));
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(1, "Standard") });

    const summary = {
      mode: "EastOnly" as const,
      hands_played: 4,
      initial_scores: [0, 0, 0, 0] as [number, number, number, number],
      final_scores: [24, -8, -8, -8] as [number, number, number, number],
      net_deltas: [24, -8, -8, -8] as [number, number, number, number],
    };

    // EastOnly final hand: HandSettled + MatchFinished arrive in the same EventBatch
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 3,
        events: [
          {
            seq: 2,
            kind: {
              HandSettled: {
                settlement: makeSettlement(
                  {
                    Win: {
                      discarder: null,
                      winning_tile: 31,
                      winners: [
                        {
                          seat: "East",
                          win_kind: "Tsumo",
                          total_fan: 4,
                          base_points: 16,
                          items: [{ code: "QingYiSe", label: "清一色", fan: 4 }],
                        },
                      ],
                    },
                  },
                  [24, -8, -8, -8],
                ),
              },
            },
          },
          {
            seq: 3,
            kind: {
              MatchFinished: { summary },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });

    // Impact must play first while presented snapshot remains InMatch (TableCanvas + ComicImpactOverlay stay mounted)
    expect(queue.getState().snapshot?.phase).toBe("InMatch");
    expect(queue.getState().snapshot?.player_view?.phase).toBe("BetweenHands");
    expect(queue.getState().activeImpact).toMatchObject({
      kind: "hu",
      label: "自摸！",
      skippable: true,
    });
    expect(queue.getState().settlementVisible).toBe(false);
    expect(queue.getState().isPlaying).toBe(true);

    vi.advanceTimersByTime(1099);
    expect(queue.getState().snapshot?.phase).toBe("InMatch");
    expect(queue.getState().activeImpact).not.toBeNull();

    // Once impact finishes, MatchFinished applies and transitions to Finished
    vi.advanceTimersByTime(1);
    expect(queue.getState().activeImpact).toBeNull();
    expect(queue.getState().snapshot?.phase).toBe("Finished");
    expect(queue.getState().snapshot?.player_view?.phase).toBe("MatchFinished");
    expect(queue.getState().snapshot?.player_view?.match_summary).toEqual(summary);
    expect(queue.getState().settlementVisible).toBe(false);
    expect(queue.getState().isPlaying).toBe(false);

    // Also verify skipActiveImpact() on DrawGame + MatchFinished transitions cleanly without flashing settlementVisible
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(10, "Standard") });
    states.length = 0;
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 11,
        to_seq: 12,
        events: [
          {
            seq: 11,
            kind: { HandSettled: { settlement: makeSettlement("DrawGame") } },
          },
          {
            seq: 12,
            kind: { MatchFinished: { summary } },
          },
        ],
        updated_legal_actions: [],
      },
    });

    expect(queue.getState().snapshot?.phase).toBe("InMatch");
    expect(queue.getState().activeImpact).toMatchObject({
      kind: "draw_game",
      label: "荒庄",
      skippable: true,
    });

    expect(queue.skipActiveImpact()).toBe(true);
    expect(queue.getState().activeImpact).toBeNull();
    expect(queue.getState().snapshot?.phase).toBe("Finished");
    expect(queue.getState().snapshot?.player_view?.phase).toBe("MatchFinished");
    expect(queue.getState().settlementVisible).toBe(false);
    expect(queue.getState().isPlaying).toBe(false);
    expect(states.some((s) => s.settlementVisible)).toBe(false);

    queue.dispose();
  });

  it("emits UiActionPrompted strictly when viewer gains newly actionable legal prompt actions", () => {
    const queue = createPresentationQueue();
    const semanticEvents: SemanticGameEvent[] = [];
    queue.onSemanticEvent((ev) => semanticEvents.push(ev));

    queue.enqueueServerMessage({
      TableSnapshot: makeSnapshot(1, "Standard", {
        legal_actions: [{ Discard: { tile: 0, from_drawn: false } }],
      }),
    });
    expect(
      semanticEvents.filter((ev) => ev.type === "UiActionPrompted"),
    ).toHaveLength(0);

    // Opponent discards a tile that viewer can Pon
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 2,
        events: [
          {
            seq: 2,
            kind: {
              TileDiscarded: { seat: "South", tile: 5, is_tsumogiri: false, is_baoting: false },
            },
          },
        ],
        updated_legal_actions: [{ Pon: { tile: 5 } }, "Pass"],
      },
    });
    expect(
      semanticEvents.filter((ev) => ev.type === "UiActionPrompted"),
    ).toHaveLength(1);

    // Empty batch with identical legal_actions must NOT re-emit UiActionPrompted
    vi.advanceTimersByTime(180);
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 2,
        events: [],
        updated_legal_actions: [{ Pon: { tile: 5 } }, "Pass"],
      },
    });
    expect(
      semanticEvents.filter((ev) => ev.type === "UiActionPrompted"),
    ).toHaveLength(1);

    queue.dispose();
  });

  it("displays TableBanter bubbles, updates live seat mood, overwrites same seat, auto-fades, and clears on takeover/Lobby", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;
    const clearedIds: number[] = [];

    const queue = createPresentationQueue({
      banterDurationMs: 4000,
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          const id = handle as number;
          clearedIds.push(id);
          scheduled.delete(id);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // 1. First banter on South sets bubble and updates live seat mood to Tilted
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "这手怎么又没摸到！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South?.text).toBe("这手怎么又没摸到！");
    expect(queue.getState().activeBubbles.South?.mood).toBe("Tilted");
    expect(queue.getState().snapshot?.seats[1].mood).toBe("Tilted");
    expect(scheduled.size).toBe(1);
    const firstSouthTimer = [...scheduled.keys()][0]!;
    expect(scheduled.get(firstSouthTimer)?.delayMs).toBe(4000);

    // 2. Second banter on South overwrites first bubble and cancels its timer
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-2",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "碰！这回轮到我收菜！",
        event_seq: 5,
        reply_to_seat: "East",
      },
    });
    expect(clearedIds).toContain(firstSouthTimer);
    expect(queue.getState().activeBubbles.South?.text).toBe("碰！这回轮到我收菜！");
    expect(queue.getState().activeBubbles.South?.replyToSeat).toBe("East");
    expect(queue.getState().snapshot?.seats[1].mood).toBe("Smug");

    // 3. West speaks concurrently without disturbing South's bubble
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-3",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Mocking",
        text: "哟，急眼哥又急了呢。",
        event_seq: 6,
        reply_to_seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South).not.toBeNull();
    expect(queue.getState().activeBubbles.West?.text).toBe("哟，急眼哥又急了呢。");

    // 4. Firing South's fade timer clears only South
    const [southTimerId] = [...scheduled.keys()];
    scheduled.get(southTimerId!)?.cb();
    scheduled.delete(southTimerId!);
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(queue.getState().activeBubbles.West).not.toBeNull();

    // 5. Human takes over West -> LobbyUpdated prunes West's AI bubble immediately
    const takeoverSeats = snap.seats.map((entry) =>
      entry.seat === "West"
        ? {
            ...entry,
            kind: "Human" as const,
            nickname: "客串玩家",
            persona_id: null,
            mood: null,
          }
        : entry,
    ) as TableSnapshot["seats"];
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "InMatch",
        config: snap.config,
        seats: takeoverSeats,
        slow_think_nudge_enabled: true,
      },
    });
    expect(queue.getState().activeBubbles.West).toBeNull();

    // 6. Returning to Lobby clears all active bubbles
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-4",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Plotting",
        text: "再来一局！",
        event_seq: 7,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South).not.toBeNull();
    queue.enqueueServerMessage({
      TableSnapshot: {
        ...snap,
        phase: "Lobby",
        player_view: null,
        seq: 0,
      },
    });
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(scheduled.size).toBe(0);

    queue.dispose();
  });

  it("displays QuickEmoteBroadcast human bubbles, overwrites same seat, survives LobbyUpdated while Human, and auto-fades", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;
    const clearedIds: number[] = [];

    const queue = createPresentationQueue({
      banterDurationMs: 4000,
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          const id = handle as number;
          clearedIds.push(id);
          scheduled.delete(id);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // Human East sends QuickEmote -> displays quick_emote bubble on East.
    queue.enqueueServerMessage({
      QuickEmoteBroadcast: {
        seat: "East",
        emote: "IsThatIt",
        text: "就这？",
      },
    });
    const firstBubble = queue.getState().activeBubbles.East;
    expect(firstBubble).toMatchObject({
      kind: "quick_emote",
      seat: "East",
      emote: "IsThatIt",
      text: "就这？",
    });
    const firstTimerId = [...scheduled.keys()][0]!;

    // LobbyUpdated (e.g., toggling slow_think_nudge_enabled) preserves East's active human bubble!
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "InMatch",
        config: snap.config,
        seats: snap.seats,
        slow_think_nudge_enabled: false,
      },
    });
    expect(queue.getState().snapshot?.slow_think_nudge_enabled).toBe(false);
    expect(queue.getState().activeBubbles.East?.text).toBe("就这？");

    // Second QuickEmote on East overwrites first and cancels old timer and emits QuickEmoteBroadcast semantic event.
    const emittedQuickEmotes: SemanticGameEvent[] = [];
    const unsubQuickEmote = queue.onSemanticEvent((ev) => {
      if (ev.type === "QuickEmoteBroadcast") {
        emittedQuickEmotes.push(ev);
      }
    });
    queue.enqueueServerMessage({
      QuickEmoteBroadcast: {
        seat: "East",
        emote: "GoingBig",
        text: "这把我要胡大的",
      },
    });
    unsubQuickEmote();
    expect(emittedQuickEmotes).toHaveLength(1);
    expect(emittedQuickEmotes[0]).toMatchObject({
      type: "QuickEmoteBroadcast",
      seat: "East",
      quickEmote: "GoingBig",
      relativeRole: "自家",
    });
    expect(clearedIds).toContain(firstTimerId);
    expect(queue.getState().activeBubbles.East).toMatchObject({
      kind: "quick_emote",
      emote: "GoingBig",
      text: "这把我要胡大的",
    });

    // Firing fade timer clears East's bubble cleanly.
    const [secondTimerId] = [...scheduled.keys()];
    scheduled.get(secondTimerId!)?.cb();
    scheduled.delete(secondTimerId!);
    expect(queue.getState().activeBubbles.East).toBeNull();

    queue.dispose();
  });

  it("preserves settlement banter across BetweenHands and Finished transitions, accepts post-Finished chain replies, and clears on HandStarted", () => {
    const queue = createPresentationQueue({ banterDurationMs: 5000 });
    const snap = makeSnapshot(5, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // 1. HandSettled transitions into BetweenHands; settlement banter arrives and stays visible once modal opens.
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 6,
        to_seq: 6,
        events: [
          {
            seq: 6,
            kind: { HandSettled: { settlement: makeSettlement("DrawGame") } },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-5",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "这也能荒庄？气死我了！",
        event_seq: 6,
        reply_to_seat: null,
      },
    });
    expect(queue.skipActiveImpact()).toBe(true);
    expect(queue.getState().settlementVisible).toBe(true);
    expect(queue.getState().activeBubbles.South?.text).toBe("这也能荒庄？气死我了！");

    // 2. Follow-up reply arrives while SettlementModal is open.
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-6",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Mocking",
        text: "急眼哥别破防嘛。",
        event_seq: 6,
        reply_to_seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.text).toBe("这也能荒庄？气死我了！");
    expect(queue.getState().activeBubbles.West?.replyToSeat).toBe("South");

    // 3. Starting the next hand clears stale settlement bubbles cleanly.
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 7,
        to_seq: 7,
        events: [
          {
            seq: 7,
            kind: {
              HandStarted: {
                wind_round: "East",
                hand_number: 2,
                dealer: "South",
                dealer_streak: 0,
                wall_remaining: 83,
                hand: {
                  closed_tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
                  drawn_tile: null,
                },
                scores: [0, 0, 0, 0],
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(queue.getState().activeBubbles.West).toBeNull();

    // 4. Final-hand MatchFinished + TableSnapshot(Finished) preserves existing bubbles AND accepts post-Finished banter!
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-7",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "终局居然被你绝杀！",
        event_seq: 8,
        reply_to_seat: null,
      },
    });
    const finishedSnap = makeSnapshot(9, "Standard");
    finishedSnap.phase = "Finished";
    finishedSnap.seats = snap.seats;
    finishedSnap.player_view!.phase = "MatchFinished";
    finishedSnap.player_view!.match_summary = {
      mode: "EastOnly",
      hands_played: 4,
      initial_scores: [0, 0, 0, 0],
      final_scores: [24, -8, -8, -8],
      net_deltas: [24, -8, -8, -8],
    };
    queue.enqueueServerMessage({ TableSnapshot: finishedSnap });
    expect(queue.getState().snapshot?.phase).toBe("Finished");
    expect(queue.getState().activeBubbles.South?.text).toBe("终局居然被你绝杀！");

    // Post-Finished follow-up reply arrives for MatchSummaryView.
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-8",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Smug",
        text: "哈哈这回账算清了吧！",
        event_seq: 8,
        reply_to_seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.West?.text).toBe("哈哈这回账算清了吧！");
    expect(queue.getState().snapshot?.seats[2].mood).toBe("Smug");

    queue.dispose();
  });

  it("stores banterId and priority on ActiveBanterBubble, emits BanterVoiceEvent on TableBanterAudioReady, and flushes on boundary transitions", () => {
    const queue = createPresentationQueue({ banterDurationMs: 5000 });
    const banterVoiceEvents: Array<
      | {
          type: "ready";
          request: {
            banterId: string;
            seat: string;
            audioUrl: string;
            sampleRate: number;
            priority: "highlight" | "normal";
            relativeRole: string | null;
          };
        }
      | { type: "flush"; reason: string }
    > = [];
    queue.onBanterVoiceEvent((ev) => banterVoiceEvents.push(ev));

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    snap.seats[3] = {
      ...snap.seats[3],
      kind: "Ai",
      persona_id: "StubbornBlamer",
      mood: "Tilted",
      nickname: "大鹏",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });
    // Initial snapshot triggers a clean flush boundary
    expect(banterVoiceEvents.at(-1)).toEqual({ type: "flush", reason: "snapshot" });
    banterVoiceEvents.length = 0;

    // 1. Ordinary mid-hand banter (after a normal discard) -> priority "normal"
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 4,
        to_seq: 4,
        events: [
          {
            seq: 4,
            kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: false, is_baoting: false } },
          },
        ],
        updated_legal_actions: [],
      },
    });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-10",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Plotting",
        text: "这牌打得有点保守啊。",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South).toMatchObject({
      banterId: "b-10",
      priority: "normal",
    });

    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-10",
        seat: "South",
        audio_url: "/api/banter-audio/b-10",
        sample_rate: 24000,
      },
    });
    expect(banterVoiceEvents.at(-1)).toEqual({
      type: "ready",
      request: {
        banterId: "b-10",
        seat: "South",
        audioUrl: "/api/banter-audio/b-10",
        sampleRate: 24000,
        priority: "normal",
        relativeRole: "下家",
      },
    });

    // 2. Highlight meld event -> banter & reply referencing event_seq get priority "highlight"
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 5,
        to_seq: 5,
        events: [
          {
            seq: 5,
            kind: {
              MeldDeclared: {
                seat: "North",
                meld: { Pon: { tile: 0, from_seat: "East", seq: 4 } },
                kong_score_deltas: null,
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-11",
        seat: "North",
        persona_id: "StubbornBlamer",
        mood: "Smug",
        text: "碰！这张一万我等好久了！",
        event_seq: 5,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.North).toMatchObject({
      banterId: "b-11",
      priority: "highlight",
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-11",
        seat: "North",
        audio_url: "/api/banter-audio/b-11",
        sample_rate: 24000,
      },
    });
    expect(banterVoiceEvents.at(-1)).toEqual({
      type: "ready",
      request: {
        banterId: "b-11",
        seat: "North",
        audioUrl: "/api/banter-audio/b-11",
        sampleRate: 24000,
        priority: "highlight",
        relativeRole: "上家",
      },
    });

    // 3. Mid-match LobbyUpdated (pace change) must NOT flush banter voice
    banterVoiceEvents.length = 0;
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "InMatch",
        config: { ...snap.config, pace: "Fast" },
        seats: snap.seats,
        slow_think_nudge_enabled: true,
      },
    });
    expect(banterVoiceEvents).toHaveLength(0);

    // 4. Settlement phase banter -> priority "highlight", and HandStarted flushes
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 6,
        to_seq: 6,
        events: [
          {
            seq: 6,
            kind: { HandSettled: { settlement: makeSettlement("DrawGame") } },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-12",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Deadpan",
        text: "荒庄也好，省得输分。",
        event_seq: 6,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.West).toMatchObject({
      banterId: "b-12",
      priority: "highlight",
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-12",
        seat: "West",
        audio_url: "/api/banter-audio/b-12",
        sample_rate: 24000,
      },
    });
    expect(banterVoiceEvents.at(-1)).toEqual({
      type: "ready",
      request: {
        banterId: "b-12",
        seat: "West",
        audioUrl: "/api/banter-audio/b-12",
        sampleRate: 24000,
        priority: "highlight",
        relativeRole: "对门",
      },
    });

    // Flush on HandStarted
    banterVoiceEvents.length = 0;
    vi.advanceTimersByTime(10000);
    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 7,
        to_seq: 7,
        events: [
          {
            seq: 7,
            kind: {
              HandStarted: {
                wind_round: "East",
                hand_number: 2,
                dealer: "South",
                dealer_streak: 0,
                wall_remaining: 83,
                hand: {
                  closed_tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
                  drawn_tile: null,
                },
                scores: [0, 0, 0, 0],
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });
    expect(banterVoiceEvents).toContainEqual({
      type: "flush",
      reason: "hand_started",
    });

    // Flush on returning to Lobby via LobbyUpdated
    banterVoiceEvents.length = 0;
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "Lobby",
        config: snap.config,
        seats: snap.seats,
        slow_think_nudge_enabled: true,
      },
    });
    expect(banterVoiceEvents).toEqual([{ type: "flush", reason: "lobby" }]);

    queue.dispose();
  });

  it("holds active banter bubble until BanterVoice finishes plus tail buffer, and clears all timers on flush/next-hand/dispose", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;
    const clearedIds: number[] = [];

    const queue = createPresentationQueue({
      banterDurationMs: 4000,
      banterVoiceTailMs: 500,
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          const id = handle as number;
          clearedIds.push(id);
          scheduled.delete(id);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // 1. South emits banter b-hold-1; audio starts speaking for b-hold-1
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-hold-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "这把怎么老点炮啊！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    queue.setActiveBanterVoice({ seat: "South", banterId: "b-hold-1" });
    expect(scheduled.size).toBe(1);
    const [baseTimerId] = [...scheduled.keys()];
    expect(scheduled.get(baseTimerId!)?.delayMs).toBe(4000);

    // 2. Base dismiss timer fires while South is STILL speaking b-hold-1 -> bubble MUST remain visible!
    const baseTimer = scheduled.get(baseTimerId!)!;
    scheduled.delete(baseTimerId!);
    baseTimer.cb();
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-hold-1");
    expect(scheduled.size).toBe(0);

    // 3. Speaking ends (or transitions directly to West's b-hold-2) -> schedules 500ms tail timer for South!
    queue.setActiveBanterVoice({ seat: "West", banterId: "b-hold-2" });
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-hold-1");
    expect(scheduled.size).toBe(1);
    const [tailTimerId] = [...scheduled.keys()];
    expect(scheduled.get(tailTimerId!)?.delayMs).toBe(500);

    // 4. Tail timer fires -> South bubble cleanly dismisses
    const tailTimer = scheduled.get(tailTimerId!)!;
    scheduled.delete(tailTimerId!);
    tailTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(scheduled.size).toBe(0);

    // 5. If voice finishes BEFORE base timer fires, base timer dismisses normally without extra tail timer
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-short-1",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Mocking",
        text: "哟，这就急了？",
        event_seq: 5,
        reply_to_seat: "South",
      },
    });
    queue.setActiveBanterVoice({ seat: "West", banterId: "b-short-1" });
    queue.setActiveBanterVoice(null);
    expect(scheduled.size).toBe(1);
    const [shortTimerId] = [...scheduled.keys()];
    expect(scheduled.get(shortTimerId!)?.delayMs).toBe(4000);
    const shortTimer = scheduled.get(shortTimerId!)!;
    scheduled.delete(shortTimerId!);
    shortTimer.cb();
    expect(queue.getState().activeBubbles.West).toBeNull();

    // 6. Tail timer is cleanly cancelled on HandStarted / Lobby reset / dispose (zero dangling timers)
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-cleanup-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "下局继续！",
        event_seq: 6,
        reply_to_seat: null,
      },
    });
    queue.setActiveBanterVoice({ seat: "South", banterId: "b-cleanup-1" });
    const [cleanupBaseId] = [...scheduled.keys()];
    const cleanupBase = scheduled.get(cleanupBaseId!)!;
    scheduled.delete(cleanupBaseId!);
    cleanupBase.cb();
    // Now deferred; stop voice to arm tail timer
    queue.setActiveBanterVoice(null);
    expect(scheduled.size).toBe(1);
    const [cleanupTailId] = [...scheduled.keys()];

    // Lobby reset must cancel the armed tail timer and leave zero scheduled timers
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "Lobby",
        config: snap.config,
        seats: snap.seats,
        slow_think_nudge_enabled: true,
      },
    });
    expect(clearedIds).toContain(cleanupTailId);
    expect(scheduled.size).toBe(0);
    expect(queue.getState().activeBubbles.South).toBeNull();

    // And dispose with an active deferred bubble leaves zero timers and ignores subsequent setActiveBanterVoice
    queue.enqueueServerMessage({ TableSnapshot: snap });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-dispose-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Deadpan",
        text: "撤了撤了。",
        event_seq: 7,
        reply_to_seat: null,
      },
    });
    queue.setActiveBanterVoice({ seat: "South", banterId: "b-dispose-1" });
    queue.dispose();
    expect(scheduled.size).toBe(0);
    queue.setActiveBanterVoice(null);
    expect(scheduled.size).toBe(0);
  });

  it("keeps queued cross-seat banter bubbles visible at Fast pace while an earlier speaker is playing, and cleans up after playback or eviction", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      banterDurationMs: 4500,
      banterVoiceTailMs: 500,
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Fast");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    snap.seats[3] = {
      ...snap.seats[3],
      kind: "Ai",
      persona_id: "StubbornBlamer",
      mood: "Tilted",
      nickname: "大鹏",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // South (b-q-1) and West (b-q-2) emit back-to-back banter at Fast pace (3510ms timer each)
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-q-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "这把自摸稳了！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-q-2",
        seat: "West",
        persona_id: "TeaSarcasm",
        mood: "Mocking",
        text: "急眼哥别高兴太早呀。",
        event_seq: 4,
        reply_to_seat: "South",
      },
    });

    // South is speaking b-q-1 while West's b-q-2 is waiting in BanterVoicePlayer's queue
    queue.setActiveBanterVoice(
      { seat: "South", banterId: "b-q-1" },
      new Set(["b-q-2"]),
    );

    const baseTimerIds = [...scheduled.keys()];
    expect(baseTimerIds).toHaveLength(2);
    expect(scheduled.get(baseTimerIds[0]!)?.delayMs).toBe(3510);
    expect(scheduled.get(baseTimerIds[1]!)?.delayMs).toBe(3510);

    // Both Fast-pace base timers expire while South is STILL speaking and West is STILL queued
    for (const id of baseTimerIds) {
      const entry = scheduled.get(id)!;
      scheduled.delete(id);
      entry.cb();
    }
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-q-1");
    expect(queue.getState().activeBubbles.West?.banterId).toBe("b-q-2");
    expect(scheduled.size).toBe(0);

    // South finishes speaking, West enters loading phase (still pending) -> South gets 500ms tail, West stays deferred
    queue.setActiveBanterVoice(null, new Set(["b-q-2"]));
    expect(scheduled.size).toBe(1);
    const [southTailId] = [...scheduled.keys()];
    expect(scheduled.get(southTailId!)?.delayMs).toBe(500);
    const southTail = scheduled.get(southTailId!)!;
    scheduled.delete(southTailId!);
    southTail.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(queue.getState().activeBubbles.West?.banterId).toBe("b-q-2");

    // West starts playing, then finishes -> West gets 500ms tail and dismisses cleanly
    queue.setActiveBanterVoice({ seat: "West", banterId: "b-q-2" }, new Set());
    expect(scheduled.size).toBe(0);
    expect(queue.getState().activeBubbles.West?.banterId).toBe("b-q-2");

    queue.setActiveBanterVoice(null, new Set());
    expect(scheduled.size).toBe(1);
    const [westTailId] = [...scheduled.keys()];
    expect(scheduled.get(westTailId!)?.delayMs).toBe(500);
    const westTail = scheduled.get(westTailId!)!;
    scheduled.delete(westTailId!);
    westTail.cb();
    expect(queue.getState().activeBubbles.West).toBeNull();
    expect(scheduled.size).toBe(0);

    // Eviction/flush case: North bubble is queued, base timer expires, then evicted from queue -> dismisses cleanly
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-q-3",
        seat: "North",
        persona_id: "StubbornBlamer",
        mood: "Tilted",
        text: "什么破手气，又卡手了！",
        event_seq: 5,
        reply_to_seat: null,
      },
    });
    queue.setActiveBanterVoice(
      { seat: "South", banterId: "b-other" },
      new Set(["b-q-3"]),
    );
    const [northBaseId] = [...scheduled.keys()];
    const northBase = scheduled.get(northBaseId!)!;
    scheduled.delete(northBaseId!);
    northBase.cb();
    expect(queue.getState().activeBubbles.North?.banterId).toBe("b-q-3");

    // b-q-3 is evicted from BanterVoicePlayer queue -> tail timer arms and cleans up North bubble
    queue.setActiveBanterVoice(
      { seat: "South", banterId: "b-other" },
      new Set(),
    );
    expect(scheduled.size).toBe(1);
    const [northTailId] = [...scheduled.keys()];
    const northTail = scheduled.get(northTailId!)!;
    scheduled.delete(northTailId!);
    northTail.cb();
    expect(queue.getState().activeBubbles.North).toBeNull();
    expect(scheduled.size).toBe(0);

    queue.dispose();
  });

  it("defaults banter duration to 5500ms, marks audioFallback without resetting timer when bubbles are visible, and restores/resets full 5500ms timer when hidden", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    // 1. When hideAiBanterText is OFF (default), TableBanterAudioFallback still records
    // audioFallback=true on the active bubble (so unmuting/unlocking mid-dwell keeps it visible)
    // without resetting or extending the already-visible bubble's 5500ms timer.
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-vis-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "默认可见气泡不受单句回退延长计时，但会保留失败标记！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(false);
    const [visibleTimerId] = [...scheduled.keys()];
    expect(scheduled.get(visibleTimerId!)?.delayMs).toBe(5500);

    queue.enqueueServerMessage({
      TableBanterAudioFallback: {
        banter_id: "b-vis-1",
        seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(true);
    expect([...scheduled.keys()]).toEqual([visibleTimerId]);

    // 2. When hideAiBanterText is ON, matching TableBanterAudioFallback marks audioFallback=true
    // and resets a full 5500ms timer (while mismatched banter_id is ignored).
    queue.setHideAiBanterText(true);
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-fb-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "这句长台词超时后必须回显且重置停留计时！",
        event_seq: 5,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(false);
    const [initialTimerId] = [...scheduled.keys()];
    expect(scheduled.get(initialTimerId!)?.delayMs).toBe(5500);

    queue.enqueueServerMessage({
      TableBanterAudioFallback: {
        banter_id: "b-wrong",
        seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(false);
    expect([...scheduled.keys()]).toEqual([initialTimerId]);

    queue.enqueueServerMessage({
      TableBanterAudioFallback: {
        banter_id: "b-fb-1",
        seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(true);
    expect(scheduled.has(initialTimerId!)).toBe(false);
    expect(scheduled.size).toBe(1);
    const [resetTimerId] = [...scheduled.keys()];
    expect(scheduled.get(resetTimerId!)?.delayMs).toBe(5500);

    const resetTimer = scheduled.get(resetTimerId!)!;
    scheduled.delete(resetTimerId!);
    resetTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    // 3. Even if Fast-pace (4290ms) or settlement hidden bubble expired BEFORE a late
    // TableBanterAudioFallback arrives (e.g. at 5000ms or 6500ms), fallback restores it
    // with audioFallback=true and starts a fresh full 5500ms timer!
    const fastSnap = makeSnapshot(6, "Fast");
    fastSnap.seats[1] = snap.seats[1];
    queue.enqueueServerMessage({ TableSnapshot: fastSnap });
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-late-fb",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "快捷档超时晚到也要把隐藏气泡补回显！",
        event_seq: 7,
        reply_to_seat: null,
      },
    });
    const [fastBaseTimerId] = [...scheduled.keys()];
    expect(scheduled.get(fastBaseTimerId!)?.delayMs).toBe(4290);
    const fastBaseTimer = scheduled.get(fastBaseTimerId!)!;
    scheduled.delete(fastBaseTimerId!);
    fastBaseTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.enqueueServerMessage({
      TableBanterAudioFallback: {
        banter_id: "b-late-fb",
        seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-late-fb");
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(true);
    expect(scheduled.size).toBe(1);
    const [restoredTimerId] = [...scheduled.keys()];
    expect(scheduled.get(restoredTimerId!)?.delayMs).toBe(5500);

    queue.dispose();
  });

  it("updates AI seat mood silently on PersonaMoodUpdated with zero bubbles or voice events and ignores stale/mismatched targets", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    snap.seats[2] = {
      ...snap.seats[2],
      kind: "Ai",
      persona_id: "TeaSarcasm",
      mood: "Mocking",
      nickname: "小晚",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    const semanticEvents: unknown[] = [];
    const voiceEvents: unknown[] = [];
    let stateEmits = 0;
    queue.onSemanticEvent((ev) => semanticEvents.push(ev));
    queue.onBanterVoiceEvent((ev) => voiceEvents.push(ev));
    queue.subscribe(() => {
      stateEmits += 1;
    });
    // Initial subscribe call fires once synchronously
    stateEmits = 0;

    // 1. Matching AI seat updates mood silently with zero bubbles, zero timers, zero audio
    queue.enqueueServerMessage({
      PersonaMoodUpdated: {
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
      },
    });
    expect(stateEmits).toBe(1);
    expect(queue.getState().snapshot?.seats[1].mood).toBe("Tilted");
    expect(queue.getState().snapshot?.seats[2].mood).toBe("Mocking");
    expect(queue.getState().activeBubbles).toEqual({
      East: null,
      South: null,
      West: null,
      North: null,
    });
    expect(scheduled.size).toBe(0);
    expect(semanticEvents).toEqual([]);
    expect(voiceEvents).toEqual([]);

    // 2. Same mood is a no-op (no redundant state emit)
    queue.enqueueServerMessage({
      PersonaMoodUpdated: {
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
      },
    });
    expect(stateEmits).toBe(1);

    // 3. Human seat and mismatched persona_id are ignored cleanly
    queue.enqueueServerMessage({
      PersonaMoodUpdated: {
        seat: "East",
        persona_id: "QuickHothead",
        mood: "Mocking",
      },
    });
    queue.enqueueServerMessage({
      PersonaMoodUpdated: {
        seat: "South",
        persona_id: "TeaSarcasm",
        mood: "Deadpan",
      },
    });
    expect(stateEmits).toBe(1);
    expect(queue.getState().snapshot?.seats[0].mood).toBeNull();
    expect(queue.getState().snapshot?.seats[1].mood).toBe("Tilted");
    expect(queue.getState().activeBubbles.South).toBeNull();
    expect(semanticEvents).toEqual([]);
    expect(voiceEvents).toEqual([]);

    queue.dispose();
  });

  it("reveals AI banter immediately when switching from audible to muted mid-window (including voice-held & fast-pace pending TTS), without resurrecting already-finished lines, while keeping human quick_emote visible", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Deadpan",
      nickname: "大川",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });
    queue.setHideAiBanterText(true);

    let stateEmits = 0;
    queue.subscribe(() => {
      stateEmits += 1;
    });
    stateEmits = 0;

    // 1. Audible AI TableBanter updates seat mood immediately while hiding text bubble,
    //    and human QuickEmoteBroadcast remains visible even when hideAiBanterText is true.
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-mid-1",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "这手稳了，看我表演！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().snapshot?.seats[1].mood).toBe("Smug");
    const activeSouth = queue.getState().activeBubbles.South;
    expect(activeSouth?.banterId).toBe("b-mid-1");
    expect(shouldShowBubbleText(activeSouth!, true)).toBe(false);

    queue.enqueueServerMessage({
      QuickEmoteBroadcast: {
        seat: "East",
        emote: "IsThatIt",
        text: "就这？",
      },
    });
    const activeEast = queue.getState().activeBubbles.East;
    expect(activeEast?.kind).toBe("quick_emote");
    expect(shouldShowBubbleText(activeEast!, true)).toBe(true);

    // Switching to muted inside the active dwell window immediately reveals South's text
    queue.setHideAiBanterText(false);
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-mid-1");
    expect(shouldShowBubbleText(queue.getState().activeBubbles.South!, false)).toBe(
      true,
    );
    // Switching back to audible immediately hides South's text again (still keeps human quick_emote)
    queue.setHideAiBanterText(true);
    expect(shouldShowBubbleText(queue.getState().activeBubbles.South!, true)).toBe(
      false,
    );
    expect(shouldShowBubbleText(queue.getState().activeBubbles.East!, true)).toBe(
      true,
    );

    // 2. Voice-held mid-speech mute after base 5.5s timer elapsed:
    //    switching to muted re-arms a full dwell timer instead of letting the bubble vanish after 500ms voice tail.
    scheduled.clear();
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-mid-voice",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "说了半天还没听完就静音？",
        event_seq: 5,
        reply_to_seat: null,
      },
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-mid-voice",
        seat: "South",
        audio_url: "/api/banter-audio/b-mid-voice",
        sample_rate: 24000,
      },
    });
    queue.setActiveBanterVoice(
      { seat: "South", banterId: "b-mid-voice" },
      new Set(),
    );
    const [baseVoiceTimerId] = [...scheduled.keys()];
    const baseVoiceTimer = scheduled.get(baseVoiceTimerId!)!;
    scheduled.delete(baseVoiceTimerId!);
    baseVoiceTimer.cb();
    // Held alive by active voice
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-mid-voice");
    expect(scheduled.size).toBe(0);

    // User mutes or disables banter voice mid-speech -> full 5500ms timer armed (not 500ms tail)
    queue.setHideAiBanterText(false);
    queue.setActiveBanterVoice(null, new Set());
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-mid-voice");
    expect(scheduled.size).toBe(1);
    const [revealedTimerId] = [...scheduled.keys()];
    expect(scheduled.get(revealedTimerId!)?.delayMs).toBe(5500);

    // Let it finish & expire naturally
    const revealedTimer = scheduled.get(revealedTimerId!)!;
    scheduled.delete(revealedTimerId!);
    revealedTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    // 3. After audio already arrived and bubble expired naturally, muting later does NOT resurrect it
    queue.setHideAiBanterText(true);
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-finished",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Deadpan",
        text: "早就说完的一句",
        event_seq: 6,
        reply_to_seat: null,
      },
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-finished",
        seat: "South",
        audio_url: "/api/banter-audio/b-finished",
        sample_rate: 24000,
      },
    });
    const [doneTimerId] = [...scheduled.keys()];
    const doneTimer = scheduled.get(doneTimerId!)!;
    scheduled.delete(doneTimerId!);
    doneTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.setHideAiBanterText(false);
    expect(queue.getState().activeBubbles.South).toBeNull();

    // 4. Fast-pace pending-TTS gap (4290ms expired before AudioReady/AudioFallback arrived):
    //    muting while TTS is still pending immediately restores the bubble with a fresh dwell timer.
    const fastSnap = makeSnapshot(7, "Fast");
    fastSnap.seats[1] = snap.seats[1];
    queue.enqueueServerMessage({ TableSnapshot: fastSnap });
    queue.setHideAiBanterText(true);
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-fast-pending",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Plotting",
        text: "快速节奏里语音还没到就静音也能补显！",
        event_seq: 8,
        reply_to_seat: null,
      },
    });
    const [fastTimerId] = [...scheduled.keys()];
    expect(scheduled.get(fastTimerId!)?.delayMs).toBe(4290);
    const fastTimer = scheduled.get(fastTimerId!)!;
    scheduled.delete(fastTimerId!);
    fastTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    stateEmits = 0;
    queue.setHideAiBanterText(false);
    expect(stateEmits).toBe(1);
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-fast-pending");
    expect(shouldShowBubbleText(queue.getState().activeBubbles.South!, false)).toBe(
      true,
    );
    expect(scheduled.size).toBe(1);
    const [restoredFastId] = [...scheduled.keys()];
    expect(scheduled.get(restoredFastId!)?.delayMs).toBe(4290);

    queue.dispose();
  });

  it("exposes handleTableBanterAudioFallback for frontend pre-first-chunk failures even after TableBanterAudioReady arrived", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Fast");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Smug",
      nickname: "大川",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });
    queue.setHideAiBanterText(true);

    // 1. Active bubble receives AudioReady, then frontend pre-first-chunk fetch fails ->
    //    handleTableBanterAudioFallback marks audioFallback=true and resets full 5500ms dwell timer!
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-fetch-404",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "首包前拉流 404 必须自动回显文字气泡！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-fetch-404",
        seat: "South",
        audio_url: "/api/banter-audio/b-fetch-404",
        sample_rate: 24000,
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(false);

    // Fast-pace base timer expires before fetch error returns -> bubble is temporarily null.
    const [fastTimerId] = [...scheduled.keys()];
    const fastTimer = scheduled.get(fastTimerId!)!;
    scheduled.delete(fastTimerId!);
    fastTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.handleTableBanterAudioFallback({
      banter_id: "b-fetch-404",
      seat: "South",
    });
    expect(queue.getState().activeBubbles.South?.banterId).toBe("b-fetch-404");
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(true);
    expect(shouldShowBubbleText(queue.getState().activeBubbles.South!, true)).toBe(
      true,
    );
    expect(scheduled.size).toBe(1);
    const [fallbackTimerId] = [...scheduled.keys()];
    expect(scheduled.get(fallbackTimerId!)?.delayMs).toBe(5500);

    // 2. Once first chunk actually starts playing (setActiveBanterVoice), pending fallback entry is cleared.
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-playing-ok",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Deadpan",
        text: "已经开播后不应该再从缓存补弹！",
        event_seq: 5,
        reply_to_seat: null,
      },
    });
    queue.enqueueServerMessage({
      TableBanterAudioReady: {
        banter_id: "b-playing-ok",
        seat: "South",
        audio_url: "/api/banter-audio/b-playing-ok",
        sample_rate: 24000,
      },
    });
    queue.setActiveBanterVoice({ seat: "South", banterId: "b-playing-ok" }, new Set());
    queue.setActiveBanterVoice(null, new Set());
    for (const [id, entry] of [...scheduled.entries()]) {
      scheduled.delete(id);
      entry.cb();
    }
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.handleTableBanterAudioFallback({
      banter_id: "b-playing-ok",
      seat: "South",
    });
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.dispose();
  });

  it("preserves audioFallback across hideAiBanterText=false -> TableBanterAudioFallback -> setHideAiBanterText(true) within the dwell window", () => {
    const scheduled = new Map<number, { cb: () => void; delayMs: number }>();
    let nextTimerId = 1;

    const queue = createPresentationQueue({
      scheduler: {
        setTimeout(cb, delayMs) {
          const id = nextTimerId++;
          scheduled.set(id, { cb, delayMs });
          return id;
        },
        clearTimeout(handle) {
          scheduled.delete(handle as number);
        },
      },
    });

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      persona_id: "QuickHothead",
      mood: "Tilted",
      nickname: "大川",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });
    // Temporarily muted or before Safari audio unlock -> hideAiBanterText is false.
    queue.setHideAiBanterText(false);

    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-muted-fail",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Tilted",
        text: "静音期间合成失败，取消静音后也别把气泡吞掉！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    const [initialTimerId] = [...scheduled.keys()];
    expect(scheduled.get(initialTimerId!)?.delayMs).toBe(5500);
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(false);

    // Server TTS fails while hideAiBanterText is still false.
    queue.enqueueServerMessage({
      TableBanterAudioFallback: {
        banter_id: "b-muted-fail",
        seat: "South",
      },
    });
    expect(queue.getState().activeBubbles.South?.audioFallback).toBe(true);
    // Normal dwell timer is preserved (not reset while already visible).
    expect([...scheduled.keys()]).toEqual([initialTimerId]);

    // User unmutes / unlocks Safari audio 1s later within the dwell window -> hideAiBanterText becomes true.
    queue.setHideAiBanterText(true);
    const bubble = queue.getState().activeBubbles.South;
    expect(bubble?.banterId).toBe("b-muted-fail");
    expect(bubble?.audioFallback).toBe(true);
    expect(shouldShowBubbleText(bubble!, true)).toBe(true);

    // Original dwell timer expires cleanly.
    const initialTimer = scheduled.get(initialTimerId!)!;
    scheduled.delete(initialTimerId!);
    initialTimer.cb();
    expect(queue.getState().activeBubbles.South).toBeNull();

    queue.dispose();
  });

  it("downgrades an active Tier 3 ImpactCutIn immediately when reducedEffects is enabled mid-flight", () => {
    const effectsBus = createPresentationEffectsBus(false);
    const queue = createPresentationQueue({ effectsBus });
    queue.enqueueServerMessage({ TableSnapshot: makeSnapshot(1, "Standard") });

    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 2,
        to_seq: 2,
        events: [
          {
            seq: 2,
            kind: {
              HandSettled: {
                settlement: makeSettlement(
                  {
                    Win: {
                      discarder: null,
                      winning_tile: 31,
                      winners: [
                        {
                          seat: "South",
                          win_kind: "Tsumo",
                          total_fan: 4,
                          base_points: 16,
                          items: [{ code: "QingYiSe", label: "清一色", fan: 4 }],
                        },
                      ],
                    },
                  },
                  [-8, 24, -8, -8],
                ),
              },
            },
          },
        ],
        updated_legal_actions: ["ConfirmNextHand"],
      },
    });

    expect(queue.getState().activeImpact).toMatchObject({
      tier: 3,
      emblemKey: "hu_zimo",
      dampedShake: true,
      warmFlash: true,
      particles: true,
      speedlines: true,
      darkBackdrop: true,
      reducedEffects: false,
    });

    effectsBus.setReducedEffects(true);

    expect(queue.getState().activeImpact).toMatchObject({
      tier: 3,
      emblemKey: "hu_zimo",
      dampedShake: false,
      warmFlash: false,
      particles: false,
      speedlines: false,
      darkBackdrop: false,
      reducedEffects: true,
    });

    queue.dispose();
  });

  it("serializes baoting declaration with lightweight impact cut-in, highlight banter priority, and reduced-effects downgrade", () => {
    const effectsBus = createPresentationEffectsBus(false);
    const queue = createPresentationQueue({ effectsBus });
    const semantics: SemanticGameEvent[] = [];
    queue.onSemanticEvent((event) => semantics.push(event));

    const snap = makeSnapshot(3, "Standard");
    snap.seats[1] = {
      ...snap.seats[1],
      kind: "Ai",
      nickname: "大川",
      persona_id: "QuickHothead",
      mood: "Smug",
    };
    queue.enqueueServerMessage({ TableSnapshot: snap });

    queue.enqueueServerMessage({
      EventBatch: {
        from_seq: 4,
        to_seq: 4,
        events: [
          {
            seq: 4,
            kind: {
              TileDiscarded: {
                seat: "South",
                tile: 9,
                is_tsumogiri: false,
                is_baoting: true,
              },
            },
          },
        ],
        updated_legal_actions: [],
      },
    });

    expect(semantics.at(-1)).toMatchObject({
      type: "BaotingDeclared",
      seat: "South",
      tile: 9,
    });
    expect(queue.getState().activeImpact).toMatchObject({
      kind: "baoting",
      emblemKey: null,
      label: "报听！",
      durationMs: 650,
      skippable: false,
      reducedEffects: false,
    });
    expect(queue.getState().snapshot?.player_view?.seats[1].is_baoting).toBe(true);
    expect(queue.getState().snapshot?.player_view?.seats[1].baoting_seq).toBe(4);

    // Banter referencing the baoting seq receives highlight priority
    queue.enqueueServerMessage({
      TableBanter: {
        banter_id: "b-baoting",
        seat: "South",
        persona_id: "QuickHothead",
        mood: "Smug",
        text: "报听！你们小心点打！",
        event_seq: 4,
        reply_to_seat: null,
      },
    });
    expect(queue.getState().activeBubbles.South).toMatchObject({
      banterId: "b-baoting",
      priority: "highlight",
    });

    // Live reducedEffects downgrade clears motion while preserving the active frame
    effectsBus.setReducedEffects(true);
    expect(queue.getState().activeImpact).toMatchObject({
      kind: "baoting",
      dampedShake: false,
      warmFlash: false,
      particles: false,
      speedlines: false,
      reducedEffects: true,
    });

    // Impact clears automatically once the 650ms window elapses
    vi.advanceTimersByTime(649);
    expect(queue.getState().activeImpact).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(queue.getState().activeImpact).toBeNull();

    queue.dispose();
  });

  it("shows TableChatBroadcast as a 4-6s dynamic table_chat bubble with zero BanterVoice events even in hideAiBanterText mode", () => {
    const queue = createPresentationQueue({ banterDurationMs: 5500 });
    const semantics: SemanticGameEvent[] = [];
    const banterVoiceEvents: Array<{ type: string }> = [];
    queue.onSemanticEvent((ev) => semantics.push(ev));
    queue.onBanterVoiceEvent((ev) => banterVoiceEvents.push(ev));

    const snap = makeSnapshot(3, "Fast");
    snap.seats[0] = { ...snap.seats[0], kind: "Human", nickname: "小王" };
    snap.seats[2] = { ...snap.seats[2], kind: "Human", nickname: "老周" };
    queue.enqueueServerMessage({ TableSnapshot: snap });
    queue.setHideAiBanterText(true);
    banterVoiceEvents.length = 0;

    // 1. Short chat (2 chars) stays in [4000, 6000]ms even on Fast pace.
    queue.enqueueServerMessage({
      TableChatBroadcast: { seat: "East", text: "稳了" },
    });
    expect(semantics.at(-1)).toMatchObject({
      type: "TableChatBroadcast",
      seat: "East",
      relativeRole: "自家",
    });
    expect(banterVoiceEvents).toEqual([]);
    expect(queue.getState().activeBubbles.East).toMatchObject({
      kind: "table_chat",
      seat: "East",
      banterId: null,
      emote: null,
      text: "稳了",
    });
    // Still visible just under 4000ms, dismisses within 6000ms.
    vi.advanceTimersByTime(3999);
    expect(queue.getState().activeBubbles.East?.text).toBe("稳了");
    vi.advanceTimersByTime(200);
    expect(queue.getState().activeBubbles.East).toBeNull();

    // 2. Long 40-char chat stays longer (up to 6000ms) and dismisses at 6000ms.
    const longText = "这手牌真是越摸越顺，感觉下巡就要自摸清一色了，大家可得盯紧点别乱点炮啊哈哈哈！";
    queue.enqueueServerMessage({
      TableChatBroadcast: { seat: "West", text: longText },
    });
    expect(queue.getState().activeBubbles.West).toMatchObject({
      kind: "table_chat",
      seat: "West",
      text: longText,
    });
    vi.advanceTimersByTime(5500);
    expect(queue.getState().activeBubbles.West?.text).toBe(longText);
    vi.advanceTimersByTime(600);
    expect(queue.getState().activeBubbles.West).toBeNull();
    expect(banterVoiceEvents).toEqual([]);

    // 3. Pruned if seat ceases to be Human on LobbyUpdated.
    queue.enqueueServerMessage({
      TableChatBroadcast: { seat: "West", text: "还在吗" },
    });
    expect(queue.getState().activeBubbles.West?.kind).toBe("table_chat");
    const nextSeats = snap.seats.map((s) =>
      s.seat === "West" ? { ...s, kind: "Ai" as const } : s,
    ) as typeof snap.seats;
    queue.enqueueServerMessage({
      LobbyUpdated: {
        phase: "InMatch",
        config: snap.config,
        seats: nextSeats,
        slow_think_nudge_enabled: true,
      },
    });
    expect(queue.getState().activeBubbles.West).toBeNull();

    queue.dispose();
  });
});
