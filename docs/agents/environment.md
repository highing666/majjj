# Agent Environment & Sandbox Notes

Non-obvious local toolchain and sandbox behavior discovered while running checks on macOS.

## Frontend Toolchain (`npm`)

- The workspace uses **`npm`** (Node 22, committed `web/package-lock.json`); `pnpm` is not installed. For targeted Vitest runs from repo root, use `npm --prefix web test -- <file>` (rather than `npm --prefix web exec vitest`, which writes a root `/node_modules/.vite` cache).
- Fresh `git worktree` checkouts lack `web/node_modules` and `web/dist` (`mahjong-server` embeds `web/dist` via `rust-embed` at compile time). Hydrate only what the ticket touches:
  - **Web-only worktree**: run `npm ci --offline --prefix web` (skip upfront `vite build`; `check.sh` builds once at verification).
  - **Rust-only worktree**: copy `web/dist` from the main worktree (`cp -R "$(git rev-parse --git-common-dir)/../web/dist" web/dist`, `<50ms`) instead of running `npm ci` or Vite.
  - **Rust + Web worktree**: run `npm ci --offline --prefix web` and copy `web/dist` initially (`<50ms`); run `npm --prefix web run build` only after web edits before compiling `mahjong-server`.

## macOS Sandbox Boundaries

- **Standalone `cargo` invocations**: Prefix direct `cargo` commands inside the sandbox with `DEVELOPER_DIR=/Library/Developer/CommandLineTools` so linking does not hit `/var/db/xcode_select_link` (`scripts/check.sh` and `Makefile` already export it). For serial Rust `share` worktrees (one active Rust worker at a time), write `/tmp/majjj-cargo-target` to gitignored `.cargo-target-dir` (automatically exported by `scripts/check.sh`, `.githooks/pre-commit`, and `Makefile` without adding env prefixes to `git commit`) and pass `CARGO_TARGET_DIR=/tmp/majjj-cargo-target` on direct `cargo` invocations to avoid cold 200-crate rebuilds; omit both when running parallel Rust workers to avoid Cargo target-lock contention.
- **Avoid `/usr/bin/make` inside the sandbox**: `/usr/bin/make` triggers macOS's `xcode-select` shim before reading `Makefile` and fails with `/var/db/xcode_select_link: Operation not permitted`. Invoke `./scripts/check.sh --sandbox`, `npm --prefix web ...`, and `DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo ...` inside the sandbox; reserve `make check` / `make test-server` / `make dist-mac` for `BypassSandbox: true`.
- **Pre-commit hooks & socket-free server tests**: `.githooks/pre-commit` blocks direct commits to `main` (unless `MAJJJ_ALLOW_MAIN_COMMIT=1`; `.githooks/pre-push` likewise blocks direct pushes to `main` unless `MAJJJ_ALLOW_MAIN_PUSH=1`) and runs `./scripts/check.sh --sandbox --staged`. Name socket-free `mahjong-server` integration tests `*_virtual_clock.rs` or `*_offline.rs` so `./scripts/check.sh --sandbox` auto-discovers them.
- **Scoped vs. final verification**:
  - Format and lint Rust inside the sandbox first (`DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo fmt --all` and `DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo clippy --workspace --all-targets -- -D warnings`) before `BypassSandbox: true` socket tests and `git commit`, so `fmt`/`clippy` never bounce a commit or force a second socket-test pass.
  - During iterative frontend work, run `npm --prefix web run typecheck && npm --prefix web test`; skip standalone `npm --prefix web run build` right before `check.sh` when `web/` is modified (`check.sh` builds once).
  - In single-commit ticket worktrees where all edits are staged together, let `.githooks/pre-commit` (`./scripts/check.sh --sandbox --staged`) serve as the scoped gate instead of running `--since <base>` right before `git commit`; use explicit `./scripts/check.sh --sandbox --since <base>` for multi-commit branches or non-FF merges.
  - During iterative Rust socket-test work, run `DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo test -p mahjong-server --test <name>` (`BypassSandbox: true`) without rebuilding Vite.
  - For final pre-PR local verification, run `./scripts/check.sh --sandbox --since main` (or unscoped `./scripts/check.sh --sandbox` when `crates/mahjong-core` or `crates/mahjong-ai` changed) plus `make test-server` (`BypassSandbox: true`), relying on mandatory `gh pr checks <pr>` Linux CI for full unscoped parity.
- **Glossary gate**: `./scripts/check-glossary.sh` scans raw text including comments and `*.test.ts` files; rely on the script to ban synonyms instead of embedding banned tokens inside `.not.toMatch(...)` regexes.
- **Offline `Cargo.lock` & server debug logging**: Cargo builds run offline inside the sandbox — `libc` is cached (`cfg(unix)`), while `chrono`, `time`, and `tracing-subscriber` are not in `Cargo.lock`. `mahjong-server` initializes no `tracing` subscriber; emit runtime debug telemetry via env-gated `eprintln!` (e.g. `MAJJJ_LLM_DEBUG=1`).
- **Code review & subagent economy**:
  - Reserve `CODING_STANDARDS.md` for `code-review` subagents (do not load it into ticket implementer prompts).
  - For multi-ticket specs, have the explorer write a compact shared header plus per-ticket note files (e.g. `/tmp/majjj-spec-<n>-t<id>.md`) and pass exact `StartLine`/`EndLine` ranges for the spec file so each implementer avoids loading unrelated tickets.
  - Before spawning parallel `research` review subagents on a large branch, write `git diff <base>...HEAD -- . ':(exclude)*.webp' ':(exclude)*.png' ':(exclude)*.m4a' ':(exclude)*.icns' ':(exclude)web/assets-src/**' ':(exclude)web/src/lib/protocol/generated/**' > /tmp/majjj-review-<id>.diff` (under `/tmp`, readable across all subagent sandboxes; remove after review).
  - Only explicitly kill `share`/`branch`-worktree subagents mid-run (leave `inherit` helpers to final `kill_all` cleanup) to avoid race errors on just-finished subagents.
- **Full suite & live sockets**: `make check` / `make test-server` run `mahjong-server` HTTP/WS integration tests binding `127.0.0.1`. When the macOS sandbox blocks localhost socket connections (`Operation not permitted`), run that test command alone with `BypassSandbox: true`.
- **Git writes & worktree merges**:
  - The macOS sandbox blocks `.git` lock/ref writes in both the main repo and `share` worktrees, so EVERY `git` write (`checkout`, `branch`, `add`, `commit`, `merge`, `push`, `worktree prune`) requires `BypassSandbox: true` by itself as a single unchained command (no `&&`) so prefix allowlisting auto-approves unattended parallel runs.
  - Always pass `--no-edit` (or `-m`) to `git merge` (`GIT_EDITOR=false`) and `--quiet` to `git push` (avoids `\r` progress-bar truncation spam).
  - Check ancestry inside the sandbox with `git merge-base --is-ancestor <integration-branch> HEAD && echo UP_TO_DATE || echo NEEDS_MERGE` (avoids non-zero exit confusion) and skip merging when `UP_TO_DATE`.
  - On a clean `--ff-only` merge of a verified ticket branch onto the exact integration tip it tested against, skip redundant check re-execution; re-run scoped checks only on true 3-way merges or conflict resolutions.
- **GitHub CLI (`gh`) & network ops**: Network commands (`cargo fetch`, `npm install`, `gh`) require `BypassSandbox: true` as single unchained commands. Use `gh pr checks <pr> --watch --interval 30` to avoid verbose 10s polling frames.
- **Uncommitted domain docs before branching**: If the main workspace starts with pre-authored uncommitted domain docs (`GLOSSARY.md` / ADRs), commit them onto the new integration branch before spawning `share` worktree subagents so every worktree sees them cleanly.
- **Worktree cleanup**: After `manage_subagents` kills subagents, run `git worktree prune` (`BypassSandbox: true`) to clear removed worktree metadata before deleting temporary branches.
- **Sandbox CLI tools**: Use `grep`, `node`, and `/opt/homebrew/bin/python3.12` (or `python3.13`, stdlib-only inside sandbox) for ad-hoc searches and scripts (`rg` exits 127 and `/usr/bin/python3` triggers macOS's `xcode-select` shim in the sandbox).
- **File reading in worktrees**: Pass absolute paths rooted at the worktree `pwd` to file-reading tools.
- **Disclosed host/asset reference**: See `docs/agents/bender-and-assets.md` when running `BENDER` SSH/PowerShell/CUDA tasks, macOS `.app` LaunchServices debugging, or local SVG/audio asset tools.
