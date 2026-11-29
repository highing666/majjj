#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AUDIO_STINGERS,
  BGM_TRACKS,
  CALLIGRAPHY_EMBLEMS,
  PERSONAS,
  PERSONA_MOODS,
  SFX_SLOTS,
} from "./catalog.mjs";
import { evaluateBudgetAlert, formatUsd, readLedger, summarizeLedger } from "./ledger.mjs";

const IMAGE_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg"]);
const AUDIO_EXTS = new Set([".m4a", ".wav", ".mp3", ".ogg", ".flac"]);
const MEDIA_EXTS = new Set([...AUDIO_EXTS, ".mp4", ".webm", ".mov"]);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeScriptJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function toRelativeHref(fromDir, targetAbsPath) {
  const rel = path.relative(fromDir, targetAbsPath).split(path.sep).join("/");
  return rel
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function listFiles(dirPath, allowedExts) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => allowedExts.has(path.extname(name).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((name) => ({
      name,
      absPath: path.join(dirPath, name),
      stem: path.basename(name, path.extname(name)),
    }));
}

function matchPrefixKey(stem, keys) {
  const lower = stem.toLowerCase();
  // Prefer longest matching key first so e.g. win_tier_1 matches before win
  const ordered = [...keys].sort((a, b) => b.length - a.length);
  for (const key of ordered) {
    const k = key.toLowerCase();
    if (lower === k || lower.startsWith(`${k}-`) || lower.startsWith(`${k}_`)) {
      return key;
    }
  }
  return null;
}

function partitionByPrefix(files, keys) {
  const grouped = Object.fromEntries(keys.map((k) => [k, []]));
  const other = [];
  for (const file of files) {
    const key = matchPrefixKey(file.stem, keys);
    if (key) {
      grouped[key].push(file);
    } else {
      other.push(file);
    }
  }
  return { grouped, other };
}

export function scanCandidates(candidatesDir) {
  const root = path.resolve(candidatesDir);

  const appIcons = listFiles(path.join(root, "app-icon"), IMAGE_EXTS);
  const tableFelts = listFiles(path.join(root, "table-felt"), IMAGE_EXTS);
  const lobbyBgs = listFiles(path.join(root, "lobby-bg"), IMAGE_EXTS);

  const personas = {};
  const moodKeys = PERSONA_MOODS.map((m) => m.id);
  for (const persona of PERSONAS) {
    const personaDir = path.join(root, "personas", persona.id);
    const files = listFiles(personaDir, IMAGE_EXTS);
    const anchor = [];
    const nonAnchor = [];
    for (const file of files) {
      if (/^anchor(?:[-_].+)?$/i.test(file.stem)) {
        anchor.push(file);
      } else {
        nonAnchor.push(file);
      }
    }
    const { grouped: moods, other } = partitionByPrefix(nonAnchor, moodKeys);
    personas[persona.id] = { anchor, moods, other };
  }

  const { grouped: calligraphy, other: calligraphyOther } = partitionByPrefix(
    listFiles(path.join(root, "calligraphy"), IMAGE_EXTS),
    CALLIGRAPHY_EMBLEMS.map((e) => e.id),
  );
  const { grouped: bgm, other: bgmOther } = partitionByPrefix(
    listFiles(path.join(root, "bgm"), AUDIO_EXTS),
    BGM_TRACKS.map((t) => t.id),
  );
  const { grouped: sfx, other: sfxOther } = partitionByPrefix(
    listFiles(path.join(root, "sfx"), AUDIO_EXTS),
    SFX_SLOTS.map((s) => s.id),
  );

  const stingers = listFiles(path.join(root, "stingers"), AUDIO_EXTS);
  const foley = listFiles(path.join(root, "foley"), MEDIA_EXTS);

  return {
    root,
    appIcons,
    tableFelts,
    lobbyBgs,
    personas,
    calligraphy,
    calligraphyOther,
    bgm,
    bgmOther,
    sfx,
    sfxOther,
    stingers,
    foley,
  };
}

function renderPickButton(pickKey, label) {
  return `<button type="button" class="pick-btn" data-pick-key="${escapeHtml(pickKey)}" data-pick-label="${escapeHtml(label)}">☆ 标记定稿</button>`;
}

function renderAppIconPanel(scanned, outDir) {
  if (scanned.appIcons.length === 0) {
    return `<p class="empty-note">尚无 App Icon 候选图。运行 <code>node scripts/gemini-assets/generate.mjs --section app-icon --count 3</code> 生成候选。</p>`;
  }

  return scanned.appIcons
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      const pickKey = `app-icon:${file.name}`;
      return `
      <article class="card">
        <header class="card-head">
          <strong>${escapeHtml(file.name)}</strong>
          ${renderPickButton(pickKey, `App Icon · ${file.name}`)}
        </header>
        <div class="icon-preview-strip">
          <div class="icon-group">
            <span class="mini-label">macOS 程序坞多尺寸</span>
            <div class="icon-sizes dark-plate">
              ${[128, 64, 32, 16]
                .map(
                  (sz) => `
                <figure class="icon-tile">
                  <img src="${href}" alt="${escapeHtml(file.name)} ${sz}px" width="${sz}" height="${sz}" class="mac-squircle" />
                  <figcaption>${sz}px</figcaption>
                </figure>`,
                )
                .join("")}
            </div>
          </div>
          <div class="icon-group">
            <span class="mini-label">iOS 主屏幕圆角（亮/暗壁纸）</span>
            <div class="icon-preview-strip">
              <div class="icon-sizes light-plate">
                <figure class="icon-tile">
                  <img src="${href}" alt="${escapeHtml(file.name)} iOS 96px 亮壁纸" width="96" height="96" class="ios-round" />
                  <figcaption>iOS 96px (亮)</figcaption>
                </figure>
                <figure class="icon-tile">
                  <img src="${href}" alt="${escapeHtml(file.name)} iOS 60px 亮壁纸" width="60" height="60" class="ios-round" />
                  <figcaption>iOS 60px (亮)</figcaption>
                </figure>
              </div>
              <div class="icon-sizes dark-plate">
                <figure class="icon-tile">
                  <img src="${href}" alt="${escapeHtml(file.name)} iOS 96px 暗壁纸" width="96" height="96" class="ios-round" />
                  <figcaption>iOS 96px (暗)</figcaption>
                </figure>
                <figure class="icon-tile">
                  <img src="${href}" alt="${escapeHtml(file.name)} iOS 60px 暗壁纸" width="60" height="60" class="ios-round" />
                  <figcaption>iOS 60px (暗)</figcaption>
                </figure>
              </div>
            </div>
          </div>
        </div>
      </article>`;
    })
    .join("\n");
}

function renderSampleMahjongTiles() {
  const tiles = [
    { top: "一", bottom: "萬", color: "#B82925" },
    { top: "五", bottom: "筒", color: "#195B7A" },
    { top: "八", bottom: "條", color: "#1D6B4A" },
    { top: "中", bottom: "", color: "#C62828", big: true },
    { top: "發", bottom: "", color: "#1B6B46", big: true },
    { top: "白", bottom: "", color: "#28507A", big: true },
  ];
  return tiles
    .map(
      (t) => `
      <span class="sample-tile" style="--glyph:${t.color}">
        <span class="tile-face ${t.big ? "tile-big" : ""}">
          <span>${t.top}</span>
          ${t.bottom ? `<small>${t.bottom}</small>` : ""}
        </span>
      </span>`,
    )
    .join("");
}

function renderTableFeltPanel(scanned, outDir) {
  const controls = `
    <div class="toolbar">
      <button type="button" class="chip active" data-felt-aspect="desktop">桌面 16:9</button>
      <button type="button" class="chip" data-felt-aspect="iphone">iPhone 横屏 844×390</button>
      <label class="toggle-label"><input type="checkbox" id="toggle-felt-tiles" checked /> 叠加厚玉牌面参考</label>
      <label class="toggle-label"><input type="checkbox" id="toggle-felt-vignette" checked /> 叠加边缘暗角</label>
    </div>`;

  if (scanned.tableFelts.length === 0) {
    return `${controls}<p class="empty-note">尚无牌桌桌布候选图。运行 <code>node scripts/gemini-assets/generate.mjs --section table-felt --count 3</code> 生成候选。</p>`;
  }

  const cards = scanned.tableFelts
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      return `
      <article class="card">
        <header class="card-head">
          <strong>${escapeHtml(file.name)}</strong>
          ${renderPickButton(`table-felt:${file.name}`, `牌桌桌布 · ${file.name}`)}
        </header>
        <div class="felt-stage aspect-desktop">
          <img src="${href}" alt="${escapeHtml(file.name)}" class="felt-img" />
          <div class="felt-vignette"></div>
          <div class="felt-tile-overlay">
            <div class="felt-discards">
              ${renderSampleMahjongTiles()}
            </div>
            <div class="felt-hand">
              ${renderSampleMahjongTiles()}
            </div>
          </div>
        </div>
      </article>`;
    })
    .join("\n");

  return `${controls}<div class="stack-grid">${cards}</div>`;
}

function renderLobbyBgPanel(scanned, outDir) {
  if (scanned.lobbyBgs.length === 0) {
    return `<p class="empty-note">尚无大厅氛围背景候选图。运行 <code>node scripts/gemini-assets/generate.mjs --section lobby-bg --count 3</code> 生成候选。</p>`;
  }

  return `<div class="stack-grid">${scanned.lobbyBgs
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      return `
      <article class="card">
        <header class="card-head">
          <strong>${escapeHtml(file.name)}</strong>
          ${renderPickButton(`lobby-bg:${file.name}`, `大厅背景 · ${file.name}`)}
        </header>
        <div class="lobby-stage">
          <img src="${href}" alt="${escapeHtml(file.name)}" class="lobby-img" />
          <div class="lobby-frosted-card">
            <div class="lobby-badge">深青暖珀 · 家庭麻将厅</div>
            <h3>麻将牌局 Majjj</h3>
            <div class="lobby-mock-row">
              <span>昵称</span>
              <span class="mock-input">东家牌友</span>
            </div>
            <div class="lobby-mock-row">
              <span>入桌口令</span>
              <span class="mock-input mono">8429-7315</span>
            </div>
            <div class="lobby-mock-actions">
              <span class="mock-pill active">东风战</span>
              <span class="mock-pill">自由桌</span>
              <span class="mock-cta">立即入座</span>
            </div>
          </div>
        </div>
      </article>`;
    })
    .join("\n")}</div>`;
}

function renderPersonaCell(files, outDir, pickPrefix, titleLabel) {
  if (!files || files.length === 0) {
    return `<div class="persona-empty">待生成</div>`;
  }
  return files
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      return `
        <div class="persona-thumb-wrap">
          <img src="${href}" alt="${escapeHtml(titleLabel)} (${escapeHtml(file.name)})" class="persona-thumb zoomable" data-zoom-src="${href}" data-zoom-caption="${escapeHtml(titleLabel)} · ${escapeHtml(file.name)}" />
          <div class="persona-thumb-meta">
            <span title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
            ${renderPickButton(`${pickPrefix}:${file.name}`, `${titleLabel} · ${file.name}`)}
          </div>
        </div>`;
    })
    .join("");
}

function renderPersonaGridPanel(scanned, outDir) {
  const headerCells = [
    "<th>牌友角色</th>",
    "<th>基准锚点</th>",
    ...PERSONA_MOODS.map(
      (m) => `<th>${escapeHtml(m.shortLabel)}<br /><small>${escapeHtml(m.id)}</small></th>`,
    ),
  ].join("");

  const rows = PERSONAS.map((persona) => {
    const bucket = scanned.personas[persona.id];
    const anchorCell = renderPersonaCell(
      bucket.anchor,
      outDir,
      `persona:${persona.id}:anchor`,
      `${persona.name} 锚点`,
    );
    const moodCells = PERSONA_MOODS.map((mood) => {
      const html = renderPersonaCell(
        bucket.moods[mood.id],
        outDir,
        `persona:${persona.id}:${mood.id}`,
        `${persona.name} · ${mood.label}`,
      );
      return `<td>${html}</td>`;
    }).join("");

    return `
      <tr>
        <th class="persona-row-head" style="--persona-accent:${persona.accentHex}">
          <span class="persona-dot"></span>
          <div>
            <strong>${escapeHtml(persona.name)}</strong>
            <small>${escapeHtml(persona.id)}</small>
          </div>
        </th>
        <td>${anchorCell}</td>
        ${moodCells}
      </tr>`;
  }).join("\n");

  const personaOtherFiles = PERSONAS.flatMap((p) => scanned.personas[p.id].other);
  return `
    <div class="table-scroll">
      <table class="persona-matrix">
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>${renderUnmatchedFiles(personaOtherFiles, outDir, "persona", false)}`;
}

function renderUnmatchedFiles(files, outDir, kind, isAudio = false) {
  if (!files || files.length === 0) return "";
  const items = files
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      const preview = isAudio
        ? `<audio controls preload="metadata" src="${href}"></audio>`
        : `<img src="${href}" alt="${escapeHtml(file.name)}" class="cal-img zoomable" data-zoom-src="${href}" data-zoom-caption="${escapeHtml(file.name)}" />`;
      return `<div class="raw-media-item"><span>${escapeHtml(file.name)}</span>${preview}${renderPickButton(`${kind}:other:${file.name}`, `${kind} · ${file.name}`)}</div>`;
    })
    .join("");
  return `<details class="raw-shelf"><summary>其他未按前缀归类候选（${files.length} 个）</summary><div class="raw-media-grid">${items}</div></details>`;
}

function renderCalligraphyPanel(scanned, outDir) {
  const controls = `
    <div class="toolbar">
      <span>预览底色：</span>
      <button type="button" class="chip active" data-cal-bg="teal">深青牌桌 (#0F3D39)</button>
      <button type="button" class="chip" data-cal-bg="checker">透明棋盘格</button>
      <button type="button" class="chip" data-cal-bg="spotlight">暗场聚光</button>
    </div>`;

  const cards = CALLIGRAPHY_EMBLEMS.map((emblem) => {
    const files = scanned.calligraphy[emblem.id] ?? [];
    const inner =
      files.length === 0
        ? `<div class="cal-empty">待生成（<code>--section calligraphy --emblem ${escapeHtml(emblem.id)}</code>）</div>`
        : files
            .map((file) => {
              const href = toRelativeHref(outDir, file.absPath);
              return `
                <div class="cal-item">
                  <div class="cal-stage bg-teal">
                    <img src="${href}" alt="${escapeHtml(emblem.label)} (${escapeHtml(file.name)})" class="cal-img zoomable" data-zoom-src="${href}" data-zoom-caption="书法纹章「${escapeHtml(emblem.label)}」· ${escapeHtml(file.name)}" />
                  </div>
                  <div class="cal-meta">
                    <span>${escapeHtml(file.name)}</span>
                    ${renderPickButton(`calligraphy:${emblem.id}:${file.name}`, `书法「${emblem.label}」· ${file.name}`)}
                  </div>
                </div>`;
            })
            .join("");

    return `
      <article class="card">
        <header class="card-head">
          <strong>${escapeHtml(emblem.label)} <small>(${escapeHtml(emblem.id)})</small></strong>
          <span class="tag">${escapeHtml(emblem.aspectRatio)} · ${escapeHtml(emblem.imageSize)}</span>
        </header>
        ${inner}
      </article>`;
  }).join("\n");

  return `${controls}<div class="cal-grid">${cards}</div>${renderUnmatchedFiles(scanned.calligraphyOther, outDir, "calligraphy", false)}`;
}

function renderBgmPanel(scanned, outDir) {
  const controls = `
    <div class="toolbar bgm-toolbar">
      <label class="toggle-label">
        衬底音量 <input type="range" id="bgm-volume" min="0" max="1" step="0.02" value="0.28" />
        <span id="bgm-volume-readout">28%</span>
      </label>
      <button type="button" class="chip" id="bgm-duck-toggle" aria-pressed="false">模拟语音压低 Ducking (0.35×)</button>
      <button type="button" class="chip" id="bgm-stop-all">停止全部配乐</button>
    </div>`;

  const cards = BGM_TRACKS.map((track) => {
    const files = scanned.bgm[track.id] ?? [];
    const items =
      files.length === 0
        ? `<p class="empty-note">尚无「${escapeHtml(track.title)}」候选音频。运行 <code>node scripts/gemini-assets/generate.mjs --section bgm --track ${escapeHtml(track.id)}</code>。</p>`
        : files
            .map((file, idx) => {
              const href = toRelativeHref(outDir, file.absPath);
              const playerId = `bgm-${track.id}-${idx}`;
              return `
                <div class="bgm-row">
                  <div class="bgm-info">
                    <strong>${escapeHtml(file.name)}</strong>
                    ${renderPickButton(`bgm:${track.id}:${file.name}`, `牌桌配乐「${track.title}」· ${file.name}`)}
                  </div>
                  <audio id="${escapeHtml(playerId)}" class="bgm-audio" controls loop preload="metadata" src="${href}"></audio>
                  <div class="bgm-actions">
                    <button type="button" class="chip" data-bgm-seam="${escapeHtml(playerId)}">跳转末尾 3 秒测无缝循环</button>
                    <button type="button" class="chip" data-bgm-webaudio="${href}" data-bgm-label="${escapeHtml(track.title)} · ${escapeHtml(file.name)}">WebAudio 无缝循环试听</button>
                  </div>
                </div>`;
            })
            .join("");

    return `
      <article class="card">
        <header class="card-head">
          <strong>${escapeHtml(track.title)} <small>(${escapeHtml(track.id)})</small></strong>
          <span class="tag">${escapeHtml(track.style)}</span>
        </header>
        ${items}
      </article>`;
  }).join("\n");

  return `${controls}<div id="bgm-webaudio-status" class="status-line">提示：直接点击播放器自带播放或「跳转末尾 3 秒测无缝循环」可试听首尾衔接；本地 HTTP 预览下还可用 WebAudio 零间隙循环。</div><div class="stack-grid">${cards}</div>${renderUnmatchedFiles(scanned.bgmOther, outDir, "bgm", true)}`;
}

function renderSfxPanel(scanned, outDir) {
  const slotCards = SFX_SLOTS.map((slot) => {
    const files = scanned.sfx[slot.id] ?? [];
    const listHtml =
      files.length === 0
        ? `<div class="sfx-empty">待整理（${escapeHtml(slot.variantsHint)}）</div>`
        : files
            .map((file) => {
              const href = toRelativeHref(outDir, file.absPath);
              return `
                <div class="sfx-variant">
                  <button type="button" class="sfx-play-btn" data-sfx-src="${href}">▶ ${escapeHtml(file.name)}</button>
                  ${renderPickButton(`sfx:${slot.id}:${file.name}`, `动作音效 ${slot.id} · ${file.name}`)}
                </div>`;
            })
            .join("");

    return `
      <article class="sfx-card">
        <header class="sfx-head">
          <code>${escapeHtml(slot.id)}</code>
          <span class="tag tag-${escapeHtml(slot.category)}">${escapeHtml(slot.category)}</span>
        </header>
        <div class="sfx-label">${escapeHtml(slot.label)}</div>
        <div class="sfx-variants">${listHtml}</div>
      </article>`;
  }).join("\n");

  const stingerRows = scanned.stingers
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      return `<div class="raw-media-item"><span>${escapeHtml(file.name)}</span><audio controls preload="metadata" src="${href}"></audio>${renderPickButton(`stinger:${file.name}`, `高光音刺 · ${file.name}`)}</div>`;
    })
    .join("");

  const foleyRows = scanned.foley
    .map((file) => {
      const href = toRelativeHref(outDir, file.absPath);
      const isVideo = /\.(mp4|webm|mov)$/i.test(file.name);
      const player = isVideo
        ? `<video controls preload="metadata" width="240" src="${href}"></video>`
        : `<audio controls preload="metadata" src="${href}"></audio>`;
      return `<div class="raw-media-item"><span>${escapeHtml(file.name)}</span>${player}${renderPickButton(`foley:${file.name}`, `拟音原材 · ${file.name}`)}</div>`;
    })
    .join("");

  const rawShelf =
    stingerRows || foleyRows
      ? `
      <details class="raw-shelf" open>
        <summary>高光音刺（${AUDIO_STINGERS.length} 类）与物理拟音抽轨原材试听（${scanned.stingers.length + scanned.foley.length} 个候选）</summary>
        <div class="raw-media-grid">
          ${stingerRows}
          ${foleyRows}
        </div>
      </details>`
      : "";

  return `<div class="sfx-grid">${slotCards}</div>${rawShelf}${renderUnmatchedFiles(scanned.sfxOther, outDir, "sfx", true)}`;
}

export function buildGallery(options) {
  const candidatesDir = path.resolve(
    options.candidatesDir || ".gemini-assets-staging/candidates",
  );
  const outPath = path.resolve(options.outPath || ".gemini-assets-staging/gallery.html");
  const outDir = path.dirname(outPath);
  const ledgerPath = options.ledgerPath
    ? path.resolve(options.ledgerPath)
    : path.join(path.dirname(candidatesDir), "ledger.json");

  const scanned = scanCandidates(candidatesDir);
  const ledger = readLedger(ledgerPath);
  const budgetSummary = summarizeLedger(ledger);
  const budgetAlert = evaluateBudgetAlert(ledger, 0);

  const budgetClass =
    budgetAlert.level === "hard_cap_warning"
      ? "budget-danger"
      : budgetAlert.level === "soft_alert"
        ? "budget-warn"
        : "budget-ok";

  const generatedAt = new Date().toISOString();

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Majjj 离线视听资产对比画廊</title>
  <style>
    :root {
      --bg: #091d1b;
      --surface: #0f2c29;
      --surface-2: #143935;
      --felt: #0F3D39;
      --gold: #d4a44c;
      --gold-bright: #f4d38c;
      --text: #f3efe6;
      --muted: #9eb7b2;
      --border: rgba(212, 164, 76, 0.28);
      --warn: #f59e0b;
      --danger: #ef4444;
      --ok: #34d399;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
      background: radial-gradient(circle at top, #123834 0%, var(--bg) 55%);
      color: var(--text);
      line-height: 1.5;
    }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; color: var(--gold-bright); }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(9, 29, 27, 0.92);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .topbar h1 { margin: 0; font-size: 1.15rem; color: var(--gold-bright); }
    .nav-links { display: flex; flex-wrap: wrap; gap: 8px; }
    .nav-links a {
      color: var(--text);
      text-decoration: none;
      font-size: 0.85rem;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .nav-links a:hover { border-color: var(--gold); color: var(--gold-bright); }
    .budget-bar {
      margin: 14px 20px 0;
      padding: 12px 16px;
      border-radius: 12px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border: 1px solid var(--border);
      background: var(--surface);
    }
    .budget-bar.budget-warn { border-color: var(--warn); background: rgba(245, 158, 11, 0.14); }
    .budget-bar.budget-danger { border-color: var(--danger); background: rgba(239, 68, 68, 0.16); }
    .budget-bar.budget-ok { border-color: rgba(52, 211, 153, 0.35); }
    main { max-width: 1480px; margin: 0 auto; padding: 18px 20px 80px; display: flex; flex-direction: column; gap: 28px; }
    section.panel {
      background: rgba(15, 44, 41, 0.82);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px;
    }
    section.panel > h2 { margin: 0 0 12px; font-size: 1.1rem; color: var(--gold-bright); display: flex; align-items: center; justify-content: space-between; }
    .card {
      background: var(--surface-2);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 12px;
      padding: 12px;
    }
    .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 12px; }
    .chip, .pick-btn, .sfx-play-btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.06);
      color: var(--text);
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 0.82rem;
    }
    .chip.active, .pick-btn.picked { background: var(--gold); color: #16140f; border-color: var(--gold-bright); font-weight: 600; }
    .tag { font-size: 0.75rem; padding: 2px 8px; border-radius: 999px; background: rgba(212, 164, 76, 0.16); color: var(--gold-bright); }
    .empty-note { color: var(--muted); font-size: 0.9rem; margin: 6px 0; }
    .stack-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 16px; }
    .icon-preview-strip { display: flex; flex-wrap: wrap; gap: 16px; }
    .icon-group { display: flex; flex-direction: column; gap: 6px; }
    .mini-label { font-size: 0.78rem; color: var(--muted); }
    .icon-sizes { display: flex; align-items: flex-end; gap: 14px; padding: 12px 14px; border-radius: 12px; }
    .dark-plate { background: #101920; }
    .light-plate { background: linear-gradient(135deg, #e5e7eb, #cbd5e1); color: #111827; }
    .icon-tile { margin: 0; text-align: center; font-size: 0.72rem; }
    .mac-squircle { border-radius: 22%; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35); display: block; object-fit: cover; }
    .ios-round { border-radius: 22.5%; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28); display: block; object-fit: cover; }
    .felt-stage { position: relative; width: 100%; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 12px; background: var(--felt); }
    .felt-stage.aspect-iphone { aspect-ratio: 844 / 390; }
    .felt-img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .felt-vignette { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(circle at center, transparent 48%, rgba(3, 14, 13, 0.56) 100%); }
    .felt-tile-overlay { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; align-items: center; padding: 14% 8% 5%; pointer-events: none; }
    .felt-discards, .felt-hand { display: flex; gap: 6px; }
    .sample-tile {
      width: 40px; height: 54px; border-radius: 6px;
      background: linear-gradient(180deg, #fffdf6 0%, #f1e6cf 85%, #2f7a68 85%, #1d574a 100%);
      box-shadow: 0 4px 8px rgba(0, 0, 0, 0.42);
      display: inline-flex; align-items: center; justify-content: center;
      border: 1px solid rgba(180, 155, 110, 0.65);
    }
    .tile-face { display: flex; flex-direction: column; align-items: center; line-height: 1; font-weight: 800; color: var(--glyph); margin-top: -5px; font-size: 16px; }
    .tile-face small { font-size: 10px; margin-top: 2px; }
    .tile-face.tile-big { font-size: 21px; }
    .hide-tiles .felt-tile-overlay { display: none; }
    .hide-vignette .felt-vignette { display: none; }
    .lobby-stage { position: relative; aspect-ratio: 16 / 9; border-radius: 12px; overflow: hidden; display: grid; place-items: center; background: #0c2624; }
    .lobby-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .lobby-frosted-card {
      position: relative;
      width: min(360px, 84%);
      padding: 18px 20px;
      border-radius: 16px;
      background: rgba(10, 32, 30, 0.62);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border: 1px solid rgba(244, 211, 140, 0.34);
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
    }
    .lobby-frosted-card h3 { margin: 6px 0 12px; color: var(--gold-bright); }
    .lobby-badge { font-size: 0.72rem; color: var(--gold-bright); opacity: 0.9; }
    .lobby-mock-row { display: flex; justify-content: space-between; align-items: center; margin: 8px 0; font-size: 0.85rem; }
    .mock-input { padding: 4px 10px; border-radius: 8px; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.16); }
    .mock-input.mono { font-family: ui-monospace, monospace; letter-spacing: 0.08em; }
    .lobby-mock-actions { display: flex; gap: 8px; margin-top: 14px; align-items: center; }
    .mock-pill { font-size: 0.78rem; padding: 4px 10px; border-radius: 999px; background: rgba(255, 255, 255, 0.1); }
    .mock-pill.active { background: rgba(212, 164, 76, 0.25); border: 1px solid var(--gold); }
    .mock-cta { margin-left: auto; font-size: 0.82rem; font-weight: 700; padding: 6px 14px; border-radius: 10px; background: linear-gradient(135deg, #e5b75a, #c78b31); color: #1a150b; }
    .table-scroll { overflow-x: auto; }
    .persona-matrix { width: 100%; border-collapse: collapse; min-width: 980px; }
    .persona-matrix th, .persona-matrix td { border: 1px solid rgba(255, 255, 255, 0.1); padding: 8px; vertical-align: top; text-align: center; }
    .persona-row-head { text-align: left !important; min-width: 130px; }
    .persona-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: var(--persona-accent); margin-right: 6px; }
    .persona-thumb-wrap { display: flex; flex-direction: column; align-items: center; gap: 4px; margin-bottom: 6px; }
    .persona-thumb { width: 112px; height: 112px; object-fit: cover; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.16); cursor: zoom-in; }
    .persona-thumb-meta { display: flex; flex-direction: column; gap: 4px; font-size: 0.72rem; color: var(--muted); max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
    .persona-empty, .cal-empty, .sfx-empty { color: var(--muted); font-size: 0.78rem; padding: 14px 6px; opacity: 0.8; }
    .cal-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px; }
    .cal-stage { border-radius: 10px; padding: 16px; display: grid; place-items: center; min-height: 160px; }
    .cal-stage.bg-teal { background: #0F3D39; }
    .cal-stage.bg-checker {
      background-color: #1f2937;
      background-image: linear-gradient(45deg, #374151 25%, transparent 25%), linear-gradient(-45deg, #374151 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #374151 75%), linear-gradient(-45deg, transparent 75%, #374151 75%);
      background-size: 20px 20px;
      background-position: 0 0, 0 10px, 10px -10px, -10px 0px;
    }
    .cal-stage.bg-spotlight { background: radial-gradient(circle, #2a1d14 0%, #050d0c 72%); }
    .cal-img { max-width: 100%; max-height: 160px; object-fit: contain; cursor: zoom-in; }
    .cal-meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; font-size: 0.8rem; }
    .bgm-row { display: flex; flex-direction: column; gap: 8px; padding: 10px 0; border-top: 1px solid rgba(255, 255, 255, 0.08); }
    .bgm-row:first-of-type { border-top: none; }
    .bgm-info, .bgm-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .bgm-audio { width: 100%; }
    .status-line { font-size: 0.84rem; color: var(--muted); margin-bottom: 10px; }
    .sfx-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; }
    .sfx-card { background: var(--surface-2); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
    .sfx-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    .sfx-label { font-size: 0.85rem; color: var(--muted); }
    .sfx-variants { display: flex; flex-direction: column; gap: 6px; }
    .sfx-variant { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .raw-shelf { margin-top: 16px; border-top: 1px solid var(--border); padding-top: 12px; }
    .raw-media-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; margin-top: 10px; }
    .raw-media-item { background: rgba(0, 0, 0, 0.22); padding: 10px; border-radius: 10px; display: flex; flex-direction: column; gap: 6px; font-size: 0.82rem; }
    .lightbox { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.84); display: none; place-items: center; z-index: 50; padding: 24px; }
    .lightbox.open { display: grid; }
    .lightbox img { max-width: 90vw; max-height: 80vh; border-radius: 12px; }
    .lightbox p { text-align: center; color: var(--gold-bright); }
  </style>
</head>
<body>
  <header class="topbar">
    <h1>Majjj 离线视听资产对比画廊</h1>
    <nav class="nav-links">
      <a href="#panel-app-icon">App Icon</a>
      <a href="#panel-table-felt">牌桌桌布</a>
      <a href="#panel-lobby-bg">大厅背景</a>
      <a href="#panel-personas">5×6 牌友表情</a>
      <a href="#panel-calligraphy">去背书法纹章</a>
      <a href="#panel-bgm">牌桌配乐</a>
      <a href="#panel-sfx">15 槽位动作音效</a>
    </nav>
    <button type="button" class="chip" id="export-picks-btn">导出定稿清单 JSON (<span id="picks-count">0</span>)</button>
  </header>

  <aside class="budget-bar ${budgetClass}" id="budget-banner">
    <div>
      <strong>本地成本账本：</strong>
      累计估算 <strong>${formatUsd(budgetSummary.totalEstimatedUsd)}</strong>
      （共 ${budgetSummary.entryCount} 次生成） · 软提醒线 ${formatUsd(budgetSummary.softAlertUsd)} · 硬上限 ${formatUsd(budgetSummary.hardCapUsd)}
      <div><small>${escapeHtml(budgetAlert.message)}</small></div>
    </div>
    <small>生成时间：${escapeHtml(generatedAt)}</small>
  </aside>

  <main>
    <section class="panel" id="panel-app-icon">
      <h2>1. 统一 App Icon 多尺寸圆角预览 <span class="tag">${scanned.appIcons.length} 候选</span></h2>
      ${renderAppIconPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-table-felt">
      <h2>2. 2K 深青丝绒牌桌桌布（叠牌面预览） <span class="tag">${scanned.tableFelts.length} 候选</span></h2>
      ${renderTableFeltPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-lobby-bg">
      <h2>3. 2K 大厅氛围主图（磨砂表单卡片预览） <span class="tag">${scanned.lobbyBgs.length} 候选</span></h2>
      ${renderLobbyBgPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-personas">
      <h2>4. 5×6 牌友角色高清漫画厚涂表情网格 <span class="tag">5 角色 × 6 情绪</span></h2>
      ${renderPersonaGridPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-calligraphy">
      <h2>5. 深青底色去背书法纹章（高光特写） <span class="tag">${CALLIGRAPHY_EMBLEMS.length} 纹章</span></h2>
      ${renderCalligraphyPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-bgm">
      <h2>6. 牌桌配乐（无缝循环试听 & Ducking 验证） <span class="tag">${BGM_TRACKS.length} 曲目</span></h2>
      ${renderBgmPanel(scanned, outDir)}
    </section>

    <section class="panel" id="panel-sfx">
      <h2>7. 15 槽位动作音效试听面板 <span class="tag">${SFX_SLOTS.length} 槽位</span></h2>
      ${renderSfxPanel(scanned, outDir)}
    </section>
  </main>

  <div class="lightbox" id="lightbox" role="dialog" aria-modal="true">
    <div>
      <img id="lightbox-img" src="" alt="" />
      <p id="lightbox-caption"></p>
    </div>
  </div>

  <script>
    const GALLERY_META = ${escapeScriptJson({
      generatedAt,
      budgetSummary,
      budgetAlertLevel: budgetAlert.level,
    })};

    // 1. LocalStorage pick tracker
    const PICK_STORAGE_KEY = "majjj_gemini_gallery_picks_v1";
    const picks = (() => {
      try {
        return JSON.parse(localStorage.getItem(PICK_STORAGE_KEY) || "{}");
      } catch {
        return {};
      }
    })();

    function syncPickButtons() {
      const count = Object.keys(picks).length;
      const badge = document.getElementById("picks-count");
      if (badge) badge.textContent = String(count);
      document.querySelectorAll(".pick-btn").forEach((btn) => {
        const key = btn.getAttribute("data-pick-key");
        const active = Boolean(key && picks[key]);
        btn.classList.toggle("picked", active);
        btn.textContent = active ? "★ 已标记定稿" : "☆ 标记定稿";
      });
    }

    document.addEventListener("click", (e) => {
      const pickBtn = e.target.closest(".pick-btn");
      if (pickBtn) {
        const key = pickBtn.getAttribute("data-pick-key");
        const label = pickBtn.getAttribute("data-pick-label");
        if (picks[key]) {
          delete picks[key];
        } else {
          picks[key] = { label, pickedAt: new Date().toISOString() };
        }
        try {
          localStorage.setItem(PICK_STORAGE_KEY, JSON.stringify(picks));
        } catch {}
        syncPickButtons();
        return;
      }

      const zoomImg = e.target.closest(".zoomable");
      if (zoomImg) {
        const lb = document.getElementById("lightbox");
        document.getElementById("lightbox-img").src = zoomImg.getAttribute("data-zoom-src") || "";
        document.getElementById("lightbox-caption").textContent = zoomImg.getAttribute("data-zoom-caption") || "";
        lb.classList.add("open");
        return;
      }

      const lb = document.getElementById("lightbox");
      if (lb && e.target === lb) {
        lb.classList.remove("open");
      }
    });

    document.getElementById("export-picks-btn")?.addEventListener("click", () => {
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), meta: GALLERY_META, picks }, null, 2);
      const blob = new Blob([payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "majjj-av-signoff-picks.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    syncPickButtons();

    // 2. Table felt aspect & overlay toggles
    document.querySelectorAll("[data-felt-aspect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-felt-aspect");
        document.querySelectorAll("[data-felt-aspect]").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".felt-stage").forEach((stage) => {
          stage.classList.toggle("aspect-iphone", mode === "iphone");
          stage.classList.toggle("aspect-desktop", mode !== "iphone");
        });
      });
    });
    document.getElementById("toggle-felt-tiles")?.addEventListener("change", (e) => {
      document.getElementById("panel-table-felt")?.classList.toggle("hide-tiles", !e.target.checked);
    });
    document.getElementById("toggle-felt-vignette")?.addEventListener("change", (e) => {
      document.getElementById("panel-table-felt")?.classList.toggle("hide-vignette", !e.target.checked);
    });

    // 3. Calligraphy background switcher
    document.querySelectorAll("[data-cal-bg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-cal-bg");
        document.querySelectorAll("[data-cal-bg]").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".cal-stage").forEach((stage) => {
          stage.classList.remove("bg-teal", "bg-checker", "bg-spotlight");
          stage.classList.add("bg-" + mode);
        });
      });
    });

    // 4. BGM seamless loop + ducking audition
    let bgmVolume = 0.28;
    let ducked = false;
    let webAudioCtx = null;
    let webAudioGain = null;
    let webAudioSrc = null;

    function effectiveBgmGain() {
      return Math.max(0, Math.min(1, bgmVolume * (ducked ? 0.35 : 1)));
    }
    function applyBgmGain() {
      const g = effectiveBgmGain();
      document.querySelectorAll(".bgm-audio").forEach((el) => {
        el.volume = g;
      });
      if (webAudioGain && webAudioCtx) {
        webAudioGain.gain.setTargetAtTime(g, webAudioCtx.currentTime, 0.04);
      }
    }
    function stopWebAudioBgm() {
      if (webAudioSrc) {
        try { webAudioSrc.stop(); } catch {}
        webAudioSrc = null;
      }
    }

    document.getElementById("bgm-volume")?.addEventListener("input", (e) => {
      bgmVolume = Number(e.target.value);
      const readout = document.getElementById("bgm-volume-readout");
      if (readout) readout.textContent = Math.round(bgmVolume * 100) + "%";
      applyBgmGain();
    });
    document.getElementById("bgm-duck-toggle")?.addEventListener("click", (e) => {
      ducked = !ducked;
      e.target.classList.toggle("active", ducked);
      e.target.setAttribute("aria-pressed", String(ducked));
      applyBgmGain();
    });
    document.getElementById("bgm-stop-all")?.addEventListener("click", () => {
      stopWebAudioBgm();
      document.querySelectorAll(".bgm-audio").forEach((el) => el.pause());
    });
    document.querySelectorAll("[data-bgm-seam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const audio = document.getElementById(btn.getAttribute("data-bgm-seam"));
        if (!audio) return;
        applyBgmGain();
        if (Number.isFinite(audio.duration) && audio.duration > 3.2) {
          audio.currentTime = audio.duration - 3;
        }
        audio.play().catch(() => {});
      });
    });
    document.querySelectorAll("[data-bgm-webaudio]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const href = btn.getAttribute("data-bgm-webaudio");
        const label = btn.getAttribute("data-bgm-label");
        const status = document.getElementById("bgm-webaudio-status");
        try {
          stopWebAudioBgm();
          document.querySelectorAll(".bgm-audio").forEach((el) => el.pause());
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (!webAudioCtx) {
            webAudioCtx = new Ctx();
            webAudioGain = webAudioCtx.createGain();
            webAudioGain.connect(webAudioCtx.destination);
          }
          if (webAudioCtx.state === "suspended") await webAudioCtx.resume();
          const res = await fetch(href);
          const arr = await res.arrayBuffer();
          const buf = await webAudioCtx.decodeAudioData(arr);
          const src = webAudioCtx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.connect(webAudioGain);
          webAudioGain.gain.value = effectiveBgmGain();
          src.start(0);
          webAudioSrc = src;
          if (status) status.textContent = "WebAudio 无缝循环播放中：" + label;
        } catch (err) {
          if (status) status.textContent = "WebAudio 拉取受限（file:// 跨域策略），请改用上方原生循环播放器或运行本地静态 HTTP 服务预览。";
        }
      });
    });
    applyBgmGain();

    // 5. 15-slot SFX quick audition
    document.querySelectorAll(".sfx-play-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const src = btn.getAttribute("data-sfx-src");
        if (!src) return;
        const audio = new Audio(src);
        audio.play().catch(() => {});
      });
    });
  </script>
</body>
</html>
`;

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, html, "utf8");

  return {
    outPath,
    candidatesDir: scanned.root,
    ledgerPath,
    budgetSummary,
    budgetAlert,
    counts: {
      appIcons: scanned.appIcons.length,
      tableFelts: scanned.tableFelts.length,
      lobbyBgs: scanned.lobbyBgs.length,
      calligraphy: Object.values(scanned.calligraphy).reduce((n, list) => n + list.length, 0),
      bgm: Object.values(scanned.bgm).reduce((n, list) => n + list.length, 0),
      sfx: Object.values(scanned.sfx).reduce((n, list) => n + list.length, 0),
      stingers: scanned.stingers.length,
      foley: scanned.foley.length,
    },
  };
}

function parseCliArgs(argv) {
  const opts = {
    candidatesDir: ".gemini-assets-staging/candidates",
    outPath: ".gemini-assets-staging/gallery.html",
    ledgerPath: null,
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
      case "--candidates":
        opts.candidatesDir = nextValue();
        break;
      case "--out":
        opts.outPath = nextValue();
        break;
      case "--ledger":
        opts.ledgerPath = nextValue();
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
    if (opts.help) {
      process.stdout.write(`本地 HTML 视听对比画廊生成器

用法:
  node scripts/gemini-assets/build-gallery.mjs [--candidates <dir>] [--out <gallery.html>] [--ledger <ledger.json>] [--json]
`);
      process.exit(0);
    }
    const result = buildGallery(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `已生成本地视听对比画廊：${result.outPath}\n` +
          `  账本：${formatUsd(result.budgetSummary.totalEstimatedUsd)} / ${formatUsd(result.budgetSummary.softAlertUsd)} 软提醒线\n` +
          `  候选数：icon=${result.counts.appIcons}, felt=${result.counts.tableFelts}, lobby=${result.counts.lobbyBgs}, calligraphy=${result.counts.calligraphy}, bgm=${result.counts.bgm}, sfx=${result.counts.sfx}\n`,
      );
    }
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
