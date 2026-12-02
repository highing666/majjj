import {
  Container,
  type FederatedPointerEvent,
  Graphics,
  Rectangle,
  Sprite,
  Text,
} from "pixi.js";
import {
  normalizeSafeAreaInsets,
  safeAreasEqual,
  ZERO_SAFE_AREA_INSETS,
  type SafeAreaInsets,
} from "../platform/viewportDisplay";
import type { PublicSeatView } from "../protocol/generated/PublicSeatView";
import type { Seat } from "../protocol/generated/Seat";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
import type { Tile } from "../protocol/generated/Tile";
import type { PendingAddedKong } from "../session/reducer";
import {
  createDiscardInteractionController,
  type DiscardInteractionController,
  type DiscardInteractionState,
  type DiscardPreviewCandidate,
  type HandTileSlot,
} from "./discardInteraction";
import {
  BRASS,
  disposeContainerChildren,
  renderFeltBackdrop,
  type TableFeltThemeId,
} from "./feltBackdrop";
import {
  computeBottomRiverSlotPoint,
  computeCenterSealEdgeBars,
  computeCenterSealLayout,
  computeOpponentHandSlots,
  computeRiverRowPlacements,
  computeSeatBadgeLayout,
  computeTableLayout,
  computeViewerHandSlots,
  MELD_GROUP_GAP,
  MELD_TILE_GAP,
  type Rect,
  type TableLayout,
} from "./layout";
import {
  createPaperGrainFilter,
  type PaperGrainFilter,
} from "./paperGrainFilter";
import type { TileAtlas, TileBodyKind } from "./tileAtlas";
import { formatCompactRoundTitle } from "./tiles";
import {
  buildMeldRenderItems,
  buildSeatBadgeModel,
  buildVisibleRiverRows,
  deriveTurnCueState,
  findLegalBaotingAction,
  findLegalDiscardAction,
  getRelativeSeats,
  resolveBaotingRiverSeq,
  type RelativeSlot,
  type TurnCueState,
} from "./viewModel";

const SEAL_BG = 0x0d1b20;
const TEXT_LIGHT = 0xf5eedf;
const TEXT_MUTED = 0xcfdad9;
const ACTIVE_GLOW = 0xf5be58;
const PENDING_AMBER = 0xf09d38;
const DEALER_CORAL = 0xd8513c;
const INK_DARK = 0x181a20;

const UI_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
const SERIF_FONT =
  '"Songti SC", "STSong", "Noto Serif CJK SC", "PingFang SC", serif';

export interface TableRenderParams {
  snapshot: TableSnapshot;
  pendingAddedKong: PendingAddedKong | null;
  inputLocked: boolean;
  baotingSelecting?: boolean;
  confirmDiscard?: boolean;
  paperGrainEnabled?: boolean;
  reducedEffects?: boolean;
  feltThemeId?: TableFeltThemeId;
}

export interface TableRendererCallbacks {
  onDiscard: (tile: Tile, fromDrawn: boolean) => void;
  onTileHover?: (tile: Tile, fromDrawn: boolean) => void;
  onTileSelect?: (tile: Tile, fromDrawn: boolean) => void;
  onTileUnhover?: () => void;
  onPreviewChange?: (candidate: DiscardPreviewCandidate | null) => void;
  onLayoutChange?: (layout: TableLayout) => void;
}

interface ShadowedTilePair {
  sprite: Sprite;
  shadow: Sprite;
}

interface ViewerHandVisual {
  slot: HandTileSlot;
  sprite: Sprite;
  shadow: Sprite;
  selectRing: Graphics;
  restX: number;
  restY: number;
  width: number;
  height: number;
  baseAlpha: number;
  baseTint: number;
  baseShadowAlpha: number;
}

function addShadowedTilePair(
  layer: Container,
  atlas: TileAtlas,
  tile: Tile | null,
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0,
  shadowOffsetY = 2,
  body: TileBodyKind = "standing",
): ShadowedTilePair {
  const shadow = new Sprite(atlas.shadowTexture);
  shadow.anchor.set(0.5);
  shadow.width = width;
  shadow.height = height;
  shadow.rotation = rotation;
  shadow.position.set(x, y + shadowOffsetY);
  shadow.alpha = 0.65;
  layer.addChild(shadow);

  const texture =
    tile === null
      ? body === "laid"
        ? atlas.laidBackTexture
        : atlas.backTexture
      : atlas.getTileTexture(tile, body);
  const sprite = new Sprite(texture);
  sprite.anchor.set(0.5);
  sprite.width = width;
  sprite.height = height;
  sprite.rotation = rotation;
  sprite.position.set(x, y);
  layer.addChild(sprite);
  return { sprite, shadow };
}

function addShadowedTileSprite(
  layer: Container,
  atlas: TileAtlas,
  tile: Tile | null,
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0,
  shadowOffsetY = 2,
  body: TileBodyKind = "standing",
): Sprite {
  return addShadowedTilePair(
    layer,
    atlas,
    tile,
    x,
    y,
    width,
    height,
    rotation,
    shadowOffsetY,
    body,
  ).sprite;
}

function findLatestRiverSeq(seats: readonly PublicSeatView[]): number {
  let maxSeq = 0;
  for (const seat of seats) {
    for (const entry of seat.river) {
      if (entry.claimed_by === null && entry.seq > maxSeq) {
        maxSeq = entry.seq;
      }
    }
  }
  return maxSeq;
}

function fitTextToWidth(label: Text, maxWidth: number): void {
  if (maxWidth > 0 && label.width > maxWidth && label.width > 0) {
    label.scale.set(maxWidth / label.width);
  }
}

/**
 * Manages the PixiJS v8 scene layers for the Piltover Stage (Scheme A) + Three-Column Theater (Scheme B) table.
 * Reserves dedicated `ghostLayer` (#42) and `effectsLayer` (#43) containers.
 */
export class TableSceneRenderer {
  private readonly root: Container;
  private readonly feltLayer = new Container();
  private readonly centerSealLayer = new Container();
  private readonly riverLayer = new Container();
  readonly ghostLayer = new Container();
  private readonly meldLayer = new Container();
  private readonly opponentHandLayer = new Container();
  private readonly badgeLayer = new Container();
  private readonly viewerHandLayer = new Container();
  readonly effectsLayer = new Container();
  private readonly atlas: TileAtlas;
  private readonly callbacks: TableRendererCallbacks;

  private width = 800;
  private height = 600;
  private safeArea: SafeAreaInsets = { ...ZERO_SAFE_AREA_INSETS };
  private lastParams: TableRenderParams | null = null;
  private lastLayout: TableLayout | null = null;
  private lastNotifiedLayoutKey: string | null = null;
  private bottomVisibleRiverCount = 0;
  private viewerHandVisuals: ViewerHandVisual[] = [];
  private readonly lastDragOffsets = new Map<string, { dx: number; dy: number }>();
  private snapBackRaf: number | null = null;
  private suppressInteractionApply = false;
  private lastBaotingSelecting = false;
  private readonly interaction: DiscardInteractionController;
  private readonly paperGrainFilter: PaperGrainFilter | null;

  private readonly onStagePointerDown = () => {
    this.interaction.tapBlankArea();
  };

  private readonly onStagePointerMove = (e: FederatedPointerEvent) => {
    this.interaction.pointerMove(e.global.x, e.global.y, performance.now());
  };

  private readonly onStagePointerUp = (e: FederatedPointerEvent) => {
    this.interaction.pointerUp(e.global.x, e.global.y, performance.now());
  };

  private readonly onStagePointerCancel = () => {
    this.interaction.pointerCancel();
  };

  constructor(
    stage: Container,
    atlas: TileAtlas,
    callbacks: TableRendererCallbacks,
  ) {
    this.root = stage;
    this.atlas = atlas;
    this.callbacks = callbacks;

    this.interaction = createDiscardInteractionController({
      confirmDiscard: false,
      onCommitDiscard: (tile, fromDrawn) => {
        this.callbacks.onDiscard(tile, fromDrawn);
      },
      onTileHover: (tile, fromDrawn) => {
        this.callbacks.onTileHover?.(tile, fromDrawn);
      },
      onTileSelect: (tile, fromDrawn) => {
        this.callbacks.onTileSelect?.(tile, fromDrawn);
      },
      onPreviewChange: (candidate) => {
        this.callbacks.onPreviewChange?.(candidate);
      },
      onStateChange: (state) => {
        if (!this.suppressInteractionApply) {
          this.applyInteractionState(state);
        }
      },
    });

    this.root.eventMode = "static";
    this.root.hitArea = new Rectangle(0, 0, this.width, this.height);
    this.root.filterArea = new Rectangle(0, 0, this.width, this.height);
    this.paperGrainFilter =
      typeof document !== "undefined" ? createPaperGrainFilter() : null;
    if (this.paperGrainFilter) {
      this.root.filters = [this.paperGrainFilter];
    }
    this.root.on("pointerdown", this.onStagePointerDown);
    this.root.on("globalpointermove", this.onStagePointerMove);
    this.root.on("pointerup", this.onStagePointerUp);
    this.root.on("pointerupoutside", this.onStagePointerUp);
    this.root.on("pointercancel", this.onStagePointerCancel);

    this.root.addChild(
      this.feltLayer,
      this.centerSealLayer,
      this.riverLayer,
      this.ghostLayer,
      this.meldLayer,
      this.opponentHandLayer,
      this.badgeLayer,
      this.viewerHandLayer,
      this.effectsLayer,
    );
  }

  getLayout(): TableLayout | null {
    return this.lastLayout;
  }

  setPaperGrainEnabled(enabled: boolean): void {
    if (this.paperGrainFilter) {
      this.paperGrainFilter.enabled = enabled;
    }
  }

  private applyViewportAndSafeArea(
    width: number,
    height: number,
    safeArea: SafeAreaInsets,
    updateBounds: boolean,
  ): void {
    this.width = width;
    this.height = height;
    this.safeArea = safeArea;
    if (updateBounds) {
      const bounds = new Rectangle(0, 0, this.width, this.height);
      this.root.hitArea = bounds;
      this.root.filterArea = bounds;
    }
    if (this.lastParams !== null) {
      this.render(this.lastParams);
    } else {
      const layout = computeTableLayout(this.width, this.height, {
        safeArea: this.safeArea,
      });
      this.lastLayout = layout;
      this.notifyLayoutChange(layout);
    }
  }

  resize(
    width: number,
    height: number,
    safeArea?: Partial<SafeAreaInsets>,
  ): void {
    const nextWidth = Math.max(320, Math.round(width));
    const nextHeight = Math.max(280, Math.round(height));
    const nextSafeArea =
      safeArea !== undefined
        ? normalizeSafeAreaInsets(safeArea)
        : this.safeArea;
    this.applyViewportAndSafeArea(nextWidth, nextHeight, nextSafeArea, true);
  }

  setSafeArea(safeArea?: Partial<SafeAreaInsets>): void {
    const nextSafeArea = normalizeSafeAreaInsets(safeArea);
    if (safeAreasEqual(this.safeArea, nextSafeArea)) {
      return;
    }
    this.applyViewportAndSafeArea(this.width, this.height, nextSafeArea, false);
  }

  private notifyLayoutChange(layout: TableLayout): void {
    const key = [
      `${layout.width}x${layout.height}`,
      `${layout.safeContentRect.x},${layout.safeContentRect.y},${layout.safeContentRect.width},${layout.safeContentRect.height}`,
      `${layout.margin},${layout.bottomPad},${layout.leftWing.x},${layout.rightWing.x}`,
      `${layout.handTileW}x${layout.riverTileW}x${layout.meldTileW}`,
      `${layout.viewerHandRect.x},${layout.viewerHandRect.y},${layout.viewerHandRect.width}`,
      `${layout.turnBarRect.x},${layout.turnBarRect.y},${layout.turnBarRect.width},${layout.turnBarRect.height}`,
      `${layout.melds.bottom.x},${layout.melds.bottom.y},${layout.badges.bottom.width}`,
    ].join(":");
    if (key === this.lastNotifiedLayoutKey) {
      return;
    }
    this.lastNotifiedLayoutKey = key;
    this.callbacks.onLayoutChange?.(layout);
  }

  render(params: TableRenderParams): void {
    this.lastParams = params;
    if (params.paperGrainEnabled !== undefined) {
      this.setPaperGrainEnabled(params.paperGrainEnabled);
    }
    const view = params.snapshot.player_view;
    if (!view) {
      this.clearAll(true);
      return;
    }

    const relative = getRelativeSeats(view.viewer);
    const seatByName = new Map<Seat, PublicSeatView>();
    for (const s of view.seats) {
      seatByName.set(s.seat, s);
    }
    const bottomSeatView = seatByName.get(relative.bottom);
    const bottomMeldItems = bottomSeatView
      ? buildMeldRenderItems(
          bottomSeatView.melds,
          params.pendingAddedKong,
          relative.bottom,
        )
      : [];
    const bottomMeldTileCount = bottomMeldItems.reduce(
      (sum, item) => sum + item.tiles.length,
      0,
    );

    const layout = computeTableLayout(this.width, this.height, {
      bottomMeldTileCount,
      bottomMeldGroupCount: bottomMeldItems.length,
      viewerClosedCount: view.hand.closed_tiles.length,
      viewerHasDrawn: view.hand.drawn_tile !== null,
      safeArea: this.safeArea,
    });
    this.lastLayout = layout;
    this.notifyLayoutChange(layout);

    const turnCue = deriveTurnCueState({
      playerView: view,
      pendingAddedKong: params.pendingAddedKong,
      inputLocked: params.inputLocked,
      reducedEffects: params.reducedEffects ?? false,
    });

    const infoByName = new Map<Seat, SeatInfo>();
    for (const info of params.snapshot.seats) {
      infoByName.set(info.seat, info);
    }

    const bottomRiver = seatByName.get(relative.bottom)?.river ?? [];
    this.bottomVisibleRiverCount = bottomRiver.filter(
      (entry) => entry.claimed_by === null,
    ).length;

    renderFeltBackdrop(this.feltLayer, layout, this.atlas, {
      themeId: params.feltThemeId,
    });
    if (turnCue.showStageWash) {
      this.drawStageWash(layout);
    }
    this.drawCenterSeal(
      layout,
      turnCue.centerEdgeGlowSlot,
      view.turn,
      view.wall_remaining,
    );
    this.drawRivers(
      layout,
      relative,
      seatByName,
      findLatestRiverSeq(view.seats),
      turnCue.centerEdgeGlowSlot,
    );
    this.drawMelds(layout, relative, seatByName, params.pendingAddedKong);
    this.drawOpponentHands(layout, relative, seatByName);
    this.drawSeatBadges(
      layout,
      relative,
      seatByName,
      infoByName,
      view.viewer,
      view.turn.dealer,
      view.turn.active_seat,
    );
    const legalSlotIds = this.drawViewerHand(layout, params, turnCue);
    const baotingSelecting = Boolean(params.baotingSelecting);
    const baotingModeChanged = baotingSelecting !== this.lastBaotingSelecting;
    this.lastBaotingSelecting = baotingSelecting;

    this.suppressInteractionApply = true;
    try {
      this.interaction.setConfirmDiscard(params.confirmDiscard ?? false);
      this.interaction.setInputLocked(params.inputLocked);
      this.interaction.syncContext({
        canDiscard: legalSlotIds.size > 0 && !params.inputLocked,
        legalSlotIds,
        resetSelection: baotingModeChanged,
      });
    } finally {
      this.suppressInteractionApply = false;
    }

    this.applyInteractionState(this.interaction.getState());
  }

  destroy(): void {
    this.cancelSnapBackAnimation();
    this.root.off("pointerdown", this.onStagePointerDown);
    this.root.off("globalpointermove", this.onStagePointerMove);
    this.root.off("pointerup", this.onStagePointerUp);
    this.root.off("pointerupoutside", this.onStagePointerUp);
    this.root.off("pointercancel", this.onStagePointerCancel);
    this.root.filters = [];
    this.root.filterArea = undefined;
    this.paperGrainFilter?.destroy();
    this.clearAll(true);
    this.root.removeChildren();
  }

  private clearAll(includeAuxiliaryLayers: boolean): void {
    this.cancelSnapBackAnimation();
    this.viewerHandVisuals = [];
    this.lastBaotingSelecting = false;
    this.suppressInteractionApply = true;
    try {
      this.interaction.syncContext({ canDiscard: false });
    } finally {
      this.suppressInteractionApply = false;
    }
    disposeContainerChildren(this.feltLayer);
    disposeContainerChildren(this.centerSealLayer);
    disposeContainerChildren(this.riverLayer);
    disposeContainerChildren(this.meldLayer);
    disposeContainerChildren(this.opponentHandLayer);
    disposeContainerChildren(this.badgeLayer);
    disposeContainerChildren(this.viewerHandLayer);
    if (includeAuxiliaryLayers) {
      disposeContainerChildren(this.ghostLayer);
      disposeContainerChildren(this.effectsLayer);
    }
  }

  private drawStageWash(layout: TableLayout): void {
    const { viewerHandRect: handRect } = layout;
    const wash = new Graphics();
    wash.label = "turn-stage-wash";
    const washCx = handRect.x + handRect.width / 2;
    const washCy = handRect.y + handRect.height * 0.65;
    const rx = Math.max(handRect.width * 0.56, 160);
    const ry = Math.max(handRect.height * 1.1, 64);
    wash
      .ellipse(washCx, washCy, rx, ry)
      .fill({ color: ACTIVE_GLOW, alpha: 0.08 });
    wash
      .ellipse(washCx, washCy, rx * 0.72, ry * 0.72)
      .fill({ color: ACTIVE_GLOW, alpha: 0.1 });
    wash
      .ellipse(washCx, washCy, rx * 0.45, ry * 0.45)
      .fill({ color: ACTIVE_GLOW, alpha: 0.12 });
    this.feltLayer.addChild(wash);
  }

  private drawCenterSeal(
    layout: TableLayout,
    activeSlot: RelativeSlot | null,
    turn: NonNullable<TableSnapshot["player_view"]>["turn"],
    wallRemaining: number,
  ): void {
    disposeContainerChildren(this.centerSealLayer);
    const { centerSeal } = layout;
    const sealLayout = computeCenterSealLayout(centerSeal);
    const edgeBars = computeCenterSealEdgeBars(centerSeal);
    const cx = centerSeal.x + centerSeal.width / 2;

    const pill = new Graphics();
    pill
      .roundRect(
        centerSeal.x,
        centerSeal.y,
        centerSeal.width,
        centerSeal.height,
        sealLayout.pillRadius,
      )
      .fill({ color: 0x0a171c, alpha: 0.94 })
      .stroke({ width: 1.5, color: BRASS, alpha: 0.48 });
    this.centerSealLayer.addChild(pill);

    for (const slot of ["top", "bottom", "left", "right"] as const) {
      const bar = edgeBars[slot];
      const isActive = slot === activeSlot;
      const g = new Graphics();
      if (isActive) {
        g.roundRect(
          bar.activeRect.x - 2,
          bar.activeRect.y - 2,
          bar.activeRect.width + 4,
          bar.activeRect.height + 4,
          3,
        ).fill({ color: ACTIVE_GLOW, alpha: 0.28 });
        g.roundRect(
          bar.activeRect.x,
          bar.activeRect.y,
          bar.activeRect.width,
          bar.activeRect.height,
          2,
        ).fill({ color: ACTIVE_GLOW, alpha: 0.98 });
      } else {
        g.roundRect(
          bar.rect.x,
          bar.rect.y,
          bar.rect.width,
          bar.rect.height,
          2,
        ).fill({ color: BRASS, alpha: 0.2 });
      }
      this.centerSealLayer.addChild(g);
    }

    const textGroup = new Container();
    const roundText = new Text({
      text: formatCompactRoundTitle(turn),
      style: {
        fontFamily: SERIF_FONT,
        fontSize: sealLayout.fontSize,
        fontWeight: "900",
        fill: TEXT_LIGHT,
      },
    });
    roundText.anchor.set(0, 0.5);

    const wallText = new Text({
      text: ` · 牌墙余 ${wallRemaining}`,
      style: {
        fontFamily: UI_FONT,
        fontSize: Math.max(9.5, sealLayout.fontSize - 1.5),
        fontWeight: "700",
        fill: TEXT_MUTED,
      },
    });
    wallText.anchor.set(0, 0.5);
    wallText.position.set(roundText.width, 0);

    textGroup.addChild(roundText, wallText);
    const totalW = roundText.width + wallText.width;
    if (totalW > sealLayout.textMaxWidth && totalW > 0) {
      textGroup.scale.set(sealLayout.textMaxWidth / totalW);
    }
    textGroup.position.set(
      Math.round(cx - (totalW * textGroup.scale.x) / 2),
      sealLayout.textY,
    );
    this.centerSealLayer.addChild(textGroup);
  }

  private drawRivers(
    layout: TableLayout,
    relative: ReturnType<typeof getRelativeSeats>,
    seatByName: Map<Seat, PublicSeatView>,
    latestSeq: number,
    activeSlot: RelativeSlot | null,
  ): void {
    disposeContainerChildren(this.riverLayer);

    const placeRiverTile = (
      tile: Tile,
      x: number,
      y: number,
      tileW: number,
      tileH: number,
      rotation: number,
      isTsumogiri: boolean,
      isLatest: boolean,
      isBaotingSideways: boolean,
    ) => {
      const sprite = addShadowedTileSprite(
        this.riverLayer,
        this.atlas,
        tile,
        x,
        y,
        tileW,
        tileH,
        rotation,
        1.5,
        "laid",
      );
      const isVerticalSprite = Math.abs(Math.cos(rotation)) > 0.5;
      const rw = isVerticalSprite ? tileW : tileH;
      const rh = isVerticalSprite ? tileH : tileW;

      if (isTsumogiri) {
        sprite.alpha = 0.84;
        sprite.tint = 0xd2dada;

        const dot = new Graphics();
        dot
          .circle(x + rw * 0.28, y - rh * 0.28, Math.max(1.5, tileW * 0.08))
          .fill({ color: INK_DARK, alpha: 0.42 });
        this.riverLayer.addChild(dot);
      }

      if (isBaotingSideways && !isLatest) {
        const baotingFrame = new Graphics();
        baotingFrame
          .roundRect(x - rw / 2 - 1, y - rh / 2 - 1, rw + 2, rh + 2, 4)
          .stroke({ width: 1.5, color: ACTIVE_GLOW, alpha: 0.75 });
        this.riverLayer.addChild(baotingFrame);
      }

      if (isLatest) {
        const ring = new Graphics();
        ring
          .roundRect(x - rw / 2 - 1.5, y - rh / 2 - 1.5, rw + 3, rh + 3, 4)
          .stroke({ width: 2, color: ACTIVE_GLOW });
        this.riverLayer.addChild(ring);
      }
    };

    for (const side of ["bottom", "top", "left", "right"] as const) {
      const trough = layout.riverTroughs[side];
      const isActive = side === activeSlot;
      const troughBg = new Graphics();
      if (isActive) {
        troughBg
          .roundRect(
            trough.x - 1.5,
            trough.y - 1.5,
            trough.width + 3,
            trough.height + 3,
            10,
          )
          .stroke({ width: 3, color: ACTIVE_GLOW, alpha: 0.24 });
      }
      troughBg
        .roundRect(trough.x, trough.y, trough.width, trough.height, 9)
        .fill({ color: 0x071014, alpha: 0.78 })
        .stroke({
          width: isActive ? 1.5 : 1,
          color: isActive ? ACTIVE_GLOW : BRASS,
          alpha: isActive ? 0.85 : 0.34,
        });
      troughBg
        .roundRect(
          trough.x + 1,
          trough.y + 1,
          Math.max(1, trough.width - 2),
          Math.max(1, trough.height - 2),
          8,
        )
        .stroke({ width: 1, color: 0x020608, alpha: 0.55 });
      this.riverLayer.addChild(troughBg);

      const seatView = seatByName.get(relative[side]);
      const baotingRiverSeq = resolveBaotingRiverSeq(seatView);
      const perLine = layout.riverGrid[side].perLine;
      const rows = buildVisibleRiverRows(seatView?.river ?? [], perLine);
      rows.forEach((row, rIdx) => {
        const sidewaysIdx =
          baotingRiverSeq !== null
            ? row.findIndex((entry) => entry.seq === baotingRiverSeq)
            : -1;
        const placements = computeRiverRowPlacements(
          layout,
          side,
          rIdx,
          row.length,
          sidewaysIdx >= 0 ? sidewaysIdx : null,
        );
        row.forEach((entry, cIdx) => {
          const slot = placements[cIdx];
          placeRiverTile(
            entry.tile,
            slot.x,
            slot.y,
            slot.tileW,
            slot.tileH,
            slot.rotation,
            entry.is_tsumogiri,
            entry.seq === latestSeq,
            slot.isSideways,
          );
        });
      });
    }
  }

  private drawMelds(
    layout: TableLayout,
    relative: ReturnType<typeof getRelativeSeats>,
    seatByName: Map<Seat, PublicSeatView>,
    pendingAddedKong: PendingAddedKong | null,
  ): void {
    disposeContainerChildren(this.meldLayer);
    const { meldTileW: mw, meldTileH: mh } = layout;
    const tileGap = MELD_TILE_GAP;
    const groupGap = MELD_GROUP_GAP;

    interface MeldGroupPlacement {
      slot: RelativeSlot;
      seat: Seat;
      axis: "horizontal" | "vertical";
      edgeAnchor: number;
      fixedCoord: number;
      growLeft?: boolean;
      rotation: number;
    }

    const drawMeldSequence = (placement: MeldGroupPlacement) => {
      const {
        slot: screenSlot,
        seat,
        axis,
        edgeAnchor,
        fixedCoord,
        growLeft = false,
        rotation,
      } = placement;
      const seatView = seatByName.get(seat);
      if (!seatView) {
        return;
      }
      const items = buildMeldRenderItems(
        seatView.melds,
        pendingAddedKong,
        seat,
        screenSlot,
      );
      let cursor = edgeAnchor;
      for (const item of items) {
        const groupLen =
          item.tiles.length * mw + (item.tiles.length - 1) * tileGap;
        const start =
          axis === "horizontal" && growLeft ? cursor - groupLen : cursor;

        item.tiles.forEach((slot, idx) => {
          const along = start + idx * (mw + tileGap) + mw / 2;
          const cx = axis === "horizontal" ? along : fixedCoord;
          const cy = axis === "horizontal" ? fixedCoord + mh / 2 : along;
          addShadowedTileSprite(
            this.meldLayer,
            this.atlas,
            slot.faceUp ? slot.tile : null,
            cx,
            cy,
            mw,
            mh,
            rotation,
            1.5,
            "laid",
          );
        });

        if (item.pendingAddedKong && pendingAddedKong !== null) {
          const secondAlong = start + (mw + tileGap) + mw / 2;
          const hoverX =
            axis === "horizontal"
              ? secondAlong
              : fixedCoord + (rotation > 0 ? mh * 0.32 : -mh * 0.32);
          const hoverY =
            axis === "horizontal"
              ? fixedCoord + (Math.abs(rotation - Math.PI) < 0.01 ? mh * 0.28 : -mh * 0.28)
              : secondAlong;
          addShadowedTileSprite(
            this.meldLayer,
            this.atlas,
            pendingAddedKong.tile,
            hoverX,
            hoverY,
            mw,
            mh,
            rotation,
            1.5,
            "laid",
          );

          const boxW = axis === "horizontal" ? mw : mh;
          const boxH = axis === "horizontal" ? mh : mw;
          const outline = new Graphics();
          outline
            .roundRect(
              hoverX - boxW / 2 - 2,
              hoverY - boxH / 2 - 2,
              boxW + 4,
              boxH + 4,
              4,
            )
            .stroke({ width: 2, color: PENDING_AMBER });
          this.meldLayer.addChild(outline);
        }

        cursor =
          axis === "horizontal" && growLeft
            ? start - groupGap
            : start + groupLen + groupGap;
      }
    };

    const placements: MeldGroupPlacement[] = [
      {
        slot: "bottom",
        seat: relative.bottom,
        axis: "horizontal",
        edgeAnchor: layout.melds.bottom.x,
        fixedCoord: layout.melds.bottom.y,
        growLeft: true,
        rotation: 0,
      },
      {
        slot: "top",
        seat: relative.top,
        axis: "horizontal",
        edgeAnchor: layout.melds.top.x,
        fixedCoord: layout.melds.top.y,
        growLeft: true,
        rotation: Math.PI,
      },
      {
        slot: "left",
        seat: relative.left,
        axis: "vertical",
        edgeAnchor: layout.melds.left.y,
        fixedCoord: layout.melds.left.x + mh / 2,
        rotation: Math.PI / 2,
      },
      {
        slot: "right",
        seat: relative.right,
        axis: "vertical",
        edgeAnchor: layout.melds.right.y,
        fixedCoord: layout.melds.right.x - mh / 2,
        rotation: -Math.PI / 2,
      },
    ];
    for (const placement of placements) {
      drawMeldSequence(placement);
    }
  }

  private drawOpponentHands(
    layout: TableLayout,
    relative: ReturnType<typeof getRelativeSeats>,
    seatByName: Map<Seat, PublicSeatView>,
  ): void {
    disposeContainerChildren(this.opponentHandLayer);
    for (const side of ["top", "left", "right"] as const) {
      const count = seatByName.get(relative[side])?.hand_count ?? 0;
      for (const slot of computeOpponentHandSlots(layout, side, count)) {
        addShadowedTileSprite(
          this.opponentHandLayer,
          this.atlas,
          null,
          slot.x,
          slot.y,
          slot.width,
          slot.height,
          slot.rotation,
          1.5,
        );
      }
    }
  }

  private drawSeatBadges(
    layout: TableLayout,
    relative: ReturnType<typeof getRelativeSeats>,
    seatByName: Map<Seat, PublicSeatView>,
    infoByName: Map<Seat, SeatInfo>,
    viewer: Seat,
    dealer: Seat,
    activeSeat: Seat | null,
  ): void {
    disposeContainerChildren(this.badgeLayer);

    const drawBadge = (seat: Seat, rect: Rect) => {
      const seatView = seatByName.get(seat);
      const seatInfo = infoByName.get(seat);
      if (!seatView || !seatInfo) {
        return;
      }

      const model = buildSeatBadgeModel(
        seat,
        seatView,
        seatInfo,
        viewer,
        dealer,
        activeSeat,
      );
      const badgeLayout = computeSeatBadgeLayout(
        rect,
        model.isDealer,
        0,
        model.isBaoting,
      );
      const box = new Graphics();
      box
        .roundRect(rect.x, rect.y, rect.width, rect.height, badgeLayout.cornerRadius)
        .fill({
          color: model.isActive ? 0x1b3b44 : SEAL_BG,
          alpha: 0.9,
        })
        .stroke({
          width: model.isActive ? 2 : 1.25,
          color: model.isActive ? ACTIVE_GLOW : 0x8a6d3b,
          alpha: model.isActive ? 1 : 0.82,
        });
      this.badgeLayer.addChild(box);

      const { rolePillRect, pillFontSize, centerY } = badgeLayout;
      const rolePill = new Graphics();
      rolePill
        .roundRect(
          rolePillRect.x,
          rolePillRect.y,
          rolePillRect.width,
          rolePillRect.height,
          5,
        )
        .fill({ color: model.isActive ? 0x265663 : 0x264852 });
      this.badgeLayer.addChild(rolePill);

      const roleLabel = new Text({
        text: model.role,
        style: {
          fontFamily: UI_FONT,
          fontSize: pillFontSize,
          fontWeight: "800",
          fill: TEXT_LIGHT,
        },
      });
      roleLabel.anchor.set(0.5);
      roleLabel.position.set(
        rolePillRect.x + rolePillRect.width / 2,
        centerY,
      );
      fitTextToWidth(roleLabel, rolePillRect.width - 3);
      this.badgeLayer.addChild(roleLabel);

      if (badgeLayout.dealerPillRect) {
        const dp = badgeLayout.dealerPillRect;
        const dealerPill = new Graphics();
        dealerPill
          .roundRect(dp.x, dp.y, dp.width, dp.height, 5)
          .fill({ color: DEALER_CORAL });
        this.badgeLayer.addChild(dealerPill);

        const dealerLabel = new Text({
          text: "庄",
          style: {
            fontFamily: UI_FONT,
            fontSize: pillFontSize,
            fontWeight: "800",
            fill: TEXT_LIGHT,
          },
        });
        dealerLabel.anchor.set(0.5);
        dealerLabel.position.set(dp.x + dp.width / 2, centerY);
        fitTextToWidth(dealerLabel, dp.width - 2);
        this.badgeLayer.addChild(dealerLabel);
      }

      if (badgeLayout.baotingPillRect) {
        const bp = badgeLayout.baotingPillRect;
        const baotingPill = new Graphics();
        baotingPill
          .roundRect(bp.x, bp.y, bp.width, bp.height, 5)
          .fill({ color: ACTIVE_GLOW });
        this.badgeLayer.addChild(baotingPill);

        const baotingLabel = new Text({
          text: "听",
          style: {
            fontFamily: UI_FONT,
            fontSize: pillFontSize,
            fontWeight: "900",
            fill: 0x181a20,
          },
        });
        baotingLabel.anchor.set(0.5);
        baotingLabel.position.set(bp.x + bp.width / 2, centerY);
        fitTextToWidth(baotingLabel, bp.width - 2);
        this.badgeLayer.addChild(baotingLabel);
      }

      const scoreText = new Text({
        text: model.scoreText,
        style: {
          fontFamily: UI_FONT,
          fontSize: badgeLayout.scoreFontSize,
          fontWeight: "800",
          fill: model.isActive ? ACTIVE_GLOW : BRASS,
        },
      });
      scoreText.anchor.set(1, 0.5);
      scoreText.position.set(badgeLayout.scoreRightX, centerY);
      this.badgeLayer.addChild(scoreText);

      const { nameMaxW } = computeSeatBadgeLayout(
        rect,
        model.isDealer,
        scoreText.width,
        model.isBaoting,
      );
      const displayName = model.statusSuffix
        ? `${model.name}·${model.statusSuffix}`
        : model.name;
      const nameLabel = new Text({
        text: displayName,
        style: {
          fontFamily: UI_FONT,
          fontSize: badgeLayout.nameFontSize,
          fontWeight: model.isActive ? "700" : "600",
          fill: model.isOffline || model.isAiAssisted ? PENDING_AMBER : TEXT_LIGHT,
        },
      });
      nameLabel.anchor.set(0, 0.5);
      nameLabel.position.set(badgeLayout.nameStartX, centerY);
      fitTextToWidth(nameLabel, nameMaxW);
      this.badgeLayer.addChild(nameLabel);
    };

    // Only draw compact self (`bottom`) nameplate on Canvas;
    // opponents (`top`, `left`, `right`) render via unified DOM `TableSeatCards` (ADR-0020).
    drawBadge(relative.bottom, layout.badges.bottom);
  }

  private drawViewerHand(
    layout: TableLayout,
    params: TableRenderParams,
    turnCue: TurnCueState,
  ): Set<string> {
    this.cancelSnapBackAnimation();
    this.viewerHandVisuals = [];
    disposeContainerChildren(this.viewerHandLayer);
    const legalSlotIds = new Set<string>();
    const view = params.snapshot.player_view;
    if (!view) {
      return legalSlotIds;
    }

    const { closed_tiles, drawn_tile } = view.hand;
    const hasDrawn = drawn_tile !== null;
    if (closed_tiles.length === 0 && !hasDrawn) {
      return legalSlotIds;
    }

    const handSlots = computeViewerHandSlots(
      layout,
      closed_tiles.length,
      hasDrawn,
    );

    const baotingSelecting = Boolean(params.baotingSelecting);
    const isViewerBaotingLocked = Boolean(
      view.seats.find((s) => s.seat === view.viewer)?.is_baoting,
    );

    const addInteractiveHandTile = (
      slotId: string,
      tile: Tile,
      fromDrawn: boolean,
      geom: (typeof handSlots.closed)[number],
      liftY = 0,
    ) => {
      const legal =
        !params.inputLocked &&
        (baotingSelecting
          ? findLegalBaotingAction(view.legal_actions, tile, fromDrawn) !== null
          : findLegalDiscardAction(view.legal_actions, tile, fromDrawn) !== null);
      const slot: HandTileSlot = { slotId, tile, fromDrawn, legal };
      if (legal) {
        legalSlotIds.add(slotId);
      }

      const isDimmedForBaotingSelect = baotingSelecting && !legal;
      const isHighlightedForBaotingSelect = baotingSelecting && legal;
      const isLockedClosedTile =
        !baotingSelecting && isViewerBaotingLocked && !fromDrawn;

      const baseAlpha = isDimmedForBaotingSelect
        ? 0.42
        : isLockedClosedTile
          ? 0.72
          : 1;
      const baseTint = isDimmedForBaotingSelect
        ? 0x9aa6b2
        : isHighlightedForBaotingSelect
          ? 0xfff5d4
          : isLockedClosedTile
            ? 0xd6deea
            : 0xffffff;
      const baseShadowAlpha = isDimmedForBaotingSelect
        ? 0.25
        : isLockedClosedTile
          ? 0.45
          : 0.65;

      const { x, y, width: tw, height: th } = geom;
      const totalLiftY = liftY + (isHighlightedForBaotingSelect ? 4 : 0);
      const visualY = y - totalLiftY;
      const restX = geom.restX;
      const restY = geom.restY - totalLiftY;

      const { sprite, shadow } = addShadowedTilePair(
        this.viewerHandLayer,
        this.atlas,
        tile,
        restX,
        restY,
        tw,
        th,
        0,
        3,
        "standing",
      );

      const selectRing = new Graphics();
      selectRing
        .roundRect(x - 2, visualY - 14, tw + 4, th + 4, 6)
        .stroke({ width: 2.2, color: ACTIVE_GLOW });
      selectRing.visible = false;
      this.viewerHandLayer.addChild(selectRing);

      this.viewerHandVisuals.push({
        slot,
        sprite,
        shadow,
        selectRing,
        restX,
        restY,
        width: tw,
        height: th,
        baseAlpha,
        baseTint,
        baseShadowAlpha,
      });

      if (legal) {
        sprite.eventMode = "static";
        sprite.cursor = "pointer";
        sprite.hitArea = new Rectangle(
          -tw / 2,
          -th / 2 - 12,
          tw,
          th + 24,
        );

        sprite.on("pointerover", () => {
          this.interaction.pointerEnter(slot);
        });
        sprite.on("pointerout", () => {
          this.interaction.pointerLeave(slot.slotId);
          this.callbacks.onTileUnhover?.();
        });
        sprite.on("pointerdown", (e: FederatedPointerEvent) => {
          e.stopPropagation();
          this.interaction.pointerDown(
            slot,
            e.global.x,
            e.global.y,
            performance.now(),
          );
        });
      } else {
        sprite.eventMode = "none";
      }
    };

    closed_tiles.forEach((tile, idx) => {
      addInteractiveHandTile(
        `closed-${idx}`,
        tile,
        false,
        handSlots.closed[idx],
      );
    });

    if (drawn_tile !== null && handSlots.drawn !== null) {
      const { x: drawnX, y: baseY, width: tw } = handSlots.drawn;
      const drawnLiftY = turnCue.highlightDrawnTile
        ? layout.isShortLandscape
          ? 3
          : 5
        : 0;
      const visualY = baseY - drawnLiftY;

      addInteractiveHandTile(
        "drawn",
        drawn_tile,
        true,
        handSlots.drawn,
        drawnLiftY,
      );

      if (turnCue.highlightDrawnTile) {
        const caret = new Text({
          text: "▼",
          style: {
            fontFamily: UI_FONT,
            fontSize: layout.isShortLandscape ? 10 : 12,
            fontWeight: "900",
            fill: ACTIVE_GLOW,
            stroke: { color: INK_DARK, width: 2 },
          },
        });
        caret.anchor.set(0.5, 1);
        caret.position.set(
          drawnX + tw / 2,
          visualY - (layout.isShortLandscape ? 2 : 4),
        );
        this.viewerHandLayer.addChild(caret);
      }
    }

    return legalSlotIds;
  }

  private cancelSnapBackAnimation(): void {
    if (this.snapBackRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.snapBackRaf);
    }
    this.snapBackRaf = null;
  }

  private startSnapBackAnimation(
    visual: ViewerHandVisual,
    fromDx: number,
    fromDy: number,
  ): void {
    this.cancelSnapBackAnimation();
    if (typeof requestAnimationFrame !== "function") {
      visual.sprite.position.set(visual.restX, visual.restY);
      return;
    }
    const durationMs = 120;
    const startMs = performance.now();
    const step = (nowMs: number) => {
      const t = Math.min(1, (nowMs - startMs) / durationMs);
      const ease = 1 - (1 - t) * (1 - t);
      visual.sprite.position.set(
        visual.restX + fromDx * (1 - ease),
        visual.restY + fromDy * (1 - ease),
      );
      if (t < 1) {
        this.snapBackRaf = requestAnimationFrame(step);
      } else {
        this.snapBackRaf = null;
        visual.sprite.position.set(visual.restX, visual.restY);
      }
    };
    this.snapBackRaf = requestAnimationFrame(step);
  }

  private applyInteractionState(state: DiscardInteractionState): void {
    if (state.drag !== null) {
      this.cancelSnapBackAnimation();
      this.lastDragOffsets.set(state.drag.slotId, {
        dx: state.drag.dx,
        dy: state.drag.dy,
      });
    }

    for (const v of this.viewerHandVisuals) {
      const id = v.slot.slotId;
      const isDragging = state.drag?.slotId === id;
      const isLifting = state.liftingSlotId === id;
      const isSelected = state.selectedSlotId === id;
      const isHovered = state.hoveredSlotId === id;

      v.sprite.width = v.width;
      v.sprite.height = v.height;
      v.sprite.rotation = 0;
      v.sprite.tint = v.baseTint;
      v.sprite.alpha = v.baseAlpha;
      v.shadow.position.set(v.restX, v.restY + 3);
      v.shadow.alpha = v.baseShadowAlpha;
      v.selectRing.visible = false;

      if (isDragging && state.drag) {
        v.sprite.position.set(v.restX + state.drag.dx, v.restY + state.drag.dy);
        v.sprite.width = v.width * 1.06;
        v.sprite.height = v.height * 1.06;
        v.sprite.rotation = Math.max(-0.12, Math.min(0.12, state.drag.dx * 0.002));
        v.sprite.tint = state.drag.readyToCommit ? 0xffe7a3 : 0xfff3d4;
        v.shadow.alpha = 0.28;
        continue;
      }

      if (isLifting) {
        v.sprite.position.set(v.restX, v.restY - 18);
        v.sprite.tint = 0xfff3d4;
        v.sprite.alpha = 0.72;
        v.shadow.alpha = 0.3;
        continue;
      }

      if (isSelected || isHovered) {
        v.sprite.position.set(v.restX, v.restY - 12);
        v.sprite.tint = 0xfff3d4;
        v.shadow.alpha = 0.42;
        v.selectRing.visible = isSelected;
        continue;
      }

      if (state.snapBackSlotId === id) {
        const prev = this.lastDragOffsets.get(id);
        this.lastDragOffsets.delete(id);
        if (prev && (Math.abs(prev.dx) > 1 || Math.abs(prev.dy) > 1)) {
          this.startSnapBackAnimation(v, prev.dx, prev.dy);
          continue;
        }
      }

      v.sprite.position.set(v.restX, v.restY);
    }

    if (state.drag === null && state.snapBackSlotId === null) {
      this.lastDragOffsets.clear();
    }

    this.drawGhostPreview(state);
  }

  private drawGhostPreview(state: DiscardInteractionState): void {
    disposeContainerChildren(this.ghostLayer);
    const layout = this.lastLayout;
    if (!layout) {
      return;
    }

    if (state.drag !== null) {
      const handCx = layout.viewerHandRect.x + layout.viewerHandRect.width / 2;
      const guideY = layout.bottomHandY - 36;
      const guideHalfW = Math.min(180, layout.width * 0.3);
      const guide = new Graphics();
      const color = state.drag.readyToCommit ? ACTIVE_GLOW : BRASS;
      const alpha = state.drag.readyToCommit ? 0.92 : 0.48;
      guide
        .moveTo(handCx - guideHalfW, guideY + 12)
        .quadraticCurveTo(handCx, guideY - 16, handCx + guideHalfW, guideY + 12)
        .stroke({ width: state.drag.readyToCommit ? 3 : 2, color, alpha });
      this.ghostLayer.addChild(guide);
    }

    if (state.ghostTile === null) {
      return;
    }

    const pt = computeBottomRiverSlotPoint(layout, this.bottomVisibleRiverCount);
    const { riverTileW: tw, riverTileH: th } = layout;

    const frame = new Graphics();
    frame
      .roundRect(pt.x - tw / 2 - 2, pt.y - th / 2 - 2, tw + 4, th + 4, 4)
      .fill({ color: ACTIVE_GLOW, alpha: 0.14 })
      .stroke({ width: 1.8, color: ACTIVE_GLOW, alpha: 0.86 });
    this.ghostLayer.addChild(frame);

    const ghostSprite = new Sprite(
      this.atlas.getTileTexture(state.ghostTile, "laid"),
    );
    ghostSprite.anchor.set(0.5);
    ghostSprite.width = tw;
    ghostSprite.height = th;
    ghostSprite.position.set(pt.x, pt.y);
    ghostSprite.alpha = 0.56;
    ghostSprite.tint = 0xfff3d4;
    this.ghostLayer.addChild(ghostSprite);
  }
}
