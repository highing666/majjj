# Remote Windows Host (`BENDER`), macOS Launcher & Local Asset Tools

Disclosed environment reference for tasks touching the LAN Windows GPU host (`BENDER`), macOS `.app` bundling/LaunchServices, or local SVG/audio asset pipelines. For everyday macOS sandbox, `cargo`, `npm`, `git`, and worktree notes, see `docs/agents/environment.md`.

## Remote Windows Host (`BENDER`)

- **SSH shell & UTF-8**: SSH alias `win` (`192.168.5.50`, configured in `~/.ssh/config`) logs directly into PowerShell 7 (`pwsh`). Pass single-quoted PowerShell directly to `ssh win '...'` (no nested `pwsh -Command "..."` or `\$` escaping) and prepend `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)` for clean UTF-8 output.
- **Cross-OS `tar` sync**: Prefix macOS `tar` pipelines targeting Windows with `COPYFILE_DISABLE=1` so macOS does not emit `._*` AppleDouble files into `E:\majjj-tts\`.
- **`uv` Python child process**: On Windows, `E:\majjj-tts\.venv\Scripts\python.exe` is a thin launcher that spawns the real CUDA child under `E:\majjj-tts\python\cpython-*-windows-*\python.exe`; apply NVIDIA Control Panel `Prefer No Sysmem Fallback` to both paths.
- **`llama-server b12760` native thinking quirk**: `--reasoning-format deepseek --reasoning-budget 256` pairs with `max_tokens = 512` (`384` truncates at `512`); `/props` still displays `default_generation_settings.params.reasoning_format = "none"` even while `/v1/chat/completions` cleanly separates `reasoning_content`.
- **Persist live hardware benchmarks**: Whenever a ticket runs live `BENDER` hardware verification (e.g. `smoke-test.ps1`), append the measured benchmark row to `docs/windows-tts-deployment.md` (or the relevant ADR) so reviewers and future runs have a durable diff-visible baseline.

## Local Asset Tools & macOS LaunchServices

- **Local asset tools**: `/usr/bin/sips` cannot rasterize SVG; invoke `/Library/Developer/CommandLineTools/usr/bin/swift -module-cache-path <workspace-dir>` with `DEVELOPER_DIR=/Library/Developer/CommandLineTools`, `CLANG_MODULE_CACHE_PATH`, and `SWIFT_MODULE_CACHE_PATH` pointing inside the workspace (see [web/scripts/build-atlas.mjs](file:///Users/highing/code/majjj/web/scripts/build-atlas.mjs) and [scripts/build-app-icons.sh](file:///Users/highing/code/majjj/scripts/build-app-icons.sh), which accepts `MAJJJ_SWIFT_MODULE_CACHE`—defaulting to `/tmp/majjj-swift-module-cache` in `test-dist-scripts.sh` to avoid cold recompiles). `/usr/bin/afconvert` and `/usr/bin/afinfo` handle `.m4a` encoding and inspection; `/usr/bin/say` requires `BypassSandbox: true` to reach the macOS speech daemon.
- **LaunchServices (`open`) & macOS Local Network Privacy**: `/usr/bin/open` against a `.app` bundle fails inside the sandbox with `kLSNoExecutableErr (-10827)` and requires `BypassSandbox: true`. If `Majjj.app` hits `No route to host (os error 65)` while terminal `curl` reaches the LAN host, inspect `nehelper` / `UserEventAgent` via `/usr/bin/log show --last 30s --predicate 'subsystem == "com.apple.networkextension"'` and verify `codesign -dvv` reports `Identifier=com.majjj.launcher` on both `majjj` and `Majjj.app`.
