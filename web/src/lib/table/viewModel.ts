import type { DiscardEntry } from "../protocol/generated/DiscardEntry";
import type { MatchSummary } from "../protocol/generated/MatchSummary";
import type { MeldView } from "../protocol/generated/MeldView";
import type { PersonaId } from "../protocol/generated/PersonaId";
import type { PersonaMood } from "../protocol/generated/PersonaMood";
import type { PlayerAction } from "../protocol/generated/PlayerAction";
import type { PlayerView } from "../protocol/generated/PlayerView";
import type { PublicSeatView } from "../protocol/generated/PublicSeatView";
import type { RevealedMeld } from "../protocol/generated/RevealedMeld";
import type { Seat } from "../protocol/generated/Seat";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
import type { Tile } from "../protocol/generated/Tile";
import { parseMeld, type MeldKind } from "../protocol/melds";
import { getPersonaMeta, getPersonaMoodMeta } from "../protocol/personas";
import {
  ALL_SEATS,
  formatSeatlessDisplay,
  getRelativeSeats,
  resolveSeatNickname,
  seatIndex,
  seatNumberLabel,
  seatRelativeRole,
  seatRelativeSlot,
  type RelativeRole,
  type RelativeSlot,
} from "../protocol/seats";
import type { PendingAddedKong } from "../session/reducer";
import { getTileLabel } from "./tiles";

export {
  getRelativeSeats,
  seatRelativeSlot,
  type RelativeSlot,
};

export interface MeldTileSlot {
  tile: Tile | null;
  faceUp: boolean;
}

export interface MeldRenderItem {
  kind: MeldKind;
  tiles: MeldTileSlot[];
  pendingAddedKong: boolean;
}

export type ActionBarTone = "hu" | "kong" | "pon" | "pass";

export interface ActionBarItem {
  key: string;
  label: string;
  tile: Tile | null;
  tileLabel: string | null;
  tone: ActionBarTone;
  shortcut: string;
  shortcutKey: string;
  action: PlayerAction;
}

export interface CanvasSize {
  width: number;
  height: number;
}

export interface SeatBadgeModel {
  role: RelativeRole;
  isDealer: boolean;
  isActive: boolean;
  isOffline: boolean;
  isAiAssisted: boolean;
  isBaoting: boolean;
  statusSuffix: string;
  name: string;
  scoreText: string;
  personaId: PersonaId | null;
  mood: PersonaMood | null;
}

export type OpponentSeatSlot = "top" | "left" | "right";

export interface TableSeatCardModel {
  slot: OpponentSeatSlot;
  seat: Seat;
  kind: "Ai" | "Human";
  role: RelativeRole;
  name: string;
  avatarInitial: string;
  scoreText: string;
  isDealer: boolean;
  isActive: boolean;
  isOffline: boolean;
  isAiAssisted: boolean;
  isBaoting: boolean;
  statusSuffix: string;
  accentHex: string;
  personaId: PersonaId | null;
  mood: PersonaMood | null;
  styleLabel: string | null;
  moodLabel: string | null;
  moodShortLabel: string | null;
  badgeBg: string | null;
  badgeFg: string | null;
}

export type TableSeatCardMap = Record<OpponentSeatSlot, TableSeatCardModel>;

export interface ShortcutContext {
  disabled: boolean;
  hasModalOpen: boolean;
  isInputFocused: boolean;
  suppressEscape?: boolean;
}

export interface ActionBarKeyContext extends ShortcutContext {
  canBaoting?: boolean;
  baotingSelecting?: boolean;
}

export type ActionBarKeyIntent =
  | { kind: "action"; action: PlayerAction }
  | { kind: "enter_baoting_select" }
  | { kind: "cancel_baoting_select" };

export interface BaotingSelectControl {
  selecting: boolean;
  onEnter: () => void;
  onCancel: () => void;
}

export interface MatchStandingRow {
  rank: number;
  seat: Seat;
  seatName: string;
  nickname: string;
  isAi: boolean;
  initialScore: number;
  finalScore: number;
  netDelta: number;
}

export type TurnCueMode =
  | "idle"
  | "action_prompt"
  | "discard_drawn"
  | "discard_post_pon";

export interface TurnCueState {
  mode: TurnCueMode;
  activeSlot: RelativeSlot | null;
  showStageWash: boolean;
  animateBreath: boolean;
  highlightDrawnTile: boolean;
  turnPillText: string | null;
  waitHintText: string | null;
  dimViewerHand: boolean;
  centerEdgeGlowSlot: RelativeSlot | null;
}

export interface DeriveTurnCueOptions {
  playerView: PlayerView | null;
  pendingAddedKong?: PendingAddedKong | null;
  inputLocked?: boolean;
  reducedEffects?: boolean;
}

/**
 * Filters out claimed discards (`claimed_by !== null`) and chunks river tiles into rows of `rowSize` (6).
 */
export function buildVisibleRiverRows(
  river: readonly DiscardEntry[],
  rowSize = 6,
): DiscardEntry[][] {
  const visible = river.filter((entry) => entry.claimed_by === null);
  const rows: DiscardEntry[][] = [];
  for (let i = 0; i < visible.length; i += rowSize) {
    rows.push(visible.slice(i, i + rowSize));
  }
  return rows;
}

/**
 * Resolves the `seq` of the visible (`claimed_by === null`) discard entry that should render
 * sideways to mark a seat's baoting declaration. Automatically shifts to the next unclaimed
 * discard (`seq >= baoting_seq`) if the declaration discard was claimed by Pon/ExposedKong,
 * and produces identical results across live event batches and reconnect snapshots.
 */
export function resolveBaotingRiverSeq(
  seatView: PublicSeatView | null | undefined,
): number | null {
  if (!seatView || !seatView.is_baoting || seatView.baoting_seq === null) {
    return null;
  }
  for (const entry of seatView.river) {
    if (entry.claimed_by === null && entry.seq >= seatView.baoting_seq) {
      return entry.seq;
    }
  }
  return null;
}

function resolveMeldSourceFacedownIndex(
  ownerSeat: Seat,
  fromSeat: Seat,
  slot: RelativeSlot,
  tileCount: 3 | 4,
): number | null {
  let ownerIdx: number;
  switch (seatRelativeSlot(ownerSeat, fromSeat)) {
    case "left":
      ownerIdx = 0; // 上家
      break;
    case "top":
      ownerIdx = 1; // 对门
      break;
    case "right":
      ownerIdx = tileCount === 3 ? 2 : 3; // 下家
      break;
    case "bottom":
      return null;
  }
  const mirrored = slot === "top" || slot === "right";
  return mirrored ? tileCount - 1 - ownerIdx : ownerIdx;
}

function mapMeldToRenderItem(
  meld: MeldView | RevealedMeld,
  pendingAddedKong: PendingAddedKong | null,
  seat: Seat | null,
  slot: RelativeSlot | null,
): MeldRenderItem {
  const parsed = parseMeld(meld);
  switch (parsed.kind) {
    case "Pon": {
      const { tile, fromSeat } = parsed;
      const isPendingAdded =
        pendingAddedKong !== null &&
        seat !== null &&
        pendingAddedKong.seat === seat &&
        pendingAddedKong.tile === tile;
      const facedownIdx =
        seat !== null && slot !== null
          ? resolveMeldSourceFacedownIndex(seat, fromSeat, slot, 3)
          : null;
      return {
        kind: "Pon",
        tiles: [0, 1, 2].map((idx) => ({
          tile,
          faceUp: idx !== facedownIdx,
        })),
        pendingAddedKong: isPendingAdded,
      };
    }
    case "ExposedKong":
    case "AddedKong": {
      const { kind, tile, fromSeat } = parsed;
      const facedownIdx =
        seat !== null && slot !== null
          ? resolveMeldSourceFacedownIndex(seat, fromSeat, slot, 4)
          : null;
      return {
        kind,
        tiles: [0, 1, 2, 3].map((idx) => ({
          tile,
          faceUp: idx !== facedownIdx,
        })),
        pendingAddedKong: false,
      };
    }
    case "ConcealedKong": {
      const { tile } = parsed;
      return {
        kind: "ConcealedKong",
        tiles:
          tile !== null
            ? [
                { tile: null, faceUp: false },
                { tile: null, faceUp: false },
                { tile, faceUp: true },
                { tile: null, faceUp: false },
              ]
            : [
                { tile: null, faceUp: false },
                { tile: null, faceUp: false },
                { tile: null, faceUp: false },
                { tile: null, faceUp: false },
              ],
        pendingAddedKong: false,
      };
    }
    case "Chi": {
      const [a, b, c] = parsed.tiles;
      return {
        kind: "Chi",
        tiles: [
          { tile: a, faceUp: true },
          { tile: b, faceUp: true },
          { tile: c, faceUp: true },
        ],
        pendingAddedKong: false,
      };
    }
  }
}

/**
 * Converts a seat's `MeldView` list into render slots, marking Pon/ExposedKong/AddedKong source
 * feeders with a facedown tile oriented to `slot`, honoring viewer vs opponent `ConcealedKong`
 * visibility, and highlighting unresolved `AddedKongAttempted` without finalizing the meld early.
 */
export function buildMeldRenderItems(
  melds: readonly MeldView[],
  pendingAddedKong: PendingAddedKong | null,
  seat: Seat,
  slot: RelativeSlot = "bottom",
): MeldRenderItem[] {
  return melds.map((meld) =>
    mapMeldToRenderItem(meld, pendingAddedKong, seat, slot),
  );
}

/**
 * Converts settlement `RevealedMeld` entries into render slots (Pon/ExposedKong/AddedKong remain
 * fully face-up; `ConcealedKong` reveals its tile).
 */
export function buildRevealedMeldItems(
  melds: readonly RevealedMeld[],
): MeldRenderItem[] {
  return melds.map((meld) => mapMeldToRenderItem(meld, null, null, null));
}

/**
 * Formats signed integer point delta (`+12`, `0`, `-6`).
 */
export function formatScoreDelta(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

/**
 * Builds ranked standings from `MatchSummary` and `SeatInfo[4]`, projecting
 * viewer-relative roles when `viewer !== null` and seatless names otherwise.
 */
export function buildMatchStandings(
  summary: MatchSummary,
  seats: readonly [SeatInfo, SeatInfo, SeatInfo, SeatInfo],
  viewer: Seat | null = null,
): MatchStandingRow[] {
  const rows = ALL_SEATS.map((seat, idx) => {
    const info = seats[idx];
    const seatName = viewer !== null ? seatRelativeRole(viewer, seat) : "";
    const nickname =
      viewer !== null
        ? resolveSeatNickname(seat, seats)
        : formatSeatlessDisplay(seat, seats);
    return {
      rank: 1,
      seat,
      seatName,
      nickname,
      isAi: info.kind === "Ai",
      initialScore: summary.initial_scores[idx],
      finalScore: summary.final_scores[idx],
      netDelta: summary.net_deltas[idx],
    };
  });

  rows.sort((a, b) => b.finalScore - a.finalScore);
  rows.forEach((row, idx) => {
    row.rank = idx + 1;
  });
  return rows;
}

/**
 * Finds an exact matching `Discard` action in `legalActions`, preserving `from_drawn` (`手打` vs `摸打`).
 */
export function findLegalDiscardAction(
  legalActions: readonly PlayerAction[],
  tile: Tile,
  fromDrawn: boolean,
): PlayerAction | null {
  for (const action of legalActions) {
    if (
      typeof action === "object" &&
      action !== null &&
      "Discard" in action &&
      action.Discard.tile === tile &&
      action.Discard.from_drawn === fromDrawn
    ) {
      return action;
    }
  }
  return null;
}

/**
 * Returns `true` when `legalActions` contains at least one `DeclareBaoting` action.
 */
export function hasLegalBaotingAction(
  legalActions: readonly PlayerAction[],
): boolean {
  return legalActions.some(
    (action) =>
      typeof action === "object" &&
      action !== null &&
      "DeclareBaoting" in action,
  );
}

/**
 * Finds an exact matching `DeclareBaoting` action in `legalActions`, preserving `from_drawn`.
 */
export function findLegalBaotingAction(
  legalActions: readonly PlayerAction[],
  tile: Tile,
  fromDrawn: boolean,
): PlayerAction | null {
  for (const action of legalActions) {
    if (
      typeof action === "object" &&
      action !== null &&
      "DeclareBaoting" in action &&
      action.DeclareBaoting.tile === tile &&
      action.DeclareBaoting.from_drawn === fromDrawn
    ) {
      return action;
    }
  }
  return null;
}

function createActionItem(
  key: string,
  label: string,
  tone: ActionBarTone,
  shortcut: string,
  shortcutKey: string,
  action: PlayerAction,
  tile: Tile | null = null,
): ActionBarItem {
  return {
    key,
    label,
    tile,
    tileLabel: tile !== null ? getTileLabel(tile) : null,
    tone,
    shortcut,
    shortcutKey,
    action,
  };
}

/**
 * Builds authoritative in-play action bar buttons exclusively from `view.legal_actions`.
 * Never renders `吃` when `rule_profile.allow_chi` is `false` (Tuidaohu), and excludes hand discards
 * and `BetweenHands` actions.
 */
export function buildActionBarItems(view: PlayerView): ActionBarItem[] {
  if (view.phase !== "Playing") {
    return [];
  }

  const tsumoItems: ActionBarItem[] = [];
  const ronItems: ActionBarItem[] = [];
  const robKongItems: ActionBarItem[] = [];
  const concealedKongItems: ActionBarItem[] = [];
  const addedKongItems: ActionBarItem[] = [];
  const exposedKongItems: ActionBarItem[] = [];
  const ponItems: ActionBarItem[] = [];
  const passItems: ActionBarItem[] = [];

  for (const action of view.legal_actions) {
    if (action === "Tsumo") {
      tsumoItems.push(createActionItem("Tsumo", "自摸", "hu", "H", "h", action));
      continue;
    }
    if (action === "Pass") {
      passItems.push(
        createActionItem("Pass", "过", "pass", "Esc", "escape", action),
      );
      continue;
    }
    if (typeof action !== "object" || action === null) {
      continue;
    }

    if ("Ron" in action) {
      const tile = action.Ron.tile;
      ronItems.push(
        createActionItem(`Ron:${tile}`, "点炮胡", "hu", "H", "h", action, tile),
      );
    } else if ("RobKongHu" in action) {
      const tile = action.RobKongHu.tile;
      robKongItems.push(
        createActionItem(
          `RobKongHu:${tile}`,
          "抢杠胡",
          "hu",
          "H",
          "h",
          action,
          tile,
        ),
      );
    } else if ("ConcealedKong" in action) {
      const tile = action.ConcealedKong.tile;
      concealedKongItems.push(
        createActionItem(
          `ConcealedKong:${tile}`,
          "暗杠",
          "kong",
          "G",
          "g",
          action,
          tile,
        ),
      );
    } else if ("AddedKong" in action) {
      const tile = action.AddedKong.tile;
      addedKongItems.push(
        createActionItem(
          `AddedKong:${tile}`,
          "补杠",
          "kong",
          "G",
          "g",
          action,
          tile,
        ),
      );
    } else if ("ExposedKong" in action) {
      const tile = action.ExposedKong.tile;
      exposedKongItems.push(
        createActionItem(
          `ExposedKong:${tile}`,
          "明杠",
          "kong",
          "G",
          "g",
          action,
          tile,
        ),
      );
    } else if ("Pon" in action) {
      const tile = action.Pon.tile;
      ponItems.push(
        createActionItem(`Pon:${tile}`, "碰", "pon", "P", "p", action, tile),
      );
    }
    // `Discard` is handled directly on hand tiles; `Chi` is never rendered when `allow_chi === false`.
  }

  return [
    ...tsumoItems,
    ...ronItems,
    ...robKongItems,
    ...concealedKongItems,
    ...addedKongItems,
    ...exposedKongItems,
    ...ponItems,
    ...passItems,
  ];
}

/**
 * Clamps canvas devicePixelRatio to `[1, 2]` to avoid oversized Safari backing stores.
 */
export function computeCanvasResolution(dpr: number): number {
  if (!Number.isFinite(dpr) || dpr <= 1) {
    return 1;
  }
  return Math.min(dpr, 2);
}

/**
 * Reads `ResizeObserverEntry.contentBoxSize` (never `devicePixelContentBoxSize`, which Safari omits)
 * with a `contentRect` fallback.
 */
export function extractContentBoxSize(entry: {
  contentBoxSize?:
    | ReadonlyArray<{ inlineSize: number; blockSize: number }>
    | { inlineSize: number; blockSize: number };
  contentRect?: { width: number; height: number };
}): CanvasSize {
  const box = entry.contentBoxSize;
  if (box) {
    const first = Array.isArray(box)
      ? box[0]
      : (box as { inlineSize: number; blockSize: number });
    if (first && Number.isFinite(first.inlineSize) && Number.isFinite(first.blockSize)) {
      return {
        width: Math.max(1, Math.round(first.inlineSize)),
        height: Math.max(1, Math.round(first.blockSize)),
      };
    }
  }
  const rect = entry.contentRect;
  if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
    return {
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    };
  }
  return { width: 1, height: 1 };
}

/**
 * Resolves a keyboard shortcut (`H`/`G`/`P`/`Esc`) to an unambiguous `PlayerAction`,
 * suppressing shortcuts when disabled, a modal is open, or an input element has focus.
 */
export function resolveActionBarShortcut(
  items: readonly ActionBarItem[],
  rawKey: string,
  ctx: ShortcutContext,
): PlayerAction | null {
  if (ctx.disabled || ctx.hasModalOpen || ctx.isInputFocused || items.length === 0) {
    return null;
  }
  const key = rawKey.toLowerCase();
  if (ctx.suppressEscape && key === "escape") {
    return null;
  }
  const candidates = items.filter((item) => item.shortcutKey === key);
  return candidates.length === 1 ? candidates[0].action : null;
}

/**
 * Single-sourced ActionBar keyboard shortcut dispatch covering `T` toggling into/out of
 * `baotingSelecting`, `Esc` cancel (honoring `suppressEscape`), and standard `H`/`G`/`P`/`Esc`
 * action items.
 */
export function resolveActionBarKeyIntent(
  items: readonly ActionBarItem[],
  rawKey: string,
  ctx: ActionBarKeyContext,
): ActionBarKeyIntent | null {
  if (ctx.disabled || ctx.hasModalOpen || ctx.isInputFocused) {
    return null;
  }
  const key = rawKey.toLowerCase();
  const canBaoting = Boolean(ctx.canBaoting);
  const baotingSelecting = Boolean(ctx.baotingSelecting);
  if (baotingSelecting && canBaoting) {
    if (key === "t") {
      return { kind: "cancel_baoting_select" };
    }
    if (key === "escape" && !ctx.suppressEscape) {
      return { kind: "cancel_baoting_select" };
    }
    return null;
  }
  if (canBaoting && key === "t") {
    return { kind: "enter_baoting_select" };
  }
  const matched = resolveActionBarShortcut(items, rawKey, ctx);
  return matched !== null ? { kind: "action", action: matched } : null;
}

/**
 * Builds the compact corner seat badge view model (used for the self `bottom` nameplate).
 */
export function buildSeatBadgeModel(
  seat: Seat,
  seatView: PublicSeatView,
  seatInfo: SeatInfo,
  viewer: Seat,
  dealer: Seat,
  activeSeat: Seat | null,
  isBaoting = seatView.is_baoting,
): SeatBadgeModel {
  const role = seatRelativeRole(viewer, seat);
  const rawName =
    seatInfo.nickname.trim() ||
    (seatInfo.kind === "Ai" ? "AI" : seatNumberLabel(seat));
  const name = rawName.length > 7 ? `${rawName.slice(0, 6)}…` : rawName;
  const isOffline = seatInfo.kind === "Human" && !seatInfo.connected;
  const isAiAssisted = seatInfo.kind === "Human" && seatInfo.ai_assisted;
  return {
    role,
    isDealer: dealer === seat,
    isActive: activeSeat === seat,
    isOffline,
    isAiAssisted,
    isBaoting,
    statusSuffix: formatSeatStatusSuffix(isOffline, isAiAssisted),
    name,
    scoreText: formatScoreDelta(seatView.score),
    personaId: seatInfo.kind === "Ai" ? seatInfo.persona_id : null,
    mood: seatInfo.kind === "Ai" ? seatInfo.mood : null,
  };
}

const DEFAULT_HUMAN_CARD_ACCENT = "#D4A857";

function extractAvatarInitial(name: string, kind: "Ai" | "Human"): string {
  const chars = Array.from(name.trim());
  if (chars.length > 0) {
    return chars[0].toUpperCase();
  }
  return kind === "Ai" ? "牌" : "人";
}

export function formatSeatStatusSuffix(
  isOffline: boolean,
  isAiAssisted: boolean,
): string {
  if (isOffline && isAiAssisted) {
    return "离线托管";
  }
  if (isOffline) {
    return "离线";
  }
  if (isAiAssisted) {
    return "托管";
  }
  return "";
}

/**
 * Projects all three opponent seats (`top`, `left`, `right`) into unified seat card models
 * anchored inside `TableLayout.seatCards`, covering both AI persona seats and non-self human seats.
 */
export function buildTableSeatCardModels(
  snapshot: TableSnapshot,
  playerView: PlayerView,
): TableSeatCardMap {
  const relative = getRelativeSeats(playerView.viewer);
  const activeSeat = playerView.turn.active_seat;
  const dealer = playerView.turn.dealer;

  const projectSlot = (slot: OpponentSeatSlot): TableSeatCardModel => {
    const seat = relative[slot];
    const idx = seatIndex(seat);
    const seatInfo = snapshot.seats[idx];
    const seatView =
      playerView.seats.find((entry) => entry.seat === seat) ??
      playerView.seats[idx];
    const role = seatRelativeRole(playerView.viewer, seat);
    const scoreText = formatScoreDelta(seatView.score);
    const isDealer = dealer === seat;
    const isActive = activeSeat === seat;

    if (seatInfo.kind === "Ai" && seatInfo.persona_id !== null) {
      const personaMeta = getPersonaMeta(seatInfo.persona_id);
      const mood = seatInfo.mood ?? personaMeta.initialMood;
      const moodMeta = getPersonaMoodMeta(mood);
      const name = seatInfo.nickname.trim() || personaMeta.name;
      return {
        slot,
        seat,
        kind: "Ai",
        role,
        name,
        avatarInitial: extractAvatarInitial(name, "Ai"),
        scoreText,
        isDealer,
        isActive,
        isOffline: false,
        isAiAssisted: false,
        isBaoting: seatView.is_baoting,
        statusSuffix: "",
        accentHex: personaMeta.accentHex,
        personaId: seatInfo.persona_id,
        mood,
        styleLabel: personaMeta.styleLabel,
        moodLabel: moodMeta.label,
        moodShortLabel: moodMeta.shortLabel,
        badgeBg: moodMeta.badgeBg,
        badgeFg: moodMeta.badgeFg,
      };
    }

    const cardKind: "Ai" | "Human" = seatInfo.kind === "Ai" ? "Ai" : "Human";
    const isHuman = cardKind === "Human";
    const isOffline = isHuman && !seatInfo.connected;
    const isAiAssisted = isHuman && seatInfo.ai_assisted;
    const name =
      seatInfo.nickname.trim() || (isHuman ? seatNumberLabel(seat) : "AI");
    return {
      slot,
      seat,
      kind: cardKind,
      role,
      name,
      avatarInitial: extractAvatarInitial(name, cardKind),
      scoreText,
      isDealer,
      isActive,
      isOffline,
      isAiAssisted,
      isBaoting: seatView.is_baoting,
      statusSuffix: formatSeatStatusSuffix(isOffline, isAiAssisted),
      accentHex: DEFAULT_HUMAN_CARD_ACCENT,
      personaId: null,
      mood: null,
      styleLabel: null,
      moodLabel: null,
      moodShortLabel: null,
      badgeBg: null,
      badgeFg: null,
    };
  };

  return {
    top: projectSlot("top"),
    left: projectSlot("left"),
    right: projectSlot("right"),
  };
}

function hasLegalDiscardAction(legalActions: readonly PlayerAction[]): boolean {
  return legalActions.some(
    (action) =>
      typeof action === "object" && action !== null && "Discard" in action,
  );
}

/**
 * Derives the 4-layer turn cue state from the current `PlayerView`, pending added kong,
 * input lock, and reduced-effects policy. Never derives or exposes any tile-advice hints.
 */
export function deriveTurnCueState(
  options: DeriveTurnCueOptions,
): TurnCueState {
  const {
    playerView,
    pendingAddedKong = null,
    inputLocked = false,
    reducedEffects = false,
  } = options;

  if (!playerView || playerView.phase !== "Playing") {
    return {
      mode: "idle",
      activeSlot: null,
      showStageWash: false,
      animateBreath: false,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot: null,
    };
  }

  const activeSeat = playerView.turn.active_seat;
  const activeSlot =
    activeSeat !== null ? seatRelativeSlot(playerView.viewer, activeSeat) : null;
  const centerEdgeGlowSlot = activeSlot;

  if (
    !inputLocked &&
    (buildActionBarItems(playerView).length > 0 ||
      hasLegalBaotingAction(playerView.legal_actions))
  ) {
    return {
      mode: "action_prompt",
      activeSlot,
      showStageWash: true,
      animateBreath: !reducedEffects,
      highlightDrawnTile: false,
      turnPillText: null,
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot,
    };
  }

  const canDiscardTurn =
    !inputLocked &&
    activeSeat === playerView.viewer &&
    hasLegalDiscardAction(playerView.legal_actions);

  if (canDiscardTurn) {
    const isDrawnTurn = playerView.hand.drawn_tile !== null;
    const viewerSeat = playerView.seats.find(
      (seat) => seat.seat === playerView.viewer,
    );
    const isBaotingAutoTsumogiri =
      Boolean(viewerSeat?.is_baoting) &&
      playerView.legal_actions.length === 1 &&
      typeof playerView.legal_actions[0] === "object" &&
      playerView.legal_actions[0] !== null &&
      "Discard" in playerView.legal_actions[0] &&
      playerView.legal_actions[0].Discard.from_drawn;
    return {
      mode: isDrawnTurn ? "discard_drawn" : "discard_post_pon",
      activeSlot,
      showStageWash: true,
      animateBreath: !reducedEffects,
      highlightDrawnTile: isDrawnTurn,
      turnPillText: isBaotingAutoTsumogiri
        ? "自动摸打…"
        : isDrawnTurn
          ? "轮到你出牌"
          : "轮到你出牌 · 碰后请择牌打出",
      waitHintText: null,
      dimViewerHand: false,
      centerEdgeGlowSlot,
    };
  }

  const waitHintText =
    pendingAddedKong !== null
      ? "补杠待确认…"
      : activeSeat !== null && activeSeat !== playerView.viewer
        ? `等待${seatRelativeRole(playerView.viewer, activeSeat)}行动…`
        : null;

  return {
    mode: "idle",
    activeSlot,
    showStageWash: false,
    animateBreath: false,
    highlightDrawnTile: false,
    turnPillText: null,
    waitHintText,
    dimViewerHand: false,
    centerEdgeGlowSlot,
  };
}
