#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

# Forbidden synonyms derived directly from GLOSSARY.md `_Avoid_` lines (single source of truth)
# plus contextual/English patterns from docs/specs/v1-architecture-and-design.md §2.5.
# Scans raw source text including comments and `*.test.ts` files; do not embed banned tokens in test regexes.
forbidden_rob='抢杠([^胡]|$)'
forbidden_en='(^|[^A-Za-z0-9_])(Room|Fulu|taatsu|Taatsu|QuickEmote)([^A-Za-z0-9_]|$)'

forbidden_zh="$(node -e '
const fs = require("fs");
const glossary = fs.readFileSync("GLOSSARY.md", "utf8");
// Generic or ambiguous prose terms intentionally excluded from raw-text grep bans,
// plus contextual terms handled by dedicated regexes above (e.g., 抢杠 -> forbidden_rob).
const exempt = new Set([
  "筒索万", "牌组", "组合", "眼", "山牌", "河牌", "台", "翻",
  "座位号", "席位", "本家", "我方", "自己", "左手家", "前家",
  "右手家", "后家", "对面", "一场", "风圈", "轮", "一局",
  "抢杠",
]);
const seen = new Set();
const patterns = [];
for (const line of glossary.split("\n")) {
  const m = line.match(/^_Avoid_：(.+)$/);
  if (!m) continue;
  for (const term of m[1].split("、").map((s) => s.trim()).filter(Boolean)) {
    if (exempt.has(term) || seen.has(term)) continue;
    seen.add(term);
    patterns.push(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, " ?"));
  }
}
if (patterns.length === 0) {
  console.error("ERROR: no _Avoid_ terms extracted from GLOSSARY.md");
  process.exit(1);
}
process.stdout.write(patterns.join("|"));
')"

shopt -s nullglob
scan_targets=(
  crates/
  web/src/
  web/index.html
  web/scripts/
  scripts/windows-*/
  scripts/gemini-assets/
  docs/*-deployment.md
)
shopt -u nullglob

# Exempt frozen reference_text= literals in generate_voice_packs.py because they are verbatim
# transcripts of already-exported voice-cloning reference WAV clips.
matches="$(
  grep -rnE "$forbidden_zh|$forbidden_rob|$forbidden_en" "${scan_targets[@]}" \
    | grep -vE '^scripts/windows-tts/generate_voice_packs\.py:[0-9]+:[[:space:]]*reference_text=' \
    || true
)"
if [ -n "$matches" ]; then
  printf '%s\n' "$matches"
  echo "ERROR: forbidden GLOSSARY.md synonym found under scanned source/script/doc targets" >&2
  exit 1
fi

echo "check-glossary: OK"
