import fs from "node:fs";
import path from "node:path";
import { readPngIhdrDimensions } from "./lib/media-parsers.mjs";

export function checkPwaIcons(ctx, failures) {
  const { cwd, webRoot, publicDir, distDir, maxTexDim } = ctx;

  // 6. PWA manifest, apple-touch-icon, exact PNG dimensions, app-icon master & web/dist parity
  const appIconMasterPath = path.join(webRoot, "assets-src", "app-icon", "app-icon-master.png");
  if (!fs.existsSync(appIconMasterPath)) {
    failures.push("missing web/assets-src/app-icon/app-icon-master.png");
  } else {
    try {
      const masterDims = readPngIhdrDimensions(appIconMasterPath);
      if (
        masterDims.width !== masterDims.height ||
        masterDims.width < 1024 ||
        masterDims.width > maxTexDim
      ) {
        failures.push(
          `web/assets-src/app-icon/app-icon-master.png: expected square PNG between 1024x1024 and ${maxTexDim}x${maxTexDim}, got ${masterDims.width}x${masterDims.height}`,
        );
      }
    } catch (err) {
      failures.push(
        `web/assets-src/app-icon/app-icon-master.png: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  function validatePwaIconFile(relIcon, expectedW, expectedH, sourceLabel) {
    const pubIcon = path.join(publicDir, relIcon);
    if (!fs.existsSync(pubIcon)) {
      failures.push(`${sourceLabel}: missing public icon ${path.relative(cwd, pubIcon)}`);
      return;
    }
    try {
      const dims = readPngIhdrDimensions(pubIcon);
      if (dims.width !== expectedW || dims.height !== expectedH) {
        failures.push(
          `${path.relative(cwd, pubIcon)}: expected ${expectedW}x${expectedH} (${sourceLabel}), got ${dims.width}x${dims.height}`,
        );
      }
    } catch (err) {
      failures.push(
        `${path.relative(cwd, pubIcon)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (fs.existsSync(distDir)) {
      const distIcon = path.join(distDir, relIcon);
      if (!fs.existsSync(distIcon)) {
        failures.push(`web/dist: missing built PWA icon ${path.relative(cwd, distIcon)}`);
      } else {
        try {
          const distDims = readPngIhdrDimensions(distIcon);
          if (distDims.width !== expectedW || distDims.height !== expectedH) {
            failures.push(
              `${path.relative(cwd, distIcon)}: expected ${expectedW}x${expectedH} (${sourceLabel}), got ${distDims.width}x${distDims.height}`,
            );
          }
          if (!fs.readFileSync(pubIcon).equals(fs.readFileSync(distIcon))) {
            failures.push(
              `${path.relative(cwd, distIcon)}: differs from ${path.relative(cwd, pubIcon)} (rebuild web/dist)`,
            );
          }
        } catch (err) {
          failures.push(
            `${path.relative(cwd, distIcon)}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  const publicManifestPath = path.join(publicDir, "manifest.webmanifest");
  if (!fs.existsSync(publicManifestPath)) {
    failures.push("missing web/public/manifest.webmanifest");
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(publicManifestPath, "utf8"));
      if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
        failures.push("web/public/manifest.webmanifest: icons must be a non-empty array");
      } else {
        const seenManifestIcons = new Map();
        for (const icon of manifest.icons) {
          if (!icon || typeof icon.src !== "string" || icon.src.trim().length === 0) {
            failures.push("web/public/manifest.webmanifest: icon entry missing src");
            continue;
          }
          const relIcon = icon.src.replace(/^\/+/, "");
          const sizeMatch =
            typeof icon.sizes === "string" ? icon.sizes.trim().match(/^(\d+)x(\d+)$/) : null;
          if (!sizeMatch) {
            failures.push(
              `web/public/manifest.webmanifest: icon ${icon.src} missing valid WxH sizes`,
            );
            continue;
          }
          const expectedW = Number.parseInt(sizeMatch[1], 10);
          const expectedH = Number.parseInt(sizeMatch[2], 10);
          seenManifestIcons.set(relIcon, `${expectedW}x${expectedH}`);
          validatePwaIconFile(relIcon, expectedW, expectedH, "web/public/manifest.webmanifest");
        }
        for (const [reqRel, reqSize] of [
          ["icons/icon-192.png", "192x192"],
          ["icons/icon-512.png", "512x512"],
        ]) {
          if (seenManifestIcons.get(reqRel) !== reqSize) {
            failures.push(
              `web/public/manifest.webmanifest: must declare /${reqRel} with sizes "${reqSize}"`,
            );
          }
        }
      }
      if (fs.existsSync(distDir) && !fs.existsSync(path.join(distDir, "manifest.webmanifest"))) {
        failures.push("web/dist: missing built manifest.webmanifest");
      }
    } catch (err) {
      failures.push(
        `web/public/manifest.webmanifest: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  function extractIconLinkHref(html, { rel, sourceLabel, missingHint }) {
    const pattern = new RegExp(`<link\\b[^>]*\\brel=["']${rel}["'][^>]*>`, "i");
    const linkMatch = html.match(pattern);
    if (!linkMatch) {
      failures.push(`${sourceLabel}: missing ${missingHint}`);
      return null;
    }
    const hrefMatch = linkMatch[0].match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch || !hrefMatch[1].trim()) {
      failures.push(`${sourceLabel}: ${rel} link missing href`);
      return null;
    }
    return hrefMatch[1].trim().replace(/^\/+/, "");
  }

  const indexIconLinks = [
    {
      rel: "apple-touch-icon",
      size: 180,
      missingHint: '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />',
    },
    {
      rel: "icon",
      size: 192,
      missingHint: '<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />',
    },
  ];

  const pwaIndexHtmlPath = path.join(webRoot, "index.html");
  if (fs.existsSync(pwaIndexHtmlPath)) {
    const indexHtml = fs.readFileSync(pwaIndexHtmlPath, "utf8");
    const srcHrefs = new Map();
    for (const spec of indexIconLinks) {
      const relIconPath = extractIconLinkHref(indexHtml, {
        ...spec,
        sourceLabel: "web/index.html",
      });
      if (relIconPath) {
        srcHrefs.set(spec.rel, relIconPath);
        validatePwaIconFile(relIconPath, spec.size, spec.size, `web/index.html ${spec.rel}`);
      }
    }

    if (fs.existsSync(distDir)) {
      const distIndexHtmlPath = path.join(distDir, "index.html");
      if (!fs.existsSync(distIndexHtmlPath)) {
        failures.push("web/dist: missing built index.html");
      } else {
        const distIndexHtml = fs.readFileSync(distIndexHtmlPath, "utf8");
        for (const spec of indexIconLinks) {
          const distHref = extractIconLinkHref(distIndexHtml, {
            ...spec,
            sourceLabel: "web/dist/index.html",
          });
          const srcHref = srcHrefs.get(spec.rel);
          if (distHref && srcHref && distHref !== srcHref) {
            failures.push(
              `web/dist/index.html: ${spec.rel} href (${distHref}) differs from web/index.html (${srcHref}) (rebuild web/dist)`,
            );
          }
        }
      }
    }
  }
}
