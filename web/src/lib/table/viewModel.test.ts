import { describe, expect, it } from "vitest";
import type { DiscardEntry } from "../protocol/generated/DiscardEntry";
import type { MeldView } from "../protocol/generated/MeldView";
import type { Seat } from "../protocol/generated/Seat";
import {
  matchModeLabel,
  patchLobbyConfig,
} from "../lobby/lobbyConfig";
import { makePlayerView, makePublicSeatView } from "./testFixtures";
import {
  formatCompactRoundTitle,
  formatRoundTitle,
  getDragonKind,
  getSuitUnit,
  getTileLabel,
  getTileRank,
  getTileSuit,
  getTileTone,
} from "./tiles";
import {
  buildActionBarItems,
  buildMatchStandings,
  buildMeldRenderItems,
  buildRevealedMeldItems,
  buildSeatBadgeModel,
  buildTableSeatCardModels,
  buildVisibleRiverRows,
  computeCanvasResolution,
  deriveTurnCueState,
  extractContentBoxSize,
  findLegalBaotingAction,
  findLegalDiscardAction,
  formatScoreDelta,
  formatSeatStatusSuffix,
  getRelativeSeats,
  hasLegalBaotingAction,
  resolveActionBarKeyIntent,
  resolveActionBarShortcut,
  resolveBaotingRiverSeq,
  seatRelativeSlot,
} from "./viewModel";

describe("tile metadata helpers", () => {
  it("maps all 34 tiles (0..33) to suit, rank, and canonical labels", () => {
    expect(getTileSuit(0)).toBe("Man");
    expect(getTileRank(0)).toBe(1);
    expect(getTileLabel(0)).toBe("一万");
    expect(getTileLabel(8)).toBe("九万");

    expect(getTileSuit(9)).toBe("Bamboo");
    expect(getTileRank(9)).toBe(1);
    expect(getTileLabel(9)).toBe("一条");
    expect(getTileLabel(17)).toBe("九条");

    expect(getTileSuit(18)).toBe("Dot");
    expect(getTileRank(26)).toBe(9);
    expect(getTileLabel(18)).toBe("一筒");
    expect(getTileLabel(26)).toBe("九筒");

    expect(getTileSuit(27)).toBe("Wind");
    expect(getTileRank(27)).toBeNull();
    expect([27, 28, 29, 30].map(getTileLabel)).toEqual([
      "东",
      "南",
      "西",
      "北",
    ]);

    expect(getTileSuit(31)).toBe("Dragon");
    expect(getTileRank(33)).toBeNull();
    expect([31, 32, 33].map(getTileLabel)).toEqual(["中", "发", "白"]);
    expect([31, 32, 33].map(getDragonKind)).toEqual(["Red", "Green", "White"]);
    expect(getDragonKind(0)).toBeNull();
    expect([getSuitUnit("Man"), getSuitUnit("Bamboo"), getSuitUnit("Dot"), getSuitUnit("Dragon")]).toEqual([
      "万",
      "条",
      "筒",
      "",
    ]);
    expect([0, 9, 18, 27, 31, 32, 33].map(getTileTone)).toEqual([
      "man",
      "bamboo",
      "dot",
      "ink",
      "red",
      "bamboo",
      "dot",
    ]);
  });

  it("formats round titles with GLOSSARY terms", () => {
    expect(
      formatRoundTitle({
        wind_round: "East",
        hand_number: 3,
        dealer_streak: 0,
        dealer: "West",
        active_seat: "West",
      }),
    ).toBe("东风圈 第 3 小局");
    expect(
      formatRoundTitle({
        wind_round: "East",
        hand_number: 2,
        dealer_streak: 2,
        dealer: "South",
        active_seat: "South",
      }),
    ).toBe("东风圈 第 2 小局 · 连庄 2");
    expect(
      formatCompactRoundTitle({
        wind_round: "East",
        hand_number: 3,
        dealer_streak: 0,
        dealer: "West",
        active_seat: "West",
      }),
    ).toBe("东3");
    expect(
      formatCompactRoundTitle({
        wind_round: "South",
        hand_number: 2,
        dealer_streak: 2,
        dealer: "South",
        active_seat: "South",
      }),
    ).toBe("南2·连2");
  });
});

describe("table viewModel helpers", () => {
  it("computes counter-clockwise relative seat positions for each viewer", () => {
    expect(getRelativeSeats("East")).toEqual({
      bottom: "East",
      right: "South",
      top: "West",
      left: "North",
    });
    expect(getRelativeSeats("West")).toEqual({
      bottom: "West",
      right: "North",
      top: "East",
      left: "South",
    });
    expect(seatRelativeSlot("West", "West")).toBe("bottom");
    expect(seatRelativeSlot("West", "North")).toBe("right");
    expect(seatRelativeSlot("West", "East")).toBe("top");
    expect(seatRelativeSlot("West", "South")).toBe("left");
  });

  it("omits claimed discards and chunks rivers strictly into 6-tile rows", () => {
    const river: DiscardEntry[] = [
      { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 1, is_baoting_declare: false },
      { tile: 1, is_tsumogiri: true, claimed_by: "South", seq: 2, is_baoting_declare: false },
      { tile: 2, is_tsumogiri: false, claimed_by: null, seq: 3, is_baoting_declare: false },
      { tile: 3, is_tsumogiri: true, claimed_by: null, seq: 4, is_baoting_declare: false },
      { tile: 4, is_tsumogiri: false, claimed_by: null, seq: 5, is_baoting_declare: false },
      { tile: 5, is_tsumogiri: false, claimed_by: null, seq: 6, is_baoting_declare: false },
      { tile: 6, is_tsumogiri: true, claimed_by: null, seq: 7, is_baoting_declare: false },
      { tile: 7, is_tsumogiri: false, claimed_by: null, seq: 8, is_baoting_declare: false },
    ];

    const rows = buildVisibleRiverRows(river);
    expect(rows).toHaveLength(2);
    expect(rows[0].map((e) => e.tile)).toEqual([0, 2, 3, 4, 5, 6]);
    expect(rows[0][2].is_tsumogiri).toBe(true);
    expect(rows[1].map((e) => e.tile)).toEqual([7]);

    const wideRows = buildVisibleRiverRows(river, 10);
    expect(wideRows).toHaveLength(1);
    expect(wideRows[0].map((e) => e.tile)).toEqual([0, 2, 3, 4, 5, 6, 7]);

    const sideCols = buildVisibleRiverRows(river, 4);
    expect(sideCols).toHaveLength(2);
    expect(sideCols[0].map((e) => e.tile)).toEqual([0, 2, 3, 4]);
    expect(sideCols[1].map((e) => e.tile)).toEqual([5, 6, 7]);
  });

  it("projects meld tiles with viewer vs opponent ConcealedKong and pendingAddedKong", () => {
    const melds: MeldView[] = [
      { Pon: { tile: 27, from_seat: "South", seq: 6 } },
      { ConcealedKong: { tile: 31, seq: 9 } },
      { ConcealedKong: { tile: null, seq: 12 } },
    ];

    const items = buildMeldRenderItems(melds, { seat: "East", tile: 27 }, "East");
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      kind: "Pon",
      pendingAddedKong: true,
    });
    expect(items[0].tiles).toEqual([
      { tile: 27, faceUp: true },
      { tile: 27, faceUp: true },
      { tile: 27, faceUp: false },
    ]);
    // Viewer concealed kong exposes the tile face-up in 3-back-1-face layout
    expect(items[1].tiles).toEqual([
      { tile: null, faceUp: false },
      { tile: null, faceUp: false },
      { tile: 31, faceUp: true },
      { tile: null, faceUp: false },
    ]);
    // Opponent concealed kong renders 4 face-down backs
    expect(items[2].tiles).toEqual([
      { tile: null, faceUp: false },
      { tile: null, faceUp: false },
      { tile: null, faceUp: false },
      { tile: null, faceUp: false },
    ]);
  });

  it("marks Pon, ExposedKong, and AddedKong source facedown slot across all 4 screen slots and 3 feeder directions", () => {
    // Explicit worked-example truth table for viewer=East:
    // bottom=East, right=South, top=West, left=North (counter-clockwise ADR-0008).
    // Expected faceUp patterns are ordered along the canvas drawing axis:
    //   bottom/top: left -> right (ascending x); left/right: top -> bottom (ascending y).
    const cases: Array<{
      slot: "bottom" | "top" | "left" | "right";
      owner: Seat;
      feederRole: "上家" | "对门" | "下家";
      fromSeat: Seat;
      ponFaceUp: [boolean, boolean, boolean];
      kongFaceUp: [boolean, boolean, boolean, boolean];
    }> = [
      // bottom (East facing up; owner's left = screen left)
      { slot: "bottom", owner: "East", feederRole: "上家", fromSeat: "North", ponFaceUp: [false, true, true], kongFaceUp: [false, true, true, true] },
      { slot: "bottom", owner: "East", feederRole: "对门", fromSeat: "West", ponFaceUp: [true, false, true], kongFaceUp: [true, false, true, true] },
      { slot: "bottom", owner: "East", feederRole: "下家", fromSeat: "South", ponFaceUp: [true, true, false], kongFaceUp: [true, true, true, false] },
      // top (West facing down; owner's left = screen right -> mirrored)
      { slot: "top", owner: "West", feederRole: "上家", fromSeat: "South", ponFaceUp: [true, true, false], kongFaceUp: [true, true, true, false] },
      { slot: "top", owner: "West", feederRole: "对门", fromSeat: "East", ponFaceUp: [true, false, true], kongFaceUp: [true, true, false, true] },
      { slot: "top", owner: "West", feederRole: "下家", fromSeat: "North", ponFaceUp: [false, true, true], kongFaceUp: [false, true, true, true] },
      // left (North facing right; owner's left = screen top)
      { slot: "left", owner: "North", feederRole: "上家", fromSeat: "West", ponFaceUp: [false, true, true], kongFaceUp: [false, true, true, true] },
      { slot: "left", owner: "North", feederRole: "对门", fromSeat: "South", ponFaceUp: [true, false, true], kongFaceUp: [true, false, true, true] },
      { slot: "left", owner: "North", feederRole: "下家", fromSeat: "East", ponFaceUp: [true, true, false], kongFaceUp: [true, true, true, false] },
      // right (South facing left; owner's left = screen bottom -> mirrored)
      { slot: "right", owner: "South", feederRole: "上家", fromSeat: "East", ponFaceUp: [true, true, false], kongFaceUp: [true, true, true, false] },
      { slot: "right", owner: "South", feederRole: "对门", fromSeat: "North", ponFaceUp: [true, false, true], kongFaceUp: [true, true, false, true] },
      { slot: "right", owner: "South", feederRole: "下家", fromSeat: "West", ponFaceUp: [false, true, true], kongFaceUp: [false, true, true, true] },
    ];

    for (const c of cases) {
      const melds: MeldView[] = [
        { Pon: { tile: 12, from_seat: c.fromSeat, seq: 1 } },
        { ExposedKong: { tile: 15, from_seat: c.fromSeat, seq: 2 } },
        { AddedKong: { tile: 20, from_seat: c.fromSeat, seq: 3 } },
      ];
      const items = buildMeldRenderItems(
        melds,
        { seat: c.owner, tile: 12 },
        c.owner,
        c.slot,
      );
      expect(items[0].kind).toBe("Pon");
      expect(items[0].pendingAddedKong).toBe(true);
      expect(items[0].tiles.map((s) => s.faceUp)).toEqual(c.ponFaceUp);
      expect(items[0].tiles.map((s) => s.tile)).toEqual([12, 12, 12]);

      expect(items[1].kind).toBe("ExposedKong");
      expect(items[1].tiles.map((s) => s.faceUp)).toEqual(c.kongFaceUp);
      expect(items[1].tiles.map((s) => s.tile)).toEqual([15, 15, 15, 15]);

      expect(items[2].kind).toBe("AddedKong");
      expect(items[2].tiles.map((s) => s.faceUp)).toEqual(c.kongFaceUp);
      expect(items[2].tiles.map((s) => s.tile)).toEqual([20, 20, 20, 20]);
    }

    // Defensive fallback: invalid self-feeder keeps all tiles face-up
    const selfFeed = buildMeldRenderItems(
      [
        { Pon: { tile: 5, from_seat: "East", seq: 10 } },
        { ExposedKong: { tile: 6, from_seat: "East", seq: 11 } },
      ],
      null,
      "East",
      "bottom",
    );
    expect(selfFeed[0].tiles.map((s) => s.faceUp)).toEqual([true, true, true]);
    expect(selfFeed[1].tiles.map((s) => s.faceUp)).toEqual([true, true, true, true]);
  });

  it("matches legal Discard actions strictly by tile and from_drawn", () => {
    const legal = [
      { Discard: { tile: 5, from_drawn: false } },
      { Discard: { tile: 5, from_drawn: true } },
    ];
    expect(findLegalDiscardAction(legal, 5, true)).toEqual({
      Discard: { tile: 5, from_drawn: true },
    });
    expect(findLegalDiscardAction(legal, 5, false)).toEqual({
      Discard: { tile: 5, from_drawn: false },
    });
    expect(findLegalDiscardAction(legal, 9, false)).toBeNull();
  });

  it("builds ActionBar items strictly from legal_actions and never renders Chi in Tuidaohu", () => {
    const view = makePlayerView({
      legal_actions: [
        { Discard: { tile: 5, from_drawn: true } },
        "Pass",
        { Pon: { tile: 27 } },
        { ExposedKong: { tile: 27 } },
        { AddedKong: { tile: 9 } },
        { ConcealedKong: { tile: 31 } },
        { RobKongHu: { tile: 28 } },
        { Ron: { tile: 18 } },
        "Tsumo",
        { Chi: { tile: 1, with: [0, 2] } },
      ],
    });

    const items = buildActionBarItems(view);
    expect(items.map((item) => item.label)).toEqual([
      "自摸",
      "点炮胡",
      "抢杠胡",
      "暗杠",
      "补杠",
      "明杠",
      "碰",
      "过",
    ]);
    expect(items.map((item) => item.shortcutKey)).toEqual([
      "h",
      "h",
      "h",
      "g",
      "g",
      "g",
      "p",
      "escape",
    ]);
    expect(items.some((item) => item.label.includes("吃"))).toBe(false);

    expect(matchModeLabel("EastOnly")).toBe("东风战");
    expect(matchModeLabel("FreeTable")).toBe("自由桌");
    expect(
      patchLobbyConfig(
        {
          mode: "EastOnly",
          seating: "Random",
          ai_difficulty: "Strong",
          pace: "Standard",
      require_baoting: true,
        },
        { mode: "FreeTable", pace: "Fast" },
      ),
    ).toEqual({
      mode: "FreeTable",
      seating: "Random",
      ai_difficulty: "Strong",
      pace: "Fast",
      require_baoting: true,
    });

    // BetweenHands actions are excluded from in-play ActionBar
    const betweenHands = makePlayerView({
      phase: "BetweenHands",
      legal_actions: ["ConfirmNextHand", "EndMatch"],
    });
    expect(buildActionBarItems(betweenHands)).toEqual([]);
  });

  it("computes clamped DPR <= 2 and extracts ResizeObserver contentBoxSize safely", () => {
    expect(computeCanvasResolution(1)).toBe(1);
    expect(computeCanvasResolution(2)).toBe(2);
    expect(computeCanvasResolution(3)).toBe(2);
    expect(computeCanvasResolution(0)).toBe(1);

    expect(
      extractContentBoxSize({
        contentBoxSize: [{ inlineSize: 960.4, blockSize: 640.8 }],
      }),
    ).toEqual({ width: 960, height: 641 });

    expect(
      extractContentBoxSize({
        contentBoxSize: { inlineSize: 390, blockSize: 520 },
      }),
    ).toEqual({ width: 390, height: 520 });

    expect(
      extractContentBoxSize({
        contentRect: { width: 412, height: 600 },
      }),
    ).toEqual({ width: 412, height: 600 });
  });

  it("formats revealed melds (keeping Pon/ExposedKong/AddedKong all face-up and revealing ConcealedKong), score deltas, and MatchSummary standings", () => {
    const revealed = buildRevealedMeldItems([
      { Pon: { tile: 10, from_seat: "South", seq: 5 } },
      { ExposedKong: { tile: 14, from_seat: "West", seq: 6 } },
      { AddedKong: { tile: 21, from_seat: "North", seq: 7 } },
      { ConcealedKong: { tile: 32, seq: 8 } },
    ]);
    expect(revealed).toHaveLength(4);
    expect(revealed[0].tiles).toEqual([
      { tile: 10, faceUp: true },
      { tile: 10, faceUp: true },
      { tile: 10, faceUp: true },
    ]);
    expect(revealed[1].tiles).toEqual([
      { tile: 14, faceUp: true },
      { tile: 14, faceUp: true },
      { tile: 14, faceUp: true },
      { tile: 14, faceUp: true },
    ]);
    expect(revealed[2].tiles).toEqual([
      { tile: 21, faceUp: true },
      { tile: 21, faceUp: true },
      { tile: 21, faceUp: true },
      { tile: 21, faceUp: true },
    ]);
    expect(revealed[3].kind).toBe("ConcealedKong");
    expect(revealed[3].tiles).toEqual([
      { tile: null, faceUp: false },
      { tile: null, faceUp: false },
      { tile: 32, faceUp: true },
      { tile: null, faceUp: false },
    ]);

    expect(formatScoreDelta(12)).toBe("+12");
    expect(formatScoreDelta(0)).toBe("0");
    expect(formatScoreDelta(-6)).toBe("-6");

    const seats = (["East", "South", "West", "North"] as const).map(
      (seat, idx) => ({
        seat,
        kind: idx === 0 ? ("Human" as const) : ("Ai" as const),
        nickname: idx === 0 ? "小明" : `AI ${idx}`,
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      }),
    ) as [
      {
        seat: Seat;
        kind: "Human";
        nickname: string;
        connected: boolean;
        ai_assisted: boolean;
        ai_difficulty: null;
        ai_style: null;
        persona_id: null;
        mood: null;
        voice_pack_id: null;
      },
      {
        seat: Seat;
        kind: "Ai";
        nickname: string;
        connected: boolean;
        ai_assisted: boolean;
        ai_difficulty: null;
        ai_style: null;
        persona_id: null;
        mood: null;
        voice_pack_id: null;
      },
      {
        seat: Seat;
        kind: "Ai";
        nickname: string;
        connected: boolean;
        ai_assisted: boolean;
        ai_difficulty: null;
        ai_style: null;
        persona_id: null;
        mood: null;
        voice_pack_id: null;
      },
      {
        seat: Seat;
        kind: "Ai";
        nickname: string;
        connected: boolean;
        ai_assisted: boolean;
        ai_difficulty: null;
        ai_style: null;
        persona_id: null;
        mood: null;
        voice_pack_id: null;
      },
    ];

    const standings = buildMatchStandings(
      {
        mode: "EastOnly",
        hands_played: 4,
        initial_scores: [0, 0, 0, 0],
        final_scores: [-4, 12, 0, -8],
        net_deltas: [-4, 12, 0, -8],
      },
      seats,
    );
    expect(standings.map((row) => row.seat)).toEqual([
      "South",
      "West",
      "East",
      "North",
    ]);
    expect(standings[0]).toMatchObject({
      rank: 1,
      seatName: "",
      nickname: "AI 1",
      finalScore: 12,
      netDelta: 12,
    });
    expect(standings[2]).toMatchObject({
      rank: 3,
      seatName: "",
      nickname: "小明",
    });

    const seatedStandings = buildMatchStandings(
      {
        mode: "EastOnly",
        hands_played: 4,
        initial_scores: [0, 0, 0, 0],
        final_scores: [-4, 12, 0, -8],
        net_deltas: [-4, 12, 0, -8],
      },
      seats,
      "East",
    );
    expect(seatedStandings[0]).toMatchObject({
      rank: 1,
      seat: "South",
      seatName: "下家",
      nickname: "AI 1",
    });
    expect(seatedStandings[2]).toMatchObject({
      rank: 3,
      seat: "East",
      seatName: "自家",
      nickname: "小明",
    });
    for (const row of [...standings, ...seatedStandings]) {
      expect(row.seatName).not.toMatch(/东座|南座|西座|北座/);
      expect(row.nickname).not.toMatch(/东座|南座|西座|北座/);
    }
  });

  it("resolves H/G/P/Esc ActionBar shortcuts only when unobstructed and unambiguous", () => {
    const view = makePlayerView({
      legal_actions: [{ Pon: { tile: 27 } }, "Pass"],
    });
    const items = buildActionBarItems(view);

    expect(
      resolveActionBarShortcut(items, "p", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
      }),
    ).toEqual({ Pon: { tile: 27 } });

    expect(
      resolveActionBarShortcut(items, "Escape", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
      }),
    ).toBe("Pass");

    // Disabled when modal open, input focused, or ActionBar disabled
    expect(
      resolveActionBarShortcut(items, "p", {
        disabled: false,
        hasModalOpen: true,
        isInputFocused: false,
      }),
    ).toBeNull();
    expect(
      resolveActionBarShortcut(items, "p", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: true,
      }),
    ).toBeNull();
    expect(
      resolveActionBarShortcut(items, "Escape", {
        disabled: true,
        hasModalOpen: false,
        isInputFocused: false,
      }),
    ).toBeNull();

    // Suppress Escape when exiting native fullscreen without blocking Pon/Kong/Hu
    expect(
      resolveActionBarShortcut(items, "Escape", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        suppressEscape: true,
      }),
    ).toBeNull();
    expect(
      resolveActionBarShortcut(items, "p", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        suppressEscape: true,
      }),
    ).toEqual({ Pon: { tile: 27 } });

    // Ambiguous multiple kong actions do not fire blindly on G
    const multiKongItems = buildActionBarItems(
      makePlayerView({
        legal_actions: [
          { ConcealedKong: { tile: 31 } },
          { AddedKong: { tile: 9 } },
          "Pass",
        ],
      }),
    );
    expect(
      resolveActionBarShortcut(multiKongItems, "g", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
      }),
    ).toBeNull();
  });

  it("single-sources ActionBar keyboard intent including T toggle in/out of baotingSelecting and Escape guard", () => {
    const view = makePlayerView({
      legal_actions: [
        { Discard: { tile: 31, from_drawn: false } },
        { DeclareBaoting: { tile: 31, from_drawn: false } },
        { ConcealedKong: { tile: 9 } },
        "Pass",
      ],
    });
    const items = buildActionBarItems(view);

    // T enters baotingSelecting when legal baoting is available
    expect(
      resolveActionBarKeyIntent(items, "t", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: true,
        baotingSelecting: false,
      }),
    ).toEqual({ kind: "enter_baoting_select" });
    expect(
      resolveActionBarKeyIntent(items, "T", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: true,
        baotingSelecting: false,
      }),
    ).toEqual({ kind: "enter_baoting_select" });

    // T toggles back OUT of baotingSelecting even when suppressEscape is true
    expect(
      resolveActionBarKeyIntent(items, "t", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        suppressEscape: true,
        canBaoting: true,
        baotingSelecting: true,
      }),
    ).toEqual({ kind: "cancel_baoting_select" });

    // Escape cancels baotingSelecting unless suppressEscape is set
    expect(
      resolveActionBarKeyIntent(items, "Escape", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: true,
        baotingSelecting: true,
      }),
    ).toEqual({ kind: "cancel_baoting_select" });
    expect(
      resolveActionBarKeyIntent(items, "Escape", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        suppressEscape: true,
        canBaoting: true,
        baotingSelecting: true,
      }),
    ).toBeNull();

    // While in baotingSelecting, other action shortcuts (e.g. G for Kong) are suppressed
    expect(
      resolveActionBarKeyIntent(items, "g", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: true,
        baotingSelecting: true,
      }),
    ).toBeNull();

    // Outside baotingSelecting, regular action shortcuts still dispatch
    expect(
      resolveActionBarKeyIntent(items, "g", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: true,
        baotingSelecting: false,
      }),
    ).toEqual({ kind: "action", action: { ConcealedKong: { tile: 9 } } });

    // Without legal baoting, T does nothing
    expect(
      resolveActionBarKeyIntent(items, "t", {
        disabled: false,
        hasModalOpen: false,
        isInputFocused: false,
        canBaoting: false,
        baotingSelecting: false,
      }),
    ).toBeNull();

    // Modal, disabled, or focused input blocks T and Escape alike
    for (const guard of [
      { disabled: true, hasModalOpen: false, isInputFocused: false },
      { disabled: false, hasModalOpen: true, isInputFocused: false },
      { disabled: false, hasModalOpen: false, isInputFocused: true },
    ]) {
      expect(
        resolveActionBarKeyIntent(items, "t", {
          ...guard,
          canBaoting: true,
          baotingSelecting: false,
        }),
      ).toBeNull();
      expect(
        resolveActionBarKeyIntent(items, "t", {
          ...guard,
          canBaoting: true,
          baotingSelecting: true,
        }),
      ).toBeNull();
      expect(
        resolveActionBarKeyIntent(items, "Escape", {
          ...guard,
          canBaoting: true,
          baotingSelecting: true,
        }),
      ).toBeNull();
    }
  });

  it("builds corner seat badge view models with 2-char relative role, dealer, active, offline, and score tags", () => {
    const model = buildSeatBadgeModel(
      "South",
      {
        seat: "South",
        score: 8,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
      },
      {
        seat: "South",
        kind: "Human",
        nickname: "小红",
        connected: false,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      },
      "East",
      "South",
      "South",
    );

    expect(model).toEqual({
      role: "下家",
      isDealer: true,
      isActive: true,
      isOffline: true,
      isAiAssisted: false,
      isBaoting: false,
      statusSuffix: "离线",
      name: "小红",
      scoreText: "+8",
      personaId: null,
      mood: null,
    });
    expect(formatSeatStatusSuffix(false, false)).toBe("");
    expect(formatSeatStatusSuffix(true, false)).toBe("离线");
    expect(formatSeatStatusSuffix(false, true)).toBe("托管");
    expect(formatSeatStatusSuffix(true, true)).toBe("离线托管");
    expect("wind" in model).toBe(false);

    const baotingModel = buildSeatBadgeModel(
      "East",
      {
        seat: "East",
        score: 4,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
        is_baoting: false,
        baoting_seq: null,
      },
      {
        seat: "East",
        kind: "Human",
        nickname: "阿明",
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      },
      "East",
      "East",
      "East",
      true,
    );
    expect(baotingModel.isBaoting).toBe(true);

    const assistedModel = buildSeatBadgeModel(
      "South",
      {
        seat: "South",
        score: 8,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
      },
      {
        seat: "South",
        kind: "Human",
        nickname: "小红",
        connected: false,
        ai_assisted: true,
        ai_difficulty: "Strong",
        ai_style: "Balanced",
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      },
      "East",
      "South",
      "South",
    );
    expect(assistedModel.isAiAssisted).toBe(true);
    expect(assistedModel.isOffline).toBe(true);
    expect(assistedModel.role).toBe("下家");

    const emptyHumanModel = buildSeatBadgeModel(
      "South",
      {
        seat: "South",
        score: 0,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
      },
      {
        seat: "South",
        kind: "Human",
        nickname: "",
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      },
      "East",
      "East",
      null,
    );
    expect(emptyHumanModel.role).toBe("下家");
    expect(emptyHumanModel.name).toBe("2号位");

    const whitespaceHumanModel = buildSeatBadgeModel(
      "West",
      {
        seat: "West",
        score: 0,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
      },
      {
        seat: "West",
        kind: "Human",
        nickname: "   ",
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: null,
      },
      "East",
      "East",
      null,
    );
    expect(whitespaceHumanModel.role).toBe("对门");
    expect(whitespaceHumanModel.name).toBe("3号位");

    const whitespaceAiModel = buildSeatBadgeModel(
      "North",
      {
        seat: "North",
        score: 0,
        hand_count: 13,
        river: [],
        melds: [],
        last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
      },
      {
        seat: "North",
        kind: "Ai",
        nickname: "   ",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "Balanced",
        persona_id: "QuickHothead",
        mood: "Tilted",
        voice_pack_id: null,
      },
      "East",
      "East",
      null,
    );
    expect(whitespaceAiModel.name).toBe("AI");
    expect(whitespaceAiModel.personaId).toBe("QuickHothead");
    expect(whitespaceAiModel.mood).toBe("Tilted");
  });

  it("assigns full 2-char counter-clockwise relative roles with zero wind characters across all 4 viewer perspectives", () => {
    const seats: Seat[] = ["East", "South", "West", "North"];
    const expectedByViewer: Record<Seat, Record<Seat, string>> = {
      East: { East: "自家", South: "下家", West: "对门", North: "上家" },
      South: { South: "自家", West: "下家", North: "对门", East: "上家" },
      West: { West: "自家", North: "下家", East: "对门", South: "上家" },
      North: { North: "自家", East: "下家", South: "对门", West: "上家" },
    };

    for (const viewer of seats) {
      for (const seat of seats) {
        const badge = buildSeatBadgeModel(
          seat,
          {
            seat,
            score: -4,
            hand_count: 13,
            river: [],
            melds: [],
            last_draw_or_meld_seq: 0,
      is_baoting: false,
      baoting_seq: null,
          },
          {
            seat,
            kind: "Ai",
            nickname: "",
            connected: true,
            ai_assisted: false,
            ai_difficulty: "Strong",
            ai_style: "Balanced",
            persona_id: null,
            mood: null,
            voice_pack_id: null,
          },
          viewer,
          "East",
          "West",
        );

        expect(badge.role).toBe(expectedByViewer[viewer][seat]);
        expect(badge.role).toHaveLength(2);
        expect(badge.role).not.toMatch(/[东南西北]/);
        expect(badge.isDealer).toBe(seat === "East");
        expect(badge.isActive).toBe(seat === "West");
        expect(badge.isOffline).toBe(false);
        expect(badge.isAiAssisted).toBe(false);
        expect(badge.name).toBe("AI");
        expect(badge.scoreText).toBe("-4");
      }
    }
  });

  it("projects unified top/left/right seat card models for both AI persona seats and non-self human seats", () => {
    const view = makePlayerView({
      viewer: "South",
      seats: [
        {
          seat: "East",
          score: 12,
          hand_count: 13,
          river: [],
          melds: [],
          last_draw_or_meld_seq: 0,
          is_baoting: false,
          baoting_seq: null,
        },
        {
          seat: "South",
          score: 0,
          hand_count: 13,
          river: [],
          melds: [],
          last_draw_or_meld_seq: 0,
          is_baoting: false,
          baoting_seq: null,
        },
        {
          seat: "West",
          score: -4,
          hand_count: 14,
          river: [],
          melds: [],
          last_draw_or_meld_seq: 0,
          is_baoting: false,
          baoting_seq: null,
        },
        {
          seat: "North",
          score: -8,
          hand_count: 13,
          river: [],
          melds: [],
          last_draw_or_meld_seq: 0,
          is_baoting: false,
          baoting_seq: null,
        },
      ],
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "West",
      },
    });
    const snapshot = {
      table_id: "tbl-seat-cards",
      phase: "InMatch" as const,
      config: {
        mode: "EastOnly" as const,
        seating: "KeepLobbySeats" as const,
        ai_difficulty: "Strong" as const,
        pace: "Standard" as const,
      require_baoting: true,
      },
      pace: "Standard" as const,
      seats: [
        {
          seat: "East" as const,
          kind: "Ai" as const,
          nickname: "老陈",
          connected: true,
          ai_assisted: false,
          ai_difficulty: "Strong" as const,
          ai_style: "DefensiveBigHand" as const,
          persona_id: "TiltedMaster" as const,
          mood: "Tilted" as const,
          voice_pack_id: null,
        },
        {
          seat: "South" as const,
          kind: "Human" as const,
          nickname: "玩家",
          connected: true,
          ai_assisted: false,
          ai_difficulty: null,
          ai_style: null,
          persona_id: null,
          mood: null,
          voice_pack_id: null,
        },
        {
          seat: "West" as const,
          kind: "Ai" as const,
          nickname: "小晚",
          connected: true,
          ai_assisted: false,
          ai_difficulty: "Strong" as const,
          ai_style: "DefensiveBigHand" as const,
          persona_id: "TeaSarcasm" as const,
          mood: "Mocking" as const,
          voice_pack_id: null,
        },
        {
          seat: "North" as const,
          kind: "Human" as const,
          nickname: "队友阿强",
          connected: false,
          ai_assisted: true,
          ai_difficulty: "Strong" as const,
          ai_style: "Balanced" as const,
          persona_id: null,
          mood: null,
          voice_pack_id: null,
        },
      ] as [
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
      ],
      your_seat: "South" as const,
      slow_think_nudge_enabled: true,
      seat_token: "tok",
      player_view: view,
      pending_destructive_op: null,
      seq: 2,
      server_version: "0.1.0",
      lan_urls: {
        preferred_ipv4_url: null,
        ipv4_urls: [],
        local_hostname_url: null,
      },
      host_is_loopback: true,
      client_is_remote: false,
    };

    const cards = buildTableSeatCardModels(snapshot, view);
    // Viewer = South -> right = West (AI TeaSarcasm, active), top = North (Human offline+assisted), left = East (AI TiltedMaster, dealer)
    expect(cards.top).toMatchObject({
      slot: "top",
      seat: "North",
      kind: "Human",
      role: "对门",
      name: "队友阿强",
      avatarInitial: "队",
      scoreText: "-8",
      isDealer: false,
      isActive: false,
      isOffline: true,
      isAiAssisted: true,
      isBaoting: false,
      statusSuffix: "离线托管",
      personaId: null,
      mood: null,
      moodShortLabel: null,
    });
    expect(cards.right).toMatchObject({
      slot: "right",
      seat: "West",
      kind: "Ai",
      role: "下家",
      personaId: "TeaSarcasm",
      mood: "Mocking",
      name: "小晚",
      avatarInitial: "小",
      scoreText: "-4",
      isDealer: false,
      isActive: true,
      isOffline: false,
      isAiAssisted: false,
      isBaoting: false,
      statusSuffix: "",
      moodShortLabel: "阴阳",
    });
    expect(cards.left).toMatchObject({
      slot: "left",
      seat: "East",
      kind: "Ai",
      role: "上家",
      personaId: "TiltedMaster",
      mood: "Tilted",
      name: "老陈",
      avatarInitial: "老",
      scoreText: "+12",
      isDealer: true,
      isActive: false,
      isBaoting: false,
      moodShortLabel: "红温",
    });
  });

  it("propagates public is_baoting status onto both AI persona cards and non-self human seat cards without leaking hidden hand fields", () => {
    const view = makePlayerView({
      viewer: "East",
      seats: [
        makePublicSeatView("East", { is_baoting: true, baoting_seq: 11 }),
        makePublicSeatView("South", { is_baoting: true, baoting_seq: 14 }),
        makePublicSeatView("West", { is_baoting: true, baoting_seq: 18 }),
        makePublicSeatView("North", { is_baoting: false, baoting_seq: null }),
      ],
    });
    const snapshot = {
      table_id: "t-baoting-cards",
      phase: "InMatch" as const,
      config: {
        mode: "EastOnly" as const,
        seating: "Random" as const,
        ai_difficulty: "Strong" as const,
        pace: "Standard" as const,
        require_baoting: true,
      },
      pace: "Standard" as const,
      seats: [
        {
          seat: "East" as const,
          kind: "Human" as const,
          nickname: "房主",
          connected: true,
          ai_assisted: false,
          ai_difficulty: null,
          ai_style: null,
          persona_id: null,
          mood: null,
          voice_pack_id: null,
        },
        {
          seat: "South" as const,
          kind: "Ai" as const,
          nickname: "大川",
          connected: true,
          ai_assisted: false,
          ai_difficulty: "Strong" as const,
          ai_style: "AggressiveFast" as const,
          persona_id: "QuickHothead" as const,
          mood: "Smug" as const,
          voice_pack_id: null,
        },
        {
          seat: "West" as const,
          kind: "Human" as const,
          nickname: "小王",
          connected: true,
          ai_assisted: false,
          ai_difficulty: null,
          ai_style: null,
          persona_id: null,
          mood: null,
          voice_pack_id: null,
        },
        {
          seat: "North" as const,
          kind: "Ai" as const,
          nickname: "老陈",
          connected: true,
          ai_assisted: false,
          ai_difficulty: "Strong" as const,
          ai_style: "Balanced" as const,
          persona_id: "TiltedMaster" as const,
          mood: "Deadpan" as const,
          voice_pack_id: null,
        },
      ] as [
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
        import("../protocol/generated/SeatInfo").SeatInfo,
      ],
      your_seat: "East" as const,
      slow_think_nudge_enabled: true,
      seat_token: "tok",
      player_view: view,
      pending_destructive_op: null,
      seq: 20,
      server_version: "0.1.0",
      lan_urls: {
        preferred_ipv4_url: null,
        ipv4_urls: [],
        local_hostname_url: null,
      },
      host_is_loopback: true,
      client_is_remote: false,
    };

    const cards = buildTableSeatCardModels(snapshot, view);
    expect(cards.right.isBaoting).toBe(true); // AI South
    expect(cards.top.isBaoting).toBe(true); // Human West
    expect(cards.left.isBaoting).toBe(false); // AI North
    expect("closed_tiles" in cards.right).toBe(false);
    expect("waits" in cards.top).toBe(false);

    // Self bottom badge defaults isBaoting directly from seatView.is_baoting
    const selfBadge = buildSeatBadgeModel(
      "East",
      view.seats[0],
      snapshot.seats[0],
      "East",
      "East",
      "East",
    );
    expect(selfBadge.isBaoting).toBe(true);
  });

  it("resolves the sideways baoting river tile seq, automatically shifting when claimed by Pon/ExposedKong", () => {
    // 1. Not baoting -> null
    const nonBaoting = makePublicSeatView("East", {
      is_baoting: false,
      baoting_seq: null,
      river: [
        { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 3, is_baoting_declare: false },
      ],
    });
    expect(resolveBaotingRiverSeq(nonBaoting)).toBeNull();

    // 2. Normal baoting declaration discard still in river -> that exact seq
    const normalBaoting = makePublicSeatView("East", {
      is_baoting: true,
      baoting_seq: 10,
      river: [
        { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 4, is_baoting_declare: false },
        { tile: 5, is_tsumogiri: false, claimed_by: null, seq: 10, is_baoting_declare: true },
        { tile: 7, is_tsumogiri: true, claimed_by: null, seq: 16, is_baoting_declare: false },
      ],
    });
    expect(resolveBaotingRiverSeq(normalBaoting)).toBe(10);

    // 3. Declaration discard claimed by South Pon -> shifts to first remaining discard with seq >= baoting_seq
    const claimedThenNext = makePublicSeatView("East", {
      is_baoting: true,
      baoting_seq: 10,
      river: [
        { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 4, is_baoting_declare: false },
        { tile: 5, is_tsumogiri: false, claimed_by: "South", seq: 10, is_baoting_declare: true },
        { tile: 7, is_tsumogiri: true, claimed_by: "West", seq: 16, is_baoting_declare: false },
        { tile: 9, is_tsumogiri: true, claimed_by: null, seq: 22, is_baoting_declare: false },
        { tile: 11, is_tsumogiri: true, claimed_by: null, seq: 28, is_baoting_declare: false },
      ],
    });
    expect(resolveBaotingRiverSeq(claimedThenNext)).toBe(22);

    // 4. Declaration discard claimed and no later unclaimed discard yet -> null
    const claimedNoNext = makePublicSeatView("East", {
      is_baoting: true,
      baoting_seq: 10,
      river: [
        { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 4, is_baoting_declare: false },
        { tile: 5, is_tsumogiri: false, claimed_by: "South", seq: 10, is_baoting_declare: true },
      ],
    });
    expect(resolveBaotingRiverSeq(claimedNoNext)).toBeNull();
  });
});

describe("deriveTurnCueState (4-layer turn cue)", () => {
  it("derives discard_drawn for 13+1 drawn turn with stage wash, breathing, drawn lift/caret, and gold pill", () => {
    const view = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
        drawn_tile: 5,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [
        { Discard: { tile: 5, from_drawn: true } },
        { Discard: { tile: 0, from_drawn: false } },
      ],
    });

    const cue = deriveTurnCueState({
      playerView: view,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });

    expect(cue).toEqual({
      mode: "discard_drawn",
      activeSlot: "bottom",
      showStageWash: true,
      animateBreath: true,
      highlightDrawnTile: true,
      turnPillText: "轮到你出牌",
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: "bottom",
    });
    expect(Object.keys(cue).sort()).toEqual([
      "activeSlot",
      "animateBreath",
      "centerEdgeGlowSlot",
      "dimViewerHand",
      "highlightDrawnTile",
      "mode",
      "showStageWash",
      "turnPillText",
      "waitHintText",
    ]);
  });

  it("derives discard_post_pon for 13-tile post-pon discard without drawn caret", () => {
    const view = makePlayerView({
      viewer: "South",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27],
        drawn_tile: null,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "South",
      },
      legal_actions: [{ Discard: { tile: 27, from_drawn: false } }],
    });

    const cue = deriveTurnCueState({
      playerView: view,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });

    expect(cue).toEqual({
      mode: "discard_post_pon",
      activeSlot: "bottom",
      showStageWash: true,
      animateBreath: true,
      highlightDrawnTile: false,
      turnPillText: "轮到你出牌 · 碰后请择牌打出",
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: "bottom",
    });
  });

  it("derives action_prompt when ActionBar items are available and suppresses turnPillText", () => {
    const reactionView = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
        drawn_tile: null,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "West",
      },
      legal_actions: [{ Pon: { tile: 27 } }, "Pass"],
    });

    expect(
      deriveTurnCueState({
        playerView: reactionView,
        pendingAddedKong: null,
        inputLocked: false,
        reducedEffects: false,
      }),
    ).toEqual({
      mode: "action_prompt",
      activeSlot: "top",
      showStageWash: true,
      animateBreath: true,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: "top",
    });

    // Self-turn with Tsumo + Discard also hands over Layer 2 slot to ActionBar
    const tsumoAndDiscardView = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
        drawn_tile: 31,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [
        "Tsumo",
        { Discard: { tile: 31, from_drawn: true } },
      ],
    });

    const tsumoCue = deriveTurnCueState({
      playerView: tsumoAndDiscardView,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(tsumoCue.mode).toBe("action_prompt");
    expect(tsumoCue.turnPillText).toBeNull();
    expect(tsumoCue.dimViewerHand).toBe(false);
    expect(tsumoCue.centerEdgeGlowSlot).toBe("bottom");
  });

  it("derives idle without dimming viewer hand when waiting on another seat, locked, pending added kong, or non-playing", () => {
    const waitingView = makePlayerView({
      viewer: "East",
      phase: "Playing",
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "North",
      },
      legal_actions: [],
    });

    expect(
      deriveTurnCueState({
        playerView: waitingView,
        pendingAddedKong: null,
        inputLocked: false,
        reducedEffects: false,
      }),
    ).toEqual({
      mode: "idle",
      activeSlot: "left",
      showStageWash: false,
      animateBreath: false,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: "等待上家行动…",
      dimViewerHand: false,
      centerEdgeGlowSlot: "left",
    });

    // inputLocked suppresses active turn cues without dimming viewer hand
    const lockedOwnTurn = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
        drawn_tile: 5,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [{ Discard: { tile: 5, from_drawn: true } }],
    });

    expect(
      deriveTurnCueState({
        playerView: lockedOwnTurn,
        pendingAddedKong: null,
        inputLocked: true,
        reducedEffects: false,
      }),
    ).toEqual({
      mode: "idle",
      activeSlot: "bottom",
      showStageWash: false,
      animateBreath: false,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: "bottom",
    });

    // Pending AddedKong on viewer shows waitHintText without dimming viewer hand
    const pendingKongSelf = makePlayerView({
      viewer: "East",
      phase: "Playing",
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [],
    });
    const pendingKongCue = deriveTurnCueState({
      playerView: pendingKongSelf,
      pendingAddedKong: { seat: "East", tile: 27 },
      inputLocked: false,
      reducedEffects: false,
    });
    expect(pendingKongCue.waitHintText).toBe("补杠待确认…");
    expect(pendingKongCue.dimViewerHand).toBe(false);

    // BetweenHands, MatchFinished, and null playerView reset all cues with dimViewerHand: false
    const betweenHands = makePlayerView({
      phase: "BetweenHands",
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: null,
      },
      legal_actions: ["ConfirmNextHand"],
    });
    expect(
      deriveTurnCueState({
        playerView: betweenHands,
        pendingAddedKong: null,
        inputLocked: false,
        reducedEffects: false,
      }),
    ).toEqual({
      mode: "idle",
      activeSlot: null,
      showStageWash: false,
      animateBreath: false,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: null,
    });

    const finishedView = makePlayerView({
      phase: "MatchFinished",
      turn: {
        wind_round: "East",
        hand_number: 4,
        dealer_streak: 0,
        dealer: "North",
        active_seat: null,
      },
      legal_actions: [],
    });
    expect(
      deriveTurnCueState({ playerView: finishedView }).dimViewerHand,
    ).toBe(false);
    expect(deriveTurnCueState({ playerView: null }).dimViewerHand).toBe(false);
  });

  it("disables animateBreath in reducedEffects mode while keeping static highlights intact", () => {
    const drawnView = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31],
        drawn_tile: 5,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [{ Discard: { tile: 5, from_drawn: true } }],
    });

    const cue = deriveTurnCueState({
      playerView: drawnView,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: true,
    });

    expect(cue.mode).toBe("discard_drawn");
    expect(cue.animateBreath).toBe(false);
    expect(cue.showStageWash).toBe(true);
    expect(cue.highlightDrawnTile).toBe(true);
    expect(cue.turnPillText).toBe("轮到你出牌");
    expect(cue.dimViewerHand).toBe(false);
    expect(cue.centerEdgeGlowSlot).toBe("bottom");
  });

  it("detects legal baoting actions and enters action_prompt when DeclareBaoting is available", () => {
    const baotingActions = [
      { Discard: { tile: 31, from_drawn: false } },
      { DeclareBaoting: { tile: 31, from_drawn: false } },
    ];
    expect(hasLegalBaotingAction(baotingActions)).toBe(true);
    expect(findLegalBaotingAction(baotingActions, 31, false)).toEqual({
      DeclareBaoting: { tile: 31, from_drawn: false },
    });
    expect(findLegalBaotingAction(baotingActions, 31, true)).toBeNull();
    expect(
      hasLegalBaotingAction([{ Discard: { tile: 31, from_drawn: false } }]),
    ).toBe(false);

    const view = makePlayerView({
      viewer: "East",
      phase: "Playing",
      legal_actions: baotingActions,
    });
    const cue = deriveTurnCueState({
      playerView: view,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(cue.mode).toBe("action_prompt");
  });

  it("shows compact auto-tsumogiri cue when viewer is baoting-locked with only a drawn discard", () => {
    const view = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 9, 9, 9, 22, 22, 24, 25],
        drawn_tile: 7,
      },
      turn: {
        wind_round: "East",
        hand_number: 1,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [{ Discard: { tile: 7, from_drawn: true } }],
    });
    view.seats[0].is_baoting = true;
    view.seats[0].baoting_seq = 12;

    const cue = deriveTurnCueState({
      playerView: view,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(cue.mode).toBe("discard_drawn");
    expect(cue.turnPillText).toBe("自动摸打…");
    expect(cue.highlightDrawnTile).toBe(true);
  });
});
