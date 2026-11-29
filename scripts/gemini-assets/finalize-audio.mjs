#!/usr/bin/env node
import { execFileSync as defaultExecFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BGM_TRACKS, SFX_SLOTS } from "./catalog.mjs";

export const MAX_BGM_TRACK_BYTES = 2_621_440; // 2.5 MiB per ADR-0018
export const MAX_BGM_TOTAL_BYTES = 5_242_880; // 5.0 MiB combined per ADR-0018
export const MAX_SFX_SPRITE_DURATION_SEC = 25.0; // ADR-0018 AudioSprite ceiling
export const SFX_CLIP_GAP_SEC = 0.1;

export const SFX_SLOT_VARIANT_COUNTS = {
  hover: 1,
  select: 1,
  action_prompt: 1,
  pass: 1,
  draw: 3,
  discard_light: 3,
  discard_heavy: 3,
  meld_pon: 2,
  meld_kong: 1,
  added_kong_suspense: 1,
  win_tier_1: 1,
  win_tier_2: 1,
  win_tier_3: 1,
  draw_game: 1,
  confirm: 1,
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIO_OPS_PY = path.join(__dirname, "audio_ops.py");

function assertSafeFilename(filename, slotKey) {
  if (!filename || filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    throw new Error(`定稿清单包含非法文件名 (${slotKey}): "${String(filename)}"`);
  }
}

function assertFileExists(absPath, slotKey) {
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`找不到定稿音频源文件 (${slotKey}): ${absPath}`);
  }
  return absPath;
}

export function parseAudioGalleryPicks(rawPicksDoc) {
  const picksObj =
    rawPicksDoc &&
    typeof rawPicksDoc === "object" &&
    rawPicksDoc.picks &&
    typeof rawPicksDoc.picks === "object"
      ? rawPicksDoc.picks
      : rawPicksDoc;
  if (!picksObj || typeof picksObj !== "object" || Array.isArray(picksObj)) {
    throw new Error("定稿清单 JSON 格式无效：需要包含 picks 映射对象");
  }

  const bgmMap = new Map();
  const sfxMap = new Map();

  for (const pickKey of Object.keys(picksObj)) {
    const parts = pickKey.split(":");
    const section = parts[0];
    if (section === "bgm") {
      if (parts.length !== 3) {
        throw new Error(`牌桌配乐定稿键格式无效: "${pickKey}"`);
      }
      const [, trackId, filename] = parts;
      const slotKey = `bgm:${trackId}`;
      assertSafeFilename(filename, slotKey);
      if (bgmMap.has(trackId)) {
        throw new Error(
          `同一牌桌配乐槽位存在重复定稿项 (${slotKey}): "${bgmMap.get(trackId)}" 与 "${filename}"，请仅保留唯一定稿`,
        );
      }
      bgmMap.set(trackId, filename);
    } else if (section === "sfx") {
      if (parts.length !== 3) {
        throw new Error(`动作音效定稿键格式无效: "${pickKey}"`);
      }
      const [, slotId, filename] = parts;
      const slotKey = `sfx:${slotId}`;
      assertSafeFilename(filename, slotKey);
      if (!sfxMap.has(slotId)) {
        sfxMap.set(slotId, []);
      }
      const list = sfxMap.get(slotId);
      if (!list.includes(filename)) {
        list.push(filename);
      }
    }
  }

  const missing = [];
  const bgm = {};
  for (const track of BGM_TRACKS) {
    const filename = bgmMap.get(track.id);
    if (!filename) {
      missing.push(`bgm:${track.id}`);
    } else {
      bgm[track.id] = filename;
    }
  }

  const sfx = {};
  const variantErrors = [];
  for (const slot of SFX_SLOTS) {
    const files = sfxMap.get(slot.id) ?? [];
    const requiredCount = SFX_SLOT_VARIANT_COUNTS[slot.id] ?? 1;
    if (files.length === 0) {
      missing.push(`sfx:${slot.id}`);
    } else if (files.length < requiredCount) {
      variantErrors.push(`sfx:${slot.id} (需要至少 ${requiredCount} 个变体，当前 ${files.length} 个)`);
    } else {
      sfx[slot.id] = files;
    }
  }

  if (missing.length > 0) {
    throw new Error(`定稿清单缺少必选听觉槽位（共 ${missing.length} 项）：${missing.join(", ")}`);
  }
  if (variantErrors.length > 0) {
    throw new Error(`动作音效多变体数量不足：${variantErrors.join(", ")}`);
  }

  return { bgm, sfx };
}

function loadProvenance(provenancePath) {
  if (!provenancePath || !fs.existsSync(provenancePath)) {
    return {};
  }
  const raw = JSON.parse(fs.readFileSync(provenancePath, "utf8"));
  return raw && typeof raw === "object" ? raw : {};
}

export function planAudioFinalization(options) {
  const picksPath = path.resolve(options.picksPath);
  if (!fs.existsSync(picksPath)) {
    throw new Error(`找不到定稿清单文件: ${picksPath}`);
  }
  const rawPicks = JSON.parse(fs.readFileSync(picksPath, "utf8"));
  const resolved = parseAudioGalleryPicks(rawPicks);

  const candidatesDir = path.resolve(options.candidatesDir || ".gemini-assets-staging/candidates");
  const repoRoot = path.resolve(options.repoRoot || process.cwd());
  const provenancePath = options.provenancePath
    ? path.resolve(options.provenancePath)
    : path.join(path.dirname(candidatesDir), "sfx-provenance.json");
  const provenance = loadProvenance(provenancePath);

  const bgmTracks = BGM_TRACKS.map((track) => ({
    id: track.id,
    title: track.title,
    style: track.style,
    sourcePath: assertFileExists(
      path.join(candidatesDir, "bgm", resolved.bgm[track.id]),
      `bgm:${track.id}`,
    ),
    outputPath: path.join(repoRoot, `web/public/assets/bgm/${track.id}.m4a`),
    bitrate: 160000,
    provenance: "Lyria 3.5 (Gemini API offline generation)",
  }));

  const sfxSlots = SFX_SLOTS.map((slot) => {
    const pickedFiles = resolved.sfx[slot.id];
    const clips = pickedFiles.map((filename, idx) => {
      const outName =
        pickedFiles.length === 1
          ? `${slot.id}.wav`
          : `${slot.id}_${String(idx + 1).padStart(2, "0")}.wav`;
      const provEntry = provenance[filename];
      return {
        sourceName: filename,
        sourcePath: assertFileExists(path.join(candidatesDir, "sfx", filename), `sfx:${slot.id}`),
        outputPath: path.join(repoRoot, `web/assets-src/audio/sfx/${outName}`),
        license: provEntry?.license || "Gemini API Offline Generation",
      };
    });
    return {
      id: slot.id,
      label: slot.label,
      category: slot.category,
      clips,
    };
  });

  return {
    picksPath,
    candidatesDir,
    repoRoot,
    maxBgmTrackBytes: MAX_BGM_TRACK_BYTES,
    maxBgmTotalBytes: MAX_BGM_TOTAL_BYTES,
    maxSfxSpriteDurationSec: MAX_SFX_SPRITE_DURATION_SEC,
    sfxClipGapSec: SFX_CLIP_GAP_SEC,
    bgmTracks,
    bgmManifestPath: path.join(repoRoot, "web/public/assets/bgm/manifest.json"),
    sfxSlots,
    sfxManifestPath: path.join(repoRoot, "web/assets-src/audio/sfx/manifest.json"),
  };
}

export function runFinalizeAudio(options, deps = {}) {
  const execFile = deps.execFileSync ?? defaultExecFileSync;
  const writeOut = deps.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const plan = planAudioFinalization(options);
  const totalSfxClips = plan.sfxSlots.reduce((sum, s) => sum + s.clips.length, 0);

  if (options.dryRun) {
    if (!options.json) {
      writeOut(
        `[DRY-RUN] 听觉定稿计划校验通过：${plan.bgmTracks.length} 首牌桌配乐 + ${plan.sfxSlots.length} 个动作音效槽位（共 ${totalSfxClips} 个母带 WAV，零磁盘写入）`,
      );
    }
    return { dryRun: true, plan };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "majjj-finalize-audio-plan-"));
  const planPath = path.join(tmpDir, "plan.json");
  try {
    fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    const rawOut = execFile(
      "uv",
      ["run", "--offline", "--with", "numpy", "python3", AUDIO_OPS_PY, "finalize", "--plan", planPath],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const parsed = rawOut && rawOut.trim() ? JSON.parse(rawOut) : { outputs: [] };
    if (!options.json) {
      writeOut(`[OK] 已定稿打包 ${parsed.outputs?.length ?? 0} 个听觉资产文件。`);
    }
    return { dryRun: false, plan, result: parsed };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv) {
  const opts = {
    picksPath: null,
    candidatesDir: ".gemini-assets-staging/candidates",
    provenancePath: null,
    repoRoot: process.cwd(),
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "--picks":
        opts.picksPath = nextValue();
        break;
      case "--candidates":
        opts.candidatesDir = nextValue();
        break;
      case "--provenance":
        opts.provenancePath = nextValue();
        break;
      case "--repo-root":
        opts.repoRoot = nextValue();
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help || !opts.picksPath) {
      process.stdout.write(
        "用法: node scripts/gemini-assets/finalize-audio.mjs --picks <picks.json> [--candidates <dir>] [--provenance <json>] [--repo-root <dir>] [--dry-run] [--json]\n",
      );
      process.exit(opts.help ? 0 : 2);
    }
    const res = runFinalizeAudio(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    }
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
