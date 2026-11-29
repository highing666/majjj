# Coding Standards (`majjj`)

Judgement-call standards for code review across the workspace. Mechanical checks (formatting, `todo!`/`dbg!` bans, `mahjong-core` & `mahjong-ai` boundary/purity/license audits, `ts-rs` zero-drift & no-`bigint` checks, `web` Safari/hint safeguards, and `GLOSSARY.md` synonym bans) are enforced automatically by `./scripts/check.sh` (`make check`).

## Privacy Projection Boundary (`mahjong-core`)

- Keep `TableState`, `TableEvent`, and hidden reaction windows (`AwaitingDiscardReactions`, `AwaitingRobKong`) crate-private; project external snapshots and increments solely via `project_view` and `project_event`.
- Keep `PublicPhase` at `Playing` while waiting on reactions; keep `legal_actions` empty for non-eligible seats; project opponent `ConcealedKong` as `tile: None` and opponent `TileDrawn` as `tile: None` until `HandSettled`.

## Minimal Protocol & Cohesive Session Boundary

- Keep crate-internal error enums (`MatchError`) limited to variants actually produced and consumed at that crate layer; reserve forward-compatible wire/contract variants in `mahjong-server` / `mahjong-ai` only when explicitly frozen in `docs/specs/v1-architecture-and-design.md`.
- Keep `TableSession` responsibilities cohesive (extract focused modules/helpers for match driving, confirmation ops, and connection state rather than letting `session.rs` accumulate unrelated concerns).
- Ensure every `SubmitAction` rejection path (including invalid phase or unseated caller) emits `ActionRejected` or clears the client input lock so the UI never remains stuck waiting on a receipt.
- Decouple bounded presentation/queue-admission deadlines (e.g., TTS `deadline_ms` and async banter timeouts) from underlying in-flight async HTTP request timeouts and circuit-breaker counting so slow-but-healthy non-streaming LLM/batch work unblocks gameplay and completes cleanly without aborting active GPU work or firing false outage notices; streaming TTS (`ADR-0016`) intentionally aborts stale or timed-out upstream streams at chunk boundaries to free GPU capacity early while keeping per-line timeouts decoupled from the 15s circuit breaker.
- Keep off-turn presentation context snapshots read-only (advance per-seat hand trajectories only on that seat's own turn), defer speaker selection and prompt assembly until after any async delay (e.g., `1s` follow-up chains), and gate mid-hand side effects on `PublicPhase::Playing` (plus exact `seq` and `seat_generation` invalidation for turn-bound nudges) across multi-beat `Humanized` splits.
- Pair WebSocket credential verification and revocation-channel subscription atomically before `ws.on_upgrade`, and treat any revocation signal unconditionally as a terminal disconnect (never gating disconnect on mutable `is_enabled()` state, which races with fast disable/re-enable).

## Cohesive Engine State, Frontend & Public-Seam TDD

- Encapsulate per-seat mutations (discarding, claiming, consuming tiles, declaring melds, recording over-water locks) as methods on `SeatState` rather than mutating fields across engine modules.
- Share reaction-window pipelines (`AwaitingDiscardReactions`, `AwaitingRobKong`) rather than duplicating phase extraction and resolution boilerplate.
- Keep seat/tile/meld/settlement/config metadata (`web/src/lib/protocol/` — `seats.ts`, `melds.ts`, `settlements.ts`), layout margins, and inner canvas widget metrics (badge pill/name budgets, compass ring radii) single-sourced in `web/src/lib/` rather than duplicating switch tables or geometry formulas across components and canvas renderers.
- Wire every blocking `role="dialog"` / `aria-modal="true"` overlay into `hasModalOpen` so global and action shortcuts (`F`, `H`, `G`, `P`, `Esc`) are suppressed underneath, and keep native vs. fallback platform controller exit semantics identical (e.g., `Esc` exit and shortcut grace windows).
- Verify cross-phase HUD overlays (banter bubbles, status notices) remain visible across `InMatch → BetweenHands → Finished` instead of being covered by modal backdrops or unmounted prematurely on phase transitions, and verify host/global in-match controls remain reachable in both seated (`MatchHud`) and unseated observer sub-views.
- Record per-utterance fallback and lifecycle flags unconditionally regardless of current UI visibility (so mute/unmute or Safari unlock transitions preserve failed-line fallback state), never rely on `AudioBufferSourceNode.onended` firing while `AudioContext.state !== "running"` (explicitly stop/clear active speaking state on context suspension or interruption), and schedule a coalesced deferred `requestAnimationFrame` safe-area re-sample (cancelled on re-trigger and `dispose`) on `orientationchange`/`fullscreenchange` so iOS Safari `180°` flips settle updated `env(safe-area-inset-*)` values even when `innerWidth × innerHeight` is unchanged.
- Exercise worst-case table occupancy (2–4 melds per seat and full river rows) across the `ADR-0017` safe-area matrix (iPhone 13 Pro/17 PWA & Safari `844×390`/`844×325`/`874×402`/`874×335`, asymmetric single-side island, ultra-short tight-vertical fallback, portrait safe area) and zero-safe-area desktop/Android baselines in layout zero-overlap test matrices.
- Write tests strictly against public seams (`Match`, `Ruleset`, `WallProvider`, `decide`, HTTP/WS endpoints, `ts-rs` export, and pure TS session reducer) with independent spec-derived expectations, sharing crate-local test boilerplate in `tests/common/mod.rs` and frontend table test fixtures in `web/src/lib/table/testFixtures.ts`.
