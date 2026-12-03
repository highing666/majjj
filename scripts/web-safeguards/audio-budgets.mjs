import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { collectFiles } from "./lib/fs-utils.mjs";
import { readM4aDurationSeconds } from "./lib/media-parsers.mjs";

const MAX_M4A_BYTES = 600 * 1024;
const MAX_M4A_DURATION_SEC = 25.0;
const MAX_VOICE_PACK_TOTAL_BYTES = 2 * 1024 * 1024; // 2.0 MiB single-binary budget ceiling
const MAX_VOICE_SLOT_DURATION_SEC = { tile: 3.5, action: 3.5, emote: 4.5 };
const MAX_BGM_TRACK_BYTES = Math.floor(2.5 * 1024 * 1024); // 2.5 MiB per ADR-0018
const MAX_BGM_TOTAL_BYTES = 5 * 1024 * 1024; // 5.0 MiB total per ADR-0018

function loadVoicePackSchemaConstants(cwd, srcRoot) {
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
  const aiPackIds = parseConstStringArray("AI_VOICE_PACK_IDS");
  const humanPackIds = parseConstStringArray("HUMAN_VOICE_PACK_IDS");
  const packIds = [...aiPackIds, ...humanPackIds];
  const tileSlots = new Set(parseConstStringArray("VOICE_TILE_SLOTS"));
  const actionSlots = new Set(parseConstStringArray("VOICE_ACTION_SLOTS"));
  const humanOnlySlots = new Set(parseConstStringArray("HUMAN_ONLY_VOICE_SLOTS"));
  const slots = [...speechMatch[1].matchAll(/([a-z0-9_]+)\s*:\s*"[^"]+"/g)].map((m) => m[1]);
  if (packIds.length !== 7) {
    throw new Error(`Expected 7 canonical VoicePack IDs in schema, parsed ${packIds.length}`);
  }
  if (slots.length !== 47) {
    throw new Error(`Expected 47 canonical VoicePack slots in schema, parsed ${slots.length}`);
  }
  const requiredBaseSlots = slots.filter((slot) => !humanOnlySlots.has(slot));
  return {
    packIds,
    humanPackIdSet: new Set(humanPackIds),
    slots,
    requiredBaseSlots,
    tileSlots,
    actionSlots,
  };
}

function loadBgmTrackIds(cwd, srcRoot) {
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

export function checkAudioBudgets(ctx, failures) {
  const { cwd, srcRoot, srcAssetsDir, publicDir, distDir, distAssetsDir } = ctx;
  const hasAfinfo = process.platform === "darwin" && fs.existsSync("/usr/bin/afinfo");

  // 4. TableSfx AudioSprite .m4a budget (ADR-0018): <= 600 KiB AND parsed mvhd duration <= 25.0 s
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
        failures.push(
          `${path.relative(cwd, file)}: size ${bytes} bytes exceeds ${MAX_M4A_BYTES} bytes`,
        );
      }
      const sec = readM4aDurationSeconds(file);
      if (!(sec > 0 && sec <= MAX_M4A_DURATION_SEC)) {
        failures.push(
          `${path.relative(cwd, file)}: mvhd duration ${sec.toFixed(3)}s must be > 0 and <= ${MAX_M4A_DURATION_SEC}s`,
        );
      }
      if (file === srcSpriteM4a) {
        srcSpriteDurationSec = sec;
      }
    } catch (err) {
      failures.push(
        `${path.relative(cwd, file)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (!fs.existsSync(srcSpriteJson)) {
    failures.push("missing web/src/assets/audio/sfx-sprite.json");
  } else {
    try {
      const audioTypesSrc = fs.readFileSync(
        path.join(srcRoot, "lib", "audio", "audioTypes.ts"),
        "utf8",
      );
      const slotsMatch = audioTypesSrc.match(
        /export const ALL_SFX_SLOTS[\s\S]*?=\s*\[([\s\S]*?)\];/,
      );
      if (!slotsMatch) {
        throw new Error("Could not locate ALL_SFX_SLOTS in web/src/lib/audio/audioTypes.ts");
      }
      const canonicalSfxSlots = [...slotsMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
      if (canonicalSfxSlots.length !== 15) {
        throw new Error(
          `Expected 15 canonical SFX slots in audioTypes.ts, parsed ${canonicalSfxSlots.length}`,
        );
      }
      const manifest = JSON.parse(fs.readFileSync(srcSpriteJson, "utf8"));
      if (
        !(
          typeof manifest.duration === "number" &&
          manifest.duration > 0 &&
          manifest.duration <= MAX_M4A_DURATION_SEC
        )
      ) {
        failures.push(
          `web/src/assets/audio/sfx-sprite.json: invalid duration ${manifest.duration}`,
        );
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
            failures.push(
              `web/src/assets/audio/sfx-sprite.json: invalid slice tuple for ${slot}[${i}]`,
            );
            continue;
          }
          const end = tuple[0] + tuple[1];
          if (typeof manifest.duration === "number" && end > manifest.duration + 0.001) {
            failures.push(
              `web/src/assets/audio/sfx-sprite.json: ${slot}[${i}] end ${end.toFixed(4)}s > manifest.duration ${manifest.duration}s`,
            );
          }
          if (srcSpriteDurationSec !== null && end > srcSpriteDurationSec + 0.05) {
            failures.push(
              `web/src/assets/audio/sfx-sprite.json: ${slot}[${i}] end ${end.toFixed(4)}s > container duration ${srcSpriteDurationSec.toFixed(4)}s`,
            );
          }
          ordered.push({ label: `${slot}[${i}]`, start: tuple[0], dur: tuple[1] });
        }
      }
      ordered.sort((a, b) => a.start - b.start);
      for (let i = 1; i < ordered.length; i += 1) {
        const prev = ordered[i - 1];
        const cur = ordered[i];
        if (cur.start < prev.start + prev.dur - 1e-6) {
          failures.push(
            `web/src/assets/audio/sfx-sprite.json: ${cur.label} overlaps ${prev.label}`,
          );
        }
      }
    } catch (err) {
      failures.push(
        `web/src/assets/audio/sfx-sprite.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 5. Offline 7-pack VoicePack AudioSprite gate (web/public/assets/vo & web/dist/assets/vo)
  const {
    packIds: VOICE_PACK_IDS,
    humanPackIdSet: HUMAN_VOICE_PACK_ID_SET,
    slots: CANONICAL_VOICE_SLOTS,
    requiredBaseSlots: REQUIRED_BASE_VOICE_SLOTS,
    tileSlots: VOICE_TILE_SLOT_SET,
    actionSlots: VOICE_ACTION_SLOT_SET,
  } = loadVoicePackSchemaConstants(cwd, srcRoot);

  function validateVoicePackRoot(voRoot) {
    const relRoot = path.relative(cwd, voRoot);
    if (!fs.existsSync(voRoot)) {
      failures.push(`${relRoot}: missing VoicePack directory`);
      return null;
    }

    const manifests = new Map();
    const m4aSizes = new Map();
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
        const rawManifestText = fs.readFileSync(manifestPath, "utf8");
        manifests.set(packId, rawManifestText);
        const manifest = JSON.parse(rawManifestText);
        if (manifest.pack_id !== packId) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: pack_id "${manifest.pack_id}" != "${packId}"`,
          );
        }
        if (manifest.audio !== "sprite.m4a") {
          failures.push(
            `${relRoot}/${packId}/manifest.json: audio "${manifest.audio}" != "sprite.m4a"`,
          );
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
        const requiredSlots = HUMAN_VOICE_PACK_ID_SET.has(packId)
          ? CANONICAL_VOICE_SLOTS
          : REQUIRED_BASE_VOICE_SLOTS;
        const missingSlots = requiredSlots.filter((s) => !keySet.has(s));
        const extraSlots = keys.filter((k) => !CANONICAL_VOICE_SLOTS.includes(k));
        if (missingSlots.length > 0) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: missing required canonical slots: ${missingSlots.join(", ")}`,
          );
        }
        if (extraSlots.length > 0) {
          failures.push(
            `${relRoot}/${packId}/manifest.json: unexpected extra slots: ${extraSlots.join(", ")}`,
          );
        }

        const bytes = fs.statSync(spritePath).size;
        m4aSizes.set(packId, bytes);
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

        const ordered = CANONICAL_VOICE_SLOTS.filter((s) => Array.isArray(sprites[s]))
          .map((s) => ({
            slot: s,
            start: sprites[s][0],
            dur: sprites[s][1],
          }))
          .sort((a, b) => a.start - b.start);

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
              failures.push(
                `${relRoot}/${packId}/manifest.json: slot ${cur.slot} overlaps ${prev.slot}`,
              );
            }
          }
        }
      } catch (err) {
        failures.push(
          `${relRoot}/${packId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (totalBytes > MAX_VOICE_PACK_TOTAL_BYTES) {
      failures.push(
        `${relRoot}: total VoicePack .m4a size ${totalBytes} bytes exceeds ${MAX_VOICE_PACK_TOTAL_BYTES} bytes (2.0 MiB)`,
      );
    }

    return { manifests, m4aSizes };
  }

  const publicVoInfo = validateVoicePackRoot(path.join(publicDir, "assets", "vo"));
  if (fs.existsSync(distDir)) {
    const distVoInfo = validateVoicePackRoot(path.join(distAssetsDir, "vo"));
    if (publicVoInfo && distVoInfo) {
      for (const packId of VOICE_PACK_IDS) {
        const pubManifest = publicVoInfo.manifests.get(packId);
        const distManifest = distVoInfo.manifests.get(packId);
        if (pubManifest !== undefined && distManifest !== undefined && pubManifest !== distManifest) {
          failures.push(
            `web/dist/assets/vo/${packId}/manifest.json differs from web/public/assets/vo/${packId}/manifest.json`,
          );
        }
        const pubBytes = publicVoInfo.m4aSizes.get(packId);
        const distBytes = distVoInfo.m4aSizes.get(packId);
        if (pubBytes !== undefined && distBytes !== undefined && pubBytes !== distBytes) {
          failures.push(
            `web/dist/assets/vo/${packId}/sprite.m4a size (${distBytes}) differs from web/public/assets/vo/${packId}/sprite.m4a (${pubBytes})`,
          );
        }
      }
    }
  }

  // 5b. TableBgm gate (ADR-0018: web/public/assets/bgm & web/dist/assets/bgm parity, budget, container duration)
  const BGM_CANONICAL_IDS = loadBgmTrackIds(cwd, srcRoot);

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
        failures.push(
          `${relRoot}/manifest.json: invalid defaultTrackId "${manifest.defaultTrackId}"`,
        );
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
          failures.push(
            `${relRoot}/${track.file}: size ${bytes} bytes exceeds ${MAX_BGM_TRACK_BYTES} bytes (2.5 MiB)`,
          );
        }
        if (typeof track.sizeBytes === "number" && track.sizeBytes !== bytes) {
          failures.push(
            `${relRoot}/${track.file}: size ${bytes} bytes != manifest sizeBytes ${track.sizeBytes}`,
          );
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
        failures.push(
          `${relRoot}: total TableBgm .m4a size ${totalBytes} bytes exceeds ${MAX_BGM_TOTAL_BYTES} bytes (5.0 MiB)`,
        );
      }
    } catch (err) {
      failures.push(
        `${relRoot}/manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    return { rawManifestText, fileSizes };
  }

  const publicBgmInfo = validateBgmRoot(path.join(publicDir, "assets", "bgm"));
  if (fs.existsSync(distDir)) {
    const distBgmInfo = validateBgmRoot(path.join(distAssetsDir, "bgm"));
    if (publicBgmInfo && distBgmInfo) {
      if (publicBgmInfo.rawManifestText !== distBgmInfo.rawManifestText) {
        failures.push(
          "web/dist/assets/bgm/manifest.json differs from web/public/assets/bgm/manifest.json",
        );
      }
      for (const [file, pubBytes] of publicBgmInfo.fileSizes.entries()) {
        const distBytes = distBgmInfo.fileSizes.get(file);
        if (distBytes !== pubBytes) {
          failures.push(
            `web/dist/assets/bgm/${file} size (${distBytes}) differs from web/public/assets/bgm/${file} (${pubBytes})`,
          );
        }
      }
    }
  }
}
