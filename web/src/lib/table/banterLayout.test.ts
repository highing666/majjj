import { describe, expect, it } from "vitest";
import {
  computeBanterBubbleAnchor,
  computeQuickEmoteDockRect,
  computeTableChatDockRect,
  computeTableChatDrawerRect,
  isCompactQuickEmoteDock,
  isCompactTableChatDock,
  rectToPercentStyle,
} from "./banterLayout";
import { computeTableLayout, type Rect } from "./layout";
import {
  ADR_0013_VIEWPORT_MATRIX,
  ADR_0017_SAFE_AREA_VIEWPORT_MATRIX,
  computeBottomMeldRect,
  computeTestMeldSpan,
  rectsOverlap,
  VIEWER_MELD_SCENARIOS,
} from "./testFixtures";
import type { RelativeSlot } from "./viewModel";

describe("banterLayout — comic speech bubble anchors", () => {
  const slots: RelativeSlot[] = ["top", "left", "right", "bottom"];

  it("keeps all bubble anchors inside viewport bounds and strictly clear of viewerHandRect", () => {
    for (const vp of ADR_0013_VIEWPORT_MATRIX) {
      for (const state of VIEWER_MELD_SCENARIOS) {
        const layout = computeTableLayout(vp.width, vp.height, state.options);
        for (const slot of slots) {
          const anchor = computeBanterBubbleAnchor(layout, slot);
          const bubbleRect: Rect = {
            x: anchor.leftPx,
            y: anchor.topPx,
            width: anchor.maxWidthPx,
            height: anchor.maxHeightPx,
          };
          expect(bubbleRect.x, `${vp.name}/${state.label}/${slot} left`).toBeGreaterThanOrEqual(0);
          expect(bubbleRect.y, `${vp.name}/${state.label}/${slot} top`).toBeGreaterThanOrEqual(0);
          expect(
            bubbleRect.x + bubbleRect.width,
            `${vp.name}/${state.label}/${slot} right`,
          ).toBeLessThanOrEqual(vp.width);
          expect(
            bubbleRect.y + bubbleRect.height,
            `${vp.name}/${state.label}/${slot} bottom`,
          ).toBeLessThanOrEqual(vp.height);
          expect(
            rectsOverlap(bubbleRect, layout.viewerHandRect),
            `${vp.name}/${state.label}/${slot} must never cover viewerHandRect`,
          ).toBe(false);
          const ownerRect =
            slot === "bottom" ? layout.badges.bottom : layout.seatCards[slot];
          expect(
            rectsOverlap(bubbleRect, ownerRect),
            `${vp.name}/${state.label}/${slot} must never overlap its own seat card/badge`,
          ).toBe(false);
          if (slot === "top") {
            expect(anchor.tail, `${vp.name}/${state.label} top tail points to top-left avatar`).toBe(
              "top-left",
            );
          }
        }
      }
    }
  });

  it("keeps QuickEmoteBar dock inside viewport bounds and strictly clear of hand, action bar, bottom badge, and bottom melds", () => {
    for (const vp of ADR_0013_VIEWPORT_MATRIX) {
      for (const state of VIEWER_MELD_SCENARIOS) {
        const layout = computeTableLayout(vp.width, vp.height, state.options);
        const dock = computeQuickEmoteDockRect(layout);
        expect(dock.x, `${vp.name}/${state.label} left`).toBeGreaterThanOrEqual(0);
        expect(dock.y, `${vp.name}/${state.label} top`).toBeGreaterThanOrEqual(0);
        expect(dock.x + dock.width, `${vp.name}/${state.label} right`).toBeLessThanOrEqual(
          vp.width,
        );
        expect(dock.y + dock.height, `${vp.name}/${state.label} bottom`).toBeLessThanOrEqual(
          vp.height,
        );
        expect(
          rectsOverlap(dock, layout.viewerHandRect),
          `${vp.name}/${state.label} quick-emote dock must never overlap viewerHandRect`,
        ).toBe(false);
        expect(
          rectsOverlap(dock, layout.turnBarRect),
          `${vp.name}/${state.label} quick-emote dock must never overlap turnBarRect`,
        ).toBe(false);
        expect(
          rectsOverlap(dock, layout.badges.bottom),
          `${vp.name}/${state.label} quick-emote dock must never overlap bottom badge`,
        ).toBe(false);
        const bottomMeldRect = computeBottomMeldRect(
          layout,
          state.options.bottomMeldTileCount,
          state.options.bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          expect(
            rectsOverlap(dock, bottomMeldRect),
            `${vp.name}/${state.label} quick-emote dock must never overlap bottomMelds`,
          ).toBe(false);
        }
      }
    }
  });

  it("single-sources compact quick-emote breakpoint and percentage CSS rect styles", () => {
    const desktop = computeTableLayout(1440, 900);
    const phoneLandscape = computeTableLayout(844, 390);
    const portrait = computeTableLayout(390, 844);

    expect(isCompactQuickEmoteDock(desktop)).toBe(false);
    expect(isCompactQuickEmoteDock(phoneLandscape)).toBe(true);
    expect(isCompactQuickEmoteDock(portrait)).toBe(true);

    const styleWithHeight = rectToPercentStyle(desktop, {
      x: 144,
      y: 90,
      width: 288,
      height: 180,
    });
    expect(styleWithHeight).toBe(
      "left: 10.000%; top: 10.000%; width: 20.000%; height: 20.000%;",
    );

    const styleWithoutHeight = rectToPercentStyle(
      desktop,
      { x: 144, y: 90, width: 288, height: 180 },
      false,
    );
    expect(styleWithoutHeight).toBe(
      "left: 10.000%; top: 10.000%; width: 20.000%;",
    );
  });

  it("keeps speech bubbles and QuickEmoteBar strictly inside symmetric safeContentRect and lifted above bottom touch buffer across ADR-0017 matrix x 0..4 melds", () => {
    for (const vp of ADR_0017_SAFE_AREA_VIEWPORT_MATRIX) {
      for (const state of VIEWER_MELD_SCENARIOS) {
        const layout = computeTableLayout(vp.width, vp.height, {
          ...state.options,
          safeArea: vp.safeArea,
        });
        const tag = `${vp.name}/${state.label}`;
        const safeRight =
          layout.safeContentRect.x + layout.safeContentRect.width;
        const safeBottom =
          layout.safeContentRect.y + layout.safeContentRect.height;

        for (const slot of slots) {
          const anchor = computeBanterBubbleAnchor(layout, slot);
          const bubbleRect: Rect = {
            x: anchor.leftPx,
            y: anchor.topPx,
            width: anchor.maxWidthPx,
            height: anchor.maxHeightPx,
          };
          expect(bubbleRect.x, `${tag}/${slot} safe left`).toBeGreaterThanOrEqual(
            layout.safeContentRect.x,
          );
          expect(bubbleRect.y, `${tag}/${slot} safe top`).toBeGreaterThanOrEqual(
            layout.safeContentRect.y,
          );
          expect(
            bubbleRect.x + bubbleRect.width,
            `${tag}/${slot} safe right`,
          ).toBeLessThanOrEqual(safeRight);
          expect(
            bubbleRect.y + bubbleRect.height,
            `${tag}/${slot} safe bottom`,
          ).toBeLessThanOrEqual(safeBottom);
          expect(
            rectsOverlap(bubbleRect, layout.viewerHandRect),
            `${tag}/${slot} bubble overlaps viewerHandRect`,
          ).toBe(false);
        }

        const dock = computeQuickEmoteDockRect(layout);
        expect(dock.x, `${tag} dock safe left`).toBeGreaterThanOrEqual(
          layout.safeContentRect.x,
        );
        expect(dock.y, `${tag} dock safe top`).toBeGreaterThanOrEqual(
          layout.safeContentRect.y,
        );
        expect(
          dock.x + dock.width,
          `${tag} dock safe right`,
        ).toBeLessThanOrEqual(safeRight);
        expect(
          dock.y + dock.height,
          `${tag} dock safe bottom`,
        ).toBeLessThanOrEqual(safeBottom);

        if (vp.safeArea.bottom > 0) {
          expect(
            dock.y + dock.height,
            `${tag} dock lifted above bottom touch buffer`,
          ).toBeLessThanOrEqual(vp.height - (vp.safeArea.bottom + 10));
        }

        const sampleMeldW = computeTestMeldSpan(3, 1, layout.meldTileW);
        const rightMeldRect: Rect = {
          x: layout.melds.right.x - layout.meldTileH,
          y: layout.melds.right.y,
          width: layout.meldTileH,
          height: sampleMeldW,
        };
        const nonOverlapping: Array<[string, Rect]> = [
          ["viewerHandRect", layout.viewerHandRect],
          ["turnBarRect", layout.turnBarRect],
          ["badges.bottom", layout.badges.bottom],
          ["seatCards.right", layout.seatCards.right],
          ["oppHands.right", layout.oppHands.right],
          ["riverTroughs.right", layout.riverTroughs.right],
          ["rightMeld", rightMeldRect],
        ];
        const bottomMeldRect = computeBottomMeldRect(
          layout,
          state.options.bottomMeldTileCount,
          state.options.bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          nonOverlapping.push(["bottomMelds", bottomMeldRect]);
        }
        for (const [name, box] of nonOverlapping) {
          expect(
            rectsOverlap(dock, box),
            `${tag} quick-emote dock overlaps ${name}`,
          ).toBe(false);
        }
      }
    }
  });

  it("keeps TableChat dock & compact drawer inside safeContentRect with zero overlap across desktop, phone landscape, and portrait matrices", () => {
    expect(isCompactTableChatDock(computeTableLayout(1440, 900))).toBe(false);
    expect(isCompactTableChatDock(computeTableLayout(844, 390))).toBe(true);
    expect(isCompactTableChatDock(computeTableLayout(390, 844))).toBe(true);

    const allViewports = [
      ...ADR_0013_VIEWPORT_MATRIX.map((vp) => ({
        ...vp,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      })),
      ...ADR_0017_SAFE_AREA_VIEWPORT_MATRIX,
    ];

    for (const vp of allViewports) {
      for (const state of VIEWER_MELD_SCENARIOS) {
        const layout = computeTableLayout(vp.width, vp.height, {
          ...state.options,
          safeArea: vp.safeArea,
        });
        const tag = `${vp.name}/${state.label}`;
        const safeRight = layout.safeContentRect.x + layout.safeContentRect.width;
        const safeBottom = layout.safeContentRect.y + layout.safeContentRect.height;

        const dock = computeTableChatDockRect(layout);
        expect(dock.x, `${tag} table-chat dock safe left`).toBeGreaterThanOrEqual(
          layout.safeContentRect.x,
        );
        expect(dock.y, `${tag} table-chat dock safe top`).toBeGreaterThanOrEqual(
          layout.safeContentRect.y,
        );
        expect(
          dock.x + dock.width,
          `${tag} table-chat dock safe right`,
        ).toBeLessThanOrEqual(safeRight);
        expect(
          dock.y + dock.height,
          `${tag} table-chat dock safe bottom`,
        ).toBeLessThanOrEqual(safeBottom);

        if (vp.safeArea.bottom > 0) {
          expect(
            dock.y + dock.height,
            `${tag} table-chat dock lifted above bottom touch buffer`,
          ).toBeLessThanOrEqual(vp.height - (vp.safeArea.bottom + 10));
        }

        const sampleMeldW = computeTestMeldSpan(3, 1, layout.meldTileW);
        const rightMeldRect: Rect = {
          x: layout.melds.right.x - layout.meldTileH,
          y: layout.melds.right.y,
          width: layout.meldTileH,
          height: sampleMeldW,
        };
        const nonOverlapping: Array<[string, Rect]> = [
          ["viewerHandRect", layout.viewerHandRect],
          ["turnBarRect", layout.turnBarRect],
          ["badges.bottom", layout.badges.bottom],
          ["seatCards.right", layout.seatCards.right],
          ["oppHands.right", layout.oppHands.right],
          ["riverTroughs.right", layout.riverTroughs.right],
          ["rightMeld", rightMeldRect],
        ];
        const bottomMeldRect = computeBottomMeldRect(
          layout,
          state.options.bottomMeldTileCount,
          state.options.bottomMeldGroupCount,
        );
        if (bottomMeldRect !== null) {
          nonOverlapping.push(["bottomMelds", bottomMeldRect]);
        }
        for (const [name, box] of nonOverlapping) {
          expect(
            rectsOverlap(dock, box),
            `${tag} table-chat dock overlaps ${name}`,
          ).toBe(false);
        }

        const drawer = computeTableChatDrawerRect(layout);
        expect(drawer.x, `${tag} drawer safe left`).toBeGreaterThanOrEqual(
          layout.safeContentRect.x,
        );
        expect(drawer.y, `${tag} drawer safe top`).toBeGreaterThanOrEqual(
          layout.safeContentRect.y,
        );
        expect(
          drawer.x + drawer.width,
          `${tag} drawer safe right`,
        ).toBeLessThanOrEqual(safeRight);
        expect(
          drawer.y + drawer.height,
          `${tag} drawer safe bottom`,
        ).toBeLessThanOrEqual(safeBottom);
      }
    }
  });
});
