import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PERSONA_IDS,
  PERSONA_MOODS,
  personaFrameKey,
} from "../protocol/personas";
import { projectPersonaAvatar } from "./personaAtlas";

function readWebpDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  expect(buf.length).toBeGreaterThanOrEqual(30);
  expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
  expect(buf.subarray(8, 12).toString("ascii")).toBe("WEBP");

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (payload + chunkSize > buf.length) {
      break;
    }

    if (fourcc === "VP8X" && chunkSize >= 10) {
      const width =
        1 + (buf[payload + 4] | (buf[payload + 5] << 8) | (buf[payload + 6] << 16));
      const height =
        1 + (buf[payload + 7] | (buf[payload + 8] << 8) | (buf[payload + 9] << 16));
      return { width, height };
    }

    if (
      fourcc === "VP8 " &&
      chunkSize >= 10 &&
      buf[payload + 3] === 0x9d &&
      buf[payload + 4] === 0x01 &&
      buf[payload + 5] === 0x2a
    ) {
      return {
        width: buf.readUInt16LE(payload + 6) & 0x3fff,
        height: buf.readUInt16LE(payload + 8) & 0x3fff,
      };
    }

    if (fourcc === "VP8L" && chunkSize >= 5 && buf[payload] === 0x2f) {
      const bits = buf.readUInt32LE(payload + 1);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }

    offset = payload + chunkSize + (chunkSize & 1);
  }

  throw new Error(`Unable to parse WebP dimensions from ${filePath}`);
}

describe("per-persona 5x6 high-res WebP expression atlases", () => {
  const webRoot = path.resolve(import.meta.dirname, "../../..");
  const atlasDir = path.join(webRoot, "src/assets/atlas");
  const personasAtlasDir = path.join(atlasDir, "personas");
  const legacyPersonasSrcDir = path.join(webRoot, "assets-src/personas");

  it("ships 5 per-persona WebP atlases <= 2048x2048 with all 30 non-overlapping >= 512x512 frames", () => {
    let totalFrames = 0;

    for (const personaId of PERSONA_IDS) {
      const webpPath = path.join(personasAtlasDir, `${personaId}.webp`);
      const jsonPath = path.join(personasAtlasDir, `${personaId}.json`);

      expect(fs.existsSync(webpPath)).toBe(true);
      expect(fs.existsSync(jsonPath)).toBe(true);

      const webpDims = readWebpDimensions(webpPath);
      expect(webpDims.width).toBeGreaterThan(0);
      expect(webpDims.height).toBeGreaterThan(0);
      expect(webpDims.width).toBeLessThanOrEqual(2048);
      expect(webpDims.height).toBeLessThanOrEqual(2048);

      const sheet = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as {
        meta: {
          image: string;
          size: { w: number; h: number };
        };
        frames: Record<
          string,
          {
            frame: { x: number; y: number; w: number; h: number };
          }
        >;
      };

      expect(sheet.meta.image).toBe(`${personaId}.webp`);
      expect(sheet.meta.size.w).toBe(webpDims.width);
      expect(sheet.meta.size.h).toBe(webpDims.height);

      const personaRects: Array<{ x: number; y: number; w: number; h: number }> =
        [];
      for (const mood of PERSONA_MOODS) {
        const key = personaFrameKey(personaId, mood);
        const entry = sheet.frames[key];
        expect(entry).toBeDefined();
        expect(entry.frame.w).toBeGreaterThanOrEqual(512);
        expect(entry.frame.h).toBeGreaterThanOrEqual(512);
        expect(entry.frame.x).toBeGreaterThanOrEqual(0);
        expect(entry.frame.y).toBeGreaterThanOrEqual(0);
        expect(entry.frame.x + entry.frame.w).toBeLessThanOrEqual(
          webpDims.width,
        );
        expect(entry.frame.y + entry.frame.h).toBeLessThanOrEqual(
          webpDims.height,
        );
        personaRects.push(entry.frame);
        totalFrames += 1;
      }

      expect(personaRects).toHaveLength(6);

      for (let i = 0; i < personaRects.length; i += 1) {
        for (let j = i + 1; j < personaRects.length; j += 1) {
          const a = personaRects[i];
          const b = personaRects[j];
          const overlaps =
            a.x < b.x + b.w &&
            a.x + a.w > b.x &&
            a.y < b.y + b.h &&
            a.y + a.h > b.y;
          expect(overlaps).toBe(false);
        }
      }
    }

    expect(totalFrames).toBe(30);
  });

  it("removes legacy merged personas@2x spritesheet, legacy SVGs, and obsolete build scripts", () => {
    expect(fs.existsSync(path.join(atlasDir, "personas@2x.png"))).toBe(false);
    expect(fs.existsSync(path.join(atlasDir, "personas@2x.json"))).toBe(false);
    expect(fs.existsSync(legacyPersonasSrcDir)).toBe(false);
    expect(
      fs.existsSync(path.join(webRoot, "scripts/build-personas-atlas.mjs")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(webRoot, "scripts/rasterize-personas.swift")),
    ).toBe(false);
  });

  it("projects any (personaId, mood, size) to per-persona WebP URL and exact 512x512 CSS crop coordinates", () => {
    const projected = projectPersonaAvatar("QuickHothead", "Tilted", 48);
    expect(projected.personaId).toBe("QuickHothead");
    expect(projected.mood).toBe("Tilted");
    expect(projected.frameKey).toBe("persona_QuickHothead_Tilted");
    expect(projected.ariaLabel).toBe("大川 · 红温破防");
    expect(projected.size).toBe(48);
    expect(projected.imageUrl).toContain("QuickHothead");
    expect(projected.imageUrl).toMatch(/\.webp(?:[?#].*)?$/i);
    expect(projected.atlasWidth).toBe(1560);
    expect(projected.atlasHeight).toBe(1040);
    expect(projected.frame).toEqual({ x: 1044, y: 4, w: 512, h: 512 });
    expect(projected.backgroundSize).toBe("146.25px 97.5px");
    expect(projected.backgroundPosition).toBe("-97.875px -0.375px");

    const cutInProjected = projectPersonaAvatar("ChaosInstigator", "Plotting", 512);
    expect(cutInProjected.personaId).toBe("ChaosInstigator");
    expect(cutInProjected.mood).toBe("Plotting");
    expect(cutInProjected.frameKey).toBe("persona_ChaosInstigator_Plotting");
    expect(cutInProjected.ariaLabel).toBe("小桃 · 阴险憋大招");
    expect(cutInProjected.size).toBe(512);
    expect(cutInProjected.imageUrl).toContain("ChaosInstigator");
    expect(cutInProjected.backgroundSize).toBe("1560px 1040px");
    expect(cutInProjected.backgroundPosition).toBe("-524px -524px");

    const defaultMoodProj = projectPersonaAvatar("TeaSarcasm", null, 36);
    expect(defaultMoodProj.personaId).toBe("TeaSarcasm");
    expect(defaultMoodProj.mood).toBe("Mocking");
    expect(defaultMoodProj.frameKey).toBe("persona_TeaSarcasm_Mocking");
    expect(defaultMoodProj.ariaLabel).toBe("小晚 · 阴阳嘲讽");
    expect(defaultMoodProj.imageUrl).toContain("TeaSarcasm");

    const clampedProj = projectPersonaAvatar("StubbornBlamer", "Smug", 8);
    expect(clampedProj.size).toBe(12);

    // Every persona resolves to its own unique WebP atlas URL, shared across all 6 moods.
    const personaUrls = new Set<string>();
    for (const personaId of PERSONA_IDS) {
      const moodUrls = new Set<string>();
      for (const mood of PERSONA_MOODS) {
        const proj = projectPersonaAvatar(personaId, mood, 64);
        expect(proj.personaId).toBe(personaId);
        expect(proj.mood).toBe(mood);
        expect(proj.frameKey).toBe(personaFrameKey(personaId, mood));
        expect(proj.frame.w).toBeGreaterThanOrEqual(512);
        expect(proj.frame.h).toBeGreaterThanOrEqual(512);
        expect(proj.imageUrl).toMatch(/\.webp(?:[?#].*)?$/i);
        moodUrls.add(proj.imageUrl);
      }
      expect(moodUrls.size).toBe(1);
      personaUrls.add([...moodUrls][0]);
    }
    expect(personaUrls.size).toBe(PERSONA_IDS.length);
  });
});
