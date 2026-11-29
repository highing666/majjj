import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BGM_TRACK_CATALOG,
  BGM_TRACK_IDS,
  BGM_TRACK_LIST,
  DEFAULT_BGM_TRACK_ID,
  bgmTrackAudioUrl,
  isBgmTrackId,
  normalizeBgmTrackId,
  parseBgmManifest,
} from "./bgmSchema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_BGM_DIR = path.resolve(__dirname, "../../../public/assets/bgm");
const MAX_TRACK_BYTES = Math.floor(2.5 * 1024 * 1024); // 2.5 MiB per ADR-0018
const MAX_TOTAL_BYTES = 5 * 1024 * 1024; // 5.0 MiB total per ADR-0018

function findMp4Box(
  buf: Buffer,
  start: number,
  end: number,
  targetType: string,
): { offset: number; end: number } | null {
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) {
      break;
    }
    if (type === targetType) {
      return { offset: pos + headerSize, end: pos + size };
    }
    if (type === "moov") {
      const nested = findMp4Box(buf, pos + headerSize, pos + size, targetType);
      if (nested) return nested;
    }
    pos += size;
  }
  return null;
}

function readM4aDurationSeconds(buf: Buffer): number {
  const mvhd = findMp4Box(buf, 0, buf.length, "mvhd");
  if (!mvhd) {
    throw new Error("missing MP4 mvhd box");
  }
  const version = buf.readUInt8(mvhd.offset);
  let timescale: number;
  let duration: number;
  if (version === 1) {
    timescale = buf.readUInt32BE(mvhd.offset + 20);
    duration = Number(buf.readBigUInt64BE(mvhd.offset + 24));
  } else {
    timescale = buf.readUInt32BE(mvhd.offset + 12);
    duration = buf.readUInt32BE(mvhd.offset + 16);
  }
  if (!timescale || timescale <= 0) {
    throw new Error(`invalid mvhd timescale: ${timescale}`);
  }
  return duration / timescale;
}

describe("TableBgm schema, manifest parser, and committed assets", () => {
  it("normalizes canonical track IDs and rejects unknown values back to default", () => {
    expect(BGM_TRACK_IDS).toEqual(["tea_lounge", "night_banquet"]);
    expect(DEFAULT_BGM_TRACK_ID).toBe("tea_lounge");
    expect(BGM_TRACK_LIST.map((t) => t.id)).toEqual([
      "tea_lounge",
      "night_banquet",
    ]);

    expect(isBgmTrackId("tea_lounge")).toBe(true);
    expect(isBgmTrackId("night_banquet")).toBe(true);
    expect(isBgmTrackId("unknown_track")).toBe(false);
    expect(isBgmTrackId(null)).toBe(false);
    expect(isBgmTrackId(undefined)).toBe(false);

    expect(normalizeBgmTrackId("night_banquet")).toBe("night_banquet");
    expect(normalizeBgmTrackId("bad_id")).toBe("tea_lounge");
    expect(normalizeBgmTrackId(42, "night_banquet")).toBe("night_banquet");

    expect(bgmTrackAudioUrl("tea_lounge")).toBe("/assets/bgm/tea_lounge.m4a");
    expect(bgmTrackAudioUrl("night_banquet")).toBe(
      "/assets/bgm/night_banquet.m4a",
    );
  });

  it("parseBgmManifest accepts valid manifests and rejects malformed payloads", () => {
    const valid = parseBgmManifest({
      version: 1,
      defaultTrackId: "tea_lounge",
      tracks: [
        {
          id: "tea_lounge",
          title: "雀室茶韵",
          style: "新中式 Lo-Fi 爵士",
          file: "tea_lounge.m4a",
          durationSec: 70.244,
          sizeBytes: 1435843,
          loop: true,
        },
        {
          id: "night_banquet",
          title: "夜宴微醺",
          style: "复古海派/港风爵士",
          file: "night_banquet.m4a",
          durationSec: 84.553,
          sizeBytes: 1734326,
          loop: true,
        },
      ],
    });
    expect(valid).not.toBeNull();
    expect(valid?.defaultTrackId).toBe("tea_lounge");
    expect(valid?.tracks).toHaveLength(2);

    expect(parseBgmManifest(null)).toBeNull();
    expect(parseBgmManifest({})).toBeNull();
    expect(
      parseBgmManifest({
        version: 1,
        defaultTrackId: "nonexistent",
        tracks: [],
      }),
    ).toBeNull();
    expect(
      parseBgmManifest({
        version: 1,
        defaultTrackId: "tea_lounge",
        tracks: [
          {
            id: "tea_lounge",
            title: "雀室茶韵",
            style: "新中式 Lo-Fi 爵士",
            file: "tea_lounge.m4a",
            durationSec: 0,
            sizeBytes: 1000,
            loop: true,
          },
        ],
      }),
    ).toBeNull();
  });

  it("ships both seamless-loop TableBgm .m4a tracks aligned with manifest.json within ADR-0018 budgets", () => {
    const manifestPath = path.join(PUBLIC_BGM_DIR, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);

    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
    const manifest = parseBgmManifest(raw);
    expect(manifest).not.toBeNull();
    expect(manifest!.defaultTrackId).toBe(DEFAULT_BGM_TRACK_ID);
    expect(manifest!.tracks.map((t) => t.id)).toEqual([...BGM_TRACK_IDS]);

    let totalBytes = 0;
    for (const track of manifest!.tracks) {
      const catalogEntry = BGM_TRACK_CATALOG[track.id];
      expect(track.title).toBe(catalogEntry.title);
      expect(track.style).toBe(catalogEntry.style);
      expect(track.file).toBe(catalogEntry.file);
      expect(track.loop).toBe(true);

      const audioPath = path.join(PUBLIC_BGM_DIR, track.file);
      expect(fs.existsSync(audioPath), `missing ${audioPath}`).toBe(true);

      const m4aBuf = fs.readFileSync(audioPath);
      expect(m4aBuf.length).toBe(track.sizeBytes);
      expect(m4aBuf.length).toBeGreaterThan(1024);
      expect(m4aBuf.length).toBeLessThanOrEqual(MAX_TRACK_BYTES);
      totalBytes += m4aBuf.length;

      const mvhdSec = readM4aDurationSeconds(m4aBuf);
      expect(mvhdSec).toBeGreaterThan(10);
      expect(Math.abs(mvhdSec - track.durationSec)).toBeLessThan(1.0);
    }

    expect(totalBytes).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
  });
});
