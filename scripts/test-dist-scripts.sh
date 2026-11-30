#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

# Default to no-op LaunchServices registration across all tests so throwaway bundles
# never pollute the host macOS LaunchServices DB unless a test passes a stub explicitly.
export MAJJJ_LSREGISTER=""

run_mac=1
run_win=1
while [ "$#" -gt 0 ]; do
  case "$1" in
    --mac-only)
      run_mac=1
      run_win=0
      ;;
    --win-only)
      run_mac=0
      run_win=1
      ;;
    *)
      echo "Usage: $0 [--mac-only | --win-only]" >&2
      exit 1
      ;;
  esac
  shift
done

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_eq() {
  local expected="$1"
  local actual="$2"
  local label="$3"
  if [ "$expected" != "$actual" ]; then
    fail "$label: expected '$expected', got '$actual'"
  fi
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"
  if ! printf '%s' "$haystack" | grep -Fq "$needle"; then
    fail "$label: expected output to contain '$needle'"
  fi
}

assert_file_contains() {
  local file="$1"
  local needle="$2"
  local label="$3"
  if [ ! -f "$file" ]; then
    fail "$label: missing file $file"
  fi
  if ! grep -Fq "$needle" "$file"; then
    fail "$label: $file missing '$needle'"
  fi
}

assert_file_matches() {
  local file="$1"
  local pattern="$2"
  local label="$3"
  if [ ! -f "$file" ]; then
    fail "$label: missing file $file"
  fi
  if ! grep -Eq "$pattern" "$file"; then
    fail "$label: $file did not match /$pattern/"
  fi
}

# 1. Static syntax check for all repository shell scripts
for script in "$repo_root"/scripts/*.sh; do
  bash -n "$script" || fail "bash -n failed for $script"
done

# 2. Slice 1: .gitignore, Makefile dist-mac, and comic .icns asset
assert_file_contains "$repo_root/.gitignore" ".deploy.local" ".gitignore must ignore .deploy.local"
assert_file_contains "$repo_root/Makefile" "dist-mac:" "Makefile must define dist-mac target"
assert_file_contains "$repo_root/Makefile" "cargo build --release -p mahjong-server" "Makefile dist-mac must build release mahjong-server"

icns_path="$repo_root/assets/Majjj.icns"
[ -s "$icns_path" ] || fail "missing non-empty $icns_path"
magic="$(head -c 4 "$icns_path" | tr -d '\0')"
assert_eq "icns" "$magic" "Majjj.icns header magic"

assert_icns_complete() {
  local target_icns="$1"
  local label="$2"
  node -e '
const fs = require("fs");
const [filePath, label] = process.argv.slice(1);
const data = fs.readFileSync(filePath);
if (data.length < 8 || data.subarray(0, 4).toString("ascii") !== "icns") {
  console.error(`${label}: invalid icns header`);
  process.exit(1);
}
const declaredLen = data.readUInt32BE(4);
if (declaredLen !== data.length) {
  console.error(`${label}: declared length ${declaredLen} != file length ${data.length}`);
  process.exit(1);
}
const found = new Set();
let pos = 8;
while (pos + 8 <= data.length) {
  const ctype = data.subarray(pos, pos + 4).toString("ascii");
  const clen = data.readUInt32BE(pos + 4);
  if (clen < 8 || pos + clen > data.length) {
    console.error(`${label}: malformed chunk ${ctype} length ${clen}`);
    process.exit(1);
  }
  found.add(ctype);
  pos += clen;
}
if (pos !== data.length) {
  console.error(`${label}: trailing bytes at offset ${pos} != ${data.length}`);
  process.exit(1);
}
const required = ["ic11", "ic12", "ic07", "ic13", "ic08", "ic14", "ic09", "ic10"];
const missing = required.filter((k) => !found.has(k));
if (!found.has("icp4") && !found.has("ic04")) missing.unshift("icp4/ic04");
if (!found.has("icp5") && !found.has("ic05")) missing.unshift("icp5/ic05");
if (missing.length > 0) {
  console.error(`${label}: missing icon chunks ${missing.join(", ")}`);
  process.exit(1);
}
' "$target_icns" "$label" || fail "$label"
}

assert_icns_complete "$icns_path" "committed assets/Majjj.icns"
[ -x "$repo_root/scripts/build-app-icons.sh" ] || fail "missing executable scripts/build-app-icons.sh"

# Helper: create isolated test workspace with stubbed OS tools in PATH
make_test_env() {
  local name="$1"
  local root
  root="$(mktemp -d)"
  mkdir -p "$root/home" "$root/bin" "$root/logs"
  printf '%s\n' "$root"
}

write_common_stubs() {
  local bin_dir="$1"
  local log_dir="$2"

  cat > "$bin_dir/codesign" <<EOF
#!/usr/bin/env bash
printf 'codesign %s\n' "\$*" >> "$log_dir/calls.log"
exit 0
EOF
  chmod +x "$bin_dir/codesign"

  cat > "$bin_dir/lsregister" <<EOF
#!/usr/bin/env bash
printf 'lsregister %s\n' "\$*" >> "$log_dir/calls.log"
exit "\${STUB_LSREGISTER_EXIT:-0}"
EOF
  chmod +x "$bin_dir/lsregister"

  cat > "$bin_dir/open" <<EOF
#!/usr/bin/env bash
printf 'open %s\n' "\$*" >> "$log_dir/calls.log"
exit 0
EOF
  chmod +x "$bin_dir/open"

  cat > "$bin_dir/osascript" <<EOF
#!/usr/bin/env bash
printf 'osascript %s\n' "\$*" >> "$log_dir/calls.log"
exit 0
EOF
  chmod +x "$bin_dir/osascript"

  cat > "$bin_dir/lsof" <<EOF
#!/usr/bin/env bash
printf 'lsof %s\n' "\$*" >> "$log_dir/calls.log"
if [ "\${STUB_LSOF_BUSY:-0}" = "1" ]; then
  printf 'other 999 user 3u IPv4 0t0 TCP *:8789 (LISTEN)\n'
  exit 0
fi
exit 1
EOF
  chmod +x "$bin_dir/lsof"

  cat > "$bin_dir/curl" <<EOF
#!/usr/bin/env bash
printf 'curl %s\n' "\$*" >> "$log_dir/calls.log"
mode="\${STUB_CURL_MODE:-down}"
include_code=0
method="GET"
url=""
has_json_ct=0
while [ "\$#" -gt 0 ]; do
  case "\$1" in
    -w)
      shift
      include_code=1
      ;;
    -X)
      shift
      method="\$1"
      ;;
    -H)
      shift
      if [ "\$1" = "Content-Type: application/json" ]; then
        has_json_ct=1
      fi
      ;;
    --max-time|-o|-d|--data)
      shift
      ;;
    http://*|https://*)
      url="\$1"
      ;;
  esac
  shift
done

if [ "\$mode" = "wait_marker" ] && [ -f "$log_dir/server_ready" ]; then
  mode="healthy"
fi

emit_resp() {
  local code="\$1"
  local body="\$2"
  if [ "\$include_code" -eq 1 ]; then
    printf '%s\n%s' "\$body" "\$code"
  else
    printf '%s' "\$body"
  fi
}

case "\$mode" in
  healthy)
    if [ "\$method" = "POST" ] && [[ "\$url" == */api/shutdown ]]; then
      if [ "\$has_json_ct" -ne 1 ]; then
        emit_resp 415 '{"error":"Content-Type must be application/json"}'
        exit 22
      fi
      printf 'shutdown_requested\n' >> "$log_dir/calls.log"
      rm -f "$log_dir/server_ready"
      emit_resp 200 '{"ok":true}'
      exit 0
    fi
    emit_resp 200 '{"app":"majjj","version":"0.1.0","phase":"Lobby","online_humans":0,"port":8789}'
    exit 0
    ;;
  in_match)
    emit_resp 200 '{"app":"majjj","version":"0.1.0","phase":"InMatch","online_humans":0,"port":8789}'
    exit 0
    ;;
  online_humans)
    emit_resp 200 '{"app":"majjj","version":"0.1.0","phase":"Lobby","online_humans":2,"port":8789}'
    exit 0
    ;;
  conflict)
    emit_resp 200 '{"app":"something-else"}'
    exit 0
    ;;
  down|wait_marker|*)
    exit 7
    ;;
esac
EOF
  chmod +x "$bin_dir/curl"
}

# 3. Slice 2: install-local.sh & Majjj.app launcher black-box tests
test_install_and_launcher() {
  local root
  root="$(make_test_env install)"
  trap "rm -rf '$root'" RETURN

  write_common_stubs "$root/bin" "$root/logs"

  # Stub majjj binary that records invocation and signals readiness
  cat > "$root/stub-majjj" <<EOF
#!/usr/bin/env bash
printf 'server_started %s\n' "\$*" >> "$root/logs/calls.log"
if [ "\${STUB_SERVER_FAIL_LLM:-0}" = "1" ]; then
  printf 'error: 无法连接局域网推理服务（http://192.168.5.50:8080）："连接超时"\n' >&2
  exit 1
fi
echo "stub server listening"
touch "$root/logs/server_ready"
if [ "\${STUB_SERVER_HANG:-0}" = "1" ]; then
  rm -f "$root/logs/server_ready"
  sleep 2
fi
exit 0
EOF
  chmod +x "$root/stub-majjj"

  # 3a. install-local.sh layout & codesign
  HOME="$root/home" PATH="$root/bin:$PATH" \
    MAJJJ_LSREGISTER="$root/bin/lsregister" \
    "$repo_root/scripts/install-local.sh" --bin "$root/stub-majjj"

  local installed_bin="$root/home/Library/Application Support/majjj/bin/majjj"
  local app_dir="$root/home/Applications/Majjj.app"
  local launcher="$app_dir/Contents/MacOS/Majjj"
  local plist="$app_dir/Contents/Info.plist"
  local app_icon="$app_dir/Contents/Resources/Majjj.icns"

  [ -x "$installed_bin" ] || fail "installed binary missing or not executable"
  [ -x "$launcher" ] || fail "Majjj.app launcher missing or not executable"
  [ -f "$plist" ] || fail "Info.plist missing"
  [ -f "$app_icon" ] || fail "Majjj.icns missing in app bundle"
  cmp -s "$icns_path" "$app_icon" || fail "bundled icon differs from assets/Majjj.icns"

  assert_file_contains "$plist" "<key>LSUIElement</key>" "Info.plist LSUIElement"
  assert_file_contains "$plist" "<true/>" "Info.plist LSUIElement true"
  assert_file_contains "$plist" "<key>NSLocalNetworkUsageDescription</key>" "Info.plist NSLocalNetworkUsageDescription"
  assert_file_contains "$plist" "<string>Majjj</string>" "Info.plist CFBundleExecutable"
  assert_file_matches "$root/logs/calls.log" "^codesign --force --sign - --identifier com\\.majjj\\.launcher " "install-local must codesign binary with stable bundle identifier"
  assert_file_matches "$root/logs/calls.log" "^codesign --force --sign - ${app_dir}$" "install-local must codesign Majjj.app bundle"
  assert_file_matches "$root/logs/calls.log" "^lsregister -f ${app_dir}$" "install-local must re-register Majjj.app with LaunchServices"

  # 3a-2. Re-installing over an existing bundle refreshes outer .app mtime and stays non-fatal if lsregister fails
  local stale_ref="$root/stale-ref"
  touch -t 202001010000 "$stale_ref" "$app_dir"
  : > "$root/logs/calls.log"
  HOME="$root/home" PATH="$root/bin:$PATH" \
    MAJJJ_LSREGISTER="$root/bin/lsregister" \
    STUB_LSREGISTER_EXIT=1 \
    "$repo_root/scripts/install-local.sh" --app-only
  [ "$app_dir" -nt "$stale_ref" ] || fail "re-running install-local must touch outer Majjj.app directory to invalidate Finder/Dock icon cache"
  assert_file_matches "$root/logs/calls.log" "^lsregister -f ${app_dir}$" "re-running install-local must call lsregister -f"

  # 3b. Cold start -> log rotation, --no-open, browser fallback
  mkdir -p "$root/home/Library/Logs/majjj"
  printf 'previous log entry\n' > "$root/home/Library/Logs/majjj/server.log"
  : > "$root/logs/calls.log"
  rm -f "$root/logs/server_ready"

  HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="wait_marker" \
    MAJJJ_WAIT_TICKS=20 MAJJJ_WAIT_INTERVAL=0.02 \
    "$launcher"

  [ -f "$root/home/Library/Logs/majjj/server.log.1" ] || fail "cold start must rotate server.log to server.log.1"
  assert_file_contains "$root/home/Library/Logs/majjj/server.log.1" "previous log entry" "rotated log content"
  assert_file_contains "$root/logs/calls.log" "server_started --no-open" "launcher must start majjj with --no-open"
  assert_file_contains "$root/logs/calls.log" "open http://127.0.0.1:8789" "launcher fallback browser open"
  if grep -Fq "osascript" "$root/logs/calls.log"; then
    fail "cold start should not invoke osascript"
  fi

  # 3c. Reuse healthy server without double-start + Majjj桌面.app priority
  mkdir -p "$root/home/Applications/Majjj桌面.app"
  : > "$root/logs/calls.log"

  HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="healthy" \
    "$launcher"

  if grep -Fq "server_started" "$root/logs/calls.log"; then
    fail "healthy server should not be started a second time"
  fi
  assert_file_contains "$root/logs/calls.log" "open -a $root/home/Applications/Majjj桌面.app" "launcher must prefer Majjj桌面.app"

  # 3d. Port conflict (non-majjj HTTP response) -> osascript alert + non-zero exit
  : > "$root/logs/calls.log"
  if HOME="$root/home" PATH="$root/bin:$PATH" STUB_CURL_MODE="conflict" "$launcher"; then
    fail "port conflict (HTTP non-majjj) must exit non-zero"
  fi
  assert_file_contains "$root/logs/calls.log" "osascript" "port conflict must trigger osascript alert"
  if grep -Fq "server_started" "$root/logs/calls.log"; then
    fail "port conflict must not spawn majjj"
  fi

  # 3e. Port conflict (non-HTTP listener detected by lsof) -> osascript alert + non-zero exit
  : > "$root/logs/calls.log"
  if HOME="$root/home" PATH="$root/bin:$PATH" STUB_CURL_MODE="down" STUB_LSOF_BUSY="1" "$launcher"; then
    fail "port conflict (lsof) must exit non-zero"
  fi
  assert_file_contains "$root/logs/calls.log" "osascript" "lsof port conflict must trigger osascript alert"
  if grep -Fq "server_started" "$root/logs/calls.log"; then
    fail "lsof port conflict must not spawn majjj"
  fi

  # 3f. Startup timeout -> osascript alert pointing to server.log + non-zero exit
  : > "$root/logs/calls.log"
  rm -f "$root/logs/server_ready"
  if HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="down" STUB_LSOF_BUSY="0" STUB_SERVER_HANG="1" \
    MAJJJ_WAIT_TICKS=3 MAJJJ_WAIT_INTERVAL=0.02 \
    "$launcher"; then
    fail "startup timeout must exit non-zero"
  fi
  assert_file_contains "$root/logs/calls.log" "osascript" "startup timeout must trigger osascript alert"
  assert_file_contains "$root/logs/calls.log" "server.log" "startup timeout alert must mention server.log"

  # 3g. Early exit on mandatory LLM startup gate -> osascript alert includes Chinese reason & escapes quotes
  : > "$root/logs/calls.log"
  rm -f "$root/logs/server_ready"
  if HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="down" STUB_LSOF_BUSY="0" STUB_SERVER_FAIL_LLM="1" \
    MAJJJ_WAIT_TICKS=10 MAJJJ_WAIT_INTERVAL=0.02 \
    "$launcher"; then
    fail "LLM unavailable startup failure must exit non-zero"
  fi
  assert_file_contains "$root/logs/calls.log" "osascript" "LLM startup failure must trigger osascript alert"
  assert_file_contains "$root/logs/calls.log" "无法连接局域网推理服务" "LLM startup alert must surface Chinese server error"
  assert_file_contains "$root/logs/calls.log" '\"连接超时\"' "LLM startup alert must escape double quotes for osascript"
  assert_file_contains "$root/logs/calls.log" "server.log" "LLM startup alert must include log path"
}

if [ "$run_mac" -eq 1 ]; then
  test_install_and_launcher
fi

# 4. Slice 3: uninstall-local.sh stops server, removes app & binaries, preserves JSONL/preferences
test_uninstall_preserves_data() {
  local root
  root="$(make_test_env uninstall)"
  trap "rm -rf '$root'" RETURN

  write_common_stubs "$root/bin" "$root/logs"

  cat > "$root/stub-majjj" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
  chmod +x "$root/stub-majjj"

  HOME="$root/home" PATH="$root/bin:$PATH" \
    "$repo_root/scripts/install-local.sh" --bin "$root/stub-majjj"

  local data_dir="$root/home/Library/Application Support/majjj"
  local bin_dir="$data_dir/bin"
  cp "$bin_dir/majjj" "$bin_dir/majjj.prev"
  printf '{"schema_version":1,"hand_id":"h1"}\n' > "$data_dir/hands.jsonl"
  printf '{"schema_version":1,"match_id":"m1"}\n' > "$data_dir/matches.jsonl"
  printf '{"schema_version":1,"recent_nicknames":["Alice"]}\n' > "$data_dir/preferences.json"

  : > "$root/logs/calls.log"
  HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/uninstall-local.sh"

  assert_file_contains "$root/logs/calls.log" "shutdown_requested" "uninstall must call POST /api/shutdown when healthy"
  [ ! -e "$root/home/Applications/Majjj.app" ] || fail "Majjj.app should be removed"
  [ ! -e "$bin_dir/majjj" ] || fail "majjj binary should be removed"
  [ ! -e "$bin_dir/majjj.prev" ] || fail "majjj.prev binary should be removed"

  assert_file_contains "$data_dir/hands.jsonl" '"hand_id":"h1"' "hands.jsonl must be preserved"
  assert_file_contains "$data_dir/matches.jsonl" '"match_id":"m1"' "matches.jsonl must be preserved"
  assert_file_contains "$data_dir/preferences.json" '"Alice"' "preferences.json must be preserved"

  # Idempotent when already stopped
  HOME="$root/home" PATH="$root/bin:$PATH" \
    STUB_CURL_MODE="down" \
    "$repo_root/scripts/uninstall-local.sh"
  assert_file_contains "$data_dir/hands.jsonl" '"hand_id":"h1"' "hands.jsonl preserved on idempotent uninstall"
}

if [ "$run_mac" -eq 1 ]; then
  test_uninstall_preserves_data
fi

# 5. Slice 4: deploy-partner.sh pre-flight guard, SHA-256, codesign, backup, rollback & sync-app
test_deploy_partner() {
  local root
  root="$(make_test_env deploy)"
  trap "rm -rf '$root'" RETURN

  write_common_stubs "$root/bin" "$root/logs"
  mkdir -p "$root/remote_home"

  # Stub ssh: records target & executes remote script with HOME=$root/remote_home
  cat > "$root/bin/ssh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
target="\$1"
shift
printf 'ssh target=%s cmd=%s\n' "\$target" "\$*" >> "$root/logs/calls.log"
HOME="$root/remote_home" PATH="$root/bin:\$PATH" bash -c "\$*"
EOF
  chmod +x "$root/bin/ssh"

  # Stub scp: supports -q / -r and copies to $root/remote_home/<remote_rel_path>
  cat > "$root/bin/scp" <<EOF
#!/usr/bin/env bash
set -euo pipefail
recursive=0
args=()
while [ "\$#" -gt 0 ]; do
  case "\$1" in
    -r|-rq|-qr)
      recursive=1
      ;;
    -q|-p)
      ;;
    -P)
      shift
      ;;
    *)
      args+=("\$1")
      ;;
  esac
  shift
done
src="\${args[0]}"
dest="\${args[1]}"
printf 'scp src=%s dest=%s\n' "\$src" "\$dest" >> "$root/logs/calls.log"
if [[ "\$dest" == *"]:"* ]]; then
  remote_spec="\${dest#*]:}"
else
  remote_spec="\${dest#*:}"
fi
# Strip matching outer single quotes if present
remote_spec="\${remote_spec#\'}"
remote_spec="\${remote_spec%\'}"
if [[ "\$remote_spec" == /* ]]; then
  full_dest="\$remote_spec"
else
  full_dest="$root/remote_home/\$remote_spec"
fi
mkdir -p "\$(dirname "\$full_dest")"
if [ "\$recursive" -eq 1 ]; then
  rm -rf "\$full_dest"
  cp -R "\$src" "\$full_dest"
else
  cp "\$src" "\$full_dest"
  if [ "\${STUB_CORRUPT_SCP:-0}" = "1" ]; then
    printf 'corrupted' >> "\$full_dest"
  fi
fi
EOF
  chmod +x "$root/bin/scp"

  cat > "$root/deploy.local" <<'EOF'
PARTNER_HOST=partner.local
PARTNER_USER=partner
PARTNER_PORT=8789
EOF

  printf '#!/bin/sh\necho v1\n' > "$root/bin-v1"
  printf '#!/bin/sh\necho v2\n' > "$root/bin-v2"
  chmod +x "$root/bin-v1" "$root/bin-v2"

  local remote_bin_dir="$root/remote_home/Library/Application Support/majjj/bin"
  mkdir -p "$remote_bin_dir"
  cp "$root/bin-v1" "$remote_bin_dir/majjj"

  # 5a. Abort on InMatch without --force
  : > "$root/logs/calls.log"
  if PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="in_match" \
    "$repo_root/scripts/deploy-partner.sh" --bin "$root/bin-v2"; then
    fail "deploy-partner must abort during InMatch without --force"
  fi
  if grep -Eq '^(ssh|scp) ' "$root/logs/calls.log"; then
    fail "aborted deploy must not invoke ssh or scp"
  fi

  # 5b. Abort on online_humans > 0 without --force
  : > "$root/logs/calls.log"
  if PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="online_humans" \
    "$repo_root/scripts/deploy-partner.sh" --bin "$root/bin-v2"; then
    fail "deploy-partner must abort when online_humans > 0 without --force"
  fi
  if grep -Eq '^(ssh|scp) ' "$root/logs/calls.log"; then
    fail "aborted deploy (online_humans) must not invoke ssh or scp"
  fi

  # 5c. Allow --force during InMatch + verify SHA-256, codesign, backup & atomic swap
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="in_match" \
    "$repo_root/scripts/deploy-partner.sh" --force --bin "$root/bin-v2"

  assert_file_contains "$root/logs/calls.log" "ssh target=partner@partner.local" "deploy reads .deploy.local user@host"
  assert_file_matches "$root/logs/calls.log" "^codesign --force --sign - --identifier com\\.majjj\\.launcher " "deploy must codesign uploaded binary with stable bundle identifier"
  cmp -s "$root/bin-v2" "$remote_bin_dir/majjj" || fail "remote majjj should match v2"
  cmp -s "$root/bin-v1" "$remote_bin_dir/majjj.prev" || fail "remote majjj.prev should backup v1"

  # 5d. SHA-256 mismatch aborts and preserves existing remote binary
  : > "$root/logs/calls.log"
  printf '#!/bin/sh\necho v3\n' > "$root/bin-v3"
  if PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    STUB_CORRUPT_SCP="1" \
    "$repo_root/scripts/deploy-partner.sh" --bin "$root/bin-v3"; then
    fail "SHA-256 mismatch must abort deploy"
  fi
  cmp -s "$root/bin-v2" "$remote_bin_dir/majjj" || fail "SHA-256 failure must preserve existing v2 binary"

  # 5e. --rollback respects pre-flight guard, then swaps majjj.prev back to majjj
  if PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="online_humans" \
    "$repo_root/scripts/deploy-partner.sh" --rollback; then
    fail "rollback must abort when online_humans > 0 without --force"
  fi

  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --rollback --host override.local --user alice

  assert_file_contains "$root/logs/calls.log" "ssh target=alice@override.local" "--host and --user must override .deploy.local"
  assert_file_contains "$root/logs/calls.log" "shutdown_requested" "rollback must gracefully stop healthy remote server"
  assert_file_matches "$root/logs/calls.log" "^codesign --force --sign - --identifier com\\.majjj\\.launcher " "rollback must codesign restored binary with stable bundle identifier"
  cmp -s "$root/bin-v1" "$remote_bin_dir/majjj" || fail "rollback must restore v1 from majjj.prev"

  # 5f. --sync-app without --bin still deploys default binary (MAJJJ_BIN) AND syncs Majjj.app
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    MAJJJ_BIN="$root/bin-v2" \
    MAJJJ_LSREGISTER="$root/bin/lsregister" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --sync-app

  local remote_app="$root/remote_home/Applications/Majjj.app"
  [ -x "$remote_app/Contents/MacOS/Majjj" ] || fail "--sync-app must deploy executable Majjj launcher"
  [ -f "$remote_app/Contents/Info.plist" ] || fail "--sync-app must deploy Info.plist"
  [ -f "$remote_app/Contents/Resources/Majjj.icns" ] || fail "--sync-app must deploy Majjj.icns"
  assert_file_contains "$remote_app/Contents/Info.plist" "<key>NSLocalNetworkUsageDescription</key>" "--sync-app Info.plist must include NSLocalNetworkUsageDescription"
  assert_file_matches "$root/logs/calls.log" "^codesign --force --sign - .*/Applications/Majjj\\.app\\.tmp$" "--sync-app must codesign Majjj.app remotely after scp"
  if grep -Fq "lsregister" "$root/logs/calls.log"; then
    fail "--sync-app local staging must not register throwaway Majjj.app with host LaunchServices"
  fi
  cmp -s "$root/bin-v2" "$remote_bin_dir/majjj" || fail "--sync-app without --bin must deploy default binary"
  cmp -s "$root/bin-v1" "$remote_bin_dir/majjj.prev" || fail "--sync-app without --bin must backup previous binary"

  # 5g. --rollback combined with --sync-app rolls back binary AND syncs Majjj.app
  rm -rf "$remote_app"
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --rollback --sync-app
  cmp -s "$root/bin-v1" "$remote_bin_dir/majjj" || fail "--rollback --sync-app must restore v1"
  [ -x "$remote_app/Contents/MacOS/Majjj" ] || fail "--rollback --sync-app must also sync Majjj.app"

  # 5h. --bin combined with --sync-app pushes explicit binary AND syncs Majjj.app
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --bin "$root/bin-v2" --sync-app
  cmp -s "$root/bin-v2" "$remote_bin_dir/majjj" || fail "--bin --sync-app must update binary"
  [ -x "$remote_app/Contents/MacOS/Majjj" ] || fail "--bin --sync-app must also sync Majjj.app"
  assert_file_contains "$root/logs/calls.log" "http://partner.local:8789/api/health" ".local host health URL must remain unbracketed"

  # 5i. Bare IPv6 host brackets /api/health URL and scp destination while keeping ssh target clean
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --host 2001:db8::1 --user partner --bin "$root/bin-v1"
  assert_file_contains "$root/logs/calls.log" "http://[2001:db8::1]:8789/api/health" "bare IPv6 host must be bracketed in health URL"
  assert_file_contains "$root/logs/calls.log" "ssh target=partner@2001:db8::1" "bare IPv6 ssh target must remain unbracketed"
  assert_file_contains "$root/logs/calls.log" "dest=partner@[2001:db8::1]:" "bare IPv6 scp destination must be bracketed"
  cmp -s "$root/bin-v1" "$remote_bin_dir/majjj" || fail "bare IPv6 deploy must update binary"

  # 5j. Already-bracketed IPv6 host avoids double brackets and strips brackets for ssh
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --host "[2001:db8::1]" --user partner --bin "$root/bin-v2"
  assert_file_contains "$root/logs/calls.log" "http://[2001:db8::1]:8789/api/health" "bracketed IPv6 host must not double-bracket health URL"
  assert_file_contains "$root/logs/calls.log" "ssh target=partner@2001:db8::1" "bracketed IPv6 ssh target must strip outer brackets"
  assert_file_contains "$root/logs/calls.log" "dest=partner@[2001:db8::1]:" "bracketed IPv6 scp destination must stay single-bracketed"

  # 5k. IPv4 host preserves exact unbracketed health URL, ssh, and scp behavior
  : > "$root/logs/calls.log"
  PATH="$root/bin:$PATH" \
    MAJJJ_DEPLOY_CONFIG="$root/deploy.local" \
    STUB_CURL_MODE="healthy" \
    "$repo_root/scripts/deploy-partner.sh" --host 192.168.1.20 --user partner --bin "$root/bin-v1"
  assert_file_contains "$root/logs/calls.log" "http://192.168.1.20:8789/api/health" "IPv4 host health URL must remain unbracketed"
  assert_file_contains "$root/logs/calls.log" "ssh target=partner@192.168.1.20" "IPv4 ssh target must remain unbracketed"
  assert_file_contains "$root/logs/calls.log" "dest=partner@192.168.1.20:" "IPv4 scp destination must remain unbracketed"
}

if [ "$run_mac" -eq 1 ]; then
  test_deploy_partner
fi

# 5b. Real macOS codesign smoke check (Darwin only; runs unstubbed codesign)
test_real_darwin_codesign() {
  local root
  root="$(make_test_env darwin-codesign)"
  trap "rm -rf '$root'" RETURN

  cp /bin/echo "$root/sample-macho"
  chmod 755 "$root/sample-macho"

  HOME="$root/home" \
    "$repo_root/scripts/install-local.sh" --bin "$root/sample-macho" >/dev/null

  local installed_bin="$root/home/Library/Application Support/majjj/bin/majjj"
  local app_dir="$root/home/Applications/Majjj.app"

  local bin_info
  bin_info="$(codesign -dvv "$installed_bin" 2>&1)"
  assert_contains "$bin_info" "Identifier=com.majjj.launcher" "real codesign must pin binary identifier to com.majjj.launcher"
  codesign --verify --strict "$installed_bin" || fail "real codesign --verify failed for installed majjj binary"
  codesign --verify --strict "$app_dir" || fail "real codesign --verify failed for Majjj.app"
}

if [ "$run_mac" -eq 1 ] && [ "$(uname -s)" = "Darwin" ] && command -v codesign >/dev/null 2>&1; then
  test_real_darwin_codesign
fi

# 5c. Offline deterministic App Icon derivation (macOS .icns + PWA PNGs from single master PNG; Darwin only)
test_app_icon_derivation_darwin() {
  local root
  root="$(make_test_env app-icons)"
  trap "rm -rf '$root'" RETURN

  local out1="$root/out1"
  local out2="$root/out2"
  local shared_swift_cache="${MAJJJ_SWIFT_MODULE_CACHE:-/tmp/majjj-swift-module-cache}"
  mkdir -p "$out1" "$out2" "$shared_swift_cache"

  # 1. Derive twice from default finalized master PNG -> verify completeness + byte-identical determinism
  MAJJJ_SWIFT_MODULE_CACHE="$shared_swift_cache" \
    "$repo_root/scripts/build-app-icons.sh" \
    --icns-out "$out1/Majjj.icns" \
    --pwa-dir "$out1/icons" \
    --iconset-out "$out1/Majjj.iconset" >/dev/null

  MAJJJ_SWIFT_MODULE_CACHE="$shared_swift_cache" \
    "$repo_root/scripts/build-app-icons.sh" \
    --icns-out "$out2/Majjj.icns" \
    --pwa-dir "$out2/icons" \
    --iconset-out "$out2/Majjj.iconset" >/dev/null

  assert_icns_complete "$out1/Majjj.icns" "derived out1/Majjj.icns"
  assert_icns_complete "$out2/Majjj.icns" "derived out2/Majjj.icns"
  cmp -s "$out1/Majjj.icns" "$out2/Majjj.icns" || fail "derived Majjj.icns must be byte-identical across runs"

  # Verify Apple iconutil natively decodes the synthesized .icns into all 10 standard .iconset PNGs
  if [ -x /usr/bin/iconutil ]; then
    /usr/bin/iconutil -c iconset "$out1/Majjj.icns" -o "$root/roundtrip.iconset" || \
      fail "iconutil -c iconset failed to decode derived Majjj.icns"
    for expected_png in \
      icon_16x16.png icon_16x16@2x.png icon_32x32.png icon_32x32@2x.png \
      icon_128x128.png icon_128x128@2x.png icon_256x256.png icon_256x256@2x.png \
      icon_512x512.png icon_512x512@2x.png; do
      [ -s "$root/roundtrip.iconset/$expected_png" ] || \
        fail "iconutil roundtrip missing $expected_png"
    done
  fi

  node -e '
const fs = require("fs");
const path = require("path");
const [dir1, dir2] = process.argv.slice(1);
function readPngDims(p) {
  const b = fs.readFileSync(p);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (b.length < 24 || !b.subarray(0, 8).equals(sig) || b.subarray(12, 16).toString("ascii") !== "IHDR") {
    throw new Error(`invalid PNG: ${p}`);
  }
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), buf: b };
}
const iconsetSpecs = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];
for (const [name, px] of iconsetSpecs) {
  const p1 = path.join(dir1, "Majjj.iconset", name);
  const p2 = path.join(dir2, "Majjj.iconset", name);
  const d1 = readPngDims(p1);
  const d2 = readPngDims(p2);
  if (d1.w !== px || d1.h !== px) throw new Error(`${name}: expected ${px}x${px}, got ${d1.w}x${d1.h}`);
  if (!d1.buf.equals(d2.buf)) throw new Error(`${name}: non-deterministic output across runs`);
}
const pwaSpecs = [
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["apple-touch-icon.png", 180],
];
for (const [name, px] of pwaSpecs) {
  const p1 = path.join(dir1, "icons", name);
  const p2 = path.join(dir2, "icons", name);
  const d1 = readPngDims(p1);
  const d2 = readPngDims(p2);
  if (d1.w !== px || d1.h !== px) throw new Error(`PWA ${name}: expected ${px}x${px}, got ${d1.w}x${d1.h}`);
  if (!d1.buf.equals(d2.buf)) throw new Error(`PWA ${name}: non-deterministic output across runs`);
}
' "$out1" "$out2" || fail "derived iconset/PWA PNG dimensions or determinism check failed"

  # 2. Committed assets/Majjj.icns and web/public/icons/*.png match freshly derived outputs
  for pwa_name in icon-192.png icon-512.png apple-touch-icon.png; do
    cmp -s "$out1/icons/$pwa_name" "$repo_root/web/public/icons/$pwa_name" || \
      fail "committed web/public/icons/$pwa_name differs from freshly derived output"
  done
  cmp -s "$out1/Majjj.icns" "$repo_root/assets/Majjj.icns" || \
    fail "committed assets/Majjj.icns differs from freshly derived output"

  # 3. Synthetic 1024x1024 master PNG changes both macOS iconset and PWA PNGs (proves derivation from master, not procedural vectors)
  local synth_master="$root/synth-master.png"
  local synth_out="$root/synth-out"
  mkdir -p "$synth_out"
  node -e '
const fs = require("fs");
const zlib = require("zlib");
const [outPath, sizeArg] = process.argv.slice(1);
const size = Number(sizeArg);
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, payload) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // RGB
const row = Buffer.alloc(1 + size * 3);
row[0] = 0;
for (let x = 0; x < size; x += 1) {
  row[1 + x * 3] = 0xd8;
  row[1 + x * 3 + 1] = 0x24;
  row[1 + x * 3 + 2] = 0x8c;
}
const raw = Buffer.concat(Array.from({ length: size }, () => row));
const idat = zlib.deflateSync(raw);
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
fs.writeFileSync(outPath, Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]));
' "$synth_master" 1024

  MAJJJ_SWIFT_MODULE_CACHE="$shared_swift_cache" \
    "$repo_root/scripts/build-app-icons.sh" \
    --master "$synth_master" \
    --icns-out "$synth_out/Majjj.icns" \
    --pwa-dir "$synth_out/icons" \
    --iconset-out "$synth_out/Majjj.iconset" >/dev/null

  if cmp -s "$out1/icons/icon-192.png" "$synth_out/icons/icon-192.png"; then
    fail "synthetic master PNG must change derived PWA icon-192.png"
  fi
  if cmp -s "$out1/Majjj.iconset/icon_512x512@2x.png" "$synth_out/Majjj.iconset/icon_512x512@2x.png"; then
    fail "synthetic master PNG must change derived macOS icon_512x512@2x.png"
  fi

  # 4. Legacy 1-arg scripts/build-icon.swift <output-iconset-dir> invocation still works
  local legacy_iconset="$root/legacy.iconset"
  local swift_bin="swift"
  if [ -x "/Library/Developer/CommandLineTools/usr/bin/swift" ]; then
    swift_bin="/Library/Developer/CommandLineTools/usr/bin/swift"
  fi
  DEVELOPER_DIR="${DEVELOPER_DIR:-/Library/Developer/CommandLineTools}" \
    CLANG_MODULE_CACHE_PATH="$shared_swift_cache" \
    SWIFT_MODULE_CACHE_PATH="$shared_swift_cache" \
    "$swift_bin" -module-cache-path "$shared_swift_cache" \
    "$repo_root/scripts/build-icon.swift" "$legacy_iconset"
  cmp -s "$out1/Majjj.iconset/icon_512x512@2x.png" "$legacy_iconset/icon_512x512@2x.png" || \
    fail "legacy build-icon.swift 1-arg invocation must match unified pipeline output"

  # 5. Reject missing or undersized (<1024x1024) master PNG
  if MAJJJ_SWIFT_MODULE_CACHE="$shared_swift_cache" \
    "$repo_root/scripts/build-app-icons.sh" --master "$root/does-not-exist.png" --icns-out "$root/bad.icns" --pwa-dir "$root/bad-icons" >/dev/null 2>&1; then
    fail "build-app-icons.sh must fail on missing master PNG"
  fi
  local tiny_master="$root/tiny.png"
  node -e '
const fs = require("fs");
const zlib = require("zlib");
const [outPath] = process.argv.slice(1);
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, payload) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(64, 0);
ihdr.writeUInt32BE(64, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const row = Buffer.alloc(1 + 64 * 3);
const raw = Buffer.concat(Array.from({ length: 64 }, () => row));
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
fs.writeFileSync(outPath, Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
' "$tiny_master"
  if MAJJJ_SWIFT_MODULE_CACHE="$shared_swift_cache" \
    "$repo_root/scripts/build-app-icons.sh" --master "$tiny_master" --icns-out "$root/tiny.icns" --pwa-dir "$root/tiny-icons" >/dev/null 2>&1; then
    fail "build-app-icons.sh must reject undersized (<1024x1024) master PNG"
  fi
}

if [ "$run_mac" -eq 1 ] && [ "$(uname -s)" = "Darwin" ]; then
  test_app_icon_derivation_darwin
fi

# 5d. PWA icon presence, dimensions, apple-touch-icon, and master PNG guardrail self-test (cross-platform)
test_pwa_icon_safeguards() {
  local root
  root="$(make_test_env pwa-safeguards)"
  trap "rm -rf '$root'" RETURN

  mkdir -p "$root/scripts" "$root/web/assets-src/app-icon"
  cp "$repo_root/scripts/check-web-safeguards.sh" "$root/scripts/check-web-safeguards.sh"
  ln -s "$repo_root/scripts/web-safeguards" "$root/scripts/web-safeguards"
  chmod +x "$root/scripts/check-web-safeguards.sh"
  ln -s "$repo_root/web/src" "$root/web/src"
  cp "$repo_root/web/index.html" "$root/web/index.html"
  cp -R "$repo_root/web/public" "$root/web/public"
  cp "$repo_root/web/assets-src/app-icon/app-icon-master.png" "$root/web/assets-src/app-icon/app-icon-master.png"

  # Baseline must pass
  "$root/scripts/check-web-safeguards.sh" >/dev/null || \
    fail "check-web-safeguards.sh baseline copy must pass"

  # 1. Removing apple-touch-icon.png must fail
  mv "$root/web/public/icons/apple-touch-icon.png" "$root/apple-touch-icon.png.bak"
  if "$root/scripts/check-web-safeguards.sh" >/dev/null 2>&1; then
    fail "check-web-safeguards.sh must fail when apple-touch-icon.png is missing"
  fi
  mv "$root/apple-touch-icon.png.bak" "$root/web/public/icons/apple-touch-icon.png"

  # 2. Wrong dimensions on icon-192.png (180x180 instead of 192x192) must fail
  cp "$root/web/public/icons/icon-192.png" "$root/icon-192.png.bak"
  cp "$root/web/public/icons/apple-touch-icon.png" "$root/web/public/icons/icon-192.png"
  if "$root/scripts/check-web-safeguards.sh" >/dev/null 2>&1; then
    fail "check-web-safeguards.sh must fail when icon-192.png dimensions do not match 192x192"
  fi
  mv "$root/icon-192.png.bak" "$root/web/public/icons/icon-192.png"

  # 3. Wrong dimensions on apple-touch-icon.png (192x192 instead of 180x180) must fail
  cp "$root/web/public/icons/apple-touch-icon.png" "$root/apple-touch-icon.png.bak"
  cp "$root/web/public/icons/icon-192.png" "$root/web/public/icons/apple-touch-icon.png"
  if "$root/scripts/check-web-safeguards.sh" >/dev/null 2>&1; then
    fail "check-web-safeguards.sh must fail when apple-touch-icon.png dimensions are not 180x180"
  fi
  mv "$root/apple-touch-icon.png.bak" "$root/web/public/icons/apple-touch-icon.png"

  # 4. Missing app-icon-master.png must fail
  mv "$root/web/assets-src/app-icon/app-icon-master.png" "$root/master.png.bak"
  if "$root/scripts/check-web-safeguards.sh" >/dev/null 2>&1; then
    fail "check-web-safeguards.sh must fail when app-icon-master.png is missing"
  fi
  mv "$root/master.png.bak" "$root/web/assets-src/app-icon/app-icon-master.png"
}

if [ "$run_mac" -eq 1 ]; then
  test_pwa_icon_safeguards
fi

if [ "$run_win" -eq 1 ]; then
# 6. Windows llama-server deployment scripts offline contract tests
node --test "$repo_root/scripts/windows-llm/test-scripts.mjs"

# 7. Windows LAN emotional TTS service & PowerShell ops scripts offline contract tests
node --test "$repo_root/scripts/windows-tts/test-scripts.mjs"

resolve_python3() {
  local candidate
  for candidate in /opt/homebrew/bin/python3 /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.13 /usr/local/bin/python3; do
    if [ -x "$candidate" ] && "$candidate" --version >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  if command -v python3 >/dev/null 2>&1; then
    candidate="$(command -v python3)"
    if "$candidate" --version >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      return 0
    fi
  fi
  return 1
}

python3_bin="$(resolve_python3)" || fail "no working python3 interpreter found for windows-tts unit tests"
"$python3_bin" -B -m unittest discover -s "$repo_root/scripts/windows-tts/server" -p "test_*.py" -v
"$python3_bin" -B -m unittest "$repo_root/scripts/windows-tts/test_voice_pack_pipeline.py" -v
fi

# 8. Documentation IPv6 privacy guardrail self-test
"$repo_root/scripts/check-doc-privacy.sh" >/dev/null
test_doc_privacy() {
  local root
  root="$(make_test_env doc-privacy)"
  trap 'rm -rf "$root"' RETURN

  cat > "$root/clean.md" <<'EOF'
Allowed ranges: 2000::/3, fe80::/10, fc00::/7, 2001:db8:abcd:1234::10, ::1
EOF
  "$repo_root/scripts/check-doc-privacy.sh" "$root/clean.md" >/dev/null || fail "check-doc-privacy.sh must allow RFC 3849 and 2000::/3"

  cat > "$root/leak.md" <<'EOF'
Accidental public IPv6: http://[2001:4860:4860::8888]:8789
EOF
  if "$repo_root/scripts/check-doc-privacy.sh" "$root/leak.md" >/dev/null 2>&1; then
    fail "check-doc-privacy.sh must reject non-RFC global unicast IPv6 literals"
  fi
}
test_doc_privacy

echo "test-dist-scripts: OK"
