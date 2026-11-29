import { describe, expect, it } from "vitest";
import {
  CALLIGRAPHY_EMBLEM_KEYS,
  getCalligraphyEmblem,
  type CalligraphyEmblemKey,
} from "./calligraphyEmblems";

describe("calligraphyEmblems", () => {
  it("registers all 9 signed-off calligraphy WebP emblems with manifest metadata and Vite asset URLs", () => {
    const expectedLabels: Record<CalligraphyEmblemKey, string> = {
      pon: "碰",
      exposed_kong: "明杠",
      added_kong: "补杠",
      concealed_kong: "暗杠",
      hu_zimo: "自摸",
      hu_ron: "胡",
      rob_kong: "抢杠胡",
      multi_ron: "一炮多响",
      draw_game: "荒庄",
    };

    expect(CALLIGRAPHY_EMBLEM_KEYS).toEqual(Object.keys(expectedLabels));

    for (const key of CALLIGRAPHY_EMBLEM_KEYS) {
      const emblem = getCalligraphyEmblem(key);
      expect(emblem.id).toBe(key);
      expect(emblem.label).toBe(expectedLabels[key]);
      expect(emblem.url).toMatch(/\.webp(?:[?#].*)?$/);
      expect(emblem.width).toBeGreaterThan(0);
      expect(emblem.height).toBeGreaterThan(0);
      expect(emblem.width).toBeLessThanOrEqual(2048);
      expect(emblem.height).toBeLessThanOrEqual(2048);
      expect(emblem.aspectRatio).toBeCloseTo(emblem.width / emblem.height, 4);
    }
  });
});
