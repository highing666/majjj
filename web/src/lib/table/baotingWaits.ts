import type { MeldView } from "../protocol/generated/MeldView";
import type { PlayerView } from "../protocol/generated/PlayerView";
import type { Tile } from "../protocol/generated/Tile";
import { parseMeld } from "../protocol/melds";
import { findLegalBaotingAction } from "./viewModel";

const TILE_COUNT = 34;

const TERMINAL_OR_HONOR_SET = new Set<number>([
  0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33,
]);

export interface BaotingDiscardCandidate {
  readonly tile: Tile;
  readonly fromDrawn: boolean;
}

export interface BaotingWaitEntry {
  readonly tile: Tile;
  readonly remaining: number;
}

export interface BaotingWaitSummary {
  readonly waits: readonly BaotingWaitEntry[];
  readonly totalRemaining: number;
}

export type BaotingWaitBannerMode = "preview" | "locked";

export interface BaotingWaitBannerModel {
  readonly mode: BaotingWaitBannerMode;
  readonly discardTile: Tile | null;
  readonly waits: readonly BaotingWaitEntry[];
  readonly totalRemaining: number;
}

export interface BuildBaotingWaitBannerOptions {
  readonly playerView: PlayerView | null;
  readonly baotingSelecting: boolean;
  readonly previewCandidate: BaotingDiscardCandidate | null;
}

const EMPTY_SUMMARY: BaotingWaitSummary = {
  waits: [],
  totalRemaining: 0,
};

function isValidTileIndex(tile: number): boolean {
  return Number.isInteger(tile) && tile >= 0 && tile < TILE_COUNT;
}

function addMeldCounts(meld: MeldView, counts: number[], delta: number): void {
  const parsed = parseMeld(meld);
  switch (parsed.kind) {
    case "Pon":
      if (isValidTileIndex(parsed.tile)) {
        counts[parsed.tile] += 3 * delta;
      }
      break;
    case "ExposedKong":
    case "AddedKong":
      if (isValidTileIndex(parsed.tile)) {
        counts[parsed.tile] += 4 * delta;
      }
      break;
    case "ConcealedKong":
      // Opponent concealed kongs project `tile: null` and are intentionally never counted.
      if (parsed.tile !== null && isValidTileIndex(parsed.tile)) {
        counts[parsed.tile] += 4 * delta;
      }
      break;
    case "Chi":
      for (const tile of parsed.tiles) {
        if (isValidTileIndex(tile)) {
          counts[tile] += delta;
        }
      }
      break;
  }
}

/**
 * Computes visible remaining copies (`0..4`) for all 34 tiles strictly from the viewer's
 * own visible information (`PlayerView`): own closed/drawn hand, unclaimed discards across
 * all seats, all open melds, and the viewer's own revealed concealed kongs.
 * Opponent hidden hands and opponent concealed kongs (`tile: null`) are never inspected.
 */
export function computeVisibleRemainingCounts(view: PlayerView): number[] {
  const remaining = new Array<number>(TILE_COUNT).fill(4);

  for (const tile of view.hand.closed_tiles) {
    if (isValidTileIndex(tile)) {
      remaining[tile] -= 1;
    }
  }
  if (view.hand.drawn_tile !== null && isValidTileIndex(view.hand.drawn_tile)) {
    remaining[view.hand.drawn_tile] -= 1;
  }

  for (const seatView of view.seats) {
    for (const entry of seatView.river) {
      if (entry.claimed_by === null && isValidTileIndex(entry.tile)) {
        remaining[entry.tile] -= 1;
      }
    }
    for (const meld of seatView.melds) {
      addMeldCounts(meld, remaining, -1);
    }
  }

  for (let idx = 0; idx < TILE_COUNT; idx += 1) {
    if (remaining[idx] < 0) {
      remaining[idx] = 0;
    }
  }
  return remaining;
}

function isThirteenOrphans(counts: readonly number[]): boolean {
  for (let idx = 0; idx < TILE_COUNT; idx += 1) {
    const count = counts[idx];
    if (TERMINAL_OR_HONOR_SET.has(idx)) {
      if (count < 1) {
        return false;
      }
    } else if (count !== 0) {
      return false;
    }
  }
  return true;
}

function isSevenPairs(counts: readonly number[], allowQuad: boolean): boolean {
  for (let idx = 0; idx < TILE_COUNT; idx += 1) {
    const count = counts[idx];
    if (count === 0 || count === 2) {
      continue;
    }
    if (allowQuad && count === 4) {
      continue;
    }
    return false;
  }
  return true;
}

function canPartitionMelds(counts: number[]): boolean {
  let first = -1;
  for (let idx = 0; idx < TILE_COUNT; idx += 1) {
    if (counts[idx] > 0) {
      first = idx;
      break;
    }
  }
  if (first === -1) {
    return true;
  }

  if (counts[first] >= 3) {
    counts[first] -= 3;
    const ok = canPartitionMelds(counts);
    counts[first] += 3;
    if (ok) {
      return true;
    }
  }

  if (
    first < 27 &&
    first % 9 <= 6 &&
    counts[first + 1] > 0 &&
    counts[first + 2] > 0
  ) {
    counts[first] -= 1;
    counts[first + 1] -= 1;
    counts[first + 2] -= 1;
    const ok = canPartitionMelds(counts);
    counts[first] += 1;
    counts[first + 1] += 1;
    counts[first + 2] += 1;
    if (ok) {
      return true;
    }
  }

  return false;
}

function hasStandardDecomposition(counts: number[]): boolean {
  for (let pairIdx = 0; pairIdx < TILE_COUNT; pairIdx += 1) {
    if (counts[pairIdx] >= 2) {
      counts[pairIdx] -= 2;
      const ok = canPartitionMelds(counts);
      counts[pairIdx] += 2;
      if (ok) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Computes all legal winning waits and their visible remaining counts for the viewer.
 * - Pass `candidate` during baoting selection mode to preview waits after discarding that tile.
 * - Omit `candidate` (or pass `null`) after baoting lock-in to compute waits from locked `closed_tiles`.
 */
export function computeBaotingWaits(
  view: PlayerView,
  candidate?: BaotingDiscardCandidate | null,
): BaotingWaitSummary {
  const viewerSeat = view.seats.find((seat) => seat.seat === view.viewer);
  if (!viewerSeat || viewerSeat.melds.length > 4) {
    return EMPTY_SUMMARY;
  }

  const closedCounts = new Array<number>(TILE_COUNT).fill(0);
  let closedTotal = 0;

  for (const tile of view.hand.closed_tiles) {
    if (!isValidTileIndex(tile)) {
      return EMPTY_SUMMARY;
    }
    closedCounts[tile] += 1;
    closedTotal += 1;
  }

  if (candidate !== undefined && candidate !== null) {
    if (!isValidTileIndex(candidate.tile)) {
      return EMPTY_SUMMARY;
    }
    if (candidate.fromDrawn) {
      if (view.hand.drawn_tile !== candidate.tile) {
        return EMPTY_SUMMARY;
      }
    } else {
      if (closedCounts[candidate.tile] <= 0) {
        return EMPTY_SUMMARY;
      }
      closedCounts[candidate.tile] -= 1;
      closedTotal -= 1;
      if (view.hand.drawn_tile !== null) {
        if (!isValidTileIndex(view.hand.drawn_tile)) {
          return EMPTY_SUMMARY;
        }
        closedCounts[view.hand.drawn_tile] += 1;
        closedTotal += 1;
      }
    }
  }

  const expectedClosed = (4 - viewerSeat.melds.length) * 3 + 1;
  if (closedTotal !== expectedClosed) {
    return EMPTY_SUMMARY;
  }

  const ownTotalCounts = closedCounts.slice();
  for (const meld of viewerSeat.melds) {
    addMeldCounts(meld, ownTotalCounts, 1);
  }
  for (let idx = 0; idx < TILE_COUNT; idx += 1) {
    if (ownTotalCounts[idx] > 4) {
      return EMPTY_SUMMARY;
    }
  }

  const visibleRemaining = computeVisibleRemainingCounts(view);
  const allowQuadSevenPairs = view.rule_profile.allow_four_of_kind_seven_pairs;
  const hasNoMelds = viewerSeat.melds.length === 0;

  const waits: BaotingWaitEntry[] = [];
  let totalRemaining = 0;

  for (let tile = 0; tile < TILE_COUNT; tile += 1) {
    if (ownTotalCounts[tile] >= 4) {
      continue;
    }
    closedCounts[tile] += 1;
    const wins =
      (hasNoMelds &&
        (isThirteenOrphans(closedCounts) ||
          isSevenPairs(closedCounts, allowQuadSevenPairs))) ||
      hasStandardDecomposition(closedCounts);
    closedCounts[tile] -= 1;

    if (wins) {
      const remaining = visibleRemaining[tile];
      waits.push({ tile, remaining });
      totalRemaining += remaining;
    }
  }

  return { waits, totalRemaining };
}

/**
 * Derives the self-only wait-hint strip model for `MatchHud`:
 * - `preview`: when in baoting selection mode with a hovered/lifted legal candidate discard.
 * - `locked`: persistent strip after the viewer has locked in baoting during `Playing`.
 */
export function buildBaotingWaitBannerModel(
  options: BuildBaotingWaitBannerOptions,
): BaotingWaitBannerModel | null {
  const { playerView, baotingSelecting, previewCandidate } = options;
  if (!playerView || playerView.phase !== "Playing") {
    return null;
  }

  if (baotingSelecting) {
    if (!previewCandidate) {
      return null;
    }
    if (
      findLegalBaotingAction(
        playerView.legal_actions,
        previewCandidate.tile,
        previewCandidate.fromDrawn,
      ) === null
    ) {
      return null;
    }
    const summary = computeBaotingWaits(playerView, previewCandidate);
    if (summary.waits.length === 0) {
      return null;
    }
    return {
      mode: "preview",
      discardTile: previewCandidate.tile,
      waits: summary.waits,
      totalRemaining: summary.totalRemaining,
    };
  }

  const viewerSeat = playerView.seats.find(
    (seat) => seat.seat === playerView.viewer,
  );
  if (!viewerSeat?.is_baoting) {
    return null;
  }

  const summary = computeBaotingWaits(playerView);
  if (summary.waits.length === 0) {
    return null;
  }
  return {
    mode: "locked",
    discardTile: null,
    waits: summary.waits,
    totalRemaining: summary.totalRemaining,
  };
}
