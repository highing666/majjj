import { Container, Graphics, Sprite, Text, Texture, TilingSprite } from "pixi.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeldView } from "../protocol/generated/MeldView";
import type { Seat } from "../protocol/generated/Seat";
import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
import {
  MELD_TILE_GAP,
  computeBottomRiverSlotPoint,
  computeTableLayout,
  computeViewerHandSlots,
} from "./layout";
import { TableSceneRenderer } from "./tableRenderer";
import {
  createSpyTileAtlas,
  installCanvasDocumentStub,
  makePlayerView,
  makePointerEvent,
  makePublicSeatView,
  makeSeatInfo,
  makeTableSnapshot,
} from "./testFixtures";

function makeSnapshot(overrides: Partial<TableSnapshot> = {}): TableSnapshot {
  return makeTableSnapshot({
    table_id: "tbl-72",
    seats: [
      makeSeatInfo("East", "阿东"),
      makeSeatInfo("South", "小南"),
      makeSeatInfo("West", "阿西", {
        kind: "Human",
        connected: false,
        ai_assisted: true,
      }),
      makeSeatInfo("North", "北北"),
    ],
    seq: 70,
    player_view: makePlayerView({
      seats: [
        makePublicSeatView("East", {
          score: 12,
          hand_count: 14,
          river: Array.from({ length: 12 }, (_, idx) => ({
            tile: idx % 9,
            is_tsumogiri: idx % 3 === 0,
            claimed_by: null,
            seq: idx + 1,
            is_baoting_declare: false,
          })),
          melds: [
            { Pon: { tile: 27, from_seat: "South", seq: 20 } },
            { ConcealedKong: { tile: 31, seq: 21 } },
          ],
          last_draw_or_meld_seq: 22,
        }),
        makePublicSeatView("South", {
          score: -4,
          river: Array.from({ length: 5 }, (_, idx) => ({
            tile: 9 + idx,
            is_tsumogiri: false,
            claimed_by: null,
            seq: 30 + idx,
            is_baoting_declare: false,
          })),
          last_draw_or_meld_seq: 30,
        }),
        makePublicSeatView("West", {
          score: -8,
          river: Array.from({ length: 11 }, (_, idx) => ({
            tile: 18 + (idx % 9),
            is_tsumogiri: false,
            claimed_by: null,
            seq: 40 + idx,
            is_baoting_declare: false,
          })),
          melds: [{ ConcealedKong: { tile: null, seq: 55 } }],
          last_draw_or_meld_seq: 40,
        }),
        makePublicSeatView("North", {
          score: 0,
          river: Array.from({ length: 6 }, (_, idx) => ({
            tile: idx,
            is_tsumogiri: true,
            claimed_by: null,
            seq: 60 + idx,
            is_baoting_declare: false,
          })),
          last_draw_or_meld_seq: 60,
        }),
      ],
      wall_remaining: 42,
      turn: {
        wind_round: "East",
        hand_number: 2,
        dealer_streak: 0,
        dealer: "East",
        active_seat: "East",
      },
      legal_actions: [
        { Discard: { tile: 5, from_drawn: true } },
        { Discard: { tile: 0, from_drawn: false } },
      ],
      seq: 70,
    }),
    ...overrides,
  });
}

function collectTexts(container: Container): string[] {
  const out: string[] = [];
  for (const child of container.children) {
    if (child instanceof Text) {
      out.push(child.text);
    }
    if (child instanceof Container && child.children.length > 0) {
      out.push(...collectTexts(child));
    }
  }
  return out;
}

function collectLayerTextures(layer: Container): Set<Texture> {
  const out = new Set<Texture>();
  for (const child of layer.children) {
    if ("texture" in child && child.texture instanceof Texture) {
      out.add(child.texture);
    }
  }
  return out;
}

describe("TableSceneRenderer standing vs laid bodies & Scheme B integration", () => {
  let restoreDoc: (() => void) | null = null;

  beforeEach(() => {
    restoreDoc = installCanvasDocumentStub();
  });

  afterEach(() => {
    restoreDoc?.();
    restoreDoc = null;
  });

  it("renders viewer hand with standing textures, rivers and melds with laid textures, and opponent concealed kongs with laidBackTexture", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: () => {},
    });

    renderer.resize(1280, 720);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: { seat: "East", tile: 27 },
      inputLocked: false,
    });

    // Layers in TableSceneRenderer order:
    // 0 felt, 1 centerSeal, 2 river, 3 ghost, 4 meld, 5 opponentHand, 6 badge, 7 viewerHand, 8 effects
    const riverTextures = collectLayerTextures(stage.children[2] as Container);
    const meldTextures = collectLayerTextures(stage.children[4] as Container);
    const opponentHandTextures = collectLayerTextures(stage.children[5] as Container);
    const viewerHandTextures = collectLayerTextures(stage.children[7] as Container);

    // Rivers use laid tile textures (tile 4 from bottom river, tile 13 from right river)
    expect(riverTextures.has(spy.laidTextures.get(4)!)).toBe(true);
    expect(riverTextures.has(spy.laidTextures.get(13)!)).toBe(true);
    expect(riverTextures.has(spy.standingTextures.get(4)!)).toBe(false);
    expect(riverTextures.has(spy.standingTextures.get(13)!)).toBe(false);

    // Melds use laid tile textures (Pon of 27 + pendingAddedKong 27 + ConcealedKong 31) and laidBackTexture
    expect(meldTextures.has(spy.laidTextures.get(27)!)).toBe(true);
    expect(meldTextures.has(spy.laidTextures.get(31)!)).toBe(true);
    expect(meldTextures.has(spy.laidBackTexture)).toBe(true);
    expect(meldTextures.has(spy.standingTextures.get(27)!)).toBe(false);
    expect(meldTextures.has(spy.backTexture)).toBe(false);

    // Opponent concealed hands use standing backTexture
    expect(opponentHandTextures.has(spy.backTexture)).toBe(true);
    expect(opponentHandTextures.has(spy.laidBackTexture)).toBe(false);

    // Viewer hand uses standing tile textures (e.g. closed 0, drawn 5)
    expect(viewerHandTextures.has(spy.standingTextures.get(0)!)).toBe(true);
    expect(viewerHandTextures.has(spy.standingTextures.get(5)!)).toBe(true);
    expect(viewerHandTextures.has(spy.laidTextures.get(0)!)).toBe(false);
    expect(viewerHandTextures.has(spy.laidTextures.get(5)!)).toBe(false);

    // Hovering legal drawn tile renders laid ghost preview in ghostLayer
    const viewerHandLayer = stage.children[7] as Container;
    const drawnSprite = viewerHandLayer.children.find(
      (child) =>
        "texture" in child && child.texture === spy.standingTextures.get(5),
    );
    expect(drawnSprite).toBeDefined();
    drawnSprite!.emit("pointerover", makePointerEvent());
    const ghostTextures = collectLayerTextures(stage.children[3] as Container);
    expect(ghostTextures.has(spy.laidTextures.get(5)!)).toBe(true);
    expect(ghostTextures.has(spy.standingTextures.get(5)!)).toBe(false);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders Scheme B theater layout, ultra-flat pill center seal, and wind-free relative badges", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onDiscard = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard,
    });

    renderer.resize(1440, 900);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: { seat: "East", tile: 27 },
      inputLocked: false,
    });

    const layout = renderer.getLayout();
    expect(layout).not.toBeNull();
    expect(layout!.isWide).toBe(true);
    expect(layout!.riverGrid.bottom.perLine).toBe(10);
    expect(layout!.riverGrid.left).toEqual({ perLine: 6, maxLines: 2 });
    expect(layout!.riverGrid.right).toEqual({ perLine: 6, maxLines: 2 });

    const texts = collectTexts(stage).join(" | ");
    expect(texts).toContain("东2");
    expect(texts).toContain("牌墙余 42");

    // Canvas badgeLayer (stage.children[6]) draws ONLY compact bottom 自家 nameplate;
    // opponent cards (上家/对门/下家) are rendered via unified DOM TableSeatCards (ADR-0020).
    const badgeTexts = collectTexts(stage.children[6] as Container).join(" | ");
    expect(badgeTexts).toContain("自家");
    expect(badgeTexts).toContain("庄");
    expect(badgeTexts).toContain("阿东");
    expect(badgeTexts).not.toContain("下家");
    expect(badgeTexts).not.toContain("对门");
    expect(badgeTexts).not.toContain("上家");
    expect(badgeTexts).not.toContain("离线托管");

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("aligns discard ghost preview with 10-per-row bottom river slot and commits desktop click discard", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onDiscard = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard,
    });

    renderer.resize(1280, 720);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: false,
    });

    const layout = renderer.getLayout()!;
    const expectedSlot = computeBottomRiverSlotPoint(layout, 12);
    const expectedSameAsCompute = computeBottomRiverSlotPoint(
      computeTableLayout(1280, 720, {
        bottomMeldTileCount: 7,
        bottomMeldGroupCount: 2,
        viewerClosedCount: 13,
        viewerHasDrawn: true,
      }),
      12,
    );
    expect(expectedSlot).toEqual(expectedSameAsCompute);

    const viewerHandLayer = stage.children[7] as Container;
    const interactiveSprites = viewerHandLayer.children.filter(
      (c) => c.eventMode === "static",
    );
    expect(interactiveSprites.length).toBeGreaterThan(0);

    const targetSprite = interactiveSprites[interactiveSprites.length - 1];
    targetSprite.emit("pointerover", makePointerEvent());

    const ghostChildren = renderer.ghostLayer.children;
    const ghostSprite = ghostChildren[ghostChildren.length - 1];
    expect(ghostSprite.x).toBeCloseTo(expectedSlot.x, 1);
    expect(ghostSprite.y).toBeCloseTo(expectedSlot.y, 1);

    targetSprite.emit(
      "pointerdown",
      makePointerEvent(targetSprite.x, targetSprite.y),
    );
    stage.emit("pointerup", makePointerEvent(targetSprite.x, targetSprite.y));

    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledWith(5, true);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("supports touch tap-twice, swipe-up cancel snap-back, and narrow portrait fallback", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onDiscard = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard,
    });

    renderer.resize(390, 844);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: { seat: "East", tile: 27 },
      inputLocked: false,
      confirmDiscard: true,
    });

    expect(renderer.getLayout()!.isWide).toBe(false);

    const viewerHandLayer = stage.children[7] as Container;
    const interactiveSprites = viewerHandLayer.children.filter(
      (c) => c.eventMode === "static",
    );
    const tileSprite = interactiveSprites[0];
    const restY = tileSprite.y;

    // First tap selects and shows ghost preview
    tileSprite.emit("pointerdown", makePointerEvent(tileSprite.x, tileSprite.y));
    stage.emit("pointerup", makePointerEvent(tileSprite.x, tileSprite.y));
    expect(onDiscard).not.toHaveBeenCalled();
    expect(renderer.ghostLayer.children.length).toBeGreaterThan(0);

    // Small drag below swipe threshold cancels and snaps back
    tileSprite.emit("pointerdown", makePointerEvent(tileSprite.x, restY));
    stage.emit("globalpointermove", makePointerEvent(tileSprite.x, restY - 12));
    stage.emit("pointerup", makePointerEvent(tileSprite.x, restY - 12));
    expect(onDiscard).not.toHaveBeenCalled();
    expect(tileSprite.y).toBe(restY);

    // Tap twice commits discard
    tileSprite.emit("pointerdown", makePointerEvent(tileSprite.x, restY));
    stage.emit("pointerup", makePointerEvent(tileSprite.x, restY));
    tileSprite.emit("pointerdown", makePointerEvent(tileSprite.x, restY));
    stage.emit("pointerup", makePointerEvent(tileSprite.x, restY));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledWith(0, false);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders frameless non-dimming hand and clean turn cues across own turn, post-pon, opponent turn, inputLocked, and reducedEffects", () => {
    const spy = createSpyTileAtlas();
    const standingTextureSet = new Set(spy.standingTextures.values());
    const stage = new Container();
    const onLayoutChange = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: () => {},
      onLayoutChange,
    });

    const feltLayer = stage.children[0] as Container;
    const viewerHandLayer = stage.children[7] as Container;

    const bannedFrameLabels = new Set([
      "turn-tray-idle",
      "turn-tray-active",
      "turn-tray-breath",
      "post-pon-tile-highlight",
      "drawn-tile-glow",
    ]);

    const expectFramelessAndFullBrightness = (expectedTileCount: number) => {
      const graphics = viewerHandLayer.children.filter(
        (c): c is Graphics => c instanceof Graphics,
      );
      expect(graphics.filter((g) => bannedFrameLabels.has(g.label))).toHaveLength(
        0,
      );
      // At rest (no tile selected), zero framing/marker Graphics are visible in viewerHandLayer.
      expect(graphics.filter((g) => g.visible)).toHaveLength(0);

      const tileSprites = viewerHandLayer.children.filter(
        (c) => "texture" in c && standingTextureSet.has(c.texture as Texture),
      );
      expect(tileSprites).toHaveLength(expectedTileCount);
      for (const sprite of tileSprites) {
        expect(sprite.tint).toBe(0xffffff);
        expect(sprite.alpha).toBe(1);
      }
      return tileSprites;
    };

    const hasStageWash = () =>
      feltLayer.children.some(
        (c) => c instanceof Graphics && c.label === "turn-stage-wash",
      );

    // 1. discard_drawn (desktop): drawn gap + 5px lift + ▼ caret + stage wash, zero hand frames
    renderer.resize(1280, 720);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });

    expect(onLayoutChange).toHaveBeenCalled();
    const latestLayout =
      onLayoutChange.mock.calls[onLayoutChange.mock.calls.length - 1][0];
    expect(latestLayout.turnBarRect.width).toBeGreaterThan(0);
    expect(hasStageWash()).toBe(true);
    expect(collectTexts(viewerHandLayer)).toContain("▼");

    const desktopSprites = expectFramelessAndFullBrightness(14);
    const firstClosedSprite = desktopSprites[0];
    const secondClosedSprite = desktopSprites[1];
    const lastClosedSprite = desktopSprites[12];
    const drawnTileSprite = desktopSprites[13];
    expect(firstClosedSprite.y - drawnTileSprite.y).toBe(5);
    const closedPitch = secondClosedSprite.x - firstClosedSprite.x;
    expect(drawnTileSprite.x - lastClosedSprite.x).toBeGreaterThan(closedPitch);

    // 2. discard_drawn (short landscape): drawn lift is 3px + ▼ caret, zero hand frames
    renderer.resize(844, 390);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(renderer.getLayout()!.isShortLandscape).toBe(true);
    expect(hasStageWash()).toBe(true);
    expect(collectTexts(viewerHandLayer)).toContain("▼");
    const shortSprites = expectFramelessAndFullBrightness(14);
    expect(shortSprites[0].y - shortSprites[13].y).toBe(3);

    // 3. reducedEffects: static cues, zero hand frames
    renderer.resize(1280, 720);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: true,
    });
    expect(hasStageWash()).toBe(true);
    expect(collectTexts(viewerHandLayer)).toContain("▼");
    expectFramelessAndFullBrightness(14);

    // 4. discard_post_pon (drawn_tile: null): no ▼, no per-tile gold boxes, keeps stage wash
    const postPonSnap = makeSnapshot();
    postPonSnap.player_view!.hand.closed_tiles = [0, 1, 2, 9, 10, 11, 18, 19, 20, 27];
    postPonSnap.player_view!.hand.drawn_tile = null;
    postPonSnap.player_view!.legal_actions = [{ Discard: { tile: 0, from_drawn: false } }];
    renderer.render({
      snapshot: postPonSnap,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(hasStageWash()).toBe(true);
    expect(collectTexts(viewerHandLayer)).not.toContain("▼");
    expectFramelessAndFullBrightness(10);

    // 5. idle (waiting on opponent): no ▼, no stage wash, zero tray/marker frames, 100% brightness
    const idleSnap = makeSnapshot();
    idleSnap.player_view!.turn.active_seat = "South";
    idleSnap.player_view!.legal_actions = [];
    renderer.render({
      snapshot: idleSnap,
      pendingAddedKong: null,
      inputLocked: false,
      reducedEffects: false,
    });
    expect(hasStageWash()).toBe(false);
    expect(collectTexts(viewerHandLayer)).not.toContain("▼");
    expectFramelessAndFullBrightness(14);

    // 6. inputLocked (e.g., during animation lock on own turn): no ▼, no stage wash, 100% brightness
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: true,
      reducedEffects: false,
    });
    expect(hasStageWash()).toBe(false);
    expect(collectTexts(viewerHandLayer)).not.toContain("▼");
    expectFramelessAndFullBrightness(14);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("dynamically recomputes layout from viewer melds/hand count, notifies onLayoutChange, and keeps ghost slot aligned", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onLayoutChange = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: () => {},
      onLayoutChange,
    });

    renderer.resize(1512, 982);
    onLayoutChange.mockClear();

    // 0 melds, 13+1 hand
    const snap0 = makeSnapshot();
    snap0.player_view!.seats[0].melds = [];
    snap0.player_view!.hand.closed_tiles = [0, 1, 2, 3, 4, 9, 10, 11, 18, 19, 20, 27, 28];
    snap0.player_view!.hand.drawn_tile = 5;
    renderer.render({
      snapshot: snap0,
      pendingAddedKong: null,
      inputLocked: false,
    });
    expect(onLayoutChange).toHaveBeenCalledTimes(0); // Matches initial 0-meld resize layout
    const layout0 = renderer.getLayout()!;
    expect(layout0.handTileW).toBe(74);
    expect(layout0.viewerHandRect).toEqual(
      computeTableLayout(1512, 982, {
        bottomMeldTileCount: 0,
        bottomMeldGroupCount: 0,
        viewerClosedCount: 13,
        viewerHasDrawn: true,
      }).viewerHandRect,
    );

    // 2 melds (Pon 3 + ConcealedKong 4 = 7 tiles), 7+1 hand at SAME viewport size
    const snap2 = makeSnapshot();
    snap2.player_view!.hand.closed_tiles = [0, 1, 2, 9, 10, 11, 18];
    snap2.player_view!.hand.drawn_tile = 5;
    renderer.render({
      snapshot: snap2,
      pendingAddedKong: null,
      inputLocked: false,
    });
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    const layout2 = renderer.getLayout()!;
    expect(layout2).toBe(onLayoutChange.mock.calls[0][0]);
    expect(layout2.viewerHandRect).toEqual(
      computeTableLayout(1512, 982, {
        bottomMeldTileCount: 7,
        bottomMeldGroupCount: 2,
        viewerClosedCount: 7,
        viewerHasDrawn: true,
      }).viewerHandRect,
    );
    expect(layout2.viewerHandRect.width).toBeLessThan(layout0.viewerHandRect.width);

    // Re-rendering identical state does not fire redundant onLayoutChange
    renderer.render({
      snapshot: snap2,
      pendingAddedKong: null,
      inputLocked: false,
    });
    expect(onLayoutChange).toHaveBeenCalledTimes(1);

    // 4 kongs (16 tiles), 1+1 hand at SAME viewport size
    const snap4 = makeSnapshot();
    snap4.player_view!.seats[0].melds = [
      { ExposedKong: { tile: 27, from_seat: "South", seq: 20 } },
      { ConcealedKong: { tile: 31, seq: 21 } },
      { ExposedKong: { tile: 28, from_seat: "West", seq: 22 } },
      { AddedKong: { tile: 29, from_seat: "North", seq: 23 } },
    ];
    snap4.player_view!.hand.closed_tiles = [0];
    snap4.player_view!.hand.drawn_tile = 5;
    renderer.render({
      snapshot: snap4,
      pendingAddedKong: null,
      inputLocked: false,
    });
    expect(onLayoutChange).toHaveBeenCalledTimes(2);
    const layout4 = renderer.getLayout()!;
    expect(layout4).toBe(onLayoutChange.mock.calls[1][0]);
    expect(layout4.viewerHandRect).toEqual(
      computeTableLayout(1512, 982, {
        bottomMeldTileCount: 16,
        bottomMeldGroupCount: 4,
        viewerClosedCount: 1,
        viewerHasDrawn: true,
      }).viewerHandRect,
    );

    // Discard ghost landing remains aligned to bottom 10-per-row river slot #12
    const expectedGhost = computeBottomRiverSlotPoint(layout4, 12);
    expect(expectedGhost).toEqual(computeBottomRiverSlotPoint(layout0, 12));
    const viewerHandLayer = stage.children[7] as Container;
    const drawnSprite = viewerHandLayer.children.find(
      (c) => "texture" in c && c.texture === spy.standingTextures.get(5),
    );
    expect(drawnSprite).toBeDefined();
    drawnSprite!.emit("pointerover", makePointerEvent());
    const ghostSprite = renderer.ghostLayer.children[renderer.ghostLayer.children.length - 1];
    expect(ghostSprite.x).toBeCloseTo(expectedGhost.x, 1);
    expect(ghostSprite.y).toBeCloseTo(expectedGhost.y, 1);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("propagates safeArea on resize, keeps felt full-bleed, re-emits on safeArea-only change, and keeps touch two-tap + swipe-up hit targets aligned with lifted hand", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onDiscard = vi.fn();
    const onLayoutChange = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard,
      onLayoutChange,
    });

    // Initial zero-safe-area resize at iPhone 17 dimensions
    renderer.resize(874, 402);
    const snap = makeSnapshot();
    snap.player_view!.seats[0].melds = [];
    snap.player_view!.hand.closed_tiles = [0, 1, 2, 3, 4, 9, 10, 11, 18, 19, 20, 27, 28];
    snap.player_view!.hand.drawn_tile = 5;
    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: true,
    });
    const zeroSafeLayout = renderer.getLayout()!;
    onLayoutChange.mockClear();

    // Safe-area-only update at IDENTICAL 874x402 (asymmetric left-only 59px + bottom 21px)
    renderer.resize(874, 402, { top: 0, right: 0, bottom: 21, left: 59 });
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    const safeLayout = renderer.getLayout()!;
    expect(safeLayout.width).toBe(874);
    expect(safeLayout.height).toBe(402);
    expect(safeLayout.cx).toBe(437);
    expect(safeLayout.safeContentRect).toEqual({
      x: 59,
      y: 0,
      width: 756,
      height: 371,
    });
    expect(safeLayout.bottomHandY + safeLayout.handTileH).toBeLessThanOrEqual(
      402 - 31,
    );
    expect(safeLayout.bottomHandY).toBeLessThan(zeroSafeLayout.bottomHandY);

    // Repeating identical safe area does NOT re-emit onLayoutChange
    renderer.resize(874, 402, { top: 0, right: 0, bottom: 21, left: 59 });
    expect(onLayoutChange).toHaveBeenCalledTimes(1);

    // Felt backdrop stage sprite still spans the FULL physical canvas (874x402) with cover aspect ratio
    const feltLayer = stage.children[0] as Container;
    const feltTilings = feltLayer.children.filter(
      (child): child is TilingSprite => child instanceof TilingSprite,
    );
    expect(feltTilings).toHaveLength(0);
    const feltStage = feltLayer.children.find(
      (child): child is Sprite =>
        child instanceof Sprite && child.label === "table-felt-stage",
    );
    expect(feltStage).toBeDefined();
    expect(feltStage!.x).toBeCloseTo(437, 4);
    expect(feltStage!.y).toBeCloseTo(201, 4);
    expect(feltStage!.width).toBeGreaterThanOrEqual(874 - 1e-4);
    expect(feltStage!.height).toBeGreaterThanOrEqual(402 - 1e-4);
    expect(feltStage!.width / feltStage!.height).toBeCloseTo(2048 / 1143, 4);

    // Viewer hand sprites sit at the lifted safe-area coordinates
    const expectedSlots = computeViewerHandSlots(safeLayout, 13, true);
    const viewerHandLayer = stage.children[7] as Container;
    const drawnSprite = viewerHandLayer.children.find(
      (c): c is Sprite =>
        c instanceof Sprite && c.texture === spy.standingTextures.get(5),
    );
    expect(drawnSprite).toBeDefined();
    expect(drawnSprite!.x).toBeCloseTo(expectedSlots.drawn!.restX, 1);
    expect(drawnSprite!.y).toBeCloseTo(expectedSlots.drawn!.restY - 3, 1);

    // Touch two-tap discard at lifted coordinates commits on second tap
    drawnSprite!.emit(
      "pointerdown",
      makePointerEvent(drawnSprite!.x, drawnSprite!.y),
    );
    stage.emit("pointerup", makePointerEvent(drawnSprite!.x, drawnSprite!.y));
    expect(onDiscard).toHaveBeenCalledTimes(0);

    drawnSprite!.emit(
      "pointerdown",
      makePointerEvent(drawnSprite!.x, drawnSprite!.y),
    );
    stage.emit("pointerup", makePointerEvent(drawnSprite!.x, drawnSprite!.y));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenLastCalledWith(5, true);

    // Next turn render: touch upward-swipe discard on closed tile 0 at lifted coordinates commits
    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: true,
    });
    const closedZeroSprite = viewerHandLayer.children.find(
      (c): c is Sprite =>
        c instanceof Sprite && c.texture === spy.standingTextures.get(0),
    );
    expect(closedZeroSprite).toBeDefined();
    expect(closedZeroSprite!.y).toBeCloseTo(expectedSlots.closed[0].restY, 1);
    const startX = closedZeroSprite!.x;
    const startY = closedZeroSprite!.y;
    closedZeroSprite!.emit("pointerdown", makePointerEvent(startX, startY));
    stage.emit("globalpointermove", makePointerEvent(startX, startY - 60));
    stage.emit("pointerup", makePointerEvent(startX, startY - 60));
    expect(onDiscard).toHaveBeenCalledTimes(2);
    expect(onDiscard).toHaveBeenLastCalledWith(0, false);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders 2K stage felt with centered cover scaling across desktop and iPhone landscape viewports without occluding tiles", () => {
    const spy = createSpyTileAtlas({ feltSize: { width: 2048, height: 1143 } });
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    const snap = makeSnapshot();

    const viewports = [
      { width: 1512, height: 982 },
      { width: 1920, height: 1080 },
      { width: 844, height: 390 },
      { width: 874, height: 402 },
      { width: 874, height: 335 },
    ];

    for (const vp of viewports) {
      renderer.resize(vp.width, vp.height);
      renderer.render({
        snapshot: snap,
        pendingAddedKong: null,
        inputLocked: false,
      });

      const feltLayer = stage.children[0] as Container;
      const stageSprite = feltLayer.children.find(
        (child): child is Sprite =>
          child instanceof Sprite && child.label === "table-felt-stage",
      );
      expect(stageSprite).toBeDefined();
      expect(stageSprite!.texture).toBe(spy.feltStageTexture);
      expect(stageSprite!.anchor.x).toBeCloseTo(0.5, 4);
      expect(stageSprite!.anchor.y).toBeCloseTo(0.5, 4);
      expect(stageSprite!.x).toBeCloseTo(vp.width / 2, 4);
      expect(stageSprite!.y).toBeCloseTo(vp.height / 2, 4);
      expect(stageSprite!.width).toBeGreaterThanOrEqual(vp.width - 1e-4);
      expect(stageSprite!.height).toBeGreaterThanOrEqual(vp.height - 1e-4);
      expect(stageSprite!.width / stageSprite!.height).toBeCloseTo(
        2048 / 1143,
        4,
      );

      // Felt stays at stage index 0 below river and viewer hand tiles
      const riverLayer = stage.children[2] as Container;
      const viewerHandLayer = stage.children[7] as Container;
      expect(riverLayer.children.length).toBeGreaterThan(0);
      expect(viewerHandLayer.children.length).toBeGreaterThan(0);
    }

    // Re-rendering and destroying renderer preserves shared atlas texture; atlas.destroy() releases it
    renderer.destroy();
    expect((stage.children[0] as Container | undefined)).toBeUndefined();
    expect(spy.feltStageTexture!.destroyed).toBe(false);

    spy.atlas.destroy();
    expect(spy.feltStageTexture!.destroyed).toBe(true);
  });

  it("falls back cleanly to solid deep-teal backdrop when felt texture is unavailable and forwards feltThemeId slot", () => {
    const spy = createSpyTileAtlas({ feltTexture: null });
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);
    renderer.render({
      snapshot: makeSnapshot(),
      pendingAddedKong: null,
      inputLocked: false,
      feltThemeId: "jade_velvet",
    });

    expect(spy.feltThemeCalls).toContain("jade_velvet");

    const feltLayer = stage.children[0] as Container;
    const stageSprite = feltLayer.children.find(
      (child) => child instanceof Sprite && child.label === "table-felt-stage",
    );
    expect(stageSprite).toBeUndefined();
    const fallbackBg = feltLayer.children.find(
      (child) =>
        child instanceof Graphics && child.label === "table-felt-fallback",
    );
    expect(fallbackBg).toBeDefined();

    // Tile layers still render without blocking
    const viewerHandLayer = stage.children[7] as Container;
    expect(viewerHandLayer.children.length).toBeGreaterThan(0);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("falls back cleanly when felt texture is already destroyed or has zero dimensions", () => {
    const brokenTexture = new Texture();
    brokenTexture.destroy(true);
    const spy = createSpyTileAtlas({ feltTexture: brokenTexture });
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(874, 402);

    expect(() =>
      renderer.render({
        snapshot: makeSnapshot(),
        pendingAddedKong: null,
        inputLocked: false,
      }),
    ).not.toThrow();

    const feltLayer = stage.children[0] as Container;
    expect(
      feltLayer.children.find(
        (child) => child instanceof Sprite && child.label === "table-felt-stage",
      ),
    ).toBeUndefined();
    expect(
      feltLayer.children.find(
        (child) =>
          child instanceof Graphics && child.label === "table-felt-fallback",
      ),
    ).toBeDefined();

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("highlights only legal baoting candidate tiles in baotingSelecting mode and locks closed tiles after baoting", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);

    // 1. Baoting selection mode: closed_tiles=[0, 1, 31], drawn=5; only tile 31 (from_drawn=false) is a legal baoting candidate.
    const selectingSnap = makeSnapshot();
    selectingSnap.player_view!.hand.closed_tiles = [0, 1, 31];
    selectingSnap.player_view!.hand.drawn_tile = 5;
    selectingSnap.player_view!.legal_actions = [
      { Discard: { tile: 0, from_drawn: false } },
      { Discard: { tile: 1, from_drawn: false } },
      { Discard: { tile: 31, from_drawn: false } },
      { Discard: { tile: 5, from_drawn: true } },
      { DeclareBaoting: { tile: 31, from_drawn: false } },
    ];
    renderer.render({
      snapshot: selectingSnap,
      pendingAddedKong: null,
      inputLocked: false,
      baotingSelecting: true,
    });

    const viewerHandLayer = stage.children[7] as Container;
    const faceSprites = viewerHandLayer.children.filter(
      (c): c is Sprite => c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    expect(faceSprites).toHaveLength(4);
    // Index 0 (tile 0), index 1 (tile 1), index 3 (drawn tile 5) are dimmed and disabled; index 2 (tile 31) is active & bright.
    expect(faceSprites[0].eventMode).toBe("none");
    expect(faceSprites[0].alpha).toBeLessThan(0.5);
    expect(faceSprites[1].eventMode).toBe("none");
    expect(faceSprites[1].alpha).toBeLessThan(0.5);
    expect(faceSprites[2].eventMode).toBe("static");
    expect(faceSprites[2].alpha).toBe(1);
    expect(faceSprites[3].eventMode).toBe("none");
    expect(faceSprites[3].alpha).toBeLessThan(0.5);

    // 2. After baoting lock: viewer seat has is_baoting=true, only drawn tile 5 is legal; closed tiles are locked & dimmed.
    const lockedSnap = makeSnapshot();
    lockedSnap.player_view!.seats[0].is_baoting = true;
    lockedSnap.player_view!.seats[0].baoting_seq = 12;
    lockedSnap.player_view!.hand.closed_tiles = [0, 1, 2];
    lockedSnap.player_view!.hand.drawn_tile = 5;
    lockedSnap.player_view!.legal_actions = [
      { Discard: { tile: 5, from_drawn: true } },
    ];
    renderer.render({
      snapshot: lockedSnap,
      pendingAddedKong: null,
      inputLocked: false,
      baotingSelecting: false,
    });

    const lockedSprites = viewerHandLayer.children.filter(
      (c): c is Sprite => c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    expect(lockedSprites).toHaveLength(4);
    for (let i = 0; i < 3; i += 1) {
      expect(lockedSprites[i].eventMode).toBe("none");
      expect(lockedSprites[i].alpha).toBeLessThan(0.8);
    }
    expect(lockedSprites[3].eventMode).toBe("static");
    expect(lockedSprites[3].alpha).toBe(1);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders the golden 听 pill on self bottom nameplate iff viewer seat is_baoting is true", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);

    const normalSnap = makeSnapshot();
    renderer.render({
      snapshot: normalSnap,
      pendingAddedKong: null,
      inputLocked: false,
    });
    const badgeLayer = stage.children[6] as Container;
    expect(collectTexts(badgeLayer)).not.toContain("听");

    const baotingSnap = makeSnapshot();
    baotingSnap.player_view!.seats[0].is_baoting = true;
    baotingSnap.player_view!.seats[0].baoting_seq = 12;
    renderer.render({
      snapshot: baotingSnap,
      pendingAddedKong: null,
      inputLocked: false,
    });
    expect(collectTexts(badgeLayer)).toContain("听");

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders sideways baoting discard in riverLayer, shifts when claimed, and restores on reconnect snapshot", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);

    // East (bottom) declares baoting on seq 10 (tile 5) which is still unclaimed;
    // South (right) declared baoting on seq 30 (tile 9) which was claimed by West Pon, so seq 31 (tile 10) shifts sideways.
    const snap = makeSnapshot();
    snap.player_view!.seats[0] = makePublicSeatView("East", {
      score: 12,
      hand_count: 13,
      is_baoting: true,
      baoting_seq: 10,
      river: [
        { tile: 0, is_tsumogiri: false, claimed_by: null, seq: 1, is_baoting_declare: false },
        { tile: 5, is_tsumogiri: false, claimed_by: null, seq: 10, is_baoting_declare: true },
        { tile: 7, is_tsumogiri: true, claimed_by: null, seq: 14, is_baoting_declare: false },
      ],
    });
    snap.player_view!.seats[1] = makePublicSeatView("South", {
      score: -4,
      hand_count: 13,
      is_baoting: true,
      baoting_seq: 30,
      river: [
        { tile: 9, is_tsumogiri: false, claimed_by: "West", seq: 30, is_baoting_declare: true },
        { tile: 10, is_tsumogiri: true, claimed_by: null, seq: 31, is_baoting_declare: false },
      ],
    });
    snap.player_view!.seats[2] = makePublicSeatView("West", { river: [] });
    snap.player_view!.seats[3] = makePublicSeatView("North", { river: [] });

    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
    });

    const riverLayer = stage.children[2] as Container;
    const faceSprites = riverLayer.children.filter(
      (c): c is Sprite => c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    // East visible: 3 tiles (tile 0, tile 5 sideways, tile 7); South visible: 1 tile (tile 10 sideways)
    expect(faceSprites).toHaveLength(4);
    expect(faceSprites[0].rotation).toBeCloseTo(0, 4); // East normal
    expect(faceSprites[1].rotation).toBeCloseTo(-Math.PI / 2, 4); // East baoting sideways
    expect(faceSprites[2].rotation).toBeCloseTo(0, 4); // East subsequent normal
    expect(faceSprites[3].rotation).toBeCloseTo(Math.PI, 4); // South claimed-shift sideways

    // Fresh renderer from reconnect snapshot restores identical sideways rotations & self 听 badge
    const reconnectStage = new Container();
    const reconnectRenderer = new TableSceneRenderer(reconnectStage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    reconnectRenderer.resize(1280, 720);
    reconnectRenderer.render({
      snapshot: structuredClone(snap),
      pendingAddedKong: null,
      inputLocked: false,
    });
    const reconnectRiverSprites = (reconnectStage.children[2] as Container).children.filter(
      (c): c is Sprite => c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    expect(reconnectRiverSprites.map((s) => s.rotation)).toEqual(
      faceSprites.map((s) => s.rotation),
    );
    expect(collectTexts(reconnectStage.children[6] as Container)).toContain("听");

    reconnectRenderer.destroy();
    renderer.destroy();
    spy.atlas.destroy();
  });

  it("resets pre-existing touch selection when entering baotingSelecting and re-emits desktop hover preview for legal candidates", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const onDiscard = vi.fn();
    const onPreviewChange = vi.fn();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard,
      onPreviewChange,
    });
    renderer.resize(1280, 720);

    const makeBaotingTurnSnap = () => {
      const snap = makeSnapshot();
      snap.player_view!.hand.closed_tiles = [0, 1, 31];
      snap.player_view!.hand.drawn_tile = 5;
      snap.player_view!.legal_actions = [
        { Discard: { tile: 0, from_drawn: false } },
        { Discard: { tile: 1, from_drawn: false } },
        { Discard: { tile: 31, from_drawn: false } },
        { Discard: { tile: 5, from_drawn: true } },
        { DeclareBaoting: { tile: 31, from_drawn: false } },
      ];
      return snap;
    };

    const findTile31Sprite = () => {
      const viewerHandLayer = stage.children[7] as Container;
      const sprite = viewerHandLayer.children.find(
        (c): c is Sprite =>
          c instanceof Sprite && c.texture === spy.standingTextures.get(31),
      );
      expect(sprite).toBeDefined();
      return sprite!;
    };

    // (a) Touch mode: tile 31 is lifted in normal mode before entering baotingSelecting
    const snap = makeBaotingTurnSnap();
    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: true,
      baotingSelecting: false,
    });
    const normalSprite = findTile31Sprite();
    normalSprite.emit(
      "pointerdown",
      makePointerEvent(normalSprite.x, normalSprite.y),
    );
    stage.emit("pointerup", makePointerEvent(normalSprite.x, normalSprite.y));
    expect(onDiscard).not.toHaveBeenCalled();

    // Entering baotingSelecting clears the lifted selection
    onPreviewChange.mockClear();
    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: true,
      baotingSelecting: true,
    });
    expect(onPreviewChange).toHaveBeenCalledWith(null);

    // First tap on tile 31 inside baotingSelecting previews waits instead of committing DeclareBaoting
    onPreviewChange.mockClear();
    const baotingSprite = findTile31Sprite();
    baotingSprite.emit(
      "pointerdown",
      makePointerEvent(baotingSprite.x, baotingSprite.y),
    );
    stage.emit("pointerup", makePointerEvent(baotingSprite.x, baotingSprite.y));
    expect(onDiscard).not.toHaveBeenCalled();
    expect(onPreviewChange).toHaveBeenLastCalledWith({
      slotId: "closed-2",
      tile: 31,
      fromDrawn: false,
    });

    // Second tap on tile 31 commits
    baotingSprite.emit(
      "pointerdown",
      makePointerEvent(baotingSprite.x, baotingSprite.y),
    );
    stage.emit("pointerup", makePointerEvent(baotingSprite.x, baotingSprite.y));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledWith(31, false);

    // (b) Desktop mode: hovering legal candidate tile 31 when entering baotingSelecting populates preview immediately
    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: false,
      baotingSelecting: false,
    });
    const desktopNormalSprite = findTile31Sprite();
    desktopNormalSprite.emit("pointerover", makePointerEvent());
    onPreviewChange.mockClear();

    renderer.render({
      snapshot: snap,
      pendingAddedKong: null,
      inputLocked: false,
      confirmDiscard: false,
      baotingSelecting: true,
    });
    expect(onPreviewChange).toHaveBeenCalledTimes(1);
    expect(onPreviewChange).toHaveBeenCalledWith({
      slotId: "closed-2",
      tile: 31,
      fromDrawn: false,
    });

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("renders Pon, ExposedKong, and AddedKong source facedown tiles at the physically pointing screen coordinates across all 4 seats and 3 feeder directions", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);

    // Explicit truth table for viewer=East (bottom=East, right=South, top=West, left=North).
    // Indices are in ascending screen coordinate order:
    //   horizontal (bottom/top): smallest x (screen left) -> largest x (screen right)
    //   vertical   (left/right): smallest y (screen top)  -> largest y (screen bottom)
    const cases: Array<{
      slot: "bottom" | "top" | "left" | "right";
      owner: Seat;
      seatIdx: number;
      fromSeat: Seat;
      axis: "x" | "y";
      ponBackScreenIdx: number;
      kongBackScreenIdx: number;
    }> = [
      // bottom (East): 上家=North(left), 对门=West(top), 下家=South(right)
      { slot: "bottom", owner: "East", seatIdx: 0, fromSeat: "North", axis: "x", ponBackScreenIdx: 0, kongBackScreenIdx: 0 },
      { slot: "bottom", owner: "East", seatIdx: 0, fromSeat: "West", axis: "x", ponBackScreenIdx: 1, kongBackScreenIdx: 1 },
      { slot: "bottom", owner: "East", seatIdx: 0, fromSeat: "South", axis: "x", ponBackScreenIdx: 2, kongBackScreenIdx: 3 },
      // top (West): 上家=South(screen right), 对门=East(bottom), 下家=North(screen left)
      { slot: "top", owner: "West", seatIdx: 2, fromSeat: "South", axis: "x", ponBackScreenIdx: 2, kongBackScreenIdx: 3 },
      { slot: "top", owner: "West", seatIdx: 2, fromSeat: "East", axis: "x", ponBackScreenIdx: 1, kongBackScreenIdx: 2 },
      { slot: "top", owner: "West", seatIdx: 2, fromSeat: "North", axis: "x", ponBackScreenIdx: 0, kongBackScreenIdx: 0 },
      // left (North): 上家=West(screen top), 对门=South(right), 下家=East(screen bottom)
      { slot: "left", owner: "North", seatIdx: 3, fromSeat: "West", axis: "y", ponBackScreenIdx: 0, kongBackScreenIdx: 0 },
      { slot: "left", owner: "North", seatIdx: 3, fromSeat: "South", axis: "y", ponBackScreenIdx: 1, kongBackScreenIdx: 1 },
      { slot: "left", owner: "North", seatIdx: 3, fromSeat: "East", axis: "y", ponBackScreenIdx: 2, kongBackScreenIdx: 3 },
      // right (South): 上家=East(screen bottom), 对门=North(left), 下家=West(screen top)
      { slot: "right", owner: "South", seatIdx: 1, fromSeat: "East", axis: "y", ponBackScreenIdx: 2, kongBackScreenIdx: 3 },
      { slot: "right", owner: "South", seatIdx: 1, fromSeat: "North", axis: "y", ponBackScreenIdx: 1, kongBackScreenIdx: 2 },
      { slot: "right", owner: "South", seatIdx: 1, fromSeat: "West", axis: "y", ponBackScreenIdx: 0, kongBackScreenIdx: 0 },
    ];

    const renderSingleMeld = (seatIdx: number, meld: MeldView) => {
      const snap = makeSnapshot();
      for (const s of snap.player_view!.seats) {
        s.melds = [];
      }
      snap.player_view!.seats[seatIdx].melds = [meld];
      renderer.render({
        snapshot: snap,
        pendingAddedKong: null,
        inputLocked: false,
      });
      const meldLayer = stage.children[4] as Container;
      return meldLayer.children.filter(
        (c): c is Sprite =>
          c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
      );
    };

    for (const c of cases) {
      const meldVariants: Array<{
        meld: MeldView;
        tile: number;
        count: 3 | 4;
        backIdx: number;
      }> = [
        {
          meld: { Pon: { tile: 11, from_seat: c.fromSeat, seq: 1 } },
          tile: 11,
          count: 3,
          backIdx: c.ponBackScreenIdx,
        },
        {
          meld: { ExposedKong: { tile: 19, from_seat: c.fromSeat, seq: 2 } },
          tile: 19,
          count: 4,
          backIdx: c.kongBackScreenIdx,
        },
        {
          meld: { AddedKong: { tile: 28, from_seat: c.fromSeat, seq: 3 } },
          tile: 28,
          count: 4,
          backIdx: c.kongBackScreenIdx,
        },
      ];

      for (const v of meldVariants) {
        const sprites = renderSingleMeld(c.seatIdx, v.meld);
        expect(sprites).toHaveLength(v.count);

        const sorted = [...sprites].sort((a, b) => a[c.axis] - b[c.axis]);
        const layout = renderer.getLayout()!;
        const expectedSpan = (v.count - 1) * (layout.meldTileW + MELD_TILE_GAP);
        expect(
          sorted[sorted.length - 1][c.axis] - sorted[0][c.axis],
        ).toBeCloseTo(expectedSpan, 2);

        const expectedFaceTex = spy.laidTextures.get(v.tile)!;
        sorted.forEach((sprite, idx) => {
          if (idx === v.backIdx) {
            expect(sprite.texture).toBe(spy.laidBackTexture);
          } else {
            expect(sprite.texture).toBe(expectedFaceTex);
          }
        });
      }
    }

    // Also verify non-East viewer (viewer=West: top=East, East's 上家=North sits at viewer's right)
    const westViewerSnap = makeSnapshot();
    westViewerSnap.your_seat = "West";
    westViewerSnap.player_view!.viewer = "West";
    for (const s of westViewerSnap.player_view!.seats) {
      s.melds = [];
    }
    // East is at top; North is East's 上家 (sits at screen right for viewer=West) -> rightmost x facedown
    westViewerSnap.player_view!.seats[0].melds = [
      { ExposedKong: { tile: 27, from_seat: "North", seq: 9 } },
    ];
    renderer.render({
      snapshot: westViewerSnap,
      pendingAddedKong: null,
      inputLocked: false,
    });
    const westMeldSprites = (stage.children[4] as Container).children
      .filter(
        (c): c is Sprite =>
          c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
      )
      .sort((a, b) => a.x - b.x);
    expect(westMeldSprites.map((s) => s.texture)).toEqual([
      spy.laidTextures.get(27)!,
      spy.laidTextures.get(27)!,
      spy.laidTextures.get(27)!,
      spy.laidBackTexture,
    ]);

    renderer.destroy();
    spy.atlas.destroy();
  });

  it("keeps Pon source facedown under pendingAddedKong hover, isolates ConcealedKong, and restores identically on reconnect snapshot", () => {
    const spy = createSpyTileAtlas();
    const stage = new Container();
    const renderer = new TableSceneRenderer(stage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    renderer.resize(1280, 720);

    // 1. pendingAddedKong on top seat (West Pon from South=上家 -> rightmost x facedown + face-up hovering 4th tile + amber outline)
    const pendingSnap = makeSnapshot();
    for (const s of pendingSnap.player_view!.seats) {
      s.melds = [];
    }
    pendingSnap.player_view!.seats[2].melds = [
      { Pon: { tile: 27, from_seat: "South", seq: 10 } },
    ];
    renderer.render({
      snapshot: pendingSnap,
      pendingAddedKong: { seat: "West", tile: 27 },
      inputLocked: false,
    });

    const meldLayer = stage.children[4] as Container;
    const pendingSprites = meldLayer.children.filter(
      (c): c is Sprite =>
        c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    expect(pendingSprites).toHaveLength(4);
    // Base 3 Pon tiles share the same y; hovering 4th tile has a distinct y and is face-up
    const baseY = pendingSprites[0].y;
    const baseSprites = pendingSprites
      .filter((s) => Math.abs(s.y - baseY) < 0.5)
      .sort((a, b) => a.x - b.x);
    const hoverSprites = pendingSprites.filter(
      (s) => Math.abs(s.y - baseY) >= 0.5,
    );
    expect(baseSprites).toHaveLength(3);
    expect(baseSprites.map((s) => s.texture)).toEqual([
      spy.laidTextures.get(27)!,
      spy.laidTextures.get(27)!,
      spy.laidBackTexture,
    ]);
    expect(hoverSprites).toHaveLength(1);
    expect(hoverSprites[0].texture).toBe(spy.laidTextures.get(27)!);
    const outlines = meldLayer.children.filter((c) => c instanceof Graphics);
    expect(outlines).toHaveLength(1);

    // 2. ConcealedKong isolation: viewer (bottom) is 3-back-1-face; opponent (top) is 4-back
    const ankanSnap = makeSnapshot();
    for (const s of ankanSnap.player_view!.seats) {
      s.melds = [];
    }
    ankanSnap.player_view!.seats[0].melds = [{ ConcealedKong: { tile: 31, seq: 11 } }];
    ankanSnap.player_view!.seats[2].melds = [{ ConcealedKong: { tile: null, seq: 12 } }];
    renderer.render({
      snapshot: ankanSnap,
      pendingAddedKong: null,
      inputLocked: false,
    });
    const ankanSprites = (stage.children[4] as Container).children.filter(
      (c): c is Sprite =>
        c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
    );
    expect(ankanSprites).toHaveLength(8);
    // Bottom melds have larger y than top melds
    const layout = renderer.getLayout()!;
    const bottomAnkan = ankanSprites
      .filter((s) => s.y > layout.cy)
      .sort((a, b) => a.x - b.x);
    const topAnkan = ankanSprites
      .filter((s) => s.y < layout.cy)
      .sort((a, b) => a.x - b.x);
    expect(bottomAnkan.map((s) => s.texture)).toEqual([
      spy.laidBackTexture,
      spy.laidBackTexture,
      spy.laidTextures.get(31)!,
      spy.laidBackTexture,
    ]);
    expect(topAnkan.map((s) => s.texture)).toEqual([
      spy.laidBackTexture,
      spy.laidBackTexture,
      spy.laidBackTexture,
      spy.laidBackTexture,
    ]);

    // 3. Reconnect snapshot restores identical meld facedown coordinates and textures across all 4 seats
    const fullSnap = makeSnapshot();
    fullSnap.player_view!.seats[0].melds = [
      { Pon: { tile: 27, from_seat: "North", seq: 20 } },
    ];
    fullSnap.player_view!.seats[1].melds = [
      { AddedKong: { tile: 14, from_seat: "East", seq: 21 } },
    ];
    fullSnap.player_view!.seats[2].melds = [
      { ExposedKong: { tile: 22, from_seat: "South", seq: 22 } },
    ];
    fullSnap.player_view!.seats[3].melds = [
      { Pon: { tile: 5, from_seat: "East", seq: 23 } },
    ];
    renderer.render({
      snapshot: fullSnap,
      pendingAddedKong: null,
      inputLocked: false,
    });
    const liveSignature = (stage.children[4] as Container).children
      .filter(
        (c): c is Sprite =>
          c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
      )
      .map((s) => ({
        x: Math.round(s.x * 100) / 100,
        y: Math.round(s.y * 100) / 100,
        isBack: s.texture === spy.laidBackTexture,
      }));

    const reconnectStage = new Container();
    const reconnectRenderer = new TableSceneRenderer(reconnectStage, spy.atlas, {
      onDiscard: vi.fn(),
    });
    reconnectRenderer.resize(1280, 720);
    reconnectRenderer.render({
      snapshot: structuredClone(fullSnap),
      pendingAddedKong: null,
      inputLocked: false,
    });
    const reconnectSignature = (reconnectStage.children[4] as Container).children
      .filter(
        (c): c is Sprite =>
          c instanceof Sprite && c.texture !== spy.atlas.shadowTexture,
      )
      .map((s) => ({
        x: Math.round(s.x * 100) / 100,
        y: Math.round(s.y * 100) / 100,
        isBack: s.texture === spy.laidBackTexture,
      }));
    expect(reconnectSignature).toEqual(liveSignature);
    // Exactly 1 facedown source marker per meld across all 4 seats (4 total)
    expect(liveSignature.filter((s) => s.isBack)).toHaveLength(4);

    reconnectRenderer.destroy();
    renderer.destroy();
    spy.atlas.destroy();
  });
});
