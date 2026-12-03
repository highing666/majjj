# Agent Environment & Sandbox Notes

Non-obvious local toolchain and sandbox behavior discovered while running checks on macOS.

## Frontend Toolchain (`npm`) & Worktree Hydration

- The workspace uses **`npm`** (Node 22, committed `web/package-lock.json`); `pnpm` is not installed. For targeted Vitest runs from repo root, run `npm --prefix web test -- <file>` (not `npm --prefix web exec vitest`, which writes a root `/node_modules/.vite` cache).
- Fresh `git worktree` checkouts lack `web/node_modules` and `web/dist` (`mahjong-server` embeds `web/dist` via `rust-embed` at compile time). Hydrate only what the ticket touches:
  - **Web-only worktree**: `npm ci --offline --prefix web` (skip upfront `vite build`; `check.sh` builds once at verification).
  - **Rust-only worktree**: copy `web/dist` from the main worktree (`cp -R "$(git rev-parse --git-common-dir)/../web/dist" web/dist`, `<50ms`) instead of running `npm ci` or Vite.
  - **Rust + Web worktree**: `npm ci --offline --prefix web` plus initial `web/dist` copy (`<50ms`); run `npm --prefix web run build` only after web edits before compiling `mahjong-server`.

## Cargo & Shared Build Cache

- **Standalone `cargo` inside sandbox**: Prefix direct `cargo` commands with `DEVELOPER_DIR=/Library/Developer/CommandLineTools` so linking skips `/var/db/xcode_select_link` (`scripts/check.sh` and `Makefile` already export it).
- **Serial Rust `share` worktree**: Write `/tmp/majjj-cargo-target` to gitignored `.cargo-target-dir` (auto-exported by `scripts/check.sh`, `.githooks/pre-commit`, and `Makefile`) and pass `CARGO_TARGET_DIR=/tmp/majjj-cargo-target` on direct `cargo` calls to reuse cached dependencies.
- **Parallel Rust `share` worktrees**: Clone `/tmp/majjj-cargo-target` per worker with macOS APFS CoW (`cp -cR /tmp/majjj-cargo-target /tmp/majjj-cargo-target-<id>`, `<1s`, near-zero disk), point that worktree's `.cargo-target-dir` + `CARGO_TARGET_DIR` at its clone, and delete the clone on cleanup to avoid Cargo lock contention.
- **Avoid `/usr/bin/make` inside sandbox**: `/usr/bin/make` hits `/var/db/xcode_select_link` before reading `Makefile`. Run `./scripts/check.sh --sandbox`, `npm --prefix web ...`, and `DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo ...` inside the sandbox; reserve `make check`, `make test-server`, and `make dist-mac` for `BypassSandbox: true`.
- **Offline `Cargo.lock` & debug logging**: Sandbox builds run offline (`libc` is cached; `chrono`, `time`, and `tracing-subscriber` are not in `Cargo.lock`). `mahjong-server` installs no `tracing` subscriber; emit debug telemetry via env-gated `eprintln!` (e.g. `MAJJJ_LLM_DEBUG=1`).

## Verification Tiers

- **Pre-commit & socket-free server tests**: `.githooks/pre-commit` blocks direct commits to `main` (override: `MAJJJ_ALLOW_MAIN_COMMIT=1`; `.githooks/pre-push` override: `MAJJJ_ALLOW_MAIN_PUSH=1`) and runs `./scripts/check.sh --sandbox --staged`. Name socket-free `mahjong-server` integration tests `*_virtual_clock.rs` or `*_offline.rs` so `check.sh --sandbox` auto-discovers them.
- **Rust lint before socket tests or commit**: Run `DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo fmt --all` and `clippy --workspace --all-targets -- -D warnings` inside the sandbox first so formatting/lint errors never bounce a commit or force a second socket-test pass.
- **Iterative frontend TDD**: Run `npm --prefix web run typecheck && npm --prefix web test`; skip standalone `npm --prefix web run build` right before `check.sh` when `web/` changed (`check.sh` builds once).
- **Single-commit ticket / review-fix worktrees**: Run targeted test binaries (`--test <name>`) during TDD and let `.githooks/pre-commit` (`./scripts/check.sh --sandbox --staged`) serve as the full `mahjong-ai`/`mahjong-core`/`web` gate once. Use explicit `./scripts/check.sh --sandbox --since <base>` for multi-commit branches or non-FF merges.
- **Live localhost socket tests**: `make test-server`, `make test-server-socket`, and `cargo test -p mahjong-server --test <ws_name>` bind `127.0.0.1`; run that test command alone with `BypassSandbox: true` (skip Vite rebuild during iterative socket-test edits).
- **Final pre-PR gate**: Run `./scripts/check.sh --sandbox --since main` (or unscoped `./scripts/check.sh --sandbox` when `crates/mahjong-core` or `crates/mahjong-ai` changed, unless HEAD's pre-commit hook already ran the full suite on that commit) plus `make test-server-socket` (`BypassSandbox: true`, reuses the just-built `web/dist` and runs only the socket tests excluded from `--sandbox`; use `make test-server` when running standalone), followed by `gh pr checks <pr> --watch --interval 30` (`BypassSandbox: true`) for Linux CI parity.

## Safeguards, Glossary & TS Bindings

- **Glossary checks**: `./scripts/check-glossary.sh` derives banned Chinese synonyms from `GLOSSARY.md` `_Avoid_` lines and scans raw text including comments and `*.test.ts`; rely on the script instead of embedding banned tokens in test regexes.
- **Web safeguards**: `scripts/web-safeguards/text-safeguards.mjs` bans literal `听牌`, `叫胡`, `荐牌`, and `东座`/`南座`/`西座`/`北座` in `web/src/` (use `报听`/`听口`/`听`) and inspects built `web/dist/` — always run `./scripts/check-web-safeguards.sh` after, never in parallel with, `npm --prefix web run build`.
- **TS bindings**: Regenerate after Rust contract edits via `UPDATE_TS_BINDINGS=1 DEVELOPER_DIR=/Library/Developer/CommandLineTools cargo test -p mahjong-server --test ts_contract_drift` (or `make ts-bindings` with `BypassSandbox: true`).

## Git, Worktrees & Network Ops

- **Git writes**: The macOS sandbox blocks `.git` lock/ref writes in both main and `share` worktrees — run every `git` write (`checkout`, `branch`, `add`, `commit`, `merge`, `push`, `worktree prune`) alone with `BypassSandbox: true` (no `&&` chains) so prefix allowlisting auto-approves unattended runs.
- **Merge & push flags**: Always pass `--no-edit` (or `-m`) to `git merge` (`GIT_EDITOR=false`) and `--quiet` to `git push`.
- **Ancestry & FF skip**: Check ancestry inside the sandbox with `git merge-base --is-ancestor <integration-branch> HEAD && echo UP_TO_DATE || echo NEEDS_MERGE` and skip merging when `UP_TO_DATE`. On a clean `--ff-only` merge onto the exact verified tip, skip redundant re-checks; re-run scoped checks only on 3-way merges or conflict resolutions.
- **Uncommitted domain docs**: Commit pre-authored `GLOSSARY.md`/ADR edits onto the integration branch before spawning `share` worktrees.
- **Worktree cleanup**: After `manage_subagents` kills subagents, run `git worktree prune` (`BypassSandbox: true`) before deleting temporary branches.
- **Network CLI (`gh`, `cargo fetch`, `npm install`)**: Run as single unchained commands with `BypassSandbox: true`; use `gh pr checks <pr> --watch --interval 30` to avoid 10s polling spam.

## Code Review, Subagents & Sandbox Tools

- **Review economy**: Reserve `CODING_STANDARDS.md` for `code-review` subagents (keep it out of ticket implementer prompts). For multi-ticket specs, have the explorer write a shared header plus per-ticket note files (`/tmp/majjj-spec-<n>-t<id>.md`) passing exact `StartLine`/`EndLine` spec ranges and the shared test-fixture helpers (`crates/mahjong-server/tests/common/mod.rs`, `web/src/lib/table/testFixtures.ts`) alongside each test seam.
- **Shared diff file for parallel reviewers**: Write `git diff <base>...HEAD -- . ':(exclude)*.webp' ':(exclude)*.png' ':(exclude)*.m4a' ':(exclude)*.icns' ':(exclude)web/assets-src/**' ':(exclude)web/src/lib/protocol/generated/**' > /tmp/majjj-review-<id>.diff` under `/tmp` before spawning parallel `research` reviewers, then delete it after review.
- **Subagent lifecycle**: Explicitly kill only `share`/`branch`-worktree subagents mid-run; leave `inherit` helpers to final `kill_all` cleanup. Pass absolute paths rooted at the worktree `pwd` to file-reading tools.
- **Sandbox CLI tools**: Use `grep`, `node`, and `/opt/homebrew/bin/python3.12` (or `python3.13`, stdlib-only) for ad-hoc searches/scripts (`rg` exits 127; `/usr/bin/python3` triggers `xcode-select`).
- **Disclosed host/asset reference**: See `docs/agents/bender-and-assets.md` when touching `BENDER` SSH/PowerShell/CUDA, macOS `.app` LaunchServices, or local `swift`/audio asset tools.
