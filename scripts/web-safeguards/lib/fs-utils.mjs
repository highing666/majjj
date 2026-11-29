import fs from "node:fs";
import path from "node:path";

export function collectFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function stripCommentsPreservingLineNumbers(src) {
  const tokenRegex =
    /(["'`])(?:\\.|(?!\1)[\s\S])*\1|<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
  return src.replace(tokenRegex, (match, quote) => {
    if (quote) return match;
    return match.replace(/[^\n]/g, " ");
  });
}
