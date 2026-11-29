import fs from "node:fs";
import path from "node:path";
import { collectFiles } from "./lib/fs-utils.mjs";
import { readPngIhdrDimensions, readWebpDimensions } from "./lib/media-parsers.mjs";

const REQUIRED_STAGE_TEXTURES = ["table-felt-jade.webp", "lobby-bg.webp"];
const REQUIRED_ATLASES = ["tiles@2x"];
const MIN_PERSONA_FRAME_DIM = 512;
const REQUIRED_PERSONA_IDS = [
  "QuickHothead",
  "TeaSarcasm",
  "StubbornBlamer",
  "ChaosInstigator",
  "TiltedMaster",
];
const REQUIRED_PERSONA_MOODS = [
  "Smug",
  "Mocking",
  "Tilted",
  "Nervous",
  "Plotting",
  "Deadpan",
];
const REQUIRED_CALLIGRAPHY_IDS = [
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

export function checkTexturesAndAtlases(ctx, failures) {
  const { cwd, webRoot, srcAssetsDir, publicDir, distDir, distAssetsDir, maxTexDim } = ctx;

  // 3. PNG & WebP dimensions <= 2048x2048 under web/src/assets/, web/public/, and web/dist/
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
        if (width <= 0 || height <= 0 || width > maxTexDim || height > maxTexDim) {
          failures.push(
            `${path.relative(cwd, file)}: ${fmt} dimensions ${width}x${height} exceed ${maxTexDim}x${maxTexDim}`,
          );
        }
      } catch (err) {
        failures.push(
          `${path.relative(cwd, file)}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  for (const texName of REQUIRED_STAGE_TEXTURES) {
    const texPath = path.join(srcAssetsDir, "textures", texName);
    if (!fs.existsSync(texPath)) {
      failures.push(`missing web/src/assets/textures/${texName}`);
    }
  }

  // Ban retired procedural felt and low-res merged persona assets from returning
  const atlasDir = path.join(srcAssetsDir, "atlas");
  const texturesDir = path.join(srcAssetsDir, "textures");
  for (const [legacyPath, reason] of [
    [path.join(atlasDir, "personas@2x.png"), "deprecated legacy persona asset"],
    [path.join(atlasDir, "personas@2x.json"), "deprecated legacy persona asset"],
    [path.join(webRoot, "assets-src", "personas"), "deprecated legacy persona asset"],
    [path.join(texturesDir, "felt-impasto@2x.png"), "retired procedural felt texture"],
    [path.join(texturesDir, "felt-brush@2x.png"), "retired procedural felt texture"],
  ]) {
    if (fs.existsSync(legacyPath)) {
      failures.push(`${path.relative(cwd, legacyPath)}: ${reason} must not exist`);
    }
  }

  // Check every @2x spritesheet JSON under web/src/assets/atlas/ matches its paired PNG and <= 2048x2048
  for (const atlasBase of REQUIRED_ATLASES) {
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
      if (
        !meta ||
        !meta.size ||
        typeof meta.size.w !== "number" ||
        typeof meta.size.h !== "number"
      ) {
        failures.push(`${relJson}: missing meta.size.{w,h}`);
      } else if (
        meta.size.w !== pngDims.width ||
        meta.size.h !== pngDims.height ||
        meta.size.w > maxTexDim ||
        meta.size.h > maxTexDim
      ) {
        failures.push(
          `${relJson}: meta.size (${meta.size.w}x${meta.size.h}) invalid or mismatches PNG (${pngDims.width}x${pngDims.height})`,
        );
      }
    } catch (err) {
      failures.push(`${relJson}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Check 5 per-persona high-res WebP expression atlases (30 frames >= 512x512, each sheet <= 2048x2048)
  const personaAtlasDir = path.join(atlasDir, "personas");
  let verifiedPersonaFrames = 0;
  for (const personaId of REQUIRED_PERSONA_IDS) {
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
        webpDims.width > maxTexDim ||
        webpDims.height > maxTexDim
      ) {
        failures.push(
          `${relWebp}: WebP dimensions ${webpDims.width}x${webpDims.height} exceed ${maxTexDim}x${maxTexDim}`,
        );
      }
      const sheet = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
      const meta = sheet && sheet.meta;
      const frames = sheet && sheet.frames;
      if (
        !meta ||
        !meta.size ||
        typeof meta.size.w !== "number" ||
        typeof meta.size.h !== "number"
      ) {
        failures.push(`${relJson}: missing meta.size.{w,h}`);
      } else if (
        meta.image !== `${personaId}.webp` ||
        meta.size.w !== webpDims.width ||
        meta.size.h !== webpDims.height ||
        meta.size.w > maxTexDim ||
        meta.size.h > maxTexDim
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
      for (const mood of REQUIRED_PERSONA_MOODS) {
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
  if (verifiedPersonaFrames !== REQUIRED_PERSONA_IDS.length * REQUIRED_PERSONA_MOODS.length) {
    failures.push(
      `per-persona WebP atlases verified ${verifiedPersonaFrames}/30 frames under web/src/assets/atlas/personas/`,
    );
  }

  // Check 9 ImpactCutIn calligraphy WebP emblems + manifest.json (each <= 2048x2048)
  const calligraphyDir = path.join(srcAssetsDir, "calligraphy");
  const calligraphyManifestPath = path.join(calligraphyDir, "manifest.json");
  if (!fs.existsSync(calligraphyManifestPath)) {
    failures.push("missing web/src/assets/calligraphy/manifest.json");
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(calligraphyManifestPath, "utf8"));
      const emblems = manifest && manifest.emblems;
      if (manifest.format !== "webp" || !emblems || typeof emblems !== "object") {
        failures.push(
          "web/src/assets/calligraphy/manifest.json: invalid format or missing emblems map",
        );
      } else {
        for (const emblemId of REQUIRED_CALLIGRAPHY_IDS) {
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
              dims.width > maxTexDim ||
              dims.height > maxTexDim
            ) {
              failures.push(
                `${relWebp}: WebP dimensions ${dims.width}x${dims.height} exceed ${maxTexDim}x${maxTexDim}`,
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

  // Built dist/assets checks (persona WebPs, calligraphy WebPs, zero legacy artifacts)
  if (fs.existsSync(distAssetsDir)) {
    const distFiles = collectFiles(distAssetsDir);
    for (const file of distFiles) {
      const base = path.basename(file);
      if (/personas@2x/i.test(base)) {
        failures.push(
          `${path.relative(cwd, file)}: legacy personas@2x artifact found in web/dist/assets/`,
        );
      }
      if (/^felt-(?:impasto|brush)@2x/i.test(base)) {
        failures.push(
          `${path.relative(cwd, file)}: retired procedural felt artifact found in web/dist/assets/`,
        );
      }
    }
    for (const [label, ids] of [
      ["per-persona WebP atlas", REQUIRED_PERSONA_IDS],
      ["calligraphy WebP emblem", REQUIRED_CALLIGRAPHY_IDS],
    ]) {
      for (const id of ids) {
        const builtWebp = distFiles.find((f) =>
          new RegExp(`^${id}(?:-[A-Za-z0-9_-]+)?\\.webp$`).test(path.basename(f)),
        );
        if (!builtWebp) {
          failures.push(`web/dist/assets/: missing built ${label} for ${id}`);
        } else {
          try {
            const dims = readWebpDimensions(builtWebp);
            if (
              dims.width <= 0 ||
              dims.height <= 0 ||
              dims.width > maxTexDim ||
              dims.height > maxTexDim
            ) {
              failures.push(
                `${path.relative(cwd, builtWebp)}: built WebP dimensions ${dims.width}x${dims.height} exceed ${maxTexDim}x${maxTexDim}`,
              );
            }
          } catch (err) {
            failures.push(
              `${path.relative(cwd, builtWebp)}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }
  }
}
