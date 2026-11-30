import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  HARD_BUDGET_CAP_USD,
  SOFT_BUDGET_ALERT_USD,
  appendLedgerEntry,
  estimateJobCostUsd,
  evaluateBudgetAlert,
  readLedger,
  summarizeLedger,
} from "./ledger.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "majjj-gemini-ledger-test-"));
}

test("readLedger returns a clean zeroed ledger when file does not exist", () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = path.join(dir, "ledger.json");
    const ledger = readLedger(ledgerPath);
    assert.equal(ledger.version, 1);
    assert.equal(ledger.currency, "USD");
    assert.equal(ledger.softAlertUsd, SOFT_BUDGET_ALERT_USD);
    assert.equal(ledger.hardCapUsd, HARD_BUDGET_CAP_USD);
    assert.deepEqual(ledger.entries, []);

    const summary = summarizeLedger(ledger);
    assert.equal(summary.totalEstimatedUsd, 0);
    assert.equal(summary.entryCount, 0);
    assert.equal(summary.softAlertReached, false);
    assert.equal(summary.hardCapExceeded, false);
    assert.equal(summary.remainingBeforeSoftUsd, 30);
    assert.equal(summary.remainingBeforeHardUsd, 40);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("appendLedgerEntry persists entries and computes per-section totals", () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = path.join(dir, "nested", "ledger.json");

    appendLedgerEntry(ledgerPath, {
      timestamp: "2026-11-29T10:00:00.000Z",
      section: "app-icon",
      assetId: "app-icon-c1",
      command: "image",
      model: "gemini-nano-banana-2.1",
      estimatedUsd: 0.14,
      outputPath: "candidates/app-icon/app-icon-01.png",
      status: "ok",
    });

    appendLedgerEntry(ledgerPath, {
      timestamp: "2026-11-29T10:01:00.000Z",
      section: "bgm",
      assetId: "tea_lounge-c1",
      command: "music",
      model: "lyria-3.5",
      estimatedUsd: 0.15,
      outputPath: "candidates/bgm/tea_lounge-01.wav",
      status: "ok",
    });

    const persisted = readLedger(ledgerPath);
    assert.equal(persisted.entries.length, 2);

    const summary = summarizeLedger(persisted);
    assert.equal(summary.entryCount, 2);
    assert.equal(summary.totalEstimatedUsd, 0.29);
    assert.equal(summary.bySection["app-icon"].count, 1);
    assert.equal(summary.bySection["app-icon"].estimatedUsd, 0.14);
    assert.equal(summary.bySection.bgm.count, 1);
    assert.equal(summary.bySection.bgm.estimatedUsd, 0.15);
    assert.equal(summary.softAlertReached, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateBudgetAlert triggers soft_alert at $30 threshold and hard_cap_warning at $40", () => {
  const baseLedger = {
    version: 1,
    currency: "USD",
    softAlertUsd: 30,
    hardCapUsd: 40,
    entries: [
      {
        timestamp: "2026-11-29T10:00:00.000Z",
        section: "persona",
        assetId: "QuickHothead-anchor",
        command: "image",
        model: "gemini-nano-banana-2.1",
        estimatedUsd: 29.8,
        outputPath: "candidates/personas/QuickHothead/anchor.png",
        status: "ok",
      },
    ],
  };

  const underSoft = evaluateBudgetAlert(baseLedger, 0.1);
  assert.equal(underSoft.level, "ok");
  assert.equal(underSoft.currentUsd, 29.8);
  assert.equal(underSoft.projectedUsd, 29.9);

  const crossesSoft = evaluateBudgetAlert(baseLedger, 0.2);
  assert.equal(crossesSoft.level, "soft_alert");
  assert.equal(crossesSoft.projectedUsd, 30);
  assert.match(crossesSoft.message, /\$30\.00/);

  const crossesHard = evaluateBudgetAlert(baseLedger, 10.5);
  assert.equal(crossesHard.level, "hard_cap_warning");
  assert.equal(crossesHard.projectedUsd, 40.3);
  assert.match(crossesHard.message, /\$40\.00/);
});

test("estimateJobCostUsd returns positive finite estimates for image, music, and video modalities", () => {
  const img1k = estimateJobCostUsd({ command: "image", imageSize: "1K" });
  const img2k = estimateJobCostUsd({ command: "image", imageSize: "2K" });
  const music = estimateJobCostUsd({ command: "music" });
  const video720 = estimateJobCostUsd({ command: "video", resolution: "720p" });

  assert.ok(img1k > 0 && Number.isFinite(img1k));
  assert.ok(img2k >= img1k);
  assert.ok(music > 0 && Number.isFinite(music));
  assert.ok(video720 > img2k);
});
