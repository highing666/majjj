import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ALL_SECTIONS, PERSONAS, PERSONA_MOODS, SFX_SLOTS } from "./catalog.mjs";
import { planJobs, runGenerate } from "./generate.mjs";
import { appendLedgerEntry, readLedger } from "./ledger.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const generateScriptPath = path.join(__dirname, "generate.mjs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "majjj-gemini-gen-test-"));
}

test("catalog exposes all required offline sections, 5 personas x 6 moods, and 15 SFX slots", () => {
  for (const required of [
    "app-icon",
    "table-felt",
    "lobby-bg",
    "persona",
    "calligraphy",
    "bgm",
    "stingers",
    "foley",
  ]) {
    assert.ok(ALL_SECTIONS.includes(required), `missing section: ${required}`);
  }
  assert.equal(PERSONAS.length, 5);
  assert.equal(PERSONA_MOODS.length, 6);
  assert.deepEqual(
    SFX_SLOTS.map((s) => s.id),
    [
      "hover",
      "select",
      "action_prompt",
      "pass",
      "draw",
      "discard_light",
      "discard_heavy",
      "meld_pon",
      "meld_kong",
      "added_kong_suspense",
      "win_tier_1",
      "win_tier_2",
      "win_tier_3",
      "draw_game",
      "confirm",
    ],
  );
});

test("dry-run validates every section independently with zero subprocess calls and zero ledger writes", () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = path.join(dir, "ledger.json");
    let execCalled = 0;
    const deps = {
      execFileSync: () => {
        execCalled += 1;
        throw new Error("execFileSync must never be called during --dry-run");
      },
      stdout: () => {},
      stderr: () => {},
    };

    const cases = [
      { section: "app-icon", expectedCmd: "image", expectedModel: "gemini-nano-banana-2.1" },
      { section: "table-felt", expectedCmd: "image", expectedModel: "gemini-nano-banana-2.1" },
      { section: "lobby-bg", expectedCmd: "image", expectedModel: "gemini-nano-banana-2.1" },
      {
        section: "persona",
        persona: "QuickHothead",
        mood: "all",
        expectedCmd: "image",
        expectedModel: "gemini-nano-banana-2.1",
      },
      { section: "calligraphy", emblem: "pon", expectedCmd: "image", expectedModel: "gemini-nano-banana-2.1" },
      { section: "bgm", track: "tea_lounge", expectedCmd: "music", expectedModel: "lyria-3.5" },
      { section: "stingers", stinger: "win_tier_3", expectedCmd: "music", expectedModel: "lyria-3.5" },
      { section: "foley", foley: "tile_discard_heavy", expectedCmd: "video", expectedModel: "gemini-omni-1.2-flash" },
    ];

    for (const c of cases) {
      const result = runGenerate(
        {
          ...c,
          outDir: dir,
          ledgerPath,
          dryRun: true,
        },
        deps,
      );

      assert.equal(result.dryRun, true);
      assert.ok(result.jobs.length >= 1, `expected >= 1 planned job for ${c.section}`);
      for (const job of result.jobs) {
        assert.equal(job.command, c.expectedCmd);
        assert.equal(job.model, c.expectedModel);
        assert.ok(job.prompt.length > 20, `prompt too short for ${job.assetId}`);
        assert.equal(job.cliArgs[0], c.expectedCmd);
        assert.ok(job.cliArgs.includes("--out"));
      }
    }

    assert.equal(execCalled, 0);
    assert.equal(fs.existsSync(ledgerPath), false, "dry-run must not create or mutate ledger.json");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("persona mood derivation attaches existing anchor image via -i and rejects nonexistent explicit --ref", () => {
  const dir = makeTempDir();
  try {
    const anchorPath = path.join(dir, "candidates", "personas", "TeaSarcasm", "anchor.png");
    fs.mkdirSync(path.dirname(anchorPath), { recursive: true });
    fs.writeFileSync(anchorPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const planWithAnchor = planJobs({
      section: "persona",
      persona: "TeaSarcasm",
      mood: "Mocking",
      outDir: dir,
      dryRun: true,
    });
    assert.equal(planWithAnchor.jobs.length, 1);
    const job = planWithAnchor.jobs[0];
    assert.equal(job.refStatus, "present");
    assert.deepEqual(job.referencePaths, [anchorPath]);
    const flagIndex = job.cliArgs.indexOf("-i");
    assert.ok(flagIndex !== -1 && job.cliArgs[flagIndex + 1] === anchorPath);

    // Without anchor on disk, dry-run reports missing reference cleanly instead of silent pass
    const planMissingAnchor = planJobs({
      section: "persona",
      persona: "TiltedMaster",
      mood: "Tilted",
      outDir: dir,
      dryRun: true,
    });
    assert.equal(planMissingAnchor.jobs[0].refStatus, "missing");

    // Explicit --ref to a nonexistent path must throw a validation error even in --dry-run
    assert.throws(
      () =>
        planJobs({
          section: "persona",
          persona: "TeaSarcasm",
          mood: "Smug",
          refs: [path.join(dir, "does-not-exist.png")],
          outDir: dir,
          dryRun: true,
        }),
      /参考图不存在|Reference image not found/,
    );

    // Live run refuses to waste API budget when anchor reference is missing
    let liveCalled = 0;
    assert.throws(
      () =>
        runGenerate(
          {
            section: "persona",
            persona: "TiltedMaster",
            mood: "Tilted",
            outDir: dir,
            dryRun: false,
          },
          {
            execFileSync: () => {
              liveCalled += 1;
              return "";
            },
          },
        ),
      /缺少角色基准锚点参考图/,
    );
    assert.equal(liveCalled, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stubbed execution records ledger entries and prints $30 soft budget alert banner", () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = path.join(dir, "ledger.json");
    // Pre-seed ledger at $29.90 so one 2K image ($0.14) crosses the $30 soft threshold
    appendLedgerEntry(ledgerPath, {
      timestamp: "2026-11-29T09:00:00.000Z",
      section: "persona",
      assetId: "prior-batch",
      command: "image",
      model: "gemini-nano-banana-2.1",
      estimatedUsd: 29.9,
      outputPath: "candidates/personas/QuickHothead/anchor.png",
      status: "ok",
    });

    const invoked = [];
    const stderrLines = [];
    const result = runGenerate(
      {
        section: "app-icon",
        count: 1,
        outDir: dir,
        ledgerPath,
        dryRun: false,
      },
      {
        execFileSync: (bin, args) => {
          invoked.push({ bin, args });
          const outIdx = args.indexOf("--out");
          const outPath = args[outIdx + 1];
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, "stub-png");
          return JSON.stringify({
            kind: "image",
            path: outPath,
            mime_type: "image/png",
            response_id: "resp_stub_1",
            status: "completed",
          });
        },
        now: () => new Date("2026-11-29T10:30:00.000Z"),
        stdout: () => {},
        stderr: (line) => stderrLines.push(line),
      },
    );

    assert.equal(invoked.length, 1);
    assert.equal(invoked[0].bin, "gemini-api");
    assert.equal(result.budgetAlert.level, "soft_alert");
    assert.ok(result.budgetSummary.totalEstimatedUsd >= 30);
    assert.ok(
      stderrLines.some((line) => line.includes("[BUDGET ALERT]") && line.includes("$30.00")),
      `expected $30 budget alert in stderr, got: ${stderrLines.join("\n")}`,
    );

    const persisted = readLedger(ledgerPath);
    assert.equal(persisted.entries.length, 2);
    assert.equal(persisted.entries[1].section, "app-icon");
    assert.equal(persisted.entries[1].responseId, "resp_stub_1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --dry-run --json exits 0 with validated job plan and zero side effects", () => {
  const dir = makeTempDir();
  try {
    const out = execFileSync(
      process.execPath,
      [
        generateScriptPath,
        "--section",
        "persona",
        "--persona",
        "QuickHothead",
        "--mood",
        "all",
        "--out-dir",
        dir,
        "--dry-run",
        "--json",
      ],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.dryRun, true);
    // anchor + 6 moods = 7 planned jobs
    assert.equal(parsed.jobs.length, 7);
    assert.equal(parsed.jobs[0].assetId, "QuickHothead-anchor");
    assert.equal(parsed.jobs[1].refStatus, "planned_in_batch");
    assert.equal(fs.existsSync(path.join(dir, "ledger.json")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("planJobs validates --model per modality and supports --mood moods without regenerating anchor", () => {
  const dir = makeTempDir();
  try {
    assert.throws(
      () => planJobs({ section: "bgm", model: "lyria-99", outDir: dir, dryRun: true }),
      /模型参数无效/,
    );
    assert.throws(
      () => planJobs({ section: "app-icon", model: "", outDir: dir, dryRun: true }),
      /模型参数无效/,
    );
    assert.throws(
      () => planJobs({ section: "app-icon", model: "lyria-3.5", outDir: dir, dryRun: true }),
      /模型参数无效/,
    );

    const refPath = path.join(dir, "anchor-01.png");
    fs.writeFileSync(refPath, "stub-png");
    const moodsOnly = planJobs({
      section: "persona",
      persona: "QuickHothead",
      mood: "moods",
      refs: [refPath],
      outDir: dir,
      dryRun: true,
    });
    assert.equal(moodsOnly.jobs.length, 6);
    assert.ok(moodsOnly.jobs.every((j) => !j.assetId.includes("anchor")));
    assert.ok(moodsOnly.jobs.every((j) => j.referencePaths[0] === refPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("same-batch anchor-to-mood execution propagates MIME-rewritten anchor output path", () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = path.join(dir, "ledger.json");
    const receivedCalls = [];

    runGenerate(
      {
        section: "persona",
        persona: "QuickHothead",
        mood: "all",
        outDir: dir,
        ledgerPath,
        dryRun: false,
      },
      {
        execFileSync: (_bin, args) => {
          receivedCalls.push(args);
          const outIdx = args.indexOf("--out");
          const requestedOut = args[outIdx + 1];
          // Simulate gemini-api rewriting .png -> .jpg on the anchor turn
          const actualOut = requestedOut.endsWith("anchor.png")
            ? requestedOut.replace(/\.png$/, ".jpg")
            : requestedOut;
          fs.mkdirSync(path.dirname(actualOut), { recursive: true });
          fs.writeFileSync(actualOut, "stub-img");
          return JSON.stringify({ kind: "image", path: actualOut, status: "completed" });
        },
        now: () => new Date("2026-11-29T11:00:00.000Z"),
        stdout: () => {},
        stderr: () => {},
      },
    );

    assert.equal(receivedCalls.length, 7);
    const firstMoodArgs = receivedCalls[1];
    const refIdx = firstMoodArgs.indexOf("-i");
    assert.ok(refIdx !== -1);
    assert.ok(
      firstMoodArgs[refIdx + 1].endsWith("anchor.jpg"),
      `expected rewritten anchor.jpg in mood -i flag, got: ${firstMoodArgs[refIdx + 1]}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
