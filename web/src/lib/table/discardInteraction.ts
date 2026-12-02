import type { Tile } from "../protocol/generated/Tile";

export const DRAG_ACTIVATE_DISTANCE_PX = 8;
export const SWIPE_DISCARD_DISTANCE_PX = 48;
export const SWIPE_DISCARD_VELOCITY_PX_PER_MS = 0.45;
export const SWIPE_VELOCITY_MIN_LIFT_PX = 20;

export interface HandTileSlot {
  slotId: string;
  tile: Tile;
  fromDrawn: boolean;
  legal: boolean;
}

export interface PendingDiscard {
  slotId: string;
  tile: Tile;
  fromDrawn: boolean;
}

export interface DiscardPreviewCandidate {
  readonly slotId: string;
  readonly tile: Tile;
  readonly fromDrawn: boolean;
}

export interface DiscardDragState {
  slotId: string;
  tile: Tile;
  dx: number;
  dy: number;
  readyToCommit: boolean;
}

export interface DiscardInteractionState {
  confirmDiscard: boolean;
  hoveredSlotId: string | null;
  selectedSlotId: string | null;
  previewCandidate: DiscardPreviewCandidate | null;
  ghostTile: Tile | null;
  liftingSlotId: string | null;
  pendingDiscard: PendingDiscard | null;
  drag: DiscardDragState | null;
  snapBackSlotId: string | null;
  locked: boolean;
}

export interface DiscardInteractionOptions {
  confirmDiscard: boolean;
  onCommitDiscard: (tile: Tile, fromDrawn: boolean) => void;
  onTileHover?: (tile: Tile, fromDrawn: boolean) => void;
  onTileSelect?: (tile: Tile, fromDrawn: boolean) => void;
  onPreviewChange?: (candidate: DiscardPreviewCandidate | null) => void;
  onStateChange?: (state: DiscardInteractionState) => void;
}

export interface DiscardInteractionController {
  getState(): DiscardInteractionState;
  setConfirmDiscard(confirmDiscard: boolean): void;
  setInputLocked(locked: boolean): void;
  syncContext(context: {
    canDiscard: boolean;
    legalSlotIds?: ReadonlySet<string>;
    resetSelection?: boolean;
  }): void;
  resetOnRejected(): void;
  pointerEnter(slot: HandTileSlot): void;
  pointerLeave(slotId: string): void;
  pointerDown(slot: HandTileSlot, x: number, y: number, nowMs?: number): void;
  pointerMove(x: number, y: number, nowMs?: number): void;
  pointerUp(x: number, y: number, nowMs?: number): void;
  pointerCancel(): void;
  tapBlankArea(): void;
}

interface ActivePointer {
  slot: HandTileSlot;
  startX: number;
  startY: number;
  lastY: number;
  startTimeMs: number;
  lastTimeMs: number;
  dragging: boolean;
  upwardVelocity: number;
}

function computeUpwardVelocityPxPerMs(
  startY: number,
  currentY: number,
  startAtMs: number,
  currentAtMs: number,
): number {
  const dt = Math.max(1, currentAtMs - startAtMs);
  return (startY - currentY) / dt;
}

function samplePointerUpwardVelocity(
  ptr: Pick<ActivePointer, "startY" | "lastY" | "startTimeMs" | "lastTimeMs">,
  currentY: number,
  currentAtMs: number,
): number {
  const instantUpVelocity = computeUpwardVelocityPxPerMs(
    ptr.lastY,
    currentY,
    ptr.lastTimeMs,
    currentAtMs,
  );
  const totalDt = Math.max(1, currentAtMs - ptr.startTimeMs);
  const overallUpVelocity =
    totalDt <= 250
      ? computeUpwardVelocityPxPerMs(
          ptr.startY,
          currentY,
          ptr.startTimeMs,
          currentAtMs,
        )
      : 0;
  return Math.max(instantUpVelocity, overallUpVelocity);
}

function isSwipeDiscardReady(dy: number, upwardVelocity: number): boolean {
  const upwardLift = -dy;
  if (upwardLift >= SWIPE_DISCARD_DISTANCE_PX) {
    return true;
  }
  return (
    upwardLift >= SWIPE_VELOCITY_MIN_LIFT_PX &&
    upwardVelocity >= SWIPE_DISCARD_VELOCITY_PX_PER_MS
  );
}

function previewCandidatesEqual(
  a: DiscardPreviewCandidate | null,
  b: DiscardPreviewCandidate | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return (
    a.slotId === b.slotId && a.tile === b.tile && a.fromDrawn === b.fromDrawn
  );
}

function toPreviewCandidate(slot: HandTileSlot): DiscardPreviewCandidate {
  return {
    slotId: slot.slotId,
    tile: slot.tile,
    fromDrawn: slot.fromDrawn,
  };
}

/**
 * Pure TypeScript interaction state machine for desktop single-click (`confirm_discard = false`)
 * and touch two-tap / upward-swipe (`confirm_discard = true`) tile discarding.
 */
export function createDiscardInteractionController(
  options: DiscardInteractionOptions,
): DiscardInteractionController {
  let confirmDiscard = options.confirmDiscard;
  let externalLocked = false;
  let hoveredSlot: DiscardPreviewCandidate | null = null;
  let selectedSlot: DiscardPreviewCandidate | null = null;
  let lastEmittedPreview: DiscardPreviewCandidate | null = null;
  let ghostTile: Tile | null = null;
  let liftingSlotId: string | null = null;
  let pendingDiscard: PendingDiscard | null = null;
  let drag: DiscardDragState | null = null;
  let snapBackSlotId: string | null = null;
  let activePointer: ActivePointer | null = null;

  function isLocked(): boolean {
    return externalLocked || pendingDiscard !== null;
  }

  function currentPreviewCandidate(): DiscardPreviewCandidate | null {
    if (drag !== null && activePointer !== null) {
      return toPreviewCandidate(activePointer.slot);
    }
    const active = selectedSlot ?? hoveredSlot;
    return active ? { ...active } : null;
  }

  function snapshotState(): DiscardInteractionState {
    return {
      confirmDiscard,
      hoveredSlotId: hoveredSlot?.slotId ?? null,
      selectedSlotId: selectedSlot?.slotId ?? null,
      previewCandidate: currentPreviewCandidate(),
      ghostTile,
      liftingSlotId,
      pendingDiscard: pendingDiscard ? { ...pendingDiscard } : null,
      drag: drag ? { ...drag } : null,
      snapBackSlotId,
      locked: isLocked(),
    };
  }

  function emitState(): void {
    const state = snapshotState();
    const nextPreview = state.previewCandidate;
    if (!previewCandidatesEqual(lastEmittedPreview, nextPreview)) {
      lastEmittedPreview = nextPreview ? { ...nextPreview } : null;
      options.onPreviewChange?.(nextPreview ? { ...nextPreview } : null);
    }
    options.onStateChange?.(state);
  }

  function clearEphemeralPreview(): void {
    hoveredSlot = null;
    selectedSlot = null;
    ghostTile = null;
    drag = null;
    activePointer = null;
  }

  function commitSlot(slot: HandTileSlot): void {
    clearEphemeralPreview();
    snapBackSlotId = null;
    pendingDiscard = {
      slotId: slot.slotId,
      tile: slot.tile,
      fromDrawn: slot.fromDrawn,
    };
    liftingSlotId = slot.slotId;
    emitState();
    options.onCommitDiscard(slot.tile, slot.fromDrawn);
  }

  function selectSlot(slot: HandTileSlot): void {
    const changed = selectedSlot?.slotId !== slot.slotId;
    selectedSlot = toPreviewCandidate(slot);
    ghostTile = slot.tile;
    snapBackSlotId = null;
    emitState();
    if (changed) {
      options.onTileSelect?.(slot.tile, slot.fromDrawn);
    }
  }

  function resetAll(): void {
    clearEphemeralPreview();
    pendingDiscard = null;
    liftingSlotId = null;
    snapBackSlotId = null;
    emitState();
  }

  return {
    getState: snapshotState,

    setConfirmDiscard(next: boolean): void {
      if (confirmDiscard === next) {
        return;
      }
      confirmDiscard = next;
      clearEphemeralPreview();
      snapBackSlotId = null;
      emitState();
    },

    setInputLocked(locked: boolean): void {
      const wasLocked = externalLocked;
      externalLocked = locked;
      if (locked) {
        activePointer = null;
        drag = null;
        hoveredSlot = null;
        if (pendingDiscard === null) {
          selectedSlot = null;
          ghostTile = null;
        }
        emitState();
        return;
      }
      if (wasLocked || pendingDiscard !== null) {
        pendingDiscard = null;
        liftingSlotId = null;
        clearEphemeralPreview();
        snapBackSlotId = null;
        emitState();
      }
    },

    syncContext({ canDiscard, legalSlotIds, resetSelection = false }): void {
      if (!canDiscard) {
        if (
          hoveredSlot !== null ||
          selectedSlot !== null ||
          ghostTile !== null ||
          drag !== null ||
          activePointer !== null ||
          (!externalLocked && pendingDiscard !== null)
        ) {
          clearEphemeralPreview();
          if (!externalLocked) {
            pendingDiscard = null;
            liftingSlotId = null;
          }
          emitState();
        }
        return;
      }
      let changed = false;
      if (resetSelection) {
        if (
          selectedSlot !== null ||
          drag !== null ||
          activePointer !== null ||
          snapBackSlotId !== null
        ) {
          selectedSlot = null;
          drag = null;
          activePointer = null;
          snapBackSlotId = null;
          changed = true;
        }
      }
      if (legalSlotIds) {
        if (hoveredSlot !== null && !legalSlotIds.has(hoveredSlot.slotId)) {
          hoveredSlot = null;
          if (selectedSlot === null) {
            ghostTile = null;
          }
          changed = true;
        }
        if (selectedSlot !== null && !legalSlotIds.has(selectedSlot.slotId)) {
          selectedSlot = null;
          ghostTile = null;
          changed = true;
        }
      }
      if (resetSelection) {
        const nextGhost = hoveredSlot?.tile ?? null;
        if (ghostTile !== nextGhost) {
          ghostTile = nextGhost;
          changed = true;
        }
        if (hoveredSlot !== null) {
          lastEmittedPreview = null;
          changed = true;
        }
      }
      if (changed) {
        emitState();
      }
    },

    resetOnRejected(): void {
      externalLocked = false;
      resetAll();
    },

    pointerEnter(slot: HandTileSlot): void {
      if (confirmDiscard || isLocked() || !slot.legal) {
        return;
      }
      if (
        hoveredSlot !== null &&
        hoveredSlot.slotId === slot.slotId &&
        hoveredSlot.tile === slot.tile &&
        hoveredSlot.fromDrawn === slot.fromDrawn &&
        ghostTile === slot.tile
      ) {
        return;
      }
      hoveredSlot = toPreviewCandidate(slot);
      ghostTile = slot.tile;
      snapBackSlotId = null;
      emitState();
      options.onTileHover?.(slot.tile, slot.fromDrawn);
    },

    pointerLeave(slotId: string): void {
      if (confirmDiscard || hoveredSlot?.slotId !== slotId) {
        return;
      }
      hoveredSlot = null;
      ghostTile = null;
      emitState();
    },

    pointerDown(
      slot: HandTileSlot,
      x: number,
      y: number,
      nowMs = Date.now(),
    ): void {
      if (isLocked() || !slot.legal) {
        return;
      }
      snapBackSlotId = null;
      activePointer = {
        slot,
        startX: x,
        startY: y,
        lastY: y,
        startTimeMs: nowMs,
        lastTimeMs: nowMs,
        dragging: false,
        upwardVelocity: 0,
      };
    },

    pointerMove(x: number, y: number, nowMs = Date.now()): void {
      if (!activePointer || isLocked()) {
        return;
      }
      const dx = x - activePointer.startX;
      const dy = y - activePointer.startY;
      activePointer.upwardVelocity = samplePointerUpwardVelocity(
        activePointer,
        y,
        nowMs,
      );
      activePointer.lastY = y;
      activePointer.lastTimeMs = nowMs;

      if (
        !activePointer.dragging &&
        Math.hypot(dx, dy) > DRAG_ACTIVATE_DISTANCE_PX
      ) {
        activePointer.dragging = true;
        if (
          confirmDiscard &&
          selectedSlot?.slotId !== activePointer.slot.slotId
        ) {
          selectSlot(activePointer.slot);
        }
      }

      if (!activePointer.dragging) {
        return;
      }

      const readyToCommit = isSwipeDiscardReady(
        dy,
        activePointer.upwardVelocity,
      );
      drag = {
        slotId: activePointer.slot.slotId,
        tile: activePointer.slot.tile,
        dx,
        dy,
        readyToCommit,
      };
      ghostTile = activePointer.slot.tile;
      emitState();
    },

    pointerUp(_x: number, y: number, nowMs = Date.now()): void {
      const ptr = activePointer;
      if (!ptr) {
        return;
      }
      activePointer = null;
      if (isLocked()) {
        drag = null;
        emitState();
        return;
      }

      const dy = y - ptr.startY;
      const upwardVelocity = Math.max(
        ptr.upwardVelocity,
        samplePointerUpwardVelocity(ptr, y, nowMs),
      );

      if (ptr.dragging) {
        drag = null;
        if (isSwipeDiscardReady(dy, upwardVelocity)) {
          commitSlot(ptr.slot);
        } else {
          selectedSlot = null;
          ghostTile = null;
          snapBackSlotId = ptr.slot.slotId;
          emitState();
        }
        return;
      }

      if (!confirmDiscard) {
        commitSlot(ptr.slot);
        return;
      }

      if (selectedSlot?.slotId === ptr.slot.slotId) {
        commitSlot(ptr.slot);
      } else {
        selectSlot(ptr.slot);
      }
    },

    pointerCancel(): void {
      if (!activePointer) {
        return;
      }
      const slotId = activePointer.slot.slotId;
      const wasDragging = activePointer.dragging;
      activePointer = null;
      drag = null;
      if (wasDragging) {
        selectedSlot = null;
        ghostTile = null;
        snapBackSlotId = slotId;
      }
      emitState();
    },

    tapBlankArea(): void {
      if (
        isLocked() ||
        (selectedSlot === null && hoveredSlot === null && ghostTile === null)
      ) {
        return;
      }
      clearEphemeralPreview();
      snapBackSlotId = null;
      emitState();
    },
  };
}
