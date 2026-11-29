import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { BGM_TRACKS, SFX_SLOTS } from "./catalog.mjs";
import {
  SFX_SLOT_VARIANT_COUNTS,
  parseAudioGalleryPicks,
  planAudioFinalization,
  runFinalizeAudio,
} from "./finalize-audio.mjs";

function makeValidPicksObj() {
  const picks = {};
  for (const track of BGM_TRACKS) {
    picks[`bgm:${track.id}:${track.id}-01.m4a`] = { label: track.title };
  }
  for (const slot of SFX_SLOTS) {
    const count = SFX_SLOT_VARIANT_COUNTS[slot.id] ?? 1;
    for (let i = 1; i <= count; i += 1) {
      const idx = String(i).padStart(2, "0");
      const filename = `${slot.id}_${idx}.wav`;
      picks[`sfx:${slot.id}:${filename}`] = { label: `${slot.id} #${i}` };
    }
  }
  return picks;
}

test("parseAudioGalleryPicks parses complete 2 BGM tracks and 15 SFX slots with multi-variants", () => {
  const picks = makeValidPicksObj();
  const parsed = parseAudioGalleryPicks({ picks });

  assert.equal(parsed.bgm.tea_lounge, "tea_lounge-01.m4a");
  assert.equal(parsed.bgm.night_banquet, "night_banquet-01.m4a");
  assert.equal(Object.keys(parsed.sfx).length, 15);
  assert.deepEqual(parsed.sfx.draw, ["draw_01.wav", "draw_02.wav", "draw_03.wav"]);
  assert.deepEqual(parsed.sfx.discard_light, [
    "discard_light_01.wav",
    "discard_light_02.wav",
    "discard_light_03.wav",
  ]);
  assert.deepEqual(parsed.sfx.discard_heavy, [
    "discard_heavy_01.wav",
    "discard_heavy_02.wav",
    "discard_heavy_03.wav",
  ]);
  assert.deepEqual(parsed.sfx.meld_pon, ["meld_pon_01.wav", "meld_pon_02.wav"]);
  assert.deepEqual(parsed.sfx.confirm, ["confirm_01.wav"]);
});

test("parseAudioGalleryPicks rejects missing BGM, duplicate BGM, missing SFX slot, and unsafe filenames", () => {
  const missingBgm = makeValidPicksObj();
  delete missingBgm["bgm:tea_lounge:tea_lounge-01.m4a"];
  assert.throws(() => parseAudioGalleryPicks({ picks: missingBgm }), /bgm:tea_lounge/);

  const dupBgm = {
    ...makeValidPicksObj(),
    "bgm:tea_lounge:tea_lounge-02.m4a": { label: "dup" },
  };
  assert.throws(() => parseAudioGalleryPicks({ picks: dupBgm }), /bgm:tea_lounge/);

  const missingSfx = makeValidPicksObj();
  delete missingSfx["sfx:confirm:confirm_01.wav"];
  assert.throws(() => parseAudioGalleryPicks({ picks: missingSfx }), /sfx:confirm/);

  const unsafeName = makeValidPicksObj();
  delete unsafeName["sfx:hover:hover_01.wav"];
  unsafeName["sfx:hover:../escape.wav"] = { label: "bad" };
  assert.throws(() => parseAudioGalleryPicks({ picks: unsafeName }), /非法文件名/);

  // Multi-variant slots (e.g. draw requires >= 3, meld_pon requires >= 2) reject under-populated picks
  const tooFewDraw = makeValidPicksObj();
  delete tooFewDraw["sfx:draw:draw_02.wav"];
  delete tooFewDraw["sfx:draw:draw_03.wav"];
  assert.throws(() => parseAudioGalleryPicks({ picks: tooFewDraw }), /sfx:draw.*3/);
});

function makeFixtureAudioCandidatesAndPicks() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "majjj-finalize-audio-"));
  const candidatesDir = path.join(tmp, "candidates");
  const repoRoot = path.join(tmp, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });

  const touch = (relPath) => {
    const abs = path.join(candidatesDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "stub-audio");
    return abs;
  };

  const picks = makeValidPicksObj();
  const provenance = {};
  for (const track of BGM_TRACKS) {
    touch(`bgm/${track.id}-01.m4a`);
  }
  for (const slot of SFX_SLOTS) {
    const count = SFX_SLOT_VARIANT_COUNTS[slot.id] ?? 1;
    for (let i = 1; i <= count; i += 1) {
      const idx = String(i).padStart(2, "0");
      const filename = `${slot.id}_${idx}.wav`;
      touch(`sfx/${filename}`);
      provenance[filename] = {
        license: slot.id === "hover" ? "CC0 1.0 Universal" : "Gemini API Offline Generation",
      };
    }
  }

  const picksPath = path.join(tmp, "picks.json");
  fs.writeFileSync(picksPath, JSON.stringify({ picks }, null, 2));
  const provenancePath = path.join(tmp, "provenance.json");
  fs.writeFileSync(provenancePath, JSON.stringify(provenance, null, 2));
  return { tmp, candidatesDir, repoRoot, picksPath, provenancePath, picks };
}

test("planAudioFinalization maps signed-off audio picks to canonical BGM and SFX paths with ADR-0018 budgets", () => {
  const fx = makeFixtureAudioCandidatesAndPicks();
  try {
    const plan = planAudioFinalization({
      picksPath: fx.picksPath,
      candidatesDir: fx.candidatesDir,
      provenancePath: fx.provenancePath,
      repoRoot: fx.repoRoot,
    });

    // Independent ADR-0018 budget literals: 2.5 MiB/track, 5.0 MiB combined, 25s sprite ceiling
    assert.equal(plan.maxBgmTrackBytes, 2_621_440);
    assert.equal(plan.maxBgmTotalBytes, 5_242_880);
    assert.equal(plan.maxSfxSpriteDurationSec, 25.0);
    assert.deepEqual(
      plan.bgmTracks.map((t) => ({
        id: t.id,
        out: path.relative(fx.repoRoot, t.outputPath),
      })),
      [
        { id: "tea_lounge", out: "web/public/assets/bgm/tea_lounge.m4a" },
        { id: "night_banquet", out: "web/public/assets/bgm/night_banquet.m4a" },
      ],
    );
    assert.equal(
      path.relative(fx.repoRoot, plan.bgmManifestPath),
      "web/public/assets/bgm/manifest.json",
    );
    assert.equal(
      path.relative(fx.repoRoot, plan.sfxManifestPath),
      "web/assets-src/audio/sfx/manifest.json",
    );
    assert.equal(plan.sfxSlots.length, 15);
    const totalClips = plan.sfxSlots.reduce((sum, s) => sum + s.clips.length, 0);
    assert.equal(totalClips, 22);

    const drawSlot = plan.sfxSlots.find((s) => s.id === "draw");
    assert.deepEqual(
      drawSlot.clips.map((c) => path.relative(fx.repoRoot, c.outputPath)),
      [
        "web/assets-src/audio/sfx/draw_01.wav",
        "web/assets-src/audio/sfx/draw_02.wav",
        "web/assets-src/audio/sfx/draw_03.wav",
      ],
    );
    const hoverSlot = plan.sfxSlots.find((s) => s.id === "hover");
    assert.equal(
      path.relative(fx.repoRoot, hoverSlot.clips[0].outputPath),
      "web/assets-src/audio/sfx/hover.wav",
    );
    assert.equal(hoverSlot.clips[0].license, "CC0 1.0 Universal");

    // Missing source file on disk throws cleanly
    fs.unlinkSync(path.join(fx.candidatesDir, "bgm/tea_lounge-01.m4a"));
    assert.throws(
      () =>
        planAudioFinalization({
          picksPath: fx.picksPath,
          candidatesDir: fx.candidatesDir,
          repoRoot: fx.repoRoot,
        }),
      /tea_lounge-01\.m4a/,
    );
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("runFinalizeAudio dry-run makes zero subprocess calls and live run passes valid plan JSON", () => {
  const fx = makeFixtureAudioCandidatesAndPicks();
  try {
    let calls = 0;
    const dryRes = runFinalizeAudio(
      {
        picksPath: fx.picksPath,
        candidatesDir: fx.candidatesDir,
        provenancePath: fx.provenancePath,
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
    const liveRes = runFinalizeAudio(
      {
        picksPath: fx.picksPath,
        candidatesDir: fx.candidatesDir,
        provenancePath: fx.provenancePath,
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
          return JSON.stringify({ outputs: [{ kind: "bgm" }, { kind: "sfx-wav" }] });
        },
        stdout: () => {},
      },
    );
    assert.equal(liveRes.dryRun, false);
    assert.equal(capturedPlan.bgmTracks.length, 2);
    assert.equal(capturedPlan.sfxSlots.length, 15);
    assert.equal(fs.existsSync(capturedPlanPath), false, "temp plan file should be cleaned up");
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});
