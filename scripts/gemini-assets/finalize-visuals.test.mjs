import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CALLIGRAPHY_EMBLEMS, PERSONAS, PERSONA_MOODS } from "./catalog.mjs";
import {
  ATLAS_FRAME_SIZE,
  ATLAS_SHEET_HEIGHT,
  ATLAS_SHEET_WIDTH,
  MAX_TEXTURE_DIM,
  buildPersonaAtlasManifest,
  planVisualFinalization,
  runFinalizeVisuals,
} from "./finalize-visuals.mjs";

function makeFixtureCandidatesAndPicks() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "majjj-finalize-visuals-"));
  const candidatesDir = path.join(tmp, "candidates");
  const repoRoot = path.join(tmp, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });

  const touch = (relPath) => {
    const abs = path.join(candidatesDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "stub-image");
    return abs;
  };

  touch("app-icon/app-icon-01.png");
  touch("table-felt/table-felt-01.png");
  touch("lobby-bg/lobby-bg-02.png");

  const picks = {
    "app-icon:app-icon-01.png": { label: "App Icon" },
    "table-felt:table-felt-01.png": { label: "Table Felt" },
    "lobby-bg:lobby-bg-02.png": { label: "Lobby BG" },
  };

  for (const p of PERSONAS) {
    touch(`personas/${p.id}/anchor-01.png`);
    picks[`persona:${p.id}:anchor:anchor-01.png`] = { label: `${p.name} anchor` };
    for (const m of PERSONA_MOODS) {
      touch(`personas/${p.id}/${m.id}.png`);
      picks[`persona:${p.id}:${m.id}:${m.id}.png`] = { label: `${p.name} ${m.id}` };
    }
  }

  for (const e of CALLIGRAPHY_EMBLEMS) {
    touch(`calligraphy/${e.id}-01.png`);
    picks[`calligraphy:${e.id}:${e.id}-01.png`] = { label: e.label };
  }

  const picksPath = path.join(tmp, "picks.json");
  fs.writeFileSync(picksPath, JSON.stringify({ picks }, null, 2));
  return { tmp, candidatesDir, repoRoot, picksPath, picks };
}

test("buildPersonaAtlasManifest packs 6 non-overlapping 512x512 frames within 2048x2048", () => {
  const manifest = buildPersonaAtlasManifest("QuickHothead");
  assert.equal(manifest.meta.image, "QuickHothead.webp");
  assert.equal(manifest.meta.size.w, ATLAS_SHEET_WIDTH);
  assert.equal(manifest.meta.size.h, ATLAS_SHEET_HEIGHT);
  assert.ok(manifest.meta.size.w <= MAX_TEXTURE_DIM);
  assert.ok(manifest.meta.size.h <= MAX_TEXTURE_DIM);

  const rects = [];
  for (const mood of PERSONA_MOODS) {
    const key = `persona_QuickHothead_${mood.id}`;
    const entry = manifest.frames[key];
    assert.ok(entry, `missing frame ${key}`);
    assert.equal(entry.frame.w, ATLAS_FRAME_SIZE);
    assert.equal(entry.frame.h, ATLAS_FRAME_SIZE);
    assert.ok(entry.frame.x >= 4);
    assert.ok(entry.frame.y >= 4);
    assert.ok(entry.frame.x + entry.frame.w <= manifest.meta.size.w - 4);
    assert.ok(entry.frame.y + entry.frame.h <= manifest.meta.size.h - 4);
    rects.push(entry.frame);
  }
  assert.equal(Object.keys(manifest.frames).length, 6);

  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const overlaps =
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlaps, false, `frames ${i} and ${j} overlap`);
    }
  }
});

test("planVisualFinalization maps complete gallery picks to canonical repo asset paths", () => {
  const fx = makeFixtureCandidatesAndPicks();
  try {
    const plan = planVisualFinalization({
      picksPath: fx.picksPath,
      candidatesDir: fx.candidatesDir,
      repoRoot: fx.repoRoot,
    });

    assert.equal(
      plan.appIcon.outputPath,
      path.join(fx.repoRoot, "web/assets-src/app-icon/app-icon-master.png"),
    );
    assert.deepEqual(
      plan.textures.map((t) => ({ kind: t.kind, out: path.relative(fx.repoRoot, t.outputPath) })),
      [
        { kind: "table-felt", out: "web/src/assets/textures/table-felt-jade.webp" },
        { kind: "lobby-bg", out: "web/src/assets/textures/lobby-bg.webp" },
      ],
    );
    assert.equal(plan.personaAtlases.length, 5);
    for (const atlas of plan.personaAtlases) {
      assert.equal(atlas.cells.length, 6);
      assert.equal(
        path.relative(fx.repoRoot, atlas.imageOutputPath),
        `web/src/assets/atlas/personas/${atlas.personaId}.webp`,
      );
      assert.equal(
        path.relative(fx.repoRoot, atlas.manifestOutputPath),
        `web/src/assets/atlas/personas/${atlas.personaId}.json`,
      );
    }
    assert.equal(plan.calligraphy.length, 9);
    assert.equal(
      path.relative(fx.repoRoot, plan.calligraphyManifestPath),
      "web/src/assets/calligraphy/manifest.json",
    );
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("planVisualFinalization rejects missing slots, duplicate picks, and missing files", () => {
  const fx = makeFixtureCandidatesAndPicks();
  try {
    // Missing slot
    const missingPicks = { ...fx.picks };
    delete missingPicks["calligraphy:pon:pon-01.png"];
    const missingPath = path.join(fx.tmp, "missing.json");
    fs.writeFileSync(missingPath, JSON.stringify({ picks: missingPicks }));
    assert.throws(
      () =>
        planVisualFinalization({
          picksPath: missingPath,
          candidatesDir: fx.candidatesDir,
          repoRoot: fx.repoRoot,
        }),
      /calligraphy:pon/,
    );

    // Duplicate pick for same slot
    const dupPicks = {
      ...fx.picks,
      "app-icon:app-icon-02.png": { label: "App Icon 2" },
    };
    const dupPath = path.join(fx.tmp, "dup.json");
    fs.writeFileSync(dupPath, JSON.stringify({ picks: dupPicks }));
    assert.throws(
      () =>
        planVisualFinalization({
          picksPath: dupPath,
          candidatesDir: fx.candidatesDir,
          repoRoot: fx.repoRoot,
        }),
      /app-icon/,
    );

    // Missing source file on disk
    fs.unlinkSync(path.join(fx.candidatesDir, "table-felt/table-felt-01.png"));
    assert.throws(
      () =>
        planVisualFinalization({
          picksPath: fx.picksPath,
          candidatesDir: fx.candidatesDir,
          repoRoot: fx.repoRoot,
        }),
      /table-felt-01\.png/,
    );
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("runFinalizeVisuals dry-run makes zero subprocess calls and live run passes valid plan JSON", () => {
  const fx = makeFixtureCandidatesAndPicks();
  try {
    let calls = 0;
    const dryRes = runFinalizeVisuals(
      {
        picksPath: fx.picksPath,
        candidatesDir: fx.candidatesDir,
        repoRoot: fx.repoRoot,
        dryRun: true,
      },
      {
        execFileSync: () => {
          calls += 1;
          throw new Error("must not execute subprocess during --dry-run");
        },
        stdout: () => {},
      },
    );
    assert.equal(dryRes.dryRun, true);
    assert.equal(calls, 0);
    assert.deepEqual(fs.readdirSync(fx.repoRoot), []);

    let capturedPlanPath = null;
    let capturedPlan = null;
    const liveRes = runFinalizeVisuals(
      {
        picksPath: fx.picksPath,
        candidatesDir: fx.candidatesDir,
        repoRoot: fx.repoRoot,
        dryRun: false,
      },
      {
        execFileSync: (bin, args) => {
          assert.equal(bin, "uv");
          const planIdx = args.indexOf("--plan");
          assert.ok(planIdx > 0);
          capturedPlanPath = args[planIdx + 1];
          capturedPlan = JSON.parse(fs.readFileSync(capturedPlanPath, "utf8"));
          return JSON.stringify({ outputs: [{ kind: "stub" }] });
        },
        stdout: () => {},
      },
    );
    assert.equal(liveRes.dryRun, false);
    assert.equal(capturedPlan.personaAtlases.length, 5);
    assert.equal(capturedPlan.calligraphy.length, 9);
    assert.equal(fs.existsSync(capturedPlanPath), false, "temp plan file should be cleaned up");
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});
