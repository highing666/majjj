#!/usr/bin/env bash
set -euo pipefail

# Offline deterministic App Icon derivation pipeline for macOS (.icns) and mobile PWA icons.
# Derives all targets from the single finalized master PNG (web/assets-src/app-icon/app-icon-master.png).
#
# Usage:
#   scripts/build-app-icons.sh [--master <png>] [--icns-out <path>] [--pwa-dir <dir>] [--iconset-out <dir>]

repo_root="$(cd "$(dirname "$0")/.." && pwd)"

master_png="$repo_root/web/assets-src/app-icon/app-icon-master.png"
icns_out="$repo_root/assets/Majjj.icns"
pwa_dir="$repo_root/web/public/icons"
iconset_out=""

usage() {
  cat >&2 <<'EOF'
Usage: scripts/build-app-icons.sh [options]
  --master <path>       Source master PNG (default: web/assets-src/app-icon/app-icon-master.png)
  --icns-out <path>     Output macOS .icns path (default: assets/Majjj.icns)
  --pwa-dir <dir>       Output PWA icons directory (default: web/public/icons)
  --iconset-out <dir>   Optional directory to also write the 10-size .iconset PNGs
EOF
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --master)
      [ "$#" -ge 2 ] || usage
      master_png="$2"
      shift
      ;;
    --icns-out)
      [ "$#" -ge 2 ] || usage
      icns_out="$2"
      shift
      ;;
    --pwa-dir)
      [ "$#" -ge 2 ] || usage
      pwa_dir="$2"
      shift
      ;;
    --iconset-out)
      [ "$#" -ge 2 ] || usage
      iconset_out="$2"
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      usage
      ;;
  esac
  shift
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "ERROR: scripts/build-app-icons.sh requires macOS (swift)" >&2
  exit 1
fi

if [ ! -f "$master_png" ]; then
  echo "ERROR: master PNG not found: $master_png" >&2
  exit 1
fi

swift_bin="swift"
if [ -x "/Library/Developer/CommandLineTools/usr/bin/swift" ]; then
  swift_bin="/Library/Developer/CommandLineTools/usr/bin/swift"
fi

if [ -z "${DEVELOPER_DIR:-}" ] && [ -d "/Library/Developer/CommandLineTools" ]; then
  export DEVELOPER_DIR="/Library/Developer/CommandLineTools"
fi

work_tmp="$(mktemp -d)"
cleanup() {
  rm -rf "$work_tmp"
}
trap cleanup EXIT

swift_cache="${MAJJJ_SWIFT_MODULE_CACHE:-$work_tmp/swift-module-cache}"
mkdir -p "$swift_cache"
mkdir -p "$(dirname "$icns_out")" "$pwa_dir"

swift_args=(
  "$repo_root/scripts/build-icon.swift"
  --master "$master_png"
  --icns-out "$icns_out"
  --pwa-dir "$pwa_dir"
)

if [ -n "$iconset_out" ]; then
  mkdir -p "$iconset_out"
  swift_args+=(--iconset-dir "$iconset_out")
fi

CLANG_MODULE_CACHE_PATH="$swift_cache" \
SWIFT_MODULE_CACHE_PATH="$swift_cache" \
  "$swift_bin" -module-cache-path "$swift_cache" \
  "${swift_args[@]}"

echo "Derived macOS icon ($icns_out) and PWA icons ($pwa_dir) from $master_png"
