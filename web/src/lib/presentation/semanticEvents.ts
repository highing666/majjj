import type { PersonaId } from "../protocol/generated/PersonaId";
import type { PersonaMood } from "../protocol/generated/PersonaMood";
import type { PlayerAction } from "../protocol/generated/PlayerAction";
import type { PlayerEvent } from "../protocol/generated/PlayerEvent";
import type { PublicPhase } from "../protocol/generated/PublicPhase";
import type { QuickEmote } from "../protocol/generated/QuickEmote";
import type { Seat } from "../protocol/generated/Seat";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import type { SeatKind } from "../protocol/generated/SeatKind";
import type { Tile } from "../protocol/generated/Tile";
import type { WinKind } from "../protocol/generated/WinKind";
import { parseMeld, type MeldKind } from "../protocol/melds";
import {
  formatRelativeSeatDisplay,
  seatIndex,
  seatRelativeRole,
  type RelativeRole,
} from "../protocol/seats";

export type { RelativeRole };

export type SemanticGameEventType =
  | "MatchStarted"
  | "HandStarted"
  | "TileDrawn"
  | "TileDiscarded"
  | "BaotingDeclared"
  | "AddedKongAttempted"
  | "MeldDeclared"
  | "HandSettled"
  | "NextHandConfirmed"
  | "MatchFinished"
  | "QuickEmoteBroadcast"
  | "TableChatBroadcast"
  | "UiTileHover"
  | "UiTileSelect"
  | "UiActionPrompted"
  | "UiPassClicked"
  | "UiConfirmNextHand";

export interface SemanticActorIdentity {
  readonly displayName: string;
  readonly seatKind: SeatKind | null;
  readonly aiAssisted: boolean;
  readonly personaId: PersonaId | null;
  readonly mood: PersonaMood | null;
}

export interface SemanticWinnerInfo {
  seat: Seat;
  relativeRole: RelativeRole | null;
  actor: SemanticActorIdentity;
  winKind: WinKind;
  totalFan: number;
  voicePackId: string | null;
}

export interface SemanticGameEvent {
  type: SemanticGameEventType;
  seq: number | null;
  seat: Seat | null;
  relativeRole: RelativeRole | null;
  actor: SemanticActorIdentity | null;
  voicePackId: string | null;
  wallRemaining: number;
  isTsumogiri: boolean;
  totalFan: number | null;
  winKind: WinKind | null;
  winners: readonly SemanticWinnerInfo[];
  meldKind: MeldKind | null;
  tile: Tile | null;
  quickEmote: QuickEmote | null;
  isReplacement: boolean;
  isDrawGame: boolean;
  isMultiRon: boolean;
  discarder: Seat | null;
  kongScoreDeltas: readonly [number, number, number, number] | null;
  fromDrawn: boolean | null;
  actions: readonly PlayerAction[];
}

export type LocalUiAction =
  | { type: "UiTileHover"; tile: Tile; fromDrawn: boolean }
  | { type: "UiTileSelect"; tile: Tile; fromDrawn: boolean }
  | { type: "UiActionPrompted"; actions: readonly PlayerAction[] }
  | { type: "UiPassClicked" }
  | { type: "UiConfirmNextHand" };

export interface SemanticMappingContext {
  viewer: Seat | null;
  seats: readonly [SeatInfo, SeatInfo, SeatInfo, SeatInfo] | null;
  wallRemaining: number;
}

function resolveRole(
  viewer: Seat | null,
  seat: Seat | null,
): RelativeRole | null {
  if (viewer === null || seat === null) {
    return null;
  }
  return seatRelativeRole(viewer, seat);
}

function resolveSeatInfo(
  seats: readonly [SeatInfo, SeatInfo, SeatInfo, SeatInfo] | null,
  seat: Seat | null,
): SeatInfo | null {
  if (seats === null || seat === null) {
    return null;
  }
  return seats[seatIndex(seat)] ?? null;
}

function resolveVoicePackId(
  seats: readonly [SeatInfo, SeatInfo, SeatInfo, SeatInfo] | null,
  seat: Seat | null,
): string | null {
  return resolveSeatInfo(seats, seat)?.voice_pack_id ?? null;
}

function resolveActorIdentity(
  context: SemanticMappingContext,
  seat: Seat | null,
): SemanticActorIdentity | null {
  if (seat === null) {
    return null;
  }
  const seatInfo = resolveSeatInfo(context.seats, seat);
  return {
    displayName: formatRelativeSeatDisplay(seat, context.viewer, context.seats),
    seatKind: seatInfo?.kind ?? null,
    aiAssisted: seatInfo?.ai_assisted ?? false,
    personaId: seatInfo?.persona_id ?? null,
    mood: seatInfo?.mood ?? null,
  };
}

function makeBaseEvent(
  type: SemanticGameEventType,
  context: SemanticMappingContext,
  seat: Seat | null,
  overrides: Partial<SemanticGameEvent> = {},
): SemanticGameEvent {
  return {
    type,
    seq: null,
    seat,
    relativeRole: resolveRole(context.viewer, seat),
    actor: resolveActorIdentity(context, seat),
    voicePackId: resolveVoicePackId(context.seats, seat),
    wallRemaining: context.wallRemaining,
    isTsumogiri: false,
    totalFan: null,
    winKind: null,
    winners: [],
    meldKind: null,
    tile: null,
    quickEmote: null,
    isReplacement: false,
    isDrawGame: false,
    isMultiRon: false,
    discarder: null,
    kongScoreDeltas: null,
    fromDrawn: null,
    actions: [],
    ...overrides,
  };
}

/**
 * Pure mapping layer turning a protocol `PlayerEvent` and public table context
 * into a normalized `SemanticGameEvent` for audio and visual buses.
 */
export function mapPlayerEventToSemanticEvent(
  event: PlayerEvent,
  context: SemanticMappingContext,
): SemanticGameEvent {
  const { kind, seq } = event;

  if ("MatchStarted" in kind) {
    return makeBaseEvent(
      "MatchStarted",
      context,
      kind.MatchStarted.initial_dealer,
      { seq },
    );
  }

  if ("HandStarted" in kind) {
    return makeBaseEvent("HandStarted", context, kind.HandStarted.dealer, {
      seq,
      wallRemaining: kind.HandStarted.wall_remaining,
    });
  }

  if ("TileDrawn" in kind) {
    const { seat, tile, is_replacement, wall_remaining } = kind.TileDrawn;
    return makeBaseEvent("TileDrawn", context, seat, {
      seq,
      tile,
      isReplacement: is_replacement,
      wallRemaining: wall_remaining,
    });
  }

  if ("TileDiscarded" in kind) {
    const { seat, tile, is_tsumogiri, is_baoting } = kind.TileDiscarded;
    return makeBaseEvent(
      is_baoting ? "BaotingDeclared" : "TileDiscarded",
      context,
      seat,
      {
        seq,
        tile,
        isTsumogiri: is_tsumogiri,
      },
    );
  }

  if ("AddedKongAttempted" in kind) {
    const { seat, tile } = kind.AddedKongAttempted;
    return makeBaseEvent("AddedKongAttempted", context, seat, {
      seq,
      tile,
      meldKind: "AddedKong",
    });
  }

  if ("MeldDeclared" in kind) {
    const { seat, meld, kong_score_deltas } = kind.MeldDeclared;
    const parsed = parseMeld(meld);
    const relativeRole = resolveRole(context.viewer, seat);
    const rawTile = parsed.kind === "Chi" ? parsed.calledTile : parsed.tile;
    const tile =
      parsed.kind === "ConcealedKong" && relativeRole !== "自家"
        ? null
        : rawTile;
    return makeBaseEvent("MeldDeclared", context, seat, {
      seq,
      meldKind: parsed.kind,
      tile,
      kongScoreDeltas: kong_score_deltas,
    });
  }

  if ("HandSettled" in kind) {
    const { settlement } = kind.HandSettled;
    if (settlement.outcome === "DrawGame") {
      return makeBaseEvent("HandSettled", context, null, {
        seq,
        isDrawGame: true,
      });
    }

    const { winners, discarder, winning_tile } = settlement.outcome.Win;
    const semanticWinners: SemanticWinnerInfo[] = winners.map((winner) => {
      const winnerSeatInfo = resolveSeatInfo(context.seats, winner.seat);
      return {
        seat: winner.seat,
        relativeRole: resolveRole(context.viewer, winner.seat),
        actor: resolveActorIdentity(context, winner.seat)!,
        winKind: winner.win_kind,
        totalFan: winner.total_fan,
        voicePackId: winnerSeatInfo?.voice_pack_id ?? null,
      };
    });
    const primary = semanticWinners[0] ?? null;
    const maxFan = semanticWinners.reduce(
      (max, winner) => Math.max(max, winner.totalFan),
      0,
    );

    return makeBaseEvent(
      "HandSettled",
      context,
      primary?.seat ?? null,
      {
        seq,
        tile: winning_tile,
        discarder,
        winKind: primary?.winKind ?? null,
        totalFan: semanticWinners.length > 0 ? maxFan : null,
        winners: semanticWinners,
        isMultiRon: semanticWinners.length > 1,
        isDrawGame: false,
      },
    );
  }

  if ("NextHandConfirmed" in kind) {
    return makeBaseEvent(
      "NextHandConfirmed",
      context,
      kind.NextHandConfirmed.seat,
      { seq },
    );
  }

  return makeBaseEvent("MatchFinished", context, null, { seq });
}

/**
 * Pure mapping layer turning a `QuickEmoteBroadcast` (`快捷互动`) into a normalized
 * `SemanticGameEvent` for immediate `VoicePack` playback.
 */
export function mapQuickEmoteBroadcastToSemanticEvent(
  payload: { seat: Seat; emote: QuickEmote; text: string },
  context: SemanticMappingContext,
): SemanticGameEvent {
  return makeBaseEvent("QuickEmoteBroadcast", context, payload.seat, {
    quickEmote: payload.emote,
  });
}

/**
 * Pure mapping layer turning a `TableChatBroadcast` (`牌桌插话`) into a normalized
 * `SemanticGameEvent` for light non-vocal SFX cueing (zero voice playback).
 */
export function mapTableChatBroadcastToSemanticEvent(
  payload: { seat: Seat; text: string },
  context: SemanticMappingContext,
): SemanticGameEvent {
  return makeBaseEvent("TableChatBroadcast", context, payload.seat);
}

/**
 * Pure mapping layer turning local UI interactions into `SemanticGameEvent` values.
 */
export function mapLocalUiActionToSemanticEvent(
  action: LocalUiAction,
  context: SemanticMappingContext,
): SemanticGameEvent {
  switch (action.type) {
    case "UiTileHover":
      return makeBaseEvent("UiTileHover", context, context.viewer, {
        tile: action.tile,
        fromDrawn: action.fromDrawn,
      });
    case "UiTileSelect":
      return makeBaseEvent("UiTileSelect", context, context.viewer, {
        tile: action.tile,
        fromDrawn: action.fromDrawn,
      });
    case "UiActionPrompted":
      return makeBaseEvent("UiActionPrompted", context, context.viewer, {
        actions: [...action.actions],
      });
    case "UiPassClicked":
      return makeBaseEvent("UiPassClicked", context, context.viewer);
    case "UiConfirmNextHand":
      return makeBaseEvent("UiConfirmNextHand", context, context.viewer);
  }
}

function isActionablePromptAction(action: PlayerAction): boolean {
  if (action === "Tsumo") {
    return true;
  }
  if (typeof action !== "object" || action === null) {
    return false;
  }
  return (
    "Ron" in action ||
    "RobKongHu" in action ||
    "Pon" in action ||
    "ExposedKong" in action ||
    "AddedKong" in action ||
    "ConcealedKong" in action ||
    "Chi" in action
  );
}

/**
 * Extracts non-trivial prompt actions (`Tsumo`, `Ron`, `RobKongHu`, `Pon`, kongs, `Chi`),
 * excluding `Discard`, `Pass`, `ConfirmNextHand`, and `EndMatch`.
 */
export function extractActionablePromptActions(
  actions: readonly PlayerAction[],
): PlayerAction[] {
  return actions.filter(isActionablePromptAction);
}

function serializeActionKey(action: PlayerAction): string {
  return typeof action === "string" ? action : JSON.stringify(action);
}

/**
 * Returns the current actionable prompt actions strictly when the local viewer
 * gains at least one newly actionable prompt action in `Playing` phase; otherwise `null`.
 */
export function detectNewlyActionablePrompt(
  prevActions: readonly PlayerAction[],
  nextActions: readonly PlayerAction[],
  nextPhase: PublicPhase | null,
): PlayerAction[] | null {
  if (nextPhase !== "Playing") {
    return null;
  }
  const nextPrompt = extractActionablePromptActions(nextActions);
  if (nextPrompt.length === 0) {
    return null;
  }
  const prevKeys = new Set(
    extractActionablePromptActions(prevActions).map(serializeActionKey),
  );
  const hasNewPrompt = nextPrompt.some(
    (action) => !prevKeys.has(serializeActionKey(action)),
  );
  return hasNewPrompt ? nextPrompt : null;
}

/**
 * Emits a `UiActionPrompted` semantic event strictly when the local viewer
 * (non-spectator) gains newly actionable legal prompt actions.
 */
export function createUiActionPromptedEvent(
  prevActions: readonly PlayerAction[],
  nextActions: readonly PlayerAction[],
  nextPhase: PublicPhase | null,
  context: SemanticMappingContext,
): SemanticGameEvent | null {
  if (context.viewer === null) {
    return null;
  }
  const newlyActionable = detectNewlyActionablePrompt(
    prevActions,
    nextActions,
    nextPhase,
  );
  if (newlyActionable === null) {
    return null;
  }
  return mapLocalUiActionToSemanticEvent(
    { type: "UiActionPrompted", actions: newlyActionable },
    context,
  );
}
