import { describe, expect, it } from "vitest";
import {
  computeCoverPlacement,
  DEFAULT_TABLE_FELT_THEME_ID,
  resolveTableFeltTheme,
  TABLE_FELT_THEMES,
} from "./feltTheme";

describe("feltTheme pure cover geometry and theme registry", () => {
  const TEX_W = 2048;
  const TEX_H = 1143;
  const TEX_RATIO = TEX_W / TEX_H;

  it("computes full-bleed centered cover placement without aspect distortion across desktop, iPhone landscape, and portrait viewports", () => {
    const viewports = [
      { name: "14-inch MBP desktop", w: 1512, h: 982 },
      { name: "1080p desktop", w: 1920, h: 1080 },
      { name: "iPhone 14 landscape", w: 844, h: 390 },
      { name: "iPhone 17 landscape full", w: 874, h: 402 },
      { name: "iPhone 17 landscape Safari", w: 874, h: 335 },
      { name: "iPhone portrait fallback", w: 390, h: 844 },
    ];

    for (const vp of viewports) {
      const placement = computeCoverPlacement(vp.w, vp.h, TEX_W, TEX_H);
      expect(placement, vp.name).not.toBeNull();
      expect(placement!.centerX, vp.name).toBeCloseTo(vp.w / 2, 6);
      expect(placement!.centerY, vp.name).toBeCloseTo(vp.h / 2, 6);
      expect(placement!.width, vp.name).toBeGreaterThanOrEqual(vp.w - 1e-6);
      expect(placement!.height, vp.name).toBeGreaterThanOrEqual(vp.h - 1e-6);
      // At least one axis matches the viewport exactly (tightest cover fit)
      const fitsWidth = Math.abs(placement!.width - vp.w) < 1e-6;
      const fitsHeight = Math.abs(placement!.height - vp.h) < 1e-6;
      expect(fitsWidth || fitsHeight, vp.name).toBe(true);
      // Aspect ratio strictly preserved (zero stretching)
      expect(placement!.width / placement!.height, vp.name).toBeCloseTo(
        TEX_RATIO,
        6,
      );
    }
  });

  it("returns null cover placement when viewport or texture dimensions are non-positive or non-finite", () => {
    expect(computeCoverPlacement(0, 402, TEX_W, TEX_H)).toBeNull();
    expect(computeCoverPlacement(874, -10, TEX_W, TEX_H)).toBeNull();
    expect(computeCoverPlacement(874, 402, 0, TEX_H)).toBeNull();
    expect(computeCoverPlacement(874, 402, TEX_W, 0)).toBeNull();
    expect(computeCoverPlacement(Number.NaN, 402, TEX_W, TEX_H)).toBeNull();
  });

  it("resolves default jade_velvet theme and falls back gracefully for unknown theme IDs", () => {
    expect(DEFAULT_TABLE_FELT_THEME_ID).toBe("jade_velvet");
    const defaultSpec = resolveTableFeltTheme();
    expect(defaultSpec).toEqual(TABLE_FELT_THEMES.jade_velvet);
    expect(defaultSpec.id).toBe("jade_velvet");
    expect(defaultSpec.fallbackColor).toBe(0x14282e);

    const explicit = resolveTableFeltTheme("jade_velvet");
    expect(explicit).toBe(defaultSpec);

    const unknown = resolveTableFeltTheme("future_lacquer_theme");
    expect(unknown).toBe(defaultSpec);
  });
});
