import { describe, expect, it } from "vitest";
import { computeQuickEmoteDockRect } from "./banterLayout";
import {
  computeBottomRiverSlotPoint,
  computeCenterSealEdgeBars,
  computeCenterSealLayout,
  computeOpponentHandSlots,
  computeRiverRowPlacements,
  computeRiverSlotPoint,
  computeSeatBadgeLayout,
  computeSeatCardAvatarSize,
  computeTableLayout,
  computeViewerHandSlots,
  type Rect,
} from "./layout";
import {
  ADR_0013_VIEWPORT_MATRIX,
  ADR_0017_SAFE_AREA_VIEWPORT_MATRIX,
  computeBottomMeldRect,
  computeTestMeldSpan,
  rectsOverlap,
  VIEWER_MELD_SCENARIOS,
} from "./testFixtures";

function expectInsideBounds(rect: Rect, width: number, height: number): void {
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width);
  expect(rect.y + rect.height).toBeLessThanOrEqual(height);
}

function expectRectContains(outer: Rect, inner: Rect): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
}

describe("Cross-column enlarged theater computeTableLayout (ADR-0013)", () => {
  it.each(ADR_0013_VIEWPORT_MATRIX)(
    "produces enlarged, capped, zero-overlap layout on $name ($width x $height)",
    ({ width, height, wide, minHandW, minRiverW, minMeldW }) => {
      const layout = computeTableLayout(width, height);

      expect(layout.isWide).toBe(wide);
      expect(layout.handTileW).toBeGreaterThanOrEqual(minHandW);
      expect(layout.handTileW).toBeLessThanOrEqual(88);
      expect(layout.handTileH).toBeGreaterThan(layout.handTileW);
      expect(layout.riverTileW).toBeGreaterThanOrEqual(minRiverW);
      expect(layout.riverTileW).toBeLessThanOrEqual(46);
      expect(layout.riverTileH).toBeGreaterThan(layout.riverTileW);
      expect(layout.meldTileW).toBeGreaterThanOrEqual(minMeldW);
      expect(layout.meldTileW).toBeLessThanOrEqual(38);
      expect(layout.meldTileH).toBeGreaterThan(layout.meldTileW);

      // Three theater regions + top floating capsule safe areas stay in bounds and pairwise disjoint
      const theaterColumns = [
        layout.leftWing,
        layout.centerStage,
        layout.rightWing,
        layout.topLeftSafeRect,
        layout.topRightSafeRect,
      ];
      for (const zone of theaterColumns) {
        expectInsideBounds(zone, width, height);
        expect(zone.width).toBeGreaterThan(0);
        expect(zone.height).toBeGreaterThan(0);
      }
      for (let i = 0; i < theaterColumns.length; i += 1) {
        for (let j = i + 1; j < theaterColumns.length; j += 1) {
          expect(rectsOverlap(theaterColumns[i], theaterColumns[j])).toBe(false);
        }
      }

      if (wide) {
        expect(layout.leftWing.x + layout.leftWing.width).toBeLessThan(layout.centerStage.x);
        expect(layout.centerStage.x + layout.centerStage.width).toBeLessThan(layout.rightWing.x);
        expect(layout.riverGrid.top.perLine).toBe(10);
        expect(layout.riverGrid.bottom.perLine).toBe(10);
        const expectedSidePerLine = layout.isShortLandscape ? 5 : 6;
        expect(layout.riverGrid.left.perLine).toBe(expectedSidePerLine);
        expect(layout.riverGrid.right.perLine).toBe(expectedSidePerLine);
        expect(layout.riverGrid.left.maxLines).toBe(2);
        expect(layout.riverGrid.right.maxLines).toBe(2);

        // Compact bottom-left 自家 badge width (126..156 desktop, 90..112 short landscape)
        if (layout.isShortLandscape) {
          expect(layout.badges.bottom.width).toBeGreaterThanOrEqual(90);
          expect(layout.badges.bottom.width).toBeLessThanOrEqual(112);
        } else {
          expect(layout.badges.bottom.width).toBeGreaterThanOrEqual(126);
          expect(layout.badges.bottom.width).toBeLessThanOrEqual(156);
        }
      } else {
        expect(layout.riverGrid.top.perLine).toBeGreaterThanOrEqual(4);
        expect(layout.riverGrid.bottom.perLine).toBeGreaterThanOrEqual(4);
        expect(layout.riverGrid.left.perLine).toBeGreaterThanOrEqual(4);
        expect(layout.riverGrid.right.perLine).toBeGreaterThanOrEqual(4);
      }

      // Ultra-flat rounded pill center seal
      expectInsideBounds(layout.centerSeal, width, height);
      expect(layout.centerSeal.width).toBeGreaterThan(layout.centerSeal.height * 2.5);
      expect(layout.centerSeal.height).toBeLessThanOrEqual(36);

      const sealLayout = computeCenterSealLayout(layout.centerSeal);
      expect(sealLayout.pillRadius).toBe(layout.centerSeal.height / 2);
      expect(sealLayout.fontSize).toBeGreaterThanOrEqual(10);
      expect(sealLayout.textMaxWidth).toBeGreaterThanOrEqual(40);
      expect(sealLayout.textY).toBeGreaterThan(layout.centerSeal.y);
      expect(sealLayout.textY).toBeLessThan(layout.centerSeal.y + layout.centerSeal.height);

      // Viewer 13+1 hand + turnBarRect directly above hand
      expectInsideBounds(layout.viewerHandRect, width, height);
      expectInsideBounds(layout.turnBarRect, width, height);
      expect(layout.viewerHandRect.y).toBe(layout.bottomHandY);
      expect(layout.turnBarRect.y + layout.turnBarRect.height).toBeLessThan(
        layout.viewerHandRect.y,
      );
      expect(
        Math.abs(
          layout.turnBarRect.x +
            layout.turnBarRect.width / 2 -
            (layout.viewerHandRect.x + layout.viewerHandRect.width / 2),
        ),
      ).toBeLessThanOrEqual(2);

      if (wide) {
        // Viewer hand crosses out of centerStage into reclaimed bottom corridor while strictly
        // clearing compact bottomBadge on the left and rightWing/QuickEmoteBar on the right
        expect(layout.viewerHandRect.x).toBeGreaterThan(
          layout.badges.bottom.x + layout.badges.bottom.width,
        );
        expect(layout.viewerHandRect.x + layout.viewerHandRect.width).toBeLessThan(
          layout.rightWing.x,
        );

        expectRectContains(layout.centerStage, layout.turnBarRect);
        expectRectContains(layout.centerStage, layout.centerSeal);
        expectRectContains(layout.centerStage, layout.seatCards.top);
        expectRectContains(layout.centerStage, layout.oppHands.top);
        expectRectContains(layout.centerStage, layout.riverTroughs.top);
        expectRectContains(layout.centerStage, layout.riverTroughs.bottom);

        expectRectContains(layout.leftWing, layout.seatCards.left);
        expectRectContains(layout.leftWing, layout.oppHands.left);
        expectRectContains(layout.leftWing, layout.riverTroughs.left);
        expectRectContains(layout.leftWing, layout.badges.bottom);

        expectRectContains(layout.rightWing, layout.seatCards.right);
        expectRectContains(layout.rightWing, layout.oppHands.right);
        expectRectContains(layout.rightWing, layout.riverTroughs.right);
      }

      // River troughs and inner rivers
      const riverSides = ["bottom", "top", "left", "right"] as const;
      for (const side of riverSides) {
        expectInsideBounds(layout.riverTroughs[side], width, height);
        expectRectContains(layout.riverTroughs[side], layout.rivers[side]);
      }

      // Multi-meld 对门 (2-4 melds, up to 4 tiles each): zero overlap with all core regions
      for (const meldCount of [2, 3, 4]) {
        const totalTopMeldW = computeTestMeldSpan(meldCount * 4, meldCount, layout.meldTileW);
        const multiTopMeldRect: Rect = {
          x: layout.melds.top.x - totalTopMeldW,
          y: layout.melds.top.y,
          width: totalTopMeldW,
          height: layout.meldTileH,
        };
        expectInsideBounds(multiTopMeldRect, width, height);
        if (wide) {
          expectRectContains(layout.centerStage, multiTopMeldRect);
        }
        const nonTopMeldBoxes = [
          layout.topLeftSafeRect,
          layout.topRightSafeRect,
          layout.centerSeal,
          layout.turnBarRect,
          layout.viewerHandRect,
          layout.oppHands.top,
          layout.oppHands.left,
          layout.oppHands.right,
          layout.seatCards.top,
          layout.seatCards.right,
          layout.seatCards.left,
          layout.badges.bottom,
          layout.riverTroughs.bottom,
          layout.riverTroughs.top,
          layout.riverTroughs.left,
          layout.riverTroughs.right,
        ];
        for (const box of nonTopMeldBoxes) {
          expect(rectsOverlap(multiTopMeldRect, box)).toBe(false);
        }
      }
    },
  );

  it("maintains strict in-bounds and zero-overlap across all viewports for 0..4 viewer melds (pons and kongs)", () => {
    for (const vp of ADR_0013_VIEWPORT_MATRIX) {
      for (const scenario of VIEWER_MELD_SCENARIOS) {
        const {
          bottomMeldTileCount,
          bottomMeldGroupCount,
          viewerClosedCount,
          viewerHasDrawn,
        } = scenario.options;
        const layout = computeTableLayout(vp.width, vp.height, scenario.options);
        const tag = `${vp.name} / ${scenario.label}`;

        expect(layout.handTileW, `${tag} handTileW cap`).toBeLessThanOrEqual(88);
        expect(layout.riverTileW, `${tag} riverTileW cap`).toBeLessThanOrEqual(46);
        expect(layout.meldTileW, `${tag} meldTileW cap`).toBeLessThanOrEqual(38);
        // Table center `cx` stays centered on the table regardless of viewer melds so feltBackdrop spotlight never drifts
        expect(layout.cx, `${tag} cx stays at table center`).toBe(
          Math.round(layout.centerStage.x + layout.centerStage.width / 2),
        );

        // Viewer hand slots align pixel-for-pixel with viewerHandRect
        const handSlots = computeViewerHandSlots(layout, viewerClosedCount, viewerHasDrawn);
        expect(handSlots.closed).toHaveLength(viewerClosedCount);
        expect(handSlots.closed[0].x, `${tag} first hand tile x`).toBe(layout.viewerHandRect.x);
        const lastTile = handSlots.drawn ?? handSlots.closed[handSlots.closed.length - 1];
        expect(lastTile.x + lastTile.width, `${tag} last hand tile right`).toBe(
          layout.viewerHandRect.x + layout.viewerHandRect.width,
        );

        const sampleMeldW = computeTestMeldSpan(3, 1, layout.meldTileW);
        const coreBoxes: Array<[string, Rect]> = [
          ["topLeftSafe", layout.topLeftSafeRect],
          ["topRightSafe", layout.topRightSafeRect],
          ["centerSeal", layout.centerSeal],
          ["turnBar", layout.turnBarRect],
          ["viewerHand", layout.viewerHandRect],
          ["oppTop", layout.oppHands.top],
          ["oppLeft", layout.oppHands.left],
          ["oppRight", layout.oppHands.right],
          ["seatCardTop", layout.seatCards.top],
          ["seatCardRight", layout.seatCards.right],
          ["seatCardLeft", layout.seatCards.left],
          ["badgeBottom", layout.badges.bottom],
          ["troughBottom", layout.riverTroughs.bottom],
          ["troughTop", layout.riverTroughs.top],
          ["troughLeft", layout.riverTroughs.left],
          ["troughRight", layout.riverTroughs.right],
          [
            "topMeld",
            {
              x: layout.melds.top.x - sampleMeldW,
              y: layout.melds.top.y,
              width: sampleMeldW,
              height: layout.meldTileH,
            },
          ],
          [
            "leftMeld",
            {
              x: layout.melds.left.x,
              y: layout.melds.left.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
          [
            "rightMeld",
            {
              x: layout.melds.right.x - layout.meldTileH,
              y: layout.melds.right.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
        ];

        if (vp.wide) {
          // Landscape QuickEmoteBar sits inside rightWing and must never overlap any core region
          coreBoxes.push(["quickEmoteDock", computeQuickEmoteDockRect(layout)]);
        }

        const bottomMeldRect = computeBottomMeldRect(
          layout,
          bottomMeldTileCount,
          bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          coreBoxes.push(["bottomMelds", bottomMeldRect]);
          if (vp.wide) {
            expect(
              layout.viewerHandRect.x + layout.viewerHandRect.width,
              `${tag} viewerHand strictly left of bottomMelds`,
            ).toBeLessThan(bottomMeldRect.x);
            expect(
              bottomMeldRect.x + bottomMeldRect.width,
              `${tag} bottomMelds strictly left of rightWing`,
            ).toBeLessThan(layout.rightWing.x);
          }
        }

        for (const [name, box] of coreBoxes) {
          expect(box.x, `${tag}/${name} x>=0`).toBeGreaterThanOrEqual(0);
          expect(box.y, `${tag}/${name} y>=0`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${tag}/${name} right<=w`).toBeLessThanOrEqual(vp.width);
          expect(box.y + box.height, `${tag}/${name} bottom<=h`).toBeLessThanOrEqual(vp.height);
        }

        for (let i = 0; i < coreBoxes.length; i += 1) {
          for (let j = i + 1; j < coreBoxes.length; j += 1) {
            expect(
              rectsOverlap(coreBoxes[i][1], coreBoxes[j][1]),
              `${tag}: ${coreBoxes[i][0]} overlaps ${coreBoxes[j][0]}`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it("reclaims horizontal width beyond centerStage for 14-tile viewer hand on wide screens", () => {
    const mbp = computeTableLayout(1512, 982);
    expect(mbp.handTileW).toBe(74);
    expect(mbp.handTileH).toBe(100);
    expect(mbp.riverTileW).toBe(46);
    expect(mbp.riverTileH).toBe(62);
    expect(mbp.meldTileW).toBe(38);
    expect(mbp.meldTileH).toBe(51);
    // 14 enlarged tiles exceed centerStage width and gracefully span the reclaimed bottom corridor
    expect(mbp.viewerHandRect.width).toBeGreaterThan(mbp.centerStage.width);
    expect(mbp.viewerHandRect.x).toBeGreaterThan(mbp.badges.bottom.x + mbp.badges.bottom.width);
    expect(mbp.viewerHandRect.x + mbp.viewerHandRect.width).toBeLessThan(mbp.rightWing.x);

    const mba = computeTableLayout(1470, 956);
    expect(mba.handTileW).toBe(71);
    expect(mba.handTileH).toBe(96);
    expect(mba.riverTileW).toBe(46);
    expect(mba.riverTileH).toBe(62);

    const iphone13 = computeTableLayout(844, 390);
    expect(iphone13.handTileW).toBeGreaterThanOrEqual(41);
    const iphone17 = computeTableLayout(874, 402);
    expect(iphone17.handTileW).toBeGreaterThanOrEqual(43);
  });

  it("computes 10-per-row vertical and 2-column side river slot coordinates with exact ghost preview parity", () => {
    const layout = computeTableLayout(1440, 900);

    expect(layout.riverGrid.bottom.perLine).toBe(10);
    expect(layout.riverGrid.top.perLine).toBe(10);
    expect(layout.riverGrid.left).toEqual({ perLine: 6, maxLines: 2 });
    expect(layout.riverGrid.right).toEqual({ perLine: 6, maxLines: 2 });

    // Bottom 10-per-row slots (indices 0..19)
    const p0 = computeBottomRiverSlotPoint(layout, 0);
    const p1 = computeBottomRiverSlotPoint(layout, 1);
    const p9 = computeBottomRiverSlotPoint(layout, 9);
    const p10 = computeBottomRiverSlotPoint(layout, 10);

    expect(p0.x).toBe(layout.rivers.bottom.x + layout.riverTileW / 2);
    expect(p0.y).toBe(layout.rivers.bottom.y + layout.riverTileH / 2);
    expect(p1.x - p0.x).toBe(layout.riverTileW + layout.riverGap);
    expect(p1.y).toBe(p0.y);
    expect(p9.x + layout.riverTileW / 2).toBe(
      layout.rivers.bottom.x + layout.rivers.bottom.width,
    );
    expect(p10.x).toBe(p0.x);
    expect(p10.y - p0.y).toBe(layout.riverTileH + layout.riverGap);

    expect(computeBottomRiverSlotPoint(layout, 13)).toEqual({
      x: computeRiverSlotPoint(layout, "bottom", 13).x,
      y: computeRiverSlotPoint(layout, "bottom", 13).y,
    });

    // Side 6-per-col, 2-col slots (indices 0..11) on desktop
    const l0 = computeRiverSlotPoint(layout, "left", 0);
    const l5 = computeRiverSlotPoint(layout, "left", 5);
    const l6 = computeRiverSlotPoint(layout, "left", 6);
    expect(l0.x).toBe(l5.x);
    expect(l5.y - l0.y).toBe(5 * (layout.riverTileW + layout.riverGap));
    expect(l6.y).toBe(l0.y);
    expect(l0.x - l6.x).toBe(layout.riverTileH + layout.riverGap);

    const expectedRotations = {
      bottom: 0,
      top: Math.PI,
      left: Math.PI / 2,
      right: -Math.PI / 2,
    } as const;

    for (const side of ["bottom", "top", "left", "right"] as const) {
      const rect = layout.rivers[side];
      const grid = layout.riverGrid[side];
      const horizontal = side === "bottom" || side === "top";
      const halfW = (horizontal ? layout.riverTileW : layout.riverTileH) / 2;
      const halfH = (horizontal ? layout.riverTileH : layout.riverTileW) / 2;
      const maxIndex = grid.perLine * grid.maxLines - 1;
      for (const idx of [0, grid.perLine - 1, grid.perLine, maxIndex]) {
        const pt = computeRiverSlotPoint(layout, side, idx);
        expect(pt.rotation).toBe(expectedRotations[side]);
        expect(pt.x - halfW).toBeGreaterThanOrEqual(rect.x - 0.001);
        expect(pt.x + halfW).toBeLessThanOrEqual(rect.x + rect.width + 0.001);
        expect(pt.y - halfH).toBeGreaterThanOrEqual(rect.y - 0.001);
        expect(pt.y + halfH).toBeLessThanOrEqual(rect.y + rect.height + 0.001);
      }
    }

    // Short landscape uses 5-per-col, 2-col side rivers
    const shortLayout = computeTableLayout(844, 390);
    expect(shortLayout.riverGrid.left).toEqual({ perLine: 5, maxLines: 2 });
    expect(shortLayout.riverGrid.right).toEqual({ perLine: 5, maxLines: 2 });
  });

  it("places sideways baoting river tiles rotated 90 degrees without overlapping or overflowing river bounds across all 4 seats", () => {
    const expectedSidewaysRotations = {
      bottom: -Math.PI / 2,
      top: Math.PI / 2,
      left: 0,
      right: Math.PI,
    } as const;

    for (const [w, h] of [
      [1280, 720],
      [844, 390],
      [390, 844],
    ] as const) {
      const layout = computeTableLayout(w, h);
      for (const side of ["bottom", "top", "left", "right"] as const) {
        const rect = layout.rivers[side];
        const perLine = layout.riverGrid[side].perLine;

        // No sideways tile -> exact match with computeRiverSlotPoint
        const normalRow = computeRiverRowPlacements(layout, side, 0, perLine, null);
        expect(normalRow).toHaveLength(perLine);
        normalRow.forEach((slot, idx) => {
          const base = computeRiverSlotPoint(layout, side, idx);
          expect(slot.x).toBeCloseTo(base.x, 4);
          expect(slot.y).toBeCloseTo(base.y, 4);
          expect(slot.rotation).toBeCloseTo(base.rotation, 4);
          expect(slot.isSideways).toBe(false);
        });

        // Both partial row and full perLine row with a sideways tile stay strictly inside rect with zero overlap
        for (const count of [Math.min(3, perLine), perLine]) {
          const sidewaysIdx = Math.min(1, count - 1);
          const placed = computeRiverRowPlacements(layout, side, 0, count, sidewaysIdx);
          expect(placed).toHaveLength(count);
          expect(placed[sidewaysIdx].isSideways).toBe(true);
          expect(placed[sidewaysIdx].rotation).toBeCloseTo(
            expectedSidewaysRotations[side],
            4,
          );

          const boxes = placed.map((p) => {
            const verticalSprite = Math.abs(Math.cos(p.rotation)) > 0.5;
            const bw = verticalSprite ? p.tileW : p.tileH;
            const bh = verticalSprite ? p.tileH : p.tileW;
            return {
              x: p.x - bw / 2,
              y: p.y - bh / 2,
              width: bw,
              height: bh,
            };
          });

          for (const box of boxes) {
            expect(box.x).toBeGreaterThanOrEqual(rect.x - 0.5);
            expect(box.x + box.width).toBeLessThanOrEqual(rect.x + rect.width + 0.5);
            expect(box.y).toBeGreaterThanOrEqual(rect.y - 0.5);
            expect(box.y + box.height).toBeLessThanOrEqual(rect.y + rect.height + 0.5);
          }

          for (let i = 0; i < boxes.length - 1; i += 1) {
            const a = boxes[i];
            const b = boxes[i + 1];
            const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
            const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
            expect(overlapX > 0.5 && overlapY > 0.5).toBe(false);
          }
        }
      }
    }
  });

  it("computes opponent hand slots and viewer 13+1 hand slots inside layout bounds", () => {
    const layout = computeTableLayout(1280, 720);

    for (const side of ["top", "left", "right"] as const) {
      const slots = computeOpponentHandSlots(layout, side, 14);
      expect(slots).toHaveLength(14);
      const rect = layout.oppHands[side];
      for (const s of slots) {
        const boxW = side === "top" ? s.width : s.height;
        const boxH = side === "top" ? s.height : s.width;
        expect(s.x - boxW / 2).toBeGreaterThanOrEqual(rect.x - 0.001);
        expect(s.x + boxW / 2).toBeLessThanOrEqual(rect.x + rect.width + 0.001);
        expect(s.y - boxH / 2).toBeGreaterThanOrEqual(rect.y - 0.001);
        expect(s.y + boxH / 2).toBeLessThanOrEqual(rect.y + rect.height + 0.001);
      }
    }

    const fullHand = computeViewerHandSlots(layout, 13, true);
    expect(fullHand.closed).toHaveLength(13);
    expect(fullHand.drawn).not.toBeNull();
    expect(fullHand.closed[0].x).toBe(layout.viewerHandRect.x);
    expect(fullHand.closed[0].y).toBe(layout.viewerHandRect.y);
    expect(fullHand.drawn!.x - (fullHand.closed[12].x + fullHand.closed[12].width)).toBe(
      layout.drawnGap,
    );
    expect(fullHand.drawn!.x + fullHand.drawn!.width).toBe(
      layout.viewerHandRect.x + layout.viewerHandRect.width,
    );
  });

  it("computes four-way edge glow bars strictly inside the ultra-flat pill centerSeal", () => {
    const layout = computeTableLayout(1440, 900);
    const seal = layout.centerSeal;
    const cx = seal.x + seal.width / 2;
    const cy = seal.y + seal.height / 2;

    const bars = computeCenterSealEdgeBars(seal);

    // Top = 对门, Bottom = 自家, Left = 上家, Right = 下家
    expect(bars.top.rect.y + bars.top.rect.height / 2).toBeLessThan(cy);
    expect(bars.bottom.rect.y + bars.bottom.rect.height / 2).toBeGreaterThan(cy);
    expect(bars.left.rect.x + bars.left.rect.width / 2).toBeLessThan(cx);
    expect(bars.right.rect.x + bars.right.rect.width / 2).toBeGreaterThan(cx);

    for (const slot of ["top", "bottom", "left", "right"] as const) {
      const bar = bars[slot];
      expect(bar.slot).toBe(slot);
      expectRectContains(seal, bar.rect);
      expectRectContains(seal, bar.activeRect);
      expect(
        bar.activeRect.width * bar.activeRect.height,
      ).toBeGreaterThan(bar.rect.width * bar.rect.height);
    }
  });

  it("computes seat badge pill, dealer chip, and clamped name-width metrics inside badge bounds", () => {
    const standardRect: Rect = { x: 20, y: 40, width: 180, height: 28 };
    const dealerMetrics = computeSeatBadgeLayout(standardRect, true, 36);
    expect(dealerMetrics.compact).toBe(false);
    expect(dealerMetrics.padX).toBe(7);
    expect(dealerMetrics.padY).toBe(4);
    expect(dealerMetrics.pillH).toBe(20);
    expect(dealerMetrics.rolePillW).toBe(32);
    expect(dealerMetrics.dealerPillW).toBe(19);
    expect(dealerMetrics.scoreGap).toBe(5);
    expectRectContains(standardRect, dealerMetrics.rolePillRect);
    expect(dealerMetrics.dealerPillRect).not.toBeNull();
    expectRectContains(standardRect, dealerMetrics.dealerPillRect!);
    expect(rectsOverlap(dealerMetrics.rolePillRect, dealerMetrics.dealerPillRect!)).toBe(
      false,
    );
    expect(dealerMetrics.nameStartX).toBeGreaterThan(
      dealerMetrics.dealerPillRect!.x + dealerMetrics.dealerPillRect!.width,
    );
    expect(dealerMetrics.nameMaxW).toBe(
      dealerMetrics.scoreRightX - 36 - dealerMetrics.scoreGap - dealerMetrics.nameStartX,
    );

    const compactRect: Rect = { x: 10, y: 12, width: 96, height: 20 };
    const compactNonDealer = computeSeatBadgeLayout(compactRect, false, 120);
    expect(compactNonDealer.compact).toBe(true);
    expect(compactNonDealer.dealerPillRect).toBeNull();
    expect(compactNonDealer.baotingPillRect).toBeNull();
    expect(compactNonDealer.rolePillW).toBe(24);
    expect(compactNonDealer.nameMaxW).toBe(8);
    expectRectContains(compactRect, compactNonDealer.rolePillRect);

    const baotingDealer = computeSeatBadgeLayout(standardRect, true, 36, true);
    expect(baotingDealer.baotingPillRect).not.toBeNull();
    expectRectContains(standardRect, baotingDealer.baotingPillRect!);
    expect(
      rectsOverlap(baotingDealer.dealerPillRect!, baotingDealer.baotingPillRect!),
    ).toBe(false);
    expect(baotingDealer.nameStartX).toBeGreaterThan(
      baotingDealer.baotingPillRect!.x + baotingDealer.baotingPillRect!.width,
    );
  });

  it("enforces symmetric safe-area containment, bottom anti-touch buffer, hand width protection, and zero overlap across ADR-0017 matrix x 0..4 melds", () => {
    for (const vp of ADR_0017_SAFE_AREA_VIEWPORT_MATRIX) {
      const safeSide = Math.max(vp.safeArea.left, vp.safeArea.right);
      const expectedBottomSafeInset =
        vp.safeArea.bottom > 0 ? vp.safeArea.bottom + 10 : 0;

      // Baseline 0-meld checks: handTileW protection & symmetric margins
      const baseLayout = computeTableLayout(vp.width, vp.height, {
        safeArea: vp.safeArea,
      });
      expect(baseLayout.width, `${vp.name} physical width`).toBe(vp.width);
      expect(baseLayout.height, `${vp.name} physical height`).toBe(vp.height);
      expect(baseLayout.safeContentRect, `${vp.name} safeContentRect`).toEqual({
        x: safeSide,
        y: vp.safeArea.top,
        width: vp.width - safeSide * 2,
        height: vp.height - vp.safeArea.top - expectedBottomSafeInset,
      });
      if (vp.wide) {
        expect(baseLayout.cx, `${vp.name} physical center cx`).toBe(
          Math.round(vp.width / 2),
        );
        // Symmetric horizontal margins even for asymmetric left-only/right-only safe area
        expect(
          baseLayout.leftWing.x,
          `${vp.name} symmetric left margin`,
        ).toBe(vp.width - (baseLayout.rightWing.x + baseLayout.rightWing.width));
        expect(
          baseLayout.topLeftSafeRect.x,
          `${vp.name} top HUD capsules aligned symmetrically with wings`,
        ).toBe(baseLayout.leftWing.x);
        expect(
          vp.width -
            (baseLayout.topRightSafeRect.x + baseLayout.topRightSafeRect.width),
          `${vp.name} top-right HUD capsule aligned symmetrically with right wing`,
        ).toBe(baseLayout.leftWing.x);
      }
      if (vp.minHandW !== undefined) {
        expect(
          baseLayout.handTileW,
          `${vp.name} handTileW >= ${vp.minHandW}`,
        ).toBeGreaterThanOrEqual(vp.minHandW);
      }

      for (const scenario of VIEWER_MELD_SCENARIOS) {
        const { bottomMeldTileCount, bottomMeldGroupCount } = scenario.options;
        const layout = computeTableLayout(vp.width, vp.height, {
          ...scenario.options,
          safeArea: vp.safeArea,
        });
        const tag = `${vp.name} / ${scenario.label}`;

        if (vp.wide) {
          expect(layout.cx, `${tag} cx centered`).toBe(Math.round(vp.width / 2));
        }

        if (vp.safeArea.bottom > 0) {
          const maxBottomY = vp.height - (vp.safeArea.bottom + 10);
          expect(layout.bottomPad, `${tag} bottomPad`).toBe(vp.safeArea.bottom + 10);
          expect(
            layout.viewerHandRect.y + layout.viewerHandRect.height,
            `${tag} viewerHand above bottom touch buffer`,
          ).toBeLessThanOrEqual(maxBottomY);
          expect(
            layout.badges.bottom.y + layout.badges.bottom.height,
            `${tag} bottomBadge above bottom touch buffer`,
          ).toBeLessThanOrEqual(maxBottomY);
          expect(
            layout.melds.bottom.y + layout.meldTileH,
            `${tag} bottomMeld anchor above bottom touch buffer`,
          ).toBeLessThanOrEqual(maxBottomY);
        }

        const sampleMeldW = computeTestMeldSpan(3, 1, layout.meldTileW);
        const coreBoxes: Array<[string, Rect]> = [
          ["topLeftSafe", layout.topLeftSafeRect],
          ["topRightSafe", layout.topRightSafeRect],
          ["centerSeal", layout.centerSeal],
          ["turnBar", layout.turnBarRect],
          ["viewerHand", layout.viewerHandRect],
          ["oppTop", layout.oppHands.top],
          ["oppLeft", layout.oppHands.left],
          ["oppRight", layout.oppHands.right],
          ["seatCardTop", layout.seatCards.top],
          ["seatCardRight", layout.seatCards.right],
          ["seatCardLeft", layout.seatCards.left],
          ["badgeBottom", layout.badges.bottom],
          ["troughBottom", layout.riverTroughs.bottom],
          ["troughTop", layout.riverTroughs.top],
          ["troughLeft", layout.riverTroughs.left],
          ["troughRight", layout.riverTroughs.right],
          [
            "topMeld",
            {
              x: layout.melds.top.x - sampleMeldW,
              y: layout.melds.top.y,
              width: sampleMeldW,
              height: layout.meldTileH,
            },
          ],
          [
            "leftMeld",
            {
              x: layout.melds.left.x,
              y: layout.melds.left.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
          [
            "rightMeld",
            {
              x: layout.melds.right.x - layout.meldTileH,
              y: layout.melds.right.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
        ];

        if (vp.wide) {
          coreBoxes.push(["quickEmoteDock", computeQuickEmoteDockRect(layout)]);
        }

        const bottomMeldRect = computeBottomMeldRect(
          layout,
          bottomMeldTileCount,
          bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          coreBoxes.push(["bottomMelds", bottomMeldRect]);
        }

        for (const [name, box] of coreBoxes) {
          expect(box.x, `${tag}/${name} inside safe left`).toBeGreaterThanOrEqual(
            layout.safeContentRect.x,
          );
          expect(box.y, `${tag}/${name} inside safe top`).toBeGreaterThanOrEqual(
            layout.safeContentRect.y,
          );
          expect(
            box.x + box.width,
            `${tag}/${name} inside safe right`,
          ).toBeLessThanOrEqual(
            layout.safeContentRect.x + layout.safeContentRect.width,
          );
          expect(
            box.y + box.height,
            `${tag}/${name} inside safe bottom`,
          ).toBeLessThanOrEqual(
            layout.safeContentRect.y + layout.safeContentRect.height,
          );
        }

        for (let i = 0; i < coreBoxes.length; i += 1) {
          for (let j = i + 1; j < coreBoxes.length; j += 1) {
            expect(
              rectsOverlap(coreBoxes[i][1], coreBoxes[j][1]),
              `${tag}: ${coreBoxes[i][0]} overlaps ${coreBoxes[j][0]}`,
            ).toBe(false);
          }
        }
      }
    }

    // Asymmetric left-only and right-only safe areas produce identical symmetric geometry
    const leftOnly = computeTableLayout(874, 402, {
      safeArea: { top: 0, right: 0, bottom: 21, left: 59 },
    });
    const rightOnly = computeTableLayout(874, 402, {
      safeArea: { top: 0, right: 59, bottom: 21, left: 0 },
    });
    expect(leftOnly.leftWing).toEqual(rightOnly.leftWing);
    expect(leftOnly.rightWing).toEqual(rightOnly.rightWing);
    expect(leftOnly.centerStage).toEqual(rightOnly.centerStage);
    expect(leftOnly.viewerHandRect).toEqual(rightOnly.viewerHandRect);
    expect(leftOnly.cx).toBe(437);
  });

  it("exposes single-sourced floatingTopBanner geometry clearing top capsules and safeContentRect", () => {
    // Wide desktop: sits on top capsule row centered at cx and strictly clears topLeft/topRight capsules
    const desktop = computeTableLayout(1512, 982);
    expect(desktop.floatingTopBanner.centerX).toBe(desktop.cx);
    expect(desktop.floatingTopBanner.top).toBe(desktop.topLeftSafeRect.y);
    const desktopHalfW = desktop.floatingTopBanner.maxWidth / 2;
    expect(desktop.floatingTopBanner.centerX - desktopHalfW).toBeGreaterThanOrEqual(
      desktop.topLeftSafeRect.x + desktop.topLeftSafeRect.width + 8,
    );
    expect(desktop.floatingTopBanner.centerX + desktopHalfW).toBeLessThanOrEqual(
      desktop.topRightSafeRect.x - 8,
    );
    expect(desktop.floatingTopBanner.maxWidth).toBeLessThanOrEqual(520);

    // iPhone 17 PWA landscape: wide with symmetric safe area; if centered room >= 180 sits on top row, otherwise drops below
    const iphone17 = computeTableLayout(874, 402, {
      safeArea: { top: 0, right: 59, bottom: 21, left: 59 },
    });
    expect(iphone17.floatingTopBanner.centerX).toBe(iphone17.cx);
    expect(iphone17.floatingTopBanner.maxWidth).toBeLessThanOrEqual(
      iphone17.safeContentRect.width,
    );
    const iphoneBannerRect: Rect = {
      x: iphone17.floatingTopBanner.centerX - iphone17.floatingTopBanner.maxWidth / 2,
      y: iphone17.floatingTopBanner.top,
      width: iphone17.floatingTopBanner.maxWidth,
      height: 20,
    };
    expect(rectsOverlap(iphoneBannerRect, iphone17.topLeftSafeRect)).toBe(false);
    expect(rectsOverlap(iphoneBannerRect, iphone17.topRightSafeRect)).toBe(false);

    // Narrow portrait with top safe area: drops strictly below top capsules and stays inside safeContentRect
    const portrait = computeTableLayout(390, 844, {
      safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
    });
    expect(portrait.floatingTopBanner.centerX).toBe(portrait.cx);
    expect(portrait.floatingTopBanner.top).toBe(
      portrait.topLeftSafeRect.y + portrait.topLeftSafeRect.height + 6,
    );
    expect(portrait.floatingTopBanner.maxWidth).toBeLessThanOrEqual(
      portrait.safeContentRect.width - 16,
    );
  });

  it("compresses oppHandTileW/topBandH and troughPadY under isTightVertical before shrinking handTileW, and applies vertical-floor fallback on ultra-short viewports", () => {
    const pwa = computeTableLayout(844, 390, {
      safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
    });
    const safari = computeTableLayout(844, 325, {
      safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
    });

    // Tight-vertical Safari compresses opposite hand band and discard trough vertical pad while keeping handTileW >= 37
    expect(safari.handTileW).toBeGreaterThanOrEqual(37);
    expect(safari.oppHandTileW).toBeLessThan(pwa.oppHandTileW);
    expect(safari.seatCards.top.height).toBeLessThan(pwa.seatCards.top.height);
    const pwaTroughPadY = (pwa.riverTroughs.top.height - pwa.rivers.top.height) / 2;
    const safariTroughPadY =
      (safari.riverTroughs.top.height - safari.rivers.top.height) / 2;
    expect(safariTroughPadY).toBeLessThan(pwaTroughPadY);

    // Ultra-short tight-vertical safe-area viewports across 0..4 melds: zero overlap & strict safe-area containment
    const ultraShortCases = [
      {
        name: "ultra-short 844x280 safe-area",
        width: 844,
        height: 280,
        safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
      },
      {
        name: "short landscape with top inset 844x310",
        width: 844,
        height: 310,
        safeArea: { top: 20, right: 47, bottom: 21, left: 47 },
      },
      {
        name: "extreme vertical-floor 844x280 with top+bottom inset",
        width: 844,
        height: 280,
        safeArea: { top: 20, right: 47, bottom: 21, left: 47 },
      },
    ];

    for (const vp of ultraShortCases) {
      for (const scenario of VIEWER_MELD_SCENARIOS) {
        const { bottomMeldTileCount, bottomMeldGroupCount } = scenario.options;
        const layout = computeTableLayout(vp.width, vp.height, {
          ...scenario.options,
          safeArea: vp.safeArea,
        });
        const tag = `${vp.name} / ${scenario.label}`;

        expect(layout.bottomPad, `${tag} bottomPad`).toBe(vp.safeArea.bottom + 10);
        const sampleMeldW = computeTestMeldSpan(3, 1, layout.meldTileW);
        const coreBoxes: Array<[string, Rect]> = [
          ["topLeftSafe", layout.topLeftSafeRect],
          ["topRightSafe", layout.topRightSafeRect],
          ["centerSeal", layout.centerSeal],
          ["turnBar", layout.turnBarRect],
          ["viewerHand", layout.viewerHandRect],
          ["oppTop", layout.oppHands.top],
          ["oppLeft", layout.oppHands.left],
          ["oppRight", layout.oppHands.right],
          ["seatCardTop", layout.seatCards.top],
          ["seatCardRight", layout.seatCards.right],
          ["seatCardLeft", layout.seatCards.left],
          ["badgeBottom", layout.badges.bottom],
          ["troughBottom", layout.riverTroughs.bottom],
          ["troughTop", layout.riverTroughs.top],
          ["troughLeft", layout.riverTroughs.left],
          ["troughRight", layout.riverTroughs.right],
          ["quickEmoteDock", computeQuickEmoteDockRect(layout)],
          [
            "topMeld",
            {
              x: layout.melds.top.x - sampleMeldW,
              y: layout.melds.top.y,
              width: sampleMeldW,
              height: layout.meldTileH,
            },
          ],
          [
            "leftMeld",
            {
              x: layout.melds.left.x,
              y: layout.melds.left.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
          [
            "rightMeld",
            {
              x: layout.melds.right.x - layout.meldTileH,
              y: layout.melds.right.y,
              width: layout.meldTileH,
              height: sampleMeldW,
            },
          ],
        ];
        const bottomMeldRect = computeBottomMeldRect(
          layout,
          bottomMeldTileCount,
          bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          coreBoxes.push(["bottomMelds", bottomMeldRect]);
        }

        for (const [name, box] of coreBoxes) {
          expect(box.x, `${tag}/${name} inside safe left`).toBeGreaterThanOrEqual(
            layout.safeContentRect.x,
          );
          expect(box.y, `${tag}/${name} inside safe top`).toBeGreaterThanOrEqual(
            layout.safeContentRect.y,
          );
          expect(
            box.x + box.width,
            `${tag}/${name} inside safe right`,
          ).toBeLessThanOrEqual(
            layout.safeContentRect.x + layout.safeContentRect.width,
          );
          expect(
            box.y + box.height,
            `${tag}/${name} inside safe bottom`,
          ).toBeLessThanOrEqual(
            layout.safeContentRect.y + layout.safeContentRect.height,
          );
        }

        for (let i = 0; i < coreBoxes.length; i += 1) {
          for (let j = i + 1; j < coreBoxes.length; j += 1) {
            expect(
              rectsOverlap(coreBoxes[i][1], coreBoxes[j][1]),
              `${tag}: ${coreBoxes[i][0]} overlaps ${coreBoxes[j][0]}`,
            ).toBe(false);
          }
        }
      }
    }

    // Extreme vertical-floor viewport triggers proportional handTileW shrink below standard Safari width
    const extremeFloor = computeTableLayout(844, 280, {
      safeArea: { top: 20, right: 47, bottom: 21, left: 47 },
    });
    expect(extremeFloor.handTileW).toBeLessThan(safari.handTileW);
    expect(extremeFloor.handTileW).toBeGreaterThanOrEqual(16);
  });

  it("allocates unified opponent seat cards hitting ADR-0020 target avatar sizes across desktop, mobile landscape, and mobile portrait", () => {
    const slots = ["top", "left", "right"] as const;

    const desktopViewports = [
      { name: "1024x720", width: 1024, height: 720 },
      { name: "1024x768", width: 1024, height: 768 },
      { name: "1280x720", width: 1280, height: 720 },
      { name: "1440x900", width: 1440, height: 900 },
      { name: "1470x956", width: 1470, height: 956 },
      { name: "1512x860", width: 1512, height: 860 },
      { name: "1512x982", width: 1512, height: 982 },
      { name: "1920x1080", width: 1920, height: 1080 },
    ];
    for (const vp of desktopViewports) {
      const layout = computeTableLayout(vp.width, vp.height);
      expect("personaPockets" in layout).toBe(false);
      expect(Object.keys(layout.badges)).toEqual(["bottom"]);
      for (const slot of slots) {
        const avatarPx = computeSeatCardAvatarSize(layout.seatCards[slot]);
        expect(avatarPx, `${vp.name} ${slot} avatar >= 64`).toBeGreaterThanOrEqual(64);
        expect(avatarPx, `${vp.name} ${slot} avatar <= 72`).toBeLessThanOrEqual(72);
      }
    }

    const mobileLandscapeViewports = [
      { name: "844x390 full", width: 844, height: 390, safeArea: undefined },
      {
        name: "844x390 PWA safe-area",
        width: 844,
        height: 390,
        safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
      },
      { name: "874x402 full", width: 874, height: 402, safeArea: undefined },
      {
        name: "874x402 PWA safe-area",
        width: 874,
        height: 402,
        safeArea: { top: 0, right: 59, bottom: 21, left: 59 },
      },
    ];
    for (const vp of mobileLandscapeViewports) {
      const layout = computeTableLayout(vp.width, vp.height, {
        safeArea: vp.safeArea,
      });
      for (const slot of slots) {
        const avatarPx = computeSeatCardAvatarSize(layout.seatCards[slot]);
        expect(avatarPx, `${vp.name} ${slot} avatar >= 44`).toBeGreaterThanOrEqual(44);
        expect(avatarPx, `${vp.name} ${slot} avatar <= 52`).toBeLessThanOrEqual(52);
      }
    }

    const mobilePortraitViewports = [
      { name: "390x844 full", width: 390, height: 844, safeArea: undefined },
      {
        name: "390x844 safe-area",
        width: 390,
        height: 844,
        safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
      },
      { name: "320x568 SE", width: 320, height: 568, safeArea: undefined },
    ];
    for (const vp of mobilePortraitViewports) {
      const layout = computeTableLayout(vp.width, vp.height, {
        safeArea: vp.safeArea,
      });
      for (const slot of slots) {
        const avatarPx = computeSeatCardAvatarSize(layout.seatCards[slot]);
        expect(avatarPx, `${vp.name} ${slot} avatar >= 40`).toBeGreaterThanOrEqual(40);
        expect(avatarPx, `${vp.name} ${slot} avatar <= 48`).toBeLessThanOrEqual(48);
      }
    }
  });
});
