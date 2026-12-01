import type { PersonaId } from "../protocol/generated/PersonaId";
import type { PersonaMood } from "../protocol/generated/PersonaMood";
import type { Seat } from "../protocol/generated/Seat";
import type { SeatKind } from "../protocol/generated/SeatKind";
import type { WinKind } from "../protocol/generated/WinKind";
import type { MeldKind } from "../protocol/melds";
import { getPersonaMeta } from "../protocol/personas";
import { seatIndex, seatNumberLabel } from "../protocol/seats";
import { getTileLabel } from "../table/tiles";
import type { CalligraphyEmblemKey } from "./calligraphyEmblems";
import type {
  SemanticActorIdentity,
  SemanticGameEvent,
  SemanticWinnerInfo,
} from "./semanticEvents";
import { resolveWinTier, type WinTier } from "./winTier";

export type PiltoverImpactKind =
  | "baoting"
  | "pon"
  | "kong"
  | "hu"
  | "rob_kong"
  | "multi_ron"
  | "draw_game";

export type ImpactTier = WinTier;

export interface ImpactMultiRonWinner {
  readonly seat: Seat;
  readonly displayName: string;
  readonly seatKind: SeatKind | null;
  readonly aiAssisted: boolean;
  readonly personaId: PersonaId | null;
  readonly mood: PersonaMood | null;
  readonly accentColor: string | null;
}

export type ImpactActorCutIn =
  | {
      readonly mode: "ai_portrait";
      readonly seat: Seat;
      readonly personaId: PersonaId;
      readonly mood: PersonaMood;
      readonly displayName: string;
      readonly accentColor: string;
    }
  | {
      readonly mode: "human_banner";
      readonly seat: Seat;
      readonly displayName: string;
      readonly isSelf: boolean;
      readonly aiAssisted: boolean;
    }
  | {
      readonly mode: "multi_ron";
      readonly winners: readonly ImpactMultiRonWinner[];
    }
  | {
      readonly mode: "none";
    };

export interface PiltoverImpactFrame {
  id: number;
  kind: PiltoverImpactKind;
  tier: ImpactTier;
  emblemKey: CalligraphyEmblemKey | null;
  actorCutIn: ImpactActorCutIn;
  label: string;
  sublabel: string;
  accentColor: string;
  speedlines: boolean;
  particles: boolean;
  darkBackdrop: boolean;
  skewDeg: number;
  dampedShake: boolean;
  warmFlash: boolean;
  reducedEffects: boolean;
  seats: readonly Seat[];
  durationMs: number;
  skippable: boolean;
}

export type ImpactCutInFrame = PiltoverImpactFrame;

export interface EmitEffectOptions {
  durationMs?: number;
  skippable?: boolean;
}

export type EffectsBusMessage =
  | {
      type: "semantic_event";
      event: SemanticGameEvent;
      durationMs: number;
      skippable: boolean;
      reducedEffects: boolean;
    }
  | { type: "clear" }
  | { type: "reduced_effects"; reducedEffects: boolean };

export type EffectsBusSubscriber = (message: EffectsBusMessage) => void;

export interface PresentationEffectsBus {
  subscribe(subscriber: EffectsBusSubscriber): () => void;
  emit(event: SemanticGameEvent, options?: EmitEffectOptions): void;
  clear(): void;
  setReducedEffects(reduced: boolean): void;
  getReducedEffects(): boolean;
  dispose(): void;
}

export interface PiltoverImpactCallbacks {
  onImpact: (frame: PiltoverImpactFrame) => void;
  onClear?: () => void;
  onReducedEffectsChange?: (reduced: boolean) => void;
}

export const IMPACT_DURATION_MS = {
  BaotingDeclared: 650,
  MeldDeclared: 700,
  HandSettledWin: 1100,
  HandSettledDraw: 600,
} as const;

const PILTOVER_SKEW_DEG = -7;

interface MeldImpactSpec {
  kind: PiltoverImpactKind;
  emblemKey: CalligraphyEmblemKey;
  label: string;
  accentColor: string;
  isKong?: boolean;
}

const MELD_IMPACT_SPEC: Record<MeldKind, MeldImpactSpec> = {
  Pon: {
    kind: "pon",
    emblemKey: "pon",
    label: "碰！",
    accentColor: "#E25343",
  },
  Chi: {
    kind: "pon",
    emblemKey: "pon",
    label: "吃！",
    accentColor: "#E25343",
  },
  ExposedKong: {
    kind: "kong",
    emblemKey: "exposed_kong",
    label: "明杠！",
    accentColor: "#58D1C9",
    isKong: true,
  },
  AddedKong: {
    kind: "kong",
    emblemKey: "added_kong",
    label: "补杠！",
    accentColor: "#58D1C9",
    isKong: true,
  },
  ConcealedKong: {
    kind: "kong",
    emblemKey: "concealed_kong",
    label: "暗杠！",
    accentColor: "#58D1C9",
    isKong: true,
  },
};

const WIN_KIND_SPEC: Record<
  WinKind,
  {
    kind: PiltoverImpactKind;
    emblemKey: CalligraphyEmblemKey;
    label: string;
  }
> = {
  RobKongHu: {
    kind: "rob_kong",
    emblemKey: "rob_kong",
    label: "抢杠胡！",
  },
  Tsumo: {
    kind: "hu",
    emblemKey: "hu_zimo",
    label: "自摸！",
  },
  Ron: {
    kind: "hu",
    emblemKey: "hu_ron",
    label: "胡！",
  },
};

function joinSublabel(
  parts: ReadonlyArray<string | null | undefined | false>,
): string {
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

function resolveActorText(
  actor: SemanticActorIdentity | null,
  role: SemanticGameEvent["relativeRole"],
  seat: Seat | null,
): string | null {
  return (
    actor?.displayName || role || (seat !== null ? seatNumberLabel(seat) : null)
  );
}

function resolveSingleActorCutIn(
  seat: Seat | null,
  relativeRole: SemanticGameEvent["relativeRole"],
  actor: SemanticActorIdentity | null,
): ImpactActorCutIn {
  if (seat === null) {
    return { mode: "none" };
  }
  const resolvedName =
    resolveActorText(actor, relativeRole, seat) ?? seatNumberLabel(seat);

  // Strictly only AI Persona seats render a portrait Cut-in. Human seats
  // (including when AI 托管 is active) ALWAYS render the human nameplate banner.
  if (actor?.seatKind === "Ai" && actor.personaId !== null) {
    const meta = getPersonaMeta(actor.personaId);
    return {
      mode: "ai_portrait",
      seat,
      personaId: actor.personaId,
      mood: actor.mood ?? meta.initialMood,
      displayName: resolvedName,
      accentColor: meta.accentHex,
    };
  }

  return {
    mode: "human_banner",
    seat,
    displayName: resolvedName,
    isSelf: relativeRole === "自家",
    aiAssisted: actor?.seatKind === "Human" && actor.aiAssisted,
  };
}

function resolveMultiRonWinner(
  winner: SemanticWinnerInfo,
): ImpactMultiRonWinner {
  const { actor } = winner;
  const displayName =
    resolveActorText(actor, winner.relativeRole, winner.seat) ??
    seatNumberLabel(winner.seat);
  if (actor.seatKind === "Ai" && actor.personaId !== null) {
    const meta = getPersonaMeta(actor.personaId);
    return {
      seat: winner.seat,
      displayName,
      seatKind: "Ai",
      aiAssisted: false,
      personaId: actor.personaId,
      mood: actor.mood ?? meta.initialMood,
      accentColor: meta.accentHex,
    };
  }
  return {
    seat: winner.seat,
    displayName,
    seatKind: actor.seatKind,
    aiAssisted: actor.seatKind === "Human" && actor.aiAssisted,
    personaId: null,
    mood: null,
    accentColor: null,
  };
}

/**
 * Pure mapper producing an `ImpactCutIn` (`高光特写`) frame descriptor from a
 * `SemanticGameEvent`, or `null` when the event has no cut-in (such as `AddedKongAttempted`).
 */
export function buildPiltoverImpactFrame(
  event: SemanticGameEvent,
  options: {
    id: number;
    reducedEffects: boolean;
    durationMs?: number;
    skippable?: boolean;
  },
): PiltoverImpactFrame | null {
  const { id, reducedEffects } = options;

  if (event.type === "BaotingDeclared") {
    const actorSeats = event.seat !== null ? [event.seat] : [];
    const actorCutIn = resolveSingleActorCutIn(
      event.seat,
      event.relativeRole,
      event.actor,
    );
    return {
      id,
      kind: "baoting",
      tier: 1,
      emblemKey: null,
      actorCutIn,
      label: "报听！",
      sublabel: joinSublabel([
        resolveActorText(event.actor, event.relativeRole, event.seat),
        event.tile !== null && getTileLabel(event.tile),
      ]),
      accentColor: "#F5BE58",
      speedlines: !reducedEffects,
      particles: !reducedEffects,
      darkBackdrop: false,
      skewDeg: PILTOVER_SKEW_DEG,
      dampedShake: !reducedEffects,
      warmFlash: !reducedEffects,
      reducedEffects,
      seats: actorSeats,
      durationMs: options.durationMs ?? IMPACT_DURATION_MS.BaotingDeclared,
      skippable: options.skippable ?? false,
    };
  }

  if (event.type === "MeldDeclared" && event.meldKind !== null) {
    const spec = MELD_IMPACT_SPEC[event.meldKind];
    const actorSeats = event.seat !== null ? [event.seat] : [];
    const actorDelta =
      spec.isKong && event.seat !== null && event.kongScoreDeltas !== null
        ? event.kongScoreDeltas[seatIndex(event.seat)]
        : 0;
    const kongExtra = actorDelta > 0 ? `+${actorDelta} 杠分` : undefined;
    // Privacy invariant: opponent ConcealedKong NEVER displays tile identity.
    const hideTile =
      event.meldKind === "ConcealedKong" && event.relativeRole !== "自家";
    const visibleTileLabel =
      !hideTile && event.tile !== null ? getTileLabel(event.tile) : false;

    const actorCutIn = resolveSingleActorCutIn(
      event.seat,
      event.relativeRole,
      event.actor,
    );

    return {
      id,
      kind: spec.kind,
      tier: 1,
      emblemKey: spec.emblemKey,
      actorCutIn,
      label: spec.label,
      sublabel: joinSublabel([
        resolveActorText(event.actor, event.relativeRole, event.seat),
        visibleTileLabel,
        kongExtra,
      ]),
      accentColor: spec.accentColor,
      speedlines: !reducedEffects,
      particles: !reducedEffects,
      darkBackdrop: false,
      skewDeg: PILTOVER_SKEW_DEG,
      dampedShake: !reducedEffects,
      warmFlash: !reducedEffects,
      reducedEffects,
      seats: actorSeats,
      durationMs: options.durationMs ?? IMPACT_DURATION_MS.MeldDeclared,
      skippable: options.skippable ?? false,
    };
  }

  if (event.type === "HandSettled") {
    const skippable = options.skippable ?? true;
    if (event.isDrawGame) {
      return {
        id,
        kind: "draw_game",
        tier: 1,
        emblemKey: "draw_game",
        actorCutIn: { mode: "none" },
        label: "荒庄",
        sublabel: "牌墙已空",
        accentColor: "#9FB2B6",
        speedlines: false,
        particles: false,
        darkBackdrop: false,
        skewDeg: -4,
        dampedShake: false,
        warmFlash: false,
        reducedEffects,
        seats: [],
        durationMs: options.durationMs ?? IMPACT_DURATION_MS.HandSettledDraw,
        skippable,
      };
    }

    const durationMs = options.durationMs ?? IMPACT_DURATION_MS.HandSettledWin;
    const winnerSeats = event.winners.map((w) => w.seat);

    if (event.isMultiRon) {
      const tier = resolveWinTier({
        isMultiRon: true,
        winKind: event.winKind,
        totalFan: event.totalFan,
      });
      const sublabel = joinSublabel([
        `${event.winners.length} 家胡牌`,
        event.totalFan !== null && `最高 ${event.totalFan} 番`,
        event.tile !== null && getTileLabel(event.tile),
      ]);
      return {
        id,
        kind: "multi_ron",
        tier,
        emblemKey: "multi_ron",
        actorCutIn: {
          mode: "multi_ron",
          winners: event.winners.map(resolveMultiRonWinner),
        },
        label: "一炮多响！",
        sublabel,
        accentColor: "#F3A93B",
        speedlines: !reducedEffects,
        particles: !reducedEffects,
        darkBackdrop: !reducedEffects && tier === 3,
        skewDeg: PILTOVER_SKEW_DEG,
        dampedShake: !reducedEffects,
        warmFlash: !reducedEffects,
        reducedEffects,
        seats: winnerSeats,
        durationMs,
        skippable,
      };
    }

    const primary = event.winners[0];
    const winSpec = primary
      ? WIN_KIND_SPEC[primary.winKind]
      : WIN_KIND_SPEC.Ron;
    const totalFan = primary?.totalFan ?? event.totalFan ?? 0;
    const tier = resolveWinTier({
      isMultiRon: false,
      winKind: primary?.winKind ?? event.winKind,
      totalFan,
    });
    const primaryActor = primary?.actor ?? event.actor;
    const sublabel = joinSublabel([
      primary &&
        resolveActorText(primaryActor, primary.relativeRole, primary.seat),
      primary && `${primary.totalFan} 番`,
      event.tile !== null && getTileLabel(event.tile),
    ]);

    const actorCutIn = primary
      ? resolveSingleActorCutIn(
          primary.seat,
          primary.relativeRole,
          primaryActor,
        )
      : { mode: "none" as const };

    return {
      id,
      kind: winSpec.kind,
      tier,
      emblemKey: winSpec.emblemKey,
      actorCutIn,
      label: winSpec.label,
      sublabel,
      accentColor: "#F3A93B",
      speedlines: !reducedEffects,
      particles: !reducedEffects,
      darkBackdrop: !reducedEffects && tier === 3,
      skewDeg: PILTOVER_SKEW_DEG,
      dampedShake: !reducedEffects,
      warmFlash: !reducedEffects,
      reducedEffects,
      seats: winnerSeats,
      durationMs,
      skippable,
    };
  }

  return null;
}

/**
 * Registers the `ImpactCutIn` (`高光特写`) subscriber on `bus`.
 */
export function registerPiltoverImpactSubscriber(
  bus: PresentationEffectsBus,
  callbacks: PiltoverImpactCallbacks,
): () => void {
  let nextId = 1;
  return bus.subscribe((message) => {
    switch (message.type) {
      case "semantic_event": {
        const frame = buildPiltoverImpactFrame(message.event, {
          id: nextId,
          reducedEffects: message.reducedEffects,
          durationMs: message.durationMs,
          skippable: message.skippable,
        });
        if (frame !== null) {
          nextId += 1;
          callbacks.onImpact(frame);
        }
        break;
      }
      case "clear":
        callbacks.onClear?.();
        break;
      case "reduced_effects":
        callbacks.onReducedEffectsChange?.(message.reducedEffects);
        break;
    }
  });
}

/**
 * Creates a pub/sub `PresentationEffectsBus` supporting multiple subscribers
 * (including `ImpactCutIn` frame emission and extensible event hooks).
 */
export function createPresentationEffectsBus(
  initialReducedEffects = false,
): PresentationEffectsBus {
  let reducedEffects = initialReducedEffects;
  const subscribers = new Set<EffectsBusSubscriber>();

  function publish(message: EffectsBusMessage): void {
    for (const subscriber of subscribers) {
      subscriber(message);
    }
  }

  return {
    subscribe(subscriber: EffectsBusSubscriber): () => void {
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },

    emit(event: SemanticGameEvent, options: EmitEffectOptions = {}): void {
      const defaultDuration =
        event.type === "HandSettled"
          ? event.isDrawGame
            ? IMPACT_DURATION_MS.HandSettledDraw
            : IMPACT_DURATION_MS.HandSettledWin
          : event.type === "BaotingDeclared"
            ? IMPACT_DURATION_MS.BaotingDeclared
            : IMPACT_DURATION_MS.MeldDeclared;
      publish({
        type: "semantic_event",
        event,
        durationMs: options.durationMs ?? defaultDuration,
        skippable: options.skippable ?? event.type === "HandSettled",
        reducedEffects,
      });
    },

    clear(): void {
      publish({ type: "clear" });
    },

    setReducedEffects(reduced: boolean): void {
      if (reducedEffects === reduced) {
        return;
      }
      reducedEffects = reduced;
      publish({ type: "reduced_effects", reducedEffects });
    },

    getReducedEffects(): boolean {
      return reducedEffects;
    },

    dispose(): void {
      subscribers.clear();
    },
  };
}
