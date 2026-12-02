import { describe, expect, it } from "vitest";
import type { DiscardEntry } from "../protocol/generated/DiscardEntry";
import type { MeldView } from "../protocol/generated/MeldView";
import { makePlayerView } from "./testFixtures";
import {
  buildBaotingWaitBannerModel,
  computeBaotingWaits,
  computeVisibleRemainingCounts,
} from "./baotingWaits";

function makeRiverEntry(
  tile: number,
  seq: number,
  claimedBy: "East" | "South" | "West" | "North" | null = null,
): DiscardEntry {
  return {
    tile,
    is_tsumogiri: false,
    claimed_by: claimedBy,
    seq,
    is_baoting_declare: false,
  };
}

describe("baotingWaits", () => {
  it("computes two-sided waits and visible remaining counts for a candidate discard during selection", () => {
    // Closed: 1m 2m 3m | 4m 5m 6m | 1s 1s 1s | 5p 5p | 7p 8p, drawn: C(31).
    // Discarding C(31) leaves waits on 6p(23) and 9p(26).
    const view = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 9, 9, 9, 22, 22, 24, 25],
        drawn_tile: 31,
      },
    });
    // Put one 6p(23) in South's unclaimed river and one 9p(26) Pon on West.
    view.seats[1].river.push(makeRiverEntry(23, 10, null));
    view.seats[2].melds.push({
      Pon: { tile: 26, from_seat: "North", seq: 11 },
    });
    // North's river has a CLAIMED 9p(26) (the tile West ponned) — must NOT be double-subtracted!
    view.seats[3].river.push(makeRiverEntry(26, 10, "West"));

    const summary = computeBaotingWaits(view, { tile: 31, fromDrawn: true });
    expect(summary).toEqual({
      waits: [
        { tile: 23, remaining: 3 },
        { tile: 26, remaining: 1 },
      ],
      totalRemaining: 4,
    });
  });

  it("enforces zero secret leakage: counts self ConcealedKong but ignores opponent ConcealedKong (tile: null)", () => {
    // Closed: 1m 2m 3m | 4m 5m 6m | 5p 5p | 7p 8p (10 tiles) + self ConcealedKong(1s=9) + drawn C(31).
    const view = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 22, 22, 24, 25],
        drawn_tile: 31,
      },
    });
    const selfKong: MeldView = { ConcealedKong: { tile: 9, seq: 5 } };
    const oppKong: MeldView = { ConcealedKong: { tile: null, seq: 6 } };
    view.seats[0].melds.push(selfKong);
    view.seats[1].melds.push(oppKong);

    const visible = computeVisibleRemainingCounts(view);
    // Self concealed kong subtracts all 4 copies of 1s(9)
    expect(visible[9]).toBe(0);
    // Opponent concealed kong has tile: null, so 6p(23) and 9p(26) remain at full 4 visible
    expect(visible[23]).toBe(4);
    expect(visible[26]).toBe(4);

    const summary = computeBaotingWaits(view, { tile: 31, fromDrawn: true });
    expect(summary).toEqual({
      waits: [
        { tile: 23, remaining: 4 },
        { tile: 26, remaining: 4 },
      ],
      totalRemaining: 8,
    });
  });

  it("distinguishes dead waits on table (remaining: 0) from 5th-copy impossible waits in own hand", () => {
    // Hand after discarding C(31): 1m 1m 1m 1m (4 copies in closed!) + 2m 3m | 1s 2s 3s | 5p 5p | 7p 8p?
    // Simpler: 1m 1m 1m 1m | 2m 3m 4m | 1s 2s 3s | 5p 5p 5p (13 tiles) -> single wait on 1m? No, 1m has 4 in hand,
    // so 1m CANNOT be a legal winning tile! Try 1m 1m 1m 1m 2m 3m | 4m 5m 6m | 1s 2s 3s | 9p (pair wait on 9p only? No:
    // 1m 1m 1m + 1m 2m 3m + 4m 5m 6m + 1s 2s 3s + 9p -> single wait on 9p!).
    // Better: 1m 1m 1m 2m 3m | 4m 5m 6m | 1s 2s 3s | 5p 5p (13 tiles) -> waits {1m, 4m} if 1m<4,
    // vs 1m 1m 1m 1m 2m 3m | 4m 5m 6m | 1s 2s 3s | 5p -> single wait 5p only (1m has 4 in hand!).
    // Let's test 1m 1m 1m 1m | 2m 3m | 4m 5m 6m | 1s 2s 3s | 5p? Wait:
    // 1m x4, 2m, 3m -> pair 1m + 1m 2m 3m + 1m (not tenpai).
    // Classic 4-in-hand block: 1m 1m 1m 1m 2m 3m 4m 5m 6m 1s 2s 3s 5p (13 tiles):
    //   + 5p -> (1m 1m 1m)(1m 2m 3m)(4m 5m 6m)(1s 2s 3s)(5p 5p) WIN!
    //   + 4m -> (1m 1m 1m)(1m 2m 3m)(4m 4m)(5m 6m...) no.
    // Even clearer: 2m 2m 2m 2m 3m | 4m 5m 6m | 1s 2s 3s | 9p 9p ->
    //   + 1m: (1m 2m 3m)(2m 2m 2m)(4m 5m 6m)(1s 2s 3s)(9p 9p) WIN!
    //   + 2m: would be 5th copy of 2m -> EXCLUDED!
    //   + 4m: (2m 2m 2m)(2m 3m 4m)(4m 5m 6m)(1s 2s 3s)(9p 9p) WIN!
    //   + 3m: (2m 2m)(2m 2m)? no, (2m 2m 2m)(2m 3m 3m) no.
    const view = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [1, 1, 1, 1, 2, 3, 4, 5, 9, 10, 11, 26, 26],
        drawn_tile: 31,
      },
    });
    // All 4 copies of 1m(0) are visible in rivers (dead wait -> still included with remaining: 0).
    view.seats[1].river.push(
      makeRiverEntry(0, 1),
      makeRiverEntry(0, 2),
      makeRiverEntry(0, 3),
      makeRiverEntry(0, 4),
    );

    const summary = computeBaotingWaits(view, { tile: 31, fromDrawn: true });
    // Waits on 1m(0, remaining 0) and 4m(3, remaining 3 since 1 in closed) and 7m(6, remaining 4: 2m*3 + 2m3m4m + 5m6m7m)
    // Crucial: 2m(1) MUST NOT appear because viewer already holds 4 copies of 2m!
    expect(summary.waits.map((w) => w.tile)).toEqual([0, 3, 6]);
    expect(summary.waits).toEqual([
      { tile: 0, remaining: 0 },
      { tile: 3, remaining: 3 },
      { tile: 6, remaining: 4 },
    ]);
    expect(summary.totalRemaining).toBe(7);
  });

  it("handles seven pairs, luxury seven pairs flag, and thirteen orphans (single & 13-way)", () => {
    // Non-adjacent pairs so standard decomposition is impossible:
    // 1m(0)x3, 5m(4)x2, 9m(8)x2, 4s(12)x2, 1p(18)x2, East(27)x2 (13 tiles) + C(31) candidate.
    const quadSevenPairs = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 0, 0, 4, 4, 8, 8, 12, 12, 18, 18, 27, 27],
        drawn_tile: 31,
      },
    });
    quadSevenPairs.rule_profile.allow_four_of_kind_seven_pairs = true;
    const withQuad = computeBaotingWaits(quadSevenPairs, {
      tile: 31,
      fromDrawn: true,
    });
    expect(withQuad.waits).toEqual([{ tile: 0, remaining: 1 }]);
    expect(withQuad.totalRemaining).toBe(1);

    quadSevenPairs.rule_profile.allow_four_of_kind_seven_pairs = false;
    const withoutQuad = computeBaotingWaits(quadSevenPairs, {
      tile: 31,
      fromDrawn: true,
    });
    expect(withoutQuad.waits).toEqual([]);
    expect(withoutQuad.totalRemaining).toBe(0);

    // Thirteen orphans 13-way wait: all 13 unique terminals & honors + drawn 5m(4) candidate
    const orphans13 = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33],
        drawn_tile: 4,
      },
    });
    const orphanSummary = computeBaotingWaits(orphans13, {
      tile: 4,
      fromDrawn: true,
    });
    expect(orphanSummary.waits.map((w) => w.tile)).toEqual([
      0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33,
    ]);
    // Each of the 13 tiles has 1 copy in viewer's own closed hand -> 3 remaining each -> 39 total
    expect(orphanSummary.totalRemaining).toBe(39);
  });

  it("supports closed-tile candidate discard (fromDrawn: false) and melded hands (Pon/ExposedKong/AddedKong)", () => {
    // 2 melds: Pon(East=27) + AddedKong(South=28).
    // Closed (7 tiles): 1m(0) 2m(1) 3m(2) | 4p(21) 5p(22) | 9s(17) 9s(17), drawn: 6p(23).
    // Discarding 9s(17) from closed keeps 4p 5p 6p + single-wait on 9s(17)!
    // Discarding 6p(23) from drawn keeps 9s 9s + two-sided wait {3p(20), 6p(23)}!
    const view = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 1, 2, 17, 17, 21, 22],
        drawn_tile: 23,
      },
    });
    view.seats[0].melds.push(
      { Pon: { tile: 27, from_seat: "South", seq: 4 } },
      { AddedKong: { tile: 28, from_seat: "West", seq: 7 } },
    );

    const discardClosed9s = computeBaotingWaits(view, {
      tile: 17,
      fromDrawn: false,
    });
    // 9s(17) has 2 copies in viewer's hand (1 stays closed + 1 discarded into river -> 2 remaining visible)
    expect(discardClosed9s).toEqual({
      waits: [{ tile: 17, remaining: 2 }],
      totalRemaining: 2,
    });

    const discardDrawn6p = computeBaotingWaits(view, {
      tile: 23,
      fromDrawn: true,
    });
    // 3p(20) has 4 remaining, 6p(23) has 3 remaining (1 is the discarded drawn tile)
    expect(discardDrawn6p).toEqual({
      waits: [
        { tile: 20, remaining: 4 },
        { tile: 23, remaining: 3 },
      ],
      totalRemaining: 7,
    });
  });

  it("computes locked baoting waits from closed_tiles while still accounting for drawn_tile in visible counts", () => {
    const view = makePlayerView({
      viewer: "East",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 9, 9, 9, 22, 22, 24, 25],
        drawn_tile: 23, // Just drew winning tile 6p(23) for Tsumo!
      },
    });
    view.seats[0].is_baoting = true;
    view.seats[0].baoting_seq = 12;

    const locked = computeBaotingWaits(view);
    expect(locked).toEqual({
      waits: [
        { tile: 23, remaining: 3 },
        { tile: 26, remaining: 4 },
      ],
      totalRemaining: 7,
    });
  });

  it("buildBaotingWaitBannerModel distinguishes preview, locked, and hidden states", () => {
    const view = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 9, 9, 9, 22, 22, 24, 25],
        drawn_tile: 31,
      },
      legal_actions: [
        { Discard: { tile: 31, from_drawn: true } },
        { DeclareBaoting: { tile: 31, from_drawn: true } },
      ],
    });

    // Not selecting & not baoting -> hidden
    expect(
      buildBaotingWaitBannerModel({
        playerView: view,
        baotingSelecting: false,
        previewCandidate: null,
      }),
    ).toBeNull();

    // Selecting without a hovered/lifted candidate -> hidden
    expect(
      buildBaotingWaitBannerModel({
        playerView: view,
        baotingSelecting: true,
        previewCandidate: null,
      }),
    ).toBeNull();

    // Selecting with illegal candidate -> hidden
    expect(
      buildBaotingWaitBannerModel({
        playerView: view,
        baotingSelecting: true,
        previewCandidate: { tile: 0, fromDrawn: false },
      }),
    ).toBeNull();

    // Selecting with legal candidate -> preview mode
    expect(
      buildBaotingWaitBannerModel({
        playerView: view,
        baotingSelecting: true,
        previewCandidate: { tile: 31, fromDrawn: true },
      }),
    ).toEqual({
      mode: "preview",
      discardTile: 31,
      waits: [
        { tile: 23, remaining: 4 },
        { tile: 26, remaining: 4 },
      ],
      totalRemaining: 8,
    });

    // After locking in baoting -> persistent locked mode
    const lockedView = makePlayerView({
      viewer: "East",
      phase: "Playing",
      hand: {
        closed_tiles: [0, 1, 2, 3, 4, 5, 9, 9, 9, 22, 22, 24, 25],
        drawn_tile: null,
      },
    });
    lockedView.seats[0].is_baoting = true;
    lockedView.seats[0].baoting_seq = 15;
    expect(
      buildBaotingWaitBannerModel({
        playerView: lockedView,
        baotingSelecting: false,
        previewCandidate: null,
      }),
    ).toEqual({
      mode: "locked",
      discardTile: null,
      waits: [
        { tile: 23, remaining: 4 },
        { tile: 26, remaining: 4 },
      ],
      totalRemaining: 8,
    });

    // BetweenHands -> hidden
    lockedView.phase = "BetweenHands";
    expect(
      buildBaotingWaitBannerModel({
        playerView: lockedView,
        baotingSelecting: false,
        previewCandidate: null,
      }),
    ).toBeNull();
  });
});
