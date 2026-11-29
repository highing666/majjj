#!/usr/bin/env node
import { execFileSync as defaultExecFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CALLIGRAPHY_EMBLEMS, PERSONAS, PERSONA_MOODS } from "./catalog.mjs";

export const ATLAS_FRAME_SIZE = 512;
export const ATLAS_PAD = 4;
export const ATLAS_COLS = 3;
export const ATLAS_ROWS = 2;
export const ATLAS_CELL_STRIDE = ATLAS_FRAME_SIZE + ATLAS_PAD * 2;
export const ATLAS_SHEET_WIDTH = ATLAS_COLS * ATLAS_CELL_STRIDE; // 1560 <= 2048
export const ATLAS_SHEET_HEIGHT = ATLAS_ROWS * ATLAS_CELL_STRIDE; // 1040 <= 2048
export const MAX_TEXTURE_DIM = 2048;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_OPS_PY = path.join(__dirname, "image_ops.py");

export function buildPersonaAtlasManifest(personaId) {
  if (!PERSONAS.some((p) => p.id === personaId)) {
    throw new Error(`未知的牌友角色: "${String(personaId)}"`);
  }
  const frames = {};
  for (let idx = 0; idx < PERSONA_MOODS.length; idx += 1) {
    const mood = PERSONA_MOODS[idx];
    const col = idx % ATLAS_COLS;
    const row = Math.floor(idx / ATLAS_COLS);
    const x = ATLAS_PAD + col * ATLAS_CELL_STRIDE;
    const y = ATLAS_PAD + row * ATLAS_CELL_STRIDE;
    frames[`persona_${personaId}_${mood.id}`] = {
      frame: { x, y, w: ATLAS_FRAME_SIZE, h: ATLAS_FRAME_SIZE },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: ATLAS_FRAME_SIZE, h: ATLAS_FRAME_SIZE },
      sourceSize: { w: ATLAS_FRAME_SIZE, h: ATLAS_FRAME_SIZE },
    };
  }
  return {
    frames,
    meta: {
      app: "majjj-gemini-finalize-visuals",
      version: "1.0",
      image: `${personaId}.webp`,
      format: "RGBA8888",
      size: { w: ATLAS_SHEET_WIDTH, h: ATLAS_SHEET_HEIGHT },
      scale: "2",
    },
  };
}

function recordUniquePick(bucket, slotKey, filename) {
  if (!filename || filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    throw new Error(`定稿清单包含非法文件名 (${slotKey}): "${String(filename)}"`);
  }
  if (bucket.has(slotKey)) {
    throw new Error(
      `同一槽位存在重复定稿项 (${slotKey}): "${bucket.get(slotKey)}" 与 "${filename}"，请仅保留唯一定稿`,
    );
  }
  bucket.set(slotKey, filename);
}

export function parseGalleryPicks(rawPicksDoc) {
  const picksObj =
    rawPicksDoc && typeof rawPicksDoc === "object" && rawPicksDoc.picks && typeof rawPicksDoc.picks === "object"
      ? rawPicksDoc.picks
      : rawPicksDoc;
  if (!picksObj || typeof picksObj !== "object" || Array.isArray(picksObj)) {
    throw new Error("定稿清单 JSON 格式无效：需要包含 picks 映射对象");
  }

  const slotMap = new Map();
  for (const pickKey of Object.keys(picksObj)) {
    const parts = pickKey.split(":");
    const section = parts[0];
    if (section === "app-icon" || section === "table-felt" || section === "lobby-bg") {
      if (parts.length !== 2) {
        throw new Error(`定稿键格式无效: "${pickKey}"`);
      }
      recordUniquePick(slotMap, section, parts[1]);
    } else if (section === "persona") {
      if (parts.length !== 4) {
        throw new Error(`角色定稿键格式无效: "${pickKey}"`);
      }
      const [, personaId, moodId, filename] = parts;
      if (moodId === "anchor") {
        continue;
      }
      recordUniquePick(slotMap, `persona:${personaId}:${moodId}`, filename);
    } else if (section === "calligraphy") {
      if (parts.length !== 3) {
        throw new Error(`书法定稿键格式无效: "${pickKey}"`);
      }
      const [, emblemId, filename] = parts;
      recordUniquePick(slotMap, `calligraphy:${emblemId}`, filename);
    }
  }

  const missing = [];
  const requireSlot = (slotKey) => {
    const val = slotMap.get(slotKey);
    if (!val) {
      missing.push(slotKey);
      return null;
    }
    return val;
  };

  const appIcon = requireSlot("app-icon");
  const tableFelt = requireSlot("table-felt");
  const lobbyBg = requireSlot("lobby-bg");

  const personas = {};
  for (const p of PERSONAS) {
    personas[p.id] = {};
    for (const m of PERSONA_MOODS) {
      personas[p.id][m.id] = requireSlot(`persona:${p.id}:${m.id}`);
    }
  }

  const calligraphy = {};
  for (const e of CALLIGRAPHY_EMBLEMS) {
    calligraphy[e.id] = requireSlot(`calligraphy:${e.id}`);
  }

  if (missing.length > 0) {
    throw new Error(`定稿清单缺少必选视觉槽位（共 ${missing.length} 项）：${missing.join(", ")}`);
  }

  return { appIcon, tableFelt, lobbyBg, personas, calligraphy };
}

function assertFileExists(absPath, slotKey) {
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`找不到定稿源文件 (${slotKey}): ${absPath}`);
  }
  return absPath;
}

export function planVisualFinalization(options) {
  const picksPath = path.resolve(options.picksPath);
  if (!fs.existsSync(picksPath)) {
    throw new Error(`找不到定稿清单文件: ${picksPath}`);
  }
  const rawPicks = JSON.parse(fs.readFileSync(picksPath, "utf8"));
  const resolved = parseGalleryPicks(rawPicks);

  const candidatesDir = path.resolve(options.candidatesDir || ".gemini-assets-staging/candidates");
  const repoRoot = path.resolve(options.repoRoot || process.cwd());

  const appIcon = {
    sourcePath: assertFileExists(path.join(candidatesDir, "app-icon", resolved.appIcon), "app-icon"),
    outputPath: path.join(repoRoot, "web/assets-src/app-icon/app-icon-master.png"),
    size: 2048,
    fixWhiteCorners: true,
  };

  const textures = [
    {
      kind: "table-felt",
      sourcePath: assertFileExists(
        path.join(candidatesDir, "table-felt", resolved.tableFelt),
        "table-felt",
      ),
      outputPath: path.join(repoRoot, "web/src/assets/textures/table-felt-jade.webp"),
      maxDim: MAX_TEXTURE_DIM,
      quality: 88,
    },
    {
      kind: "lobby-bg",
      sourcePath: assertFileExists(
        path.join(candidatesDir, "lobby-bg", resolved.lobbyBg),
        "lobby-bg",
      ),
      outputPath: path.join(repoRoot, "web/src/assets/textures/lobby-bg.webp"),
      maxDim: MAX_TEXTURE_DIM,
      quality: 88,
    },
  ];

  const personaAtlases = PERSONAS.map((persona) => {
    const manifest = buildPersonaAtlasManifest(persona.id);
    const cells = PERSONA_MOODS.map((mood) => {
      const frame = manifest.frames[`persona_${persona.id}_${mood.id}`].frame;
      const filename = resolved.personas[persona.id][mood.id];
      const sourcePath = assertFileExists(
        path.join(candidatesDir, "personas", persona.id, filename),
        `persona:${persona.id}:${mood.id}`,
      );
      return {
        moodId: mood.id,
        sourcePath,
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
      };
    });
    return {
      personaId: persona.id,
      personaName: persona.name,
      sheetWidth: ATLAS_SHEET_WIDTH,
      sheetHeight: ATLAS_SHEET_HEIGHT,
      frameSize: ATLAS_FRAME_SIZE,
      pad: ATLAS_PAD,
      quality: 88,
      imageOutputPath: path.join(repoRoot, `web/src/assets/atlas/personas/${persona.id}.webp`),
      manifestOutputPath: path.join(repoRoot, `web/src/assets/atlas/personas/${persona.id}.json`),
      manifest,
      cells,
    };
  });

  const calligraphy = CALLIGRAPHY_EMBLEMS.map((emblem) => ({
    id: emblem.id,
    label: emblem.label,
    sourcePath: assertFileExists(
      path.join(candidatesDir, "calligraphy", resolved.calligraphy[emblem.id]),
      `calligraphy:${emblem.id}`,
    ),
    outputPath: path.join(repoRoot, `web/src/assets/calligraphy/${emblem.id}.webp`),
    padPx: 24,
    maxDim: 1536,
    quality: 90,
  }));

  const calligraphyManifestPath = path.join(repoRoot, "web/src/assets/calligraphy/manifest.json");

  return {
    picksPath,
    candidatesDir,
    repoRoot,
    appIcon,
    textures,
    personaAtlases,
    calligraphy,
    calligraphyManifestPath,
  };
}

export function runFinalizeVisuals(options, deps = {}) {
  const execFile = deps.execFileSync ?? defaultExecFileSync;
  const writeOut = deps.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const plan = planVisualFinalization(options);

  if (options.dryRun) {
    if (!options.json) {
      writeOut(
        `[DRY-RUN] 视觉定稿计划校验通过：1 App Icon + ${plan.textures.length} 舞台贴图 + ${plan.personaAtlases.length} 张分角色 WebP 图集 (5×6) + ${plan.calligraphy.length} 枚书法纹章（零磁盘写入）`,
      );
    }
    return { dryRun: true, plan };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "majjj-finalize-plan-"));
  const planPath = path.join(tmpDir, "plan.json");
  try {
    fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    const rawOut = execFile(
      "uv",
      [
        "run",
        "--offline",
        "--with",
        "pillow",
        "--with",
        "numpy",
        "python3",
        IMAGE_OPS_PY,
        "finalize",
        "--plan",
        planPath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const parsed = rawOut && rawOut.trim() ? JSON.parse(rawOut) : { outputs: [] };
    if (!options.json) {
      writeOut(`[OK] 已定稿打包 ${parsed.outputs?.length ?? 0} 个视觉资产文件。`);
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
        "用法: node scripts/gemini-assets/finalize-visuals.mjs --picks <picks.json> [--candidates <dir>] [--repo-root <dir>] [--dry-run] [--json]\n",
      );
      process.exit(opts.help ? 0 : 2);
    }
    const res = runFinalizeVisuals(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    }
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
