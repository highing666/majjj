#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

node -e '
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const cwd = process.cwd();
const webRoot = path.join(cwd, "web");
const srcRoot = path.join(webRoot, "src");
const generatedPrefix = path.join(srcRoot, "lib", "protocol", "generated") + path.sep;
const banned = [
  { name: "Safari ResizeObserver pitfall", regex: /\bdevicePixelContentBoxSize\b/ },
  { name: "HTTPS-only AudioWorklet pitfall on LAN HTTP Safari (ADR-0016)", regex: /\b(?:AudioWorklet(?:Node)?|audioWorklet)\b/ },
  { name: "prohibited in-game hint UI", regex: /听牌|叫胡|荐牌/ },
  { name: "prohibited player-facing seat wind label (ADR-0008)", regex: /东座|南座|西座|北座/ },
];

function collectFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function stripCommentsPreservingLineNumbers(src) {
  const tokenRegex = /(["\x27`])(?:\\.|(?!\1)[\s\S])*\1|<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
  return src.replace(tokenRegex, (match, quote) => {
    if (quote) return match;
    return match.replace(/[^\n]/g, " ");
  });
}

function readPngIhdrDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig) || buf.subarray(12, 16).toString("ascii") !== "IHDR") {
    throw new Error("invalid PNG header / missing IHDR");
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function readWebpDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (
    buf.length < 21 ||
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("invalid WebP container header");
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (payload + chunkSize > buf.length) {
      break;
    }
    if (fourcc === "VP8X" && chunkSize >= 10) {
      const width = 1 + (buf[payload + 4] | (buf[payload + 5] << 8) | (buf[payload + 6] << 16));
      const height = 1 + (buf[payload + 7] | (buf[payload + 8] << 8) | (buf[payload + 9] << 16));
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
  throw new Error("invalid WebP bitstream / missing VP8/VP8L/VP8X dimensions");
}

function findMp4Box(buf, start, end, targetType) {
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

function readM4aDurationSeconds(filePath) {
  const buf = fs.readFileSync(filePath);
  const mvhd = findMp4Box(buf, 0, buf.length, "mvhd");
  if (!mvhd) {
    throw new Error("missing MP4 mvhd box");
  }
  const version = buf.readUInt8(mvhd.offset);
  let timescale;
  let duration;
  if (version === 1) {
    if (mvhd.offset + 32 > mvhd.end) throw new Error("truncated mvhd v1 box");
    timescale = buf.readUInt32BE(mvhd.offset + 20);
    duration = Number(buf.readBigUInt64BE(mvhd.offset + 24));
  } else {
    if (mvhd.offset + 20 > mvhd.end) throw new Error("truncated mvhd v0 box");
    timescale = buf.readUInt32BE(mvhd.offset + 12);
    duration = buf.readUInt32BE(mvhd.offset + 16);
  }
  if (!timescale || timescale <= 0) {
    throw new Error(`invalid mvhd timescale: ${timescale}`);
  }
  return duration / timescale;
}

const failures = [];

// 1. Source code safeguards (Safari ResizeObserver & prohibited in-game hint UI)
for (const file of collectFiles(srcRoot)) {
  const base = path.basename(file);
  if (
    file.startsWith(generatedPrefix) ||
    /\.test\.[cm]?[jt]s$/.test(base) ||
    !/\.(ts|js|svelte|css|html)$/.test(base)
  ) {
    continue;
  }
  const raw = fs.readFileSync(file, "utf8");
  const clean = stripCommentsPreservingLineNumbers(raw);
  const lines = clean.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    for (const rule of banned) {
      if (rule.regex.test(line)) {
        failures.push(`${path.relative(cwd, file)}:${idx + 1}: ${rule.name}: ${line.trim()}`);
      }
    }
  }
}

// 2. Zero @3x files anywhere in web/src, web/assets-src, web/public, or web/dist
const threeXDirs = [
  srcRoot,
  path.join(webRoot, "assets-src"),
  path.join(webRoot, "public"),
  path.join(webRoot, "dist"),
];
for (const dir of threeXDirs) {
  for (const file of collectFiles(dir)) {
    if (/@3x/i.test(path.basename(file))) {
      failures.push(`${path.relative(cwd, file)}: prohibited @3x asset detected`);
    }
  }
}

// 3. PNG & WebP dimensions <= 2048x2048 under web/src/assets/, web/public/, and web/dist/
const MAX_TEX_DIM = 2048;
const srcAssetsDir = path.join(srcRoot, "assets");
const publicDir = path.join(webRoot, "public");
const distDir = path.join(webRoot, "dist");
const distAssetsDir = path.join(distDir, "assets");
const imageDirs = [srcAssetsDir, publicDir];
if (fs.existsSync(distDir)) {
  imageDirs.push(distDir);
}

for (const dir of imageDirs) {
  for (const file of collectFiles(dir)) {
    const isPng = /\.png$/i.test(file);
    const isWebp = /\.webp$/i.test(file);
    if (!isPng && !isWebp) continue;
    const fmt = isPng ? "PNG" : "WebP";
    try {
      const { width, height } = isPng
        ? readPngIhdrDimensions(file)
        : readWebpDimensions(file);
      if (width <= 0 || height <= 0 || width > MAX_TEX_DIM || height > MAX_TEX_DIM) {
        failures.push(
          `${path.relative(cwd, file)}: ${fmt} dimensions ${width}x${height} exceed ${MAX_TEX_DIM}x${MAX_TEX_DIM}`,
        );
      }
    } catch (err) {
      failures.push(`${path.relative(cwd, file)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const requiredStageTextures = ["table-felt-jade.webp", "lobby-bg.webp"];
for (const texName of requiredStageTextures) {
  const texPath = path.join(srcAssetsDir, "textures", texName);
  if (!fs.existsSync(texPath)) {
    failures.push(`missing web/src/assets/textures/${texName}`);
  }
}

// Check every @2x spritesheet JSON under web/src/assets/atlas/ matches its paired PNG and <= 2048x2048
const atlasDir = path.join(srcAssetsDir, "atlas");
const requiredAtlases = ["tiles@2x"];
for (const atlasBase of requiredAtlases) {
  if (
    !fs.existsSync(path.join(atlasDir, `${atlasBase}.png`)) ||
    !fs.existsSync(path.join(atlasDir, `${atlasBase}.json`))
  ) {
    failures.push(`missing web/src/assets/atlas/${atlasBase}.{png,json}`);
  }
}
for (const atlasJsonPath of collectFiles(atlasDir).filter((f) => /@2x\.json$/i.test(f))) {
  const atlasPngPath = atlasJsonPath.replace(/\.json$/i, ".png");
  const relJson = path.relative(cwd, atlasJsonPath);
  if (!fs.existsSync(atlasPngPath)) {
    failures.push(`${relJson}: missing paired PNG ${path.relative(cwd, atlasPngPath)}`);
    continue;
  }
  try {
    const pngDims = readPngIhdrDimensions(atlasPngPath);
    const meta = JSON.parse(fs.readFileSync(atlasJsonPath, "utf8")).meta;
    if (!meta || !meta.size || typeof meta.size.w !== "number" || typeof meta.size.h !== "number") {
      failures.push(`${relJson}: missing meta.size.{w,h}`);
    } else if (
      meta.size.w !== pngDims.width ||
      meta.size.h !== pngDims.height ||
      meta.size.w > MAX_TEX_DIM ||
      meta.size.h > MAX_TEX_DIM
    ) {
      failures.push(
        `${relJson}: meta.size (${meta.size.w}x${meta.size.h}) invalid or mismatches PNG (${pngDims.width}x${pngDims.height})`,
      );
    }
  } catch (err) {
    failures.push(`${relJson}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Check 5 per-persona high-res WebP expression atlases (30 frames >= 512x512, each sheet <= 2048x2048, no legacy personas@2x)
const MIN_PERSONA_FRAME_DIM = 512;
const personaAtlasDir = path.join(atlasDir, "personas");
const requiredPersonaIds = [
  "QuickHothead",
  "TeaSarcasm",
  "StubbornBlamer",
  "ChaosInstigator",
  "TiltedMaster",
];
const requiredPersonaMoods = [
  "Smug",
  "Mocking",
  "Tilted",
  "Nervous",
  "Plotting",
  "Deadpan",
];
for (const legacyPath of [
  path.join(atlasDir, "personas@2x.png"),
  path.join(atlasDir, "personas@2x.json"),
  path.join(webRoot, "assets-src", "personas"),
]) {
  if (fs.existsSync(legacyPath)) {
    failures.push(`${path.relative(cwd, legacyPath)}: deprecated legacy persona asset must not exist`);
  }
}
let verifiedPersonaFrames = 0;
for (const personaId of requiredPersonaIds) {
  const webpPath = path.join(personaAtlasDir, `${personaId}.webp`);
  const jsonPath = path.join(personaAtlasDir, `${personaId}.json`);
  const relWebp = path.relative(cwd, webpPath);
  const relJson = path.relative(cwd, jsonPath);
  if (!fs.existsSync(webpPath) || !fs.existsSync(jsonPath)) {
    failures.push(`missing web/src/assets/atlas/personas/${personaId}.{webp,json}`);
    continue;
  }
  try {
    const webpDims = readWebpDimensions(webpPath);
    if (
      webpDims.width <= 0 ||
      webpDims.height <= 0 ||
      webpDims.width > MAX_TEX_DIM ||
      webpDims.height > MAX_TEX_DIM
    ) {
      failures.push(
        `${relWebp}: WebP dimensions ${webpDims.width}x${webpDims.height} exceed ${MAX_TEX_DIM}x${MAX_TEX_DIM}`,
      );
    }
    const sheet = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const meta = sheet && sheet.meta;
    const frames = sheet && sheet.frames;
    if (!meta || !meta.size || typeof meta.size.w !== "number" || typeof meta.size.h !== "number") {
      failures.push(`${relJson}: missing meta.size.{w,h}`);
    } else if (
      meta.image !== `${personaId}.webp` ||
      meta.size.w !== webpDims.width ||
      meta.size.h !== webpDims.height ||
      meta.size.w > MAX_TEX_DIM ||
      meta.size.h > MAX_TEX_DIM
    ) {
      failures.push(
        `${relJson}: meta (${meta.image}, ${meta.size.w}x${meta.size.h}) invalid or mismatches WebP (${webpDims.width}x${webpDims.height})`,
      );
    }
    if (!frames || typeof frames !== "object") {
      failures.push(`${relJson}: missing frames map`);
      continue;
    }
    const rects = [];
    for (const mood of requiredPersonaMoods) {
      const key = `persona_${personaId}_${mood}`;
      const entry = frames[key];
      const rect = entry && entry.frame;
      if (
        !rect ||
        typeof rect.x !== "number" ||
        typeof rect.y !== "number" ||
        typeof rect.w !== "number" ||
        typeof rect.h !== "number"
      ) {
        failures.push(`${relJson}: missing or invalid frame ${key}`);
        continue;
      }
      if (rect.w < MIN_PERSONA_FRAME_DIM || rect.h < MIN_PERSONA_FRAME_DIM) {
        failures.push(
          `${relJson}: frame ${key} (${rect.w}x${rect.h}) is smaller than ${MIN_PERSONA_FRAME_DIM}x${MIN_PERSONA_FRAME_DIM}`,
        );
      }
      if (
        rect.x < 0 ||
        rect.y < 0 ||
        rect.x + rect.w > webpDims.width ||
        rect.y + rect.h > webpDims.height
      ) {
        failures.push(
          `${relJson}: frame ${key} (${rect.x},${rect.y},${rect.w}x${rect.h}) out of bounds (${webpDims.width}x${webpDims.height})`,
        );
      }
      rects.push({ key, rect });
      verifiedPersonaFrames += 1;
    }
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i].rect;
        const b = rects[j].rect;
        if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
          failures.push(`${relJson}: overlapping frames ${rects[i].key} and ${rects[j].key}`);
        }
      }
    }
  } catch (err) {
    failures.push(`${relJson}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
if (verifiedPersonaFrames !== requiredPersonaIds.length * requiredPersonaMoods.length) {
  failures.push(
    `per-persona WebP atlases verified ${verifiedPersonaFrames}/30 frames under web/src/assets/atlas/personas/`,
  );
}
if (fs.existsSync(distAssetsDir)) {
  const distFiles = collectFiles(distAssetsDir);
  for (const file of distFiles) {
    if (/personas@2x/i.test(path.basename(file))) {
      failures.push(`${path.relative(cwd, file)}: legacy personas@2x artifact found in web/dist/assets/`);
    }
  }
  for (const personaId of requiredPersonaIds) {
    const builtWebp = distFiles.find((f) =>
      new RegExp(`^${personaId}(?:-[A-Za-z0-9_-]+)?\\.webp$`).test(path.basename(f)),
    );
    if (!builtWebp) {
      failures.push(`web/dist/assets/: missing built per-persona WebP atlas for ${personaId}`);
    } else {
      try {
        const dims = readWebpDimensions(builtWebp);
        if (dims.width <= 0 || dims.height <= 0 || dims.width > MAX_TEX_DIM || dims.height > MAX_TEX_DIM) {
          failures.push(
            `${path.relative(cwd, builtWebp)}: built WebP dimensions ${dims.width}x${dims.height} exceed ${MAX_TEX_DIM}x${MAX_TEX_DIM}`,
          );
        }
      } catch (err) {
        failures.push(`${path.relative(cwd, builtWebp)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

// Check 9 ImpactCutIn calligraphy WebP emblems + manifest.json (each <= 2048x2048, source + built dist)
const calligraphyDir = path.join(srcAssetsDir, "calligraphy");
const calligraphyManifestPath = path.join(calligraphyDir, "manifest.json");
const requiredCalligraphyIds = [
  "pon",
  "exposed_kong",
  "added_kong",
  "concealed_kong",
  "hu_zimo",
  "hu_ron",
  "rob_kong",
  "multi_ron",
  "draw_game",
];
if (!fs.existsSync(calligraphyManifestPath)) {
  failures.push("missing web/src/assets/calligraphy/manifest.json");
} else {
  try {
    const manifest = JSON.parse(fs.readFileSync(calligraphyManifestPath, "utf8"));
    const emblems = manifest && manifest.emblems;
    if (manifest.format !== "webp" || !emblems || typeof emblems !== "object") {
      failures.push("web/src/assets/calligraphy/manifest.json: invalid format or missing emblems map");
    } else {
      for (const emblemId of requiredCalligraphyIds) {
        const entry = emblems[emblemId];
        const expectedFile = `${emblemId}.webp`;
        const webpPath = path.join(calligraphyDir, expectedFile);
        const relWebp = path.relative(cwd, webpPath);
        if (
          !entry ||
          entry.id !== emblemId ||
          entry.file !== expectedFile ||
          typeof entry.width !== "number" ||
          typeof entry.height !== "number"
        ) {
          failures.push(
            `web/src/assets/calligraphy/manifest.json: missing or invalid emblem entry for ${emblemId}`,
          );
          continue;
        }
        if (!fs.existsSync(webpPath)) {
          failures.push(`missing ${relWebp}`);
          continue;
        }
        try {
          const dims = readWebpDimensions(webpPath);
          if (
            dims.width <= 0 ||
            dims.height <= 0 ||
            dims.width > MAX_TEX_DIM ||
            dims.height > MAX_TEX_DIM
          ) {
            failures.push(
              `${relWebp}: WebP dimensions ${dims.width}x${dims.height} exceed ${MAX_TEX_DIM}x${MAX_TEX_DIM}`,
            );
          } else if (dims.width !== entry.width || dims.height !== entry.height) {
            failures.push(
              `${relWebp}: WebP dimensions (${dims.width}x${dims.height}) mismatch manifest (${entry.width}x${entry.height})`,
            );
          }
        } catch (err) {
          failures.push(`${relWebp}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    failures.push(
      `web/src/assets/calligraphy/manifest.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
if (fs.existsSync(distAssetsDir)) {
  const distFiles = collectFiles(distAssetsDir);
  for (const emblemId of requiredCalligraphyIds) {
    const builtWebp = distFiles.find((f) =>
      new RegExp(`^${emblemId}(?:-[A-Za-z0-9_-]+)?\\.webp$`).test(path.basename(f)),
    );
    if (!builtWebp) {
      failures.push(`web/dist/assets/: missing built calligraphy WebP emblem for ${emblemId}`);
    } else {
      try {
        const dims = readWebpDimensions(builtWebp);
        if (dims.width <= 0 || dims.height <= 0 || dims.width > MAX_TEX_DIM || dims.height > MAX_TEX_DIM) {
          failures.push(
            `${path.relative(cwd, builtWebp)}: built WebP dimensions ${dims.width}x${dims.height} exceed ${MAX_TEX_DIM}x${MAX_TEX_DIM}`,
          );
        }
      } catch (err) {
        failures.push(`${path.relative(cwd, builtWebp)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

// 4. SFX AudioSprite .m4a budget (ADR-0018): <= 614400 bytes (600 KiB) AND parsed mvhd duration <= 25.0 s
// (Scoped strictly to sfx-sprite*.m4a; VoicePack under assets/vo/ and TableBgm under assets/bgm/ have their own budgets.)
const MAX_M4A_BYTES = 600 * 1024;
const MAX_M4A_DURATION_SEC = 25.0;
const m4aFiles = [];
const srcSpriteM4a = path.join(srcAssetsDir, "audio", "sfx-sprite.m4a");
const srcSpriteJson = path.join(srcAssetsDir, "audio", "sfx-sprite.json");
if (!fs.existsSync(srcSpriteM4a)) {
  failures.push("missing web/src/assets/audio/sfx-sprite.m4a");
} else {
  m4aFiles.push(srcSpriteM4a);
}

if (fs.existsSync(distDir)) {
  const distVoPrefix = path.join(distAssetsDir, "vo") + path.sep;
  const distBgmPrefix = path.join(distAssetsDir, "bgm") + path.sep;
  const distM4as = collectFiles(distAssetsDir).filter(
    (f) =>
      !f.startsWith(distVoPrefix) &&
      !f.startsWith(distBgmPrefix) &&
      /^sfx-sprite.*\.m4a$/i.test(path.basename(f)),
  );
  if (distM4as.length === 0) {
    failures.push("web/dist/assets/ contains no built sfx-sprite .m4a AudioSprite");
  } else {
    m4aFiles.push(...distM4as);
  }
}

let srcSpriteDurationSec = null;
for (const file of m4aFiles) {
  try {
    const bytes = fs.statSync(file).size;
    if (bytes > MAX_M4A_BYTES) {
      failures.push(`${path.relative(cwd, file)}: size ${bytes} bytes exceeds ${MAX_M4A_BYTES} bytes`);
    }
    const sec = readM4aDurationSeconds(file);
    if (!(sec > 0 && sec <= MAX_M4A_DURATION_SEC)) {
      failures.push(`${path.relative(cwd, file)}: mvhd duration ${sec.toFixed(3)}s must be > 0 and <= ${MAX_M4A_DURATION_SEC}s`);
    }
    if (file === srcSpriteM4a) {
      srcSpriteDurationSec = sec;
    }
  } catch (err) {
    failures.push(`${path.relative(cwd, file)}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

if (!fs.existsSync(srcSpriteJson)) {
  failures.push("missing web/src/assets/audio/sfx-sprite.json");
} else {
  try {
    const audioTypesSrc = fs.readFileSync(path.join(srcRoot, "lib", "audio", "audioTypes.ts"), "utf8");
    const slotsMatch = audioTypesSrc.match(/export const ALL_SFX_SLOTS[\s\S]*?=\s*\[([\s\S]*?)\];/);
    if (!slotsMatch) {
      throw new Error("Could not locate ALL_SFX_SLOTS in web/src/lib/audio/audioTypes.ts");
    }
    const canonicalSfxSlots = [...slotsMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
    if (canonicalSfxSlots.length !== 15) {
      throw new Error(`Expected 15 canonical SFX slots in audioTypes.ts, parsed ${canonicalSfxSlots.length}`);
    }
    const manifest = JSON.parse(fs.readFileSync(srcSpriteJson, "utf8"));
    if (!(typeof manifest.duration === "number" && manifest.duration > 0 && manifest.duration <= MAX_M4A_DURATION_SEC)) {
      failures.push(`web/src/assets/audio/sfx-sprite.json: invalid duration ${manifest.duration}`);
    }
    const ordered = [];
    for (const slot of canonicalSfxSlots) {
      const clips = manifest.slots?.[slot];
      if (!Array.isArray(clips) || clips.length === 0) {
        failures.push(`web/src/assets/audio/sfx-sprite.json: missing or empty slot "${slot}"`);
        continue;
      }
      for (let i = 0; i < clips.length; i += 1) {
        const tuple = clips[i];
        if (
          !Array.isArray(tuple) ||
          tuple.length !== 2 ||
          typeof tuple[0] !== "number" ||
          typeof tuple[1] !== "number" ||
          !Number.isFinite(tuple[0]) ||
          !Number.isFinite(tuple[1]) ||
          tuple[0] < 0 ||
          tuple[1] <= 0
        ) {
          failures.push(`web/src/assets/audio/sfx-sprite.json: invalid slice tuple for ${slot}[${i}]`);
          continue;
        }
        const end = tuple[0] + tuple[1];
        if (typeof manifest.duration === "number" && end > manifest.duration + 0.001) {
          failures.push(`web/src/assets/audio/sfx-sprite.json: ${slot}[${i}] end ${end.toFixed(4)}s > manifest.duration ${manifest.duration}s`);
        }
        if (srcSpriteDurationSec !== null && end > srcSpriteDurationSec + 0.05) {
          failures.push(`web/src/assets/audio/sfx-sprite.json: ${slot}[${i}] end ${end.toFixed(4)}s > container duration ${srcSpriteDurationSec.toFixed(4)}s`);
        }
        ordered.push({ label: `${slot}[${i}]`, start: tuple[0], dur: tuple[1] });
      }
    }
    ordered.sort((a, b) => a.start - b.start);
    for (let i = 1; i < ordered.length; i += 1) {
      const prev = ordered[i - 1];
      const cur = ordered[i];
      if (cur.start < prev.start + prev.dur - 1e-6) {
        failures.push(`web/src/assets/audio/sfx-sprite.json: ${cur.label} overlaps ${prev.label}`);
      }
    }
  } catch (err) {
    failures.push(`web/src/assets/audio/sfx-sprite.json: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 5. Offline 7-pack VoicePack AudioSprite gate (web/public/assets/vo & web/dist/assets/vo)
// Single-sourced directly from web/src/lib/audio/voicePackSchema.ts to prevent list drift.
function loadVoicePackSchemaConstants() {
  const schemaPath = path.join(srcRoot, "lib", "audio", "voicePackSchema.ts");
  const src = fs.readFileSync(schemaPath, "utf8");
  const parseConstStringArray = (name) => {
    const match = src.match(new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const;`));
    if (!match) {
      throw new Error(`Could not locate ${name} in ${path.relative(cwd, schemaPath)}`);
    }
    return [...match[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  };
  const speechMatch = src.match(
    /export const VOICE_SLOT_SPEECH_TEXT:\s*Record<VoiceSlotId,\s*string>\s*=\s*\{([\s\S]*?)\};/,
  );
  if (!speechMatch) {
    throw new Error(`Could not locate VOICE_SLOT_SPEECH_TEXT in ${path.relative(cwd, schemaPath)}`);
  }
  const packIds = [
    ...parseConstStringArray("AI_VOICE_PACK_IDS"),
    ...parseConstStringArray("HUMAN_VOICE_PACK_IDS"),
  ];
  const tileSlots = new Set(parseConstStringArray("VOICE_TILE_SLOTS"));
  const actionSlots = new Set(parseConstStringArray("VOICE_ACTION_SLOTS"));
  const slots = [...speechMatch[1].matchAll(/([a-z0-9_]+)\s*:\s*"[^"]+"/g)].map((m) => m[1]);
  if (packIds.length !== 7) {
    throw new Error(`Expected 7 canonical VoicePack IDs in schema, parsed ${packIds.length}`);
  }
  if (slots.length !== 46) {
    throw new Error(`Expected 46 canonical VoicePack slots in schema, parsed ${slots.length}`);
  }
  return { packIds, slots, tileSlots, actionSlots };
}

const {
  packIds: VOICE_PACK_IDS,
  slots: CANONICAL_VOICE_SLOTS,
  tileSlots: VOICE_TILE_SLOT_SET,
  actionSlots: VOICE_ACTION_SLOT_SET,
} = loadVoicePackSchemaConstants();
const MAX_VOICE_PACK_TOTAL_BYTES = 2 * 1024 * 1024; // 2.0 MiB single-binary budget ceiling
const MAX_VOICE_SLOT_DURATION_SEC = { tile: 3.5, action: 3.5, emote: 4.5 };
const hasAfinfo = process.platform === "darwin" && fs.existsSync("/usr/bin/afinfo");

function validateVoicePackRoot(voRoot) {
  const relRoot = path.relative(cwd, voRoot);
  if (!fs.existsSync(voRoot)) {
    failures.push(`${relRoot}: missing VoicePack directory`);
    return;
  }

  let totalBytes = 0;
  for (const packId of VOICE_PACK_IDS) {
    const packDir = path.join(voRoot, packId);
    const manifestPath = path.join(packDir, "manifest.json");
    const spritePath = path.join(packDir, "sprite.m4a");
    if (!fs.existsSync(manifestPath)) {
      failures.push(`${relRoot}/${packId}: missing manifest.json`);
      continue;
    }
    if (!fs.existsSync(spritePath)) {
      failures.push(`${relRoot}/${packId}: missing sprite.m4a`);
      continue;
    }

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (manifest.pack_id !== packId) {
        failures.push(`${relRoot}/${packId}/manifest.json: pack_id "${manifest.pack_id}" != "${packId}"`);
      }
      if (manifest.audio !== "sprite.m4a") {
        failures.push(`${relRoot}/${packId}/manifest.json: audio "${manifest.audio}" != "sprite.m4a"`);
      }
      if (!(typeof manifest.duration === "number" && manifest.duration > 0)) {
        failures.push(`${relRoot}/${packId}/manifest.json: invalid duration ${manifest.duration}`);
      }
      const sprites = manifest.sprites;
      if (!sprites || typeof sprites !== "object" || Array.isArray(sprites)) {
        failures.push(`${relRoot}/${packId}/manifest.json: missing sprites object`);
        continue;
      }

      const keys = Object.keys(sprites);
      const keySet = new Set(keys);
      const missingSlots = CANONICAL_VOICE_SLOTS.filter((s) => !keySet.has(s));
      const extraSlots = keys.filter((k) => !CANONICAL_VOICE_SLOTS.includes(k));
      if (missingSlots.length > 0) {
        failures.push(`${relRoot}/${packId}/manifest.json: missing canonical slots: ${missingSlots.join(", ")}`);
      }
      if (extraSlots.length > 0) {
        failures.push(`${relRoot}/${packId}/manifest.json: unexpected extra slots: ${extraSlots.join(", ")}`);
      }

      const bytes = fs.statSync(spritePath).size;
      if (bytes <= 1024) {
        failures.push(`${relRoot}/${packId}/sprite.m4a: file too small (${bytes} bytes)`);
      }
      totalBytes += bytes;

      const mvhdSec = readM4aDurationSeconds(spritePath);
      if (!(mvhdSec > 0)) {
        failures.push(`${relRoot}/${packId}/sprite.m4a: invalid mvhd duration ${mvhdSec}`);
      }
      let durationBoundSec = mvhdSec;
      if (hasAfinfo) {
        const out = execFileSync("/usr/bin/afinfo", [spritePath], { encoding: "utf8" });
        const m = out.match(/estimated duration:\s*([0-9.]+)\s*sec/);
        if (!m || !(Number(m[1]) > 0)) {
          failures.push(`${relRoot}/${packId}/sprite.m4a: afinfo reported invalid duration`);
        } else {
          durationBoundSec = Math.min(durationBoundSec, Number(m[1]));
        }
      }

      const ordered = CANONICAL_VOICE_SLOTS.filter((s) => Array.isArray(sprites[s])).map((s) => ({
        slot: s,
        start: sprites[s][0],
        dur: sprites[s][1],
      })).sort((a, b) => a.start - b.start);

      for (let i = 0; i < ordered.length; i += 1) {
        const cur = ordered[i];
        if (
          typeof cur.start !== "number" ||
          typeof cur.dur !== "number" ||
          !Number.isFinite(cur.start) ||
          !Number.isFinite(cur.dur) ||
          cur.start < 0 ||
          cur.dur <= 0
        ) {
          failures.push(`${relRoot}/${packId}/manifest.json: invalid slice for ${cur.slot}`);
          continue;
        }
        const maxSlotDur = VOICE_TILE_SLOT_SET.has(cur.slot)
          ? MAX_VOICE_SLOT_DURATION_SEC.tile
          : VOICE_ACTION_SLOT_SET.has(cur.slot)
            ? MAX_VOICE_SLOT_DURATION_SEC.action
            : MAX_VOICE_SLOT_DURATION_SEC.emote;
        if (cur.dur > maxSlotDur) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: ${cur.slot} duration ${cur.dur.toFixed(4)}s exceeds ${maxSlotDur}s ceiling (runaway TTS guard)`,
          );
        }
        if (cur.start + cur.dur > manifest.duration + 0.001) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: ${cur.slot} end ${(cur.start + cur.dur).toFixed(4)}s > manifest.duration ${manifest.duration}s`,
          );
        }
        if (cur.start + cur.dur > durationBoundSec + 0.05) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: ${cur.slot} end ${(cur.start + cur.dur).toFixed(4)}s > audio duration ${durationBoundSec.toFixed(4)}s`,
          );
        }
        if (i > 0) {
          const prev = ordered[i - 1];
          if (cur.start < prev.start + prev.dur - 1e-6) {
            failures.push(`${relRoot}/${packId}/manifest.json: slot ${cur.slot} overlaps ${prev.slot}`);
          }
        }
      }
    } catch (err) {
      failures.push(`${relRoot}/${packId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (totalBytes > MAX_VOICE_PACK_TOTAL_BYTES) {
    failures.push(
      `${relRoot}: total VoicePack .m4a size ${totalBytes} bytes exceeds ${MAX_VOICE_PACK_TOTAL_BYTES} bytes (2.0 MiB)`,
    );
  }
}

validateVoicePackRoot(path.join(publicDir, "assets", "vo"));
if (fs.existsSync(distDir)) {
  validateVoicePackRoot(path.join(distAssetsDir, "vo"));
}

// 5b. TableBgm gate (ADR-0018: web/public/assets/bgm & web/dist/assets/bgm parity, budget, container duration)
function loadBgmTrackIds() {
  const schemaPath = path.join(srcRoot, "lib", "audio", "bgmSchema.ts");
  const src = fs.readFileSync(schemaPath, "utf8");
  const match = src.match(/export const BGM_TRACK_IDS\s*=\s*\[([\s\S]*?)\]\s*as const;/);
  if (!match) {
    throw new Error(`Could not locate BGM_TRACK_IDS in ${path.relative(cwd, schemaPath)}`);
  }
  const ids = [...match[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  if (ids.length === 0) {
    throw new Error(`Parsed 0 BGM_TRACK_IDS from ${path.relative(cwd, schemaPath)}`);
  }
  return ids;
}

const BGM_CANONICAL_IDS = loadBgmTrackIds();
const MAX_BGM_TRACK_BYTES = Math.floor(2.5 * 1024 * 1024); // 2.5 MiB per ADR-0018
const MAX_BGM_TOTAL_BYTES = 5 * 1024 * 1024; // 5.0 MiB total per ADR-0018

function validateBgmRoot(bgmRoot) {
  const relRoot = path.relative(cwd, bgmRoot);
  if (!fs.existsSync(bgmRoot)) {
    failures.push(`${relRoot}: missing TableBgm directory`);
    return null;
  }
  const manifestPath = path.join(bgmRoot, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    failures.push(`${relRoot}: missing manifest.json`);
    return null;
  }

  const rawManifestText = fs.readFileSync(manifestPath, "utf8");
  const fileSizes = new Map();
  let totalBytes = 0;

  try {
    const manifest = JSON.parse(rawManifestText);
    if (!BGM_CANONICAL_IDS.includes(manifest.defaultTrackId)) {
      failures.push(`${relRoot}/manifest.json: invalid defaultTrackId "${manifest.defaultTrackId}"`);
    }
    if (!Array.isArray(manifest.tracks)) {
      failures.push(`${relRoot}/manifest.json: tracks must be an array`);
      return null;
    }
    const trackById = new Map();
    for (const track of manifest.tracks) {
      if (track && typeof track.id === "string") {
        trackById.set(track.id, track);
      }
    }
    for (const id of BGM_CANONICAL_IDS) {
      const track = trackById.get(id);
      if (!track) {
        failures.push(`${relRoot}/manifest.json: missing canonical track "${id}"`);
        continue;
      }
      if (track.loop !== true) {
        failures.push(`${relRoot}/manifest.json: track "${id}" must set loop: true`);
      }
      if (typeof track.file !== "string" || !track.file.endsWith(".m4a")) {
        failures.push(`${relRoot}/manifest.json: track "${id}" invalid .m4a file "${track.file}"`);
        continue;
      }
      const audioPath = path.join(bgmRoot, track.file);
      if (!fs.existsSync(audioPath)) {
        failures.push(`${relRoot}: missing audio file "${track.file}" for track "${id}"`);
        continue;
      }
      const bytes = fs.statSync(audioPath).size;
      fileSizes.set(track.file, bytes);
      if (bytes <= 1024) {
        failures.push(`${relRoot}/${track.file}: file too small (${bytes} bytes)`);
      }
      if (bytes > MAX_BGM_TRACK_BYTES) {
        failures.push(`${relRoot}/${track.file}: size ${bytes} bytes exceeds ${MAX_BGM_TRACK_BYTES} bytes (2.5 MiB)`);
      }
      if (typeof track.sizeBytes === "number" && track.sizeBytes !== bytes) {
        failures.push(`${relRoot}/${track.file}: size ${bytes} bytes != manifest sizeBytes ${track.sizeBytes}`);
      }
      totalBytes += bytes;

      const mvhdSec = readM4aDurationSeconds(audioPath);
      if (!(mvhdSec > 0)) {
        failures.push(`${relRoot}/${track.file}: invalid mvhd duration ${mvhdSec}`);
      }
      if (typeof track.durationSec !== "number" || Math.abs(mvhdSec - track.durationSec) > 1.0) {
        failures.push(
          `${relRoot}/${track.file}: mvhd duration ${mvhdSec.toFixed(3)}s diverges from manifest durationSec ${track.durationSec}`,
        );
      }
      if (hasAfinfo) {
        const out = execFileSync("/usr/bin/afinfo", [audioPath], { encoding: "utf8" });
        const m = out.match(/estimated duration:\s*([0-9.]+)\s*sec/);
        if (!m || !(Number(m[1]) > 0)) {
          failures.push(`${relRoot}/${track.file}: afinfo reported invalid duration`);
        }
      }
    }
    if (totalBytes > MAX_BGM_TOTAL_BYTES) {
      failures.push(`${relRoot}: total TableBgm .m4a size ${totalBytes} bytes exceeds ${MAX_BGM_TOTAL_BYTES} bytes (5.0 MiB)`);
    }
  } catch (err) {
    failures.push(`${relRoot}/manifest.json: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  return { rawManifestText, fileSizes };
}

const publicBgmInfo = validateBgmRoot(path.join(publicDir, "assets", "bgm"));
if (fs.existsSync(distDir)) {
  const distBgmInfo = validateBgmRoot(path.join(distAssetsDir, "bgm"));
  if (publicBgmInfo && distBgmInfo) {
    if (publicBgmInfo.rawManifestText !== distBgmInfo.rawManifestText) {
      failures.push("web/dist/assets/bgm/manifest.json differs from web/public/assets/bgm/manifest.json");
    }
    for (const [file, pubBytes] of publicBgmInfo.fileSizes.entries()) {
      const distBytes = distBgmInfo.fileSizes.get(file);
      if (distBytes !== pubBytes) {
        failures.push(`web/dist/assets/bgm/${file} size (${distBytes}) differs from web/public/assets/bgm/${file} (${pubBytes})`);
      }
    }
  }
}

// 6. PWA manifest, apple-touch-icon, exact PNG dimensions, app-icon master & web/dist parity
const appIconMasterPath = path.join(webRoot, "assets-src", "app-icon", "app-icon-master.png");
if (!fs.existsSync(appIconMasterPath)) {
  failures.push("missing web/assets-src/app-icon/app-icon-master.png");
} else {
  try {
    const masterDims = readPngIhdrDimensions(appIconMasterPath);
    if (
      masterDims.width !== masterDims.height ||
      masterDims.width < 1024 ||
      masterDims.width > MAX_TEX_DIM
    ) {
      failures.push(
        `web/assets-src/app-icon/app-icon-master.png: expected square PNG between 1024x1024 and ${MAX_TEX_DIM}x${MAX_TEX_DIM}, got ${masterDims.width}x${masterDims.height}`,
      );
    }
  } catch (err) {
    failures.push(`web/assets-src/app-icon/app-icon-master.png: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function validatePwaIconFile(relIcon, expectedW, expectedH, sourceLabel) {
  const pubIcon = path.join(publicDir, relIcon);
  if (!fs.existsSync(pubIcon)) {
    failures.push(`${sourceLabel}: missing public icon ${path.relative(cwd, pubIcon)}`);
    return;
  }
  try {
    const dims = readPngIhdrDimensions(pubIcon);
    if (dims.width !== expectedW || dims.height !== expectedH) {
      failures.push(
        `${path.relative(cwd, pubIcon)}: expected ${expectedW}x${expectedH} (${sourceLabel}), got ${dims.width}x${dims.height}`,
      );
    }
  } catch (err) {
    failures.push(`${path.relative(cwd, pubIcon)}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (fs.existsSync(distDir)) {
    const distIcon = path.join(distDir, relIcon);
    if (!fs.existsSync(distIcon)) {
      failures.push(`web/dist: missing built PWA icon ${path.relative(cwd, distIcon)}`);
    } else {
      try {
        const distDims = readPngIhdrDimensions(distIcon);
        if (distDims.width !== expectedW || distDims.height !== expectedH) {
          failures.push(
            `${path.relative(cwd, distIcon)}: expected ${expectedW}x${expectedH} (${sourceLabel}), got ${distDims.width}x${distDims.height}`,
          );
        }
        if (!fs.readFileSync(pubIcon).equals(fs.readFileSync(distIcon))) {
          failures.push(`${path.relative(cwd, distIcon)}: differs from ${path.relative(cwd, pubIcon)} (rebuild web/dist)`);
        }
      } catch (err) {
        failures.push(`${path.relative(cwd, distIcon)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

const publicManifestPath = path.join(publicDir, "manifest.webmanifest");
if (!fs.existsSync(publicManifestPath)) {
  failures.push("missing web/public/manifest.webmanifest");
} else {
  try {
    const manifest = JSON.parse(fs.readFileSync(publicManifestPath, "utf8"));
    if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
      failures.push("web/public/manifest.webmanifest: icons must be a non-empty array");
    } else {
      const seenManifestIcons = new Map();
      for (const icon of manifest.icons) {
        if (!icon || typeof icon.src !== "string" || icon.src.trim().length === 0) {
          failures.push("web/public/manifest.webmanifest: icon entry missing src");
          continue;
        }
        const relIcon = icon.src.replace(/^\/+/, "");
        const sizeMatch = typeof icon.sizes === "string" ? icon.sizes.trim().match(/^(\d+)x(\d+)$/) : null;
        if (!sizeMatch) {
          failures.push(`web/public/manifest.webmanifest: icon ${icon.src} missing valid WxH sizes`);
          continue;
        }
        const expectedW = Number.parseInt(sizeMatch[1], 10);
        const expectedH = Number.parseInt(sizeMatch[2], 10);
        seenManifestIcons.set(relIcon, `${expectedW}x${expectedH}`);
        validatePwaIconFile(relIcon, expectedW, expectedH, "web/public/manifest.webmanifest");
      }
      for (const [reqRel, reqSize] of [
        ["icons/icon-192.png", "192x192"],
        ["icons/icon-512.png", "512x512"],
      ]) {
        if (seenManifestIcons.get(reqRel) !== reqSize) {
          failures.push(`web/public/manifest.webmanifest: must declare /${reqRel} with sizes "${reqSize}"`);
        }
      }
    }
    if (fs.existsSync(distDir) && !fs.existsSync(path.join(distDir, "manifest.webmanifest"))) {
      failures.push("web/dist: missing built manifest.webmanifest");
    }
  } catch (err) {
    failures.push(`web/public/manifest.webmanifest: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const pwaIndexHtmlPath = path.join(webRoot, "index.html");
if (fs.existsSync(pwaIndexHtmlPath)) {
  const indexHtml = fs.readFileSync(pwaIndexHtmlPath, "utf8");
  const appleIconLinkMatch = indexHtml.match(
    /<link\b[^>]*\brel=["\x27]apple-touch-icon["\x27][^>]*>/i,
  );
  if (!appleIconLinkMatch) {
    failures.push("web/index.html: missing <link rel=\"apple-touch-icon\" href=\"/icons/apple-touch-icon.png\" />");
  } else {
    const hrefMatch = appleIconLinkMatch[0].match(/\bhref=["\x27]([^"\x27]+)["\x27]/i);
    if (!hrefMatch || !hrefMatch[1].trim()) {
      failures.push("web/index.html: apple-touch-icon link missing href");
    } else {
      const relAppleIcon = hrefMatch[1].trim().replace(/^\/+/, "");
      validatePwaIconFile(relAppleIcon, 180, 180, "web/index.html apple-touch-icon");
    }
  }
}

// 7. Zero-Pixi boundary in pure table & persona modules (inverted allowlist: protect new files by default)
const pixiImportRegex = /\bfrom\s+["\x27]pixi\.js["\x27]|import\s+["\x27]pixi\.js["\x27]|require\(\s*["\x27]pixi\.js["\x27]\s*\)/;
const pixiAllowedFiles = new Set([
  "web/src/lib/table/TableCanvas.svelte",
  "web/src/lib/table/feltBackdrop.ts",
  "web/src/lib/table/paperGrainFilter.ts",
  "web/src/lib/table/tableRenderer.ts",
  "web/src/lib/table/testFixtures.ts",
  "web/src/lib/table/tileAtlas.ts",
]);
for (const dir of [path.join(srcRoot, "lib", "table"), path.join(srcRoot, "lib", "personas")]) {
  for (const fullPath of collectFiles(dir)) {
    const base = path.basename(fullPath);
    if (/\.test\.[cm]?[jt]s$/.test(base) || !/\.(ts|js|svelte)$/.test(base)) {
      continue;
    }
    const relFile = path.relative(cwd, fullPath).split(path.sep).join("/");
    if (pixiAllowedFiles.has(relFile)) {
      continue;
    }
    const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
    if (pixiImportRegex.test(clean)) {
      failures.push(`${relFile}: prohibited pixi.js import in pure/non-canvas module`);
    }
  }
}

// 8. ADR-0017 mobile fullscreen & safe-area mechanical safeguards
const indexHtmlPath = path.join(webRoot, "index.html");
if (!fs.existsSync(indexHtmlPath)) {
  failures.push("missing web/index.html");
} else {
  const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
  for (const [label, regex] of [
    ["viewport-fit=cover", /\bviewport-fit=cover\b/],
    ["mobile-web-app-capable meta", /name=["\x27]mobile-web-app-capable["\x27]/],
    ["apple-mobile-web-app-capable meta", /name=["\x27]apple-mobile-web-app-capable["\x27]/],
  ]) {
    if (!regex.test(indexHtml)) {
      failures.push(`web/index.html: missing ${label} (ADR-0017)`);
    }
  }
}

const platformDir = path.join(srcRoot, "lib", "platform");
for (const fullPath of collectFiles(platformDir)) {
  const base = path.basename(fullPath);
  if (/\.test\.[cm]?[jt]s$/.test(base) || !/\.(ts|js|svelte)$/.test(base)) {
    continue;
  }
  const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
  const lines = clean.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (/\bscrollTo\s*\(/.test(lines[idx])) {
      failures.push(
        `${path.relative(cwd, fullPath)}:${idx + 1}: prohibited iOS fake-scroll address-bar hack (ADR-0017): ${lines[idx].trim()}`,
      );
    }
  }
}

for (const fullPath of collectFiles(srcRoot)) {
  if (!fullPath.endsWith(".svelte")) {
    continue;
  }
  const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
  if (/\brole=["\x27]dialog["\x27]|\baria-modal=["\x27]true["\x27]/.test(clean)) {
    if (!/--modal-safe-pad-|env\(\s*safe-area-inset-/.test(clean)) {
      failures.push(
        `${path.relative(cwd, fullPath)}: dialog/modal overlay must consume --modal-safe-pad-* or env(safe-area-inset-*) (ADR-0017)`,
      );
    }
  }
}

if (failures.length > 0) {
  console.error("ERROR: web safeguard / asset gate check failed:");
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}

console.log("check-web-safeguards: OK");
'