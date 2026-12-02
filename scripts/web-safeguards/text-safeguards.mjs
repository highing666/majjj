import fs from "node:fs";
import path from "node:path";
import { collectFiles, stripCommentsPreservingLineNumbers } from "./lib/fs-utils.mjs";

const BANNED_SOURCE_PATTERNS = [
  { name: "Safari ResizeObserver pitfall", regex: /\bdevicePixelContentBoxSize\b/ },
  {
    name: "HTTPS-only AudioWorklet pitfall on LAN HTTP Safari (ADR-0016)",
    regex: /\b(?:AudioWorklet(?:Node)?|audioWorklet)\b/,
  },
  {
    name: "prohibited in-game hint UI in web/src (use 报听/听口/听 instead of 听牌)",
    regex: /听牌|叫胡|荐牌/,
  },
  { name: "prohibited player-facing seat wind label (ADR-0008)", regex: /东座|南座|西座|北座/ },
];

const PIXI_IMPORT_REGEX =
  /\bfrom\s+["']pixi\.js["']|import\s+["']pixi\.js["']|require\(\s*["']pixi\.js["']\s*\)/;

const PIXI_ALLOWED_FILES = new Set([
  "web/src/lib/table/TableCanvas.svelte",
  "web/src/lib/table/feltBackdrop.ts",
  "web/src/lib/table/paperGrainFilter.ts",
  "web/src/lib/table/tableRenderer.ts",
  "web/src/lib/table/testFixtures.ts",
  "web/src/lib/table/tileAtlas.ts",
]);

export function checkTextAndBoundarySafeguards(ctx, failures) {
  const { cwd, webRoot, srcRoot } = ctx;
  const generatedPrefix = path.join(srcRoot, "lib", "protocol", "generated") + path.sep;

  // 1. Source code safeguards (Safari ResizeObserver, AudioWorklet, prohibited hints & seat winds)
  for (const file of collectFiles(srcRoot)) {
    const base = path.basename(file);
    if (
      file.startsWith(generatedPrefix) ||
      /\.test\.[cm]?[jt]s$/.test(base) ||
      !/\.(ts|js|svelte|css|html)$/.test(base)
    ) {
      continue;
    }
    const raw = fs.readFileSync(file, "utf8");
    const clean = stripCommentsPreservingLineNumbers(raw);
    const lines = clean.split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const rule of BANNED_SOURCE_PATTERNS) {
        if (rule.regex.test(line)) {
          failures.push(`${path.relative(cwd, file)}:${idx + 1}: ${rule.name}: ${line.trim()}`);
        }
      }
    }
  }

  // 2. Zero @3x files anywhere in web/src, web/assets-src, web/public, or web/dist
  const threeXDirs = [
    srcRoot,
    path.join(webRoot, "assets-src"),
    path.join(webRoot, "public"),
    path.join(webRoot, "dist"),
  ];
  for (const dir of threeXDirs) {
    for (const file of collectFiles(dir)) {
      if (/@3x/i.test(path.basename(file))) {
        failures.push(`${path.relative(cwd, file)}: prohibited @3x asset detected`);
      }
    }
  }

  // 7. Zero-Pixi boundary in pure table & persona modules (inverted allowlist: protect new files by default)
  for (const dir of [path.join(srcRoot, "lib", "table"), path.join(srcRoot, "lib", "personas")]) {
    for (const fullPath of collectFiles(dir)) {
      const base = path.basename(fullPath);
      if (/\.test\.[cm]?[jt]s$/.test(base) || !/\.(ts|js|svelte)$/.test(base)) {
        continue;
      }
      const relFile = path.relative(cwd, fullPath).split(path.sep).join("/");
      if (PIXI_ALLOWED_FILES.has(relFile)) {
        continue;
      }
      const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
      if (PIXI_IMPORT_REGEX.test(clean)) {
        failures.push(`${relFile}: prohibited pixi.js import in pure/non-canvas module`);
      }
    }
  }

  // 8. ADR-0017 mobile fullscreen & safe-area mechanical safeguards
  const indexHtmlPath = path.join(webRoot, "index.html");
  if (!fs.existsSync(indexHtmlPath)) {
    failures.push("missing web/index.html");
  } else {
    const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
    for (const [label, regex] of [
      ["viewport-fit=cover", /\bviewport-fit=cover\b/],
      ["mobile-web-app-capable meta", /name=["']mobile-web-app-capable["']/],
      ["apple-mobile-web-app-capable meta", /name=["']apple-mobile-web-app-capable["']/],
    ]) {
      if (!regex.test(indexHtml)) {
        failures.push(`web/index.html: missing ${label} (ADR-0017)`);
      }
    }
  }

  const platformDir = path.join(srcRoot, "lib", "platform");
  for (const fullPath of collectFiles(platformDir)) {
    const base = path.basename(fullPath);
    if (/\.test\.[cm]?[jt]s$/.test(base) || !/\.(ts|js|svelte)$/.test(base)) {
      continue;
    }
    const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
    const lines = clean.split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (/\bscrollTo\s*\(/.test(lines[idx])) {
        failures.push(
          `${path.relative(cwd, fullPath)}:${idx + 1}: prohibited iOS fake-scroll address-bar hack (ADR-0017): ${lines[idx].trim()}`,
        );
      }
    }
  }

  for (const fullPath of collectFiles(srcRoot)) {
    if (!fullPath.endsWith(".svelte")) {
      continue;
    }
    const clean = stripCommentsPreservingLineNumbers(fs.readFileSync(fullPath, "utf8"));
    if (/\brole=["']dialog["']|\baria-modal=["']true["']/.test(clean)) {
      if (!/--modal-safe-pad-|env\(\s*safe-area-inset-/.test(clean)) {
        failures.push(
          `${path.relative(cwd, fullPath)}: dialog/modal overlay must consume --modal-safe-pad-* or env(safe-area-inset-*) (ADR-0017)`,
        );
      }
    }
  }
}
