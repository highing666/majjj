import path from "node:path";
import { checkAudioBudgets } from "./audio-budgets.mjs";
import { checkPwaIcons } from "./pwa-icons.mjs";
import { checkTextAndBoundarySafeguards } from "./text-safeguards.mjs";
import { checkTexturesAndAtlases } from "./textures-and-atlases.mjs";

const cwd = process.cwd();
const webRoot = path.join(cwd, "web");
const srcRoot = path.join(webRoot, "src");
const ctx = {
  cwd,
  webRoot,
  srcRoot,
  srcAssetsDir: path.join(srcRoot, "assets"),
  publicDir: path.join(webRoot, "public"),
  distDir: path.join(webRoot, "dist"),
  distAssetsDir: path.join(webRoot, "dist", "assets"),
  maxTexDim: 2048,
};

const failures = [];
checkTextAndBoundarySafeguards(ctx, failures);
checkTexturesAndAtlases(ctx, failures);
checkAudioBudgets(ctx, failures);
checkPwaIcons(ctx, failures);

if (failures.length > 0) {
  console.error("ERROR: web safeguard / asset gate check failed:");
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}

console.log("check-web-safeguards: OK");
