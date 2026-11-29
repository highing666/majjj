import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildGallery, scanCandidates } from "./build-gallery.mjs";
import { PERSONAS, PERSONA_MOODS, SFX_SLOTS } from "./catalog.mjs";
import { appendLedgerEntry } from "./ledger.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const galleryScriptPath = path.join(__dirname, "build-gallery.mjs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "majjj-gemini-gallery-test-"));
}

function touch(filePath, content = "stub") {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

test("scanCandidates discovers assets across all visual, persona 5x6, BGM, and 15 SFX slot buckets", () => {
  const dir = makeTempDir();
  try {
    const cRoot = path.join(dir, "candidates");
    touch(path.join(cRoot, "app-icon", "app-icon-01.png"));
    touch(path.join(cRoot, "table-felt", "table-felt-01.webp"));
    touch(path.join(cRoot, "lobby-bg", "lobby-bg-01.webp"));
    touch(path.join(cRoot, "personas", "QuickHothead", "anchor.png"));
    touch(path.join(cRoot, "personas", "QuickHothead", "Smug.png"));
    touch(path.join(cRoot, "personas", "TeaSarcasm", "Mocking-01.webp"));
    touch(path.join(cRoot, "calligraphy", "pon.png"));
    touch(path.join(cRoot, "calligraphy", "hu_zimo-01.webp"));
    touch(path.join(cRoot, "bgm", "tea_lounge-01.m4a"));
    touch(path.join(cRoot, "bgm", "night_banquet.wav"));
    touch(path.join(cRoot, "sfx", "draw-01.wav"));
    touch(path.join(cRoot, "sfx", "draw-02.wav"));
    touch(path.join(cRoot, "sfx", "discard_heavy-01.wav"));
    touch(path.join(cRoot, "sfx", "win_tier_3.wav"));
    touch(path.join(cRoot, "stingers", "win_tier_1-01.wav"));
    touch(path.join(cRoot, "foley", "tile_discard_heavy-01.mp4"));

    const scanned = scanCandidates(cRoot);
    assert.equal(scanned.appIcons.length, 1);
    assert.equal(scanned.tableFelts.length, 1);
    assert.equal(scanned.lobbyBgs.length, 1);
    assert.equal(scanned.personas.QuickHothead.anchor.length, 1);
    assert.equal(scanned.personas.QuickHothead.moods.Smug.length, 1);
    assert.equal(scanned.personas.TeaSarcasm.moods.Mocking.length, 1);
    assert.equal(scanned.calligraphy.pon.length, 1);
    assert.equal(scanned.calligraphy.hu_zimo.length, 1);
    assert.equal(scanned.bgm.tea_lounge.length, 1);
    assert.equal(scanned.bgm.night_banquet.length, 1);
    assert.equal(scanned.sfx.draw.length, 2);
    assert.equal(scanned.sfx.discard_heavy.length, 1);
    assert.equal(scanned.sfx.win_tier_3.length, 1);
    assert.equal(scanned.stingers.length, 1);
    assert.equal(scanned.foley.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildGallery renders single-page HTML with all 7 preview panels, budget alert, and HTML escaping", () => {
  const dir = makeTempDir();
  try {
    const cRoot = path.join(dir, "candidates");
    const outHtml = path.join(dir, "gallery.html");
    const ledgerPath = path.join(dir, "ledger.json");

    touch(path.join(cRoot, "app-icon", "app-icon-01.png"));
    touch(path.join(cRoot, "app-icon", 'bad"<script>name.png'));
    touch(path.join(cRoot, "table-felt", "table-felt-01.webp"));
    touch(path.join(cRoot, "lobby-bg", "lobby-bg-01.webp"));
    touch(path.join(cRoot, "personas", "QuickHothead", "anchor.png"));
    touch(path.join(cRoot, "personas", "QuickHothead", "Smug.png"));
    touch(path.join(cRoot, "calligraphy", "pon.webp"));
    touch(path.join(cRoot, "bgm", "tea_lounge-01.m4a"));
    touch(path.join(cRoot, "bgm", "night_banquet-01.m4a"));
    touch(path.join(cRoot, "sfx", "draw-01.wav"));
    touch(path.join(cRoot, "sfx", "win_tier_3-01.wav"));
    touch(path.join(cRoot, "sfx", "custom_foley_take.wav"));

    appendLedgerEntry(ledgerPath, {
      timestamp: "2026-11-29T10:00:00.000Z",
      section: "persona",
      assetId: "batch",
      command: "image",
      model: "gemini-nano-banana-2.1",
      estimatedUsd: 31.25,
      outputPath: "candidates/personas/QuickHothead/anchor.png",
      status: "ok",
    });

    const result = buildGallery({
      candidatesDir: cRoot,
      outPath: outHtml,
      ledgerPath,
    });

    assert.equal(result.outPath, outHtml);
    assert.equal(result.budgetAlert.level, "soft_alert");
    assert.ok(fs.existsSync(outHtml));

    const html = fs.readFileSync(outHtml, "utf8");
    // 1. Standalone HTML + Budget alert
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /\$31\.25/);
    assert.match(html, /\$30\.00/);

    // 2. Multi-size rounded App Icon previews
    assert.match(html, /id="panel-app-icon"/);
    assert.match(html, /128px/);
    assert.match(html, /16px/);
    assert.match(html, /iOS/);
    assert.match(html, /candidates\/app-icon\/app-icon-01\.png/);

    // 3. Table felt with mahjong tile overlay
    assert.match(html, /id="panel-table-felt"/);
    assert.match(html, /candidates\/table-felt\/table-felt-01\.webp/);
    assert.match(html, /844×390/);

    // 4. Lobby frosted card preview
    assert.match(html, /id="panel-lobby-bg"/);
    assert.match(html, /backdrop-filter/);
    assert.match(html, /入桌口令/);

    // 5. 5x6 Persona expression grid
    assert.match(html, /id="panel-personas"/);
    for (const p of PERSONAS) {
      assert.ok(html.includes(p.name), `missing persona name in gallery: ${p.name}`);
    }
    for (const m of PERSONA_MOODS) {
      assert.ok(html.includes(m.shortLabel), `missing mood label in gallery: ${m.shortLabel}`);
    }

    // 6. Deep-teal calligraphy cutout preview
    assert.match(html, /id="panel-calligraphy"/);
    assert.match(html, /#0F3D39/i);
    assert.match(html, /candidates\/calligraphy\/pon\.webp/);

    // 7. Seamless loop BGM player
    assert.match(html, /id="panel-bgm"/);
    assert.match(html, /雀室茶韵/);
    assert.match(html, /夜宴微醺/);
    assert.match(html, /Seamless|无缝循环/);
    assert.match(html, /Ducking/i);

    // 8. All 15 SFX slots present
    assert.match(html, /id="panel-sfx"/);
    for (const slot of SFX_SLOTS) {
      assert.ok(html.includes(slot.id), `missing SFX slot in gallery: ${slot.id}`);
    }

    // 9. Unmatched files are surfaced and malicious filenames are escaped
    assert.ok(html.includes("custom_foley_take.wav"));
    assert.ok(!html.includes('bad"<script>name.png'));
    assert.ok(html.includes("&lt;script&gt;"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI build-gallery succeeds on an empty candidates directory", () => {
  const dir = makeTempDir();
  try {
    const cRoot = path.join(dir, "empty-candidates");
    const outHtml = path.join(dir, "empty-gallery.html");
    fs.mkdirSync(cRoot, { recursive: true });

    const out = execFileSync(
      process.execPath,
      [galleryScriptPath, "--candidates", cRoot, "--out", outHtml, "--json"],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.outPath, outHtml);
    assert.ok(fs.existsSync(outHtml));
    const html = fs.readFileSync(outHtml, "utf8");
    assert.match(html, /id="panel-sfx"/);
    assert.match(html, /id="panel-personas"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
