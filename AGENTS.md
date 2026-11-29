## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`highing666/majjj`) via the `gh` CLI (requires `BypassSandbox: true`). To read a spec and its sub-issue task graph without truncation, run `./scripts/fetch-spec-graph.sh <spec-number> <out.md>`. See `docs/agents/issue-tracker.md` for all conventions.

### Triage labels

See `docs/agents/triage-labels.md` when triaging issues or applying canonical labels.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Coding standards

Judgement-call review standards live in `CODING_STANDARDS.md` (consult during code review).

### Environment & sandbox

Read `docs/agents/environment.md` before running standalone `cargo`, `git` writes, `python3`, or worktree `npm` commands (macOS sandbox caveats and `grep`/`node` shell search). Read `docs/agents/bender-and-assets.md` when touching `BENDER` SSH/PowerShell/CUDA, macOS `.app` LaunchServices, or local `swift`/audio asset tools.

### Architecture spec

Authoritative v1 rules, protocol, AI, AV, and delivery slices: `docs/specs/v1-architecture-and-design.md`.

### Verification

Run `./scripts/check.sh` (`make check`) before finishing; when sandboxed, run `./scripts/check.sh --sandbox --since main` (or unscoped `./scripts/check.sh --sandbox` when `crates/mahjong-core` or `crates/mahjong-ai` changed) plus `make test-server` (`BypassSandbox: true`, details in `docs/agents/environment.md`). After marking a PR ready, run `gh pr checks <pr>` (`BypassSandbox: true`) to confirm Linux CI parity.
