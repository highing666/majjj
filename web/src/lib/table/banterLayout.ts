import {
  computeQuickEmoteDockHeight,
  isCompactQuickEmoteViewport,
  type Rect,
  type TableLayout,
} from "./layout";
import type { RelativeSlot } from "./viewModel";

export type BanterTailPosition =
  | "top-left"
  | "top-right"
  | "bottom-left";

export interface BanterBubbleAnchor {
  slot: RelativeSlot;
  leftPx: number;
  topPx: number;
  maxWidthPx: number;
  maxHeightPx: number;
  alignRight: boolean;
  alignBottom: boolean;
  tail: BanterTailPosition;
}

const MIN_EDGE_PAD = 6;
const GAP = 5;

interface SafeOverlayBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

function resolveSafeOverlayBounds(layout: TableLayout): SafeOverlayBounds {
  const safeRight = layout.safeContentRect.x + layout.safeContentRect.width;
  const safeBottom = layout.safeContentRect.y + layout.safeContentRect.height;
  const left = Math.max(MIN_EDGE_PAD, layout.safeContentRect.x);
  const right = Math.min(layout.width - MIN_EDGE_PAD, safeRight);
  const top = Math.max(MIN_EDGE_PAD, layout.safeContentRect.y);
  const bottom = Math.min(
    layout.height - Math.max(MIN_EDGE_PAD, layout.bottomPad),
    safeBottom,
  );
  return {
    left,
    right,
    top,
    bottom,
    width: Math.max(0, right - left),
  };
}

function toQuickEmoteInput(layout: TableLayout) {
  return {
    width: layout.width,
    height: layout.height,
    isShortLandscape: layout.isShortLandscape,
    rightWingWidth: layout.rightWing.width,
  };
}

/**
 * Single-sourced compact breakpoint shared by `layout.ts`, `computeQuickEmoteDockRect`, and `QuickEmoteBar.svelte`.
 */
export function isCompactQuickEmoteDock(layout: TableLayout): boolean {
  return isCompactQuickEmoteViewport(toQuickEmoteInput(layout));
}

/**
 * Converts a pixel `Rect` inside `layout` into percentage CSS positioning declarations.
 */
export function rectToPercentStyle(
  layout: TableLayout,
  rect: Rect,
  includeHeight = true,
): string {
  const leftPct = (rect.x / layout.width) * 100;
  const topPct = (rect.y / layout.height) * 100;
  const widthPct = (rect.width / layout.width) * 100;
  const base = `left: ${leftPct.toFixed(3)}%; top: ${topPct.toFixed(3)}%; width: ${widthPct.toFixed(3)}%;`;
  if (!includeHeight) {
    return base;
  }
  const heightPct = (rect.height / layout.height) * 100;
  return `${base} height: ${heightPct.toFixed(3)}%;`;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function resolveAnchorBox(layout: TableLayout, slot: RelativeSlot): Rect {
  if (slot === "bottom") {
    return layout.badges.bottom;
  }
  const pocket = layout.personaPockets[slot];
  return pocket.width > 0 && pocket.height > 0 ? pocket : layout.badges[slot];
}

/**
 * Computes a viewport-clamped comic speech bubble anchor anchored to the speaker's
 * persona pocket / badge while staying strictly clear of `viewerHandRect`.
 */
export function computeBanterBubbleAnchor(
  layout: TableLayout,
  slot: RelativeSlot,
): BanterBubbleAnchor {
  const anchor = resolveAnchorBox(layout, slot);
  const bounds = resolveSafeOverlayBounds(layout);
  const compact = layout.isShortLandscape || layout.width < 680;
  const maxAllowedBottom = Math.min(
    bounds.bottom,
    Math.max(bounds.top + 36, layout.viewerHandRect.y - GAP),
  );
  const defaultMaxH = compact ? 52 : 76;

  if (slot === "left") {
    const wingW = Math.max(anchor.width, layout.leftWing.width);
    const maxWidthPx = clamp(
      Math.round(wingW + (compact ? 18 : 34)),
      Math.min(116, bounds.width),
      Math.min(
        230,
        bounds.width,
        Math.max(116, layout.centerStage.x - bounds.left + 28),
      ),
    );
    const leftPx = clamp(anchor.x, bounds.left, bounds.right - maxWidthPx);
    const rawTop = anchor.y + anchor.height + GAP;
    const maxHeightPx = clamp(maxAllowedBottom - rawTop, 36, defaultMaxH);
    const topPx = clamp(rawTop, bounds.top, maxAllowedBottom - maxHeightPx);
    return {
      slot,
      leftPx,
      topPx,
      maxWidthPx,
      maxHeightPx,
      alignRight: false,
      alignBottom: false,
      tail: "top-left",
    };
  }

  if (slot === "right") {
    const wingW = Math.max(anchor.width, layout.rightWing.width);
    const maxWidthPx = clamp(
      Math.round(wingW + (compact ? 18 : 34)),
      Math.min(116, bounds.width),
      Math.min(
        230,
        bounds.width,
        Math.max(116, bounds.right - layout.rightWing.x + 28),
      ),
    );
    const rightEdge = clamp(
      anchor.x + anchor.width,
      bounds.left + maxWidthPx,
      bounds.right,
    );
    const leftPx = rightEdge - maxWidthPx;
    const rawTop = anchor.y + anchor.height + GAP;
    const maxHeightPx = clamp(maxAllowedBottom - rawTop, 36, defaultMaxH);
    const topPx = clamp(rawTop, bounds.top, maxAllowedBottom - maxHeightPx);
    return {
      slot,
      leftPx,
      topPx,
      maxWidthPx,
      maxHeightPx,
      alignRight: true,
      alignBottom: false,
      tail: "top-right",
    };
  }

  if (slot === "top") {
    const maxWidthPx = clamp(
      Math.round(Math.max(anchor.width + 72, layout.centerStage.width * 0.42)),
      Math.min(132, bounds.width),
      Math.min(250, bounds.width),
    );
    const preferredLeft = anchor.x + anchor.width - maxWidthPx;
    const leftPx = clamp(preferredLeft, bounds.left, bounds.right - maxWidthPx);
    const rawTop = anchor.y + anchor.height + GAP;
    const maxHeightPx = clamp(maxAllowedBottom - rawTop, 36, defaultMaxH);
    const topPx = clamp(rawTop, bounds.top, maxAllowedBottom - maxHeightPx);
    return {
      slot,
      leftPx,
      topPx,
      maxWidthPx,
      maxHeightPx,
      alignRight: true,
      alignBottom: false,
      tail: "top-right",
    };
  }

  // `bottom` slot: anchored above bottom-left badge, clear of viewer hand.
  const maxWidthPx = clamp(
    Math.round(Math.max(anchor.width, layout.leftWing.width)),
    Math.min(116, bounds.width),
    Math.min(220, bounds.width),
  );
  const leftPx = clamp(anchor.x, bounds.left, bounds.right - maxWidthPx);
  const bottomEdge = clamp(anchor.y - GAP, bounds.top + 36, maxAllowedBottom);
  const maxHeightPx = clamp(bottomEdge - bounds.top, 36, defaultMaxH);
  const topPx = Math.max(bounds.top, bottomEdge - maxHeightPx);
  return {
    slot,
    leftPx,
    topPx,
    maxWidthPx,
    maxHeightPx,
    alignRight: false,
    alignBottom: true,
    tail: "bottom-left",
  };
}

/**
 * Computes a viewport-clamped thumb-reachable dock rect for the 6-button `QuickEmoteBar`
 * that stays strictly clear of `viewerHandRect`, `turnBarRect`, and `badges.bottom`.
 */
export function computeQuickEmoteDockRect(layout: TableLayout): Rect {
  const dockH = computeQuickEmoteDockHeight(toQuickEmoteInput(layout));
  const bounds = resolveSafeOverlayBounds(layout);

  if (layout.height > layout.width) {
    const width = Math.max(180, bounds.width);
    const maxBottom = Math.min(
      layout.badges.bottom.y,
      layout.turnBarRect.y,
      layout.viewerHandRect.y,
    ) - GAP;
    const top = clamp(maxBottom - dockH, bounds.top, bounds.bottom - dockH);
    return {
      x: bounds.left,
      y: top,
      width,
      height: dockH,
    };
  }

  const width = clamp(
    layout.rightWing.width,
    92,
    Math.max(92, bounds.right - layout.rightWing.x),
  );
  const x = clamp(layout.rightWing.x, bounds.left, bounds.right - width);
  const y = clamp(bounds.bottom - dockH, bounds.top, bounds.bottom - dockH);
  return {
    x,
    y,
    width,
    height: dockH,
  };
}
