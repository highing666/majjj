import type { WinKind } from "../protocol/generated/WinKind";

export type WinTier = 1 | 2 | 3;

export interface WinTierInput {
  readonly isMultiRon: boolean;
  readonly winKind: WinKind | null;
  readonly totalFan: number | null;
}

/**
 * Resolves the canonical 3-tier Hu celebration intensity shared by
 * `ImpactCutIn` (`高光特写`) and `win_tier_1..3` `TableSfx` per ADR-0018:
 * - Tier 3: `MultiRon`, `RobKongHu`, or `totalFan >= 4`
 * - Tier 2: `totalFan >= 2` (2-3 番)
 * - Tier 1: `totalFan <= 1` (0-1 番)
 */
export function resolveWinTier(input: WinTierInput): WinTier {
  const fan = input.totalFan ?? 0;
  if (input.isMultiRon || input.winKind === "RobKongHu" || fan >= 4) {
    return 3;
  }
  if (fan >= 2) {
    return 2;
  }
  return 1;
}
