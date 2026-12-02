//! `TableSession` autonomous banter scheduling, pending high-priority intent materialization,
//! quick-emote and slow-think-nudge orchestration, deduplication guard, and commit pipeline.

use mahjong_core::{PublicPhase, RecordedEvent, Seat};

use crate::banter::{
    extract_banter_trigger_from_events, is_banter_duplicate, plan_ai_discard_checkin,
    plan_baoting_banter, plan_delayed_followup_job, plan_hand_settled_banter,
    plan_human_meld_banter, plan_quick_emote_reply, plan_slow_think_nudge, plan_table_chat_reply,
    sanitize_table_chat_text, schedule_chain_followup, BanterChainContext, BanterEventTrigger,
    BanterGuard, BanterPlanContext, DelayedBanterFollowup, DispatchedBanterJob, NudgeTurnKey,
    PendingHighPriorityBanter, PendingHighPriorityBanterKind, SlowThinkTicket,
    BANTER_CHAIN_REPLY_DELAY, DEDUP_CURRENT_MATCH_WINDOW, STRONG_RECENCY_MAX_SEQ_DRIFT,
    TABLE_CHAT_MAX_CHARS,
};
use crate::banter_audio::{DispatchedTtsJob, PendingTtsJob, TtsGuard};
use crate::banter_context::{
    format_view_anchor, seat_display_name, CrossMatchBanterLine, CROSS_MATCH_TAIL_CAPACITY,
};
use crate::llm::{emit_banter_commit_debug_log, BanterOutput, LlmError};
use crate::persona::{PersonaId, PersonaMood};
use crate::persona_memory::PersonaMemoryStore;
use crate::protocol::{QuickEmote, SeatInfo, SeatKind, ServerMessage, TablePhase};
use crate::session::{ActiveMatchState, TableSession};
use crate::tts::{TtsSynthesisRequest, TTS_IN_HAND_DEADLINE_MS, TTS_SETTLEMENT_DEADLINE_MS};

/// Next asynchronous work produced when a completed LLM banter task commits.
#[derive(Default)]
pub(crate) struct BanterCommitOutcome {
    pub next_job: Option<DispatchedBanterJob>,
    pub followup: Option<DelayedBanterFollowup>,
    pub tts_job: Option<DispatchedTtsJob>,
}

impl TableSession {
    fn build_banter_plan_context<'a>(
        active: &'a ActiveMatchState,
        seats: &'a [SeatInfo; 4],
        seat_generation: &'a [u64; 4],
        persona_memory: &'a PersonaMemoryStore,
        previous_match_tail: &'a [CrossMatchBanterLine],
    ) -> BanterPlanContext<'a> {
        BanterPlanContext {
            match_id: active.match_id,
            hand_generation: active.hand_generation,
            game: &active.game,
            seats,
            seat_generation,
            persona_memory,
            banter_context: &active.banter_context,
            previous_match_tail,
        }
    }

    /// Captures the outgoing match's public spoken banter tail into process memory before
    /// `self.active_match` is replaced or cleared. Never writes to disk.
    pub(crate) fn capture_outgoing_match_banter_tail(&mut self) {
        if let Some(active) = self.active_match.as_ref() {
            let tail = active
                .banter_context
                .extract_cross_match_tail(CROSS_MATCH_TAIL_CAPACITY);
            self.banter.capture_previous_match_tail(tail);
        }
    }

    pub(crate) fn observe_banter_events(&mut self, emitted: &[RecordedEvent]) {
        if !self.has_llm_client() || emitted.is_empty() {
            return;
        }
        let seat_infos = self.seat_infos();
        if let Some(active_mut) = self.active_match.as_mut() {
            active_mut
                .banter_context
                .observe_events(&active_mut.game, &seat_infos, emitted);
        }
    }

    pub(crate) fn schedule_banter_for_events(&mut self, emitted: &[RecordedEvent]) {
        if !self.has_llm_client() || emitted.is_empty() {
            return;
        }
        let seat_infos = self.seat_infos();
        let seat_generation = self.seat_generation;
        let Some(active_mut) = self.active_match.as_mut() else {
            return;
        };
        active_mut
            .banter_context
            .observe_events(&active_mut.game, &seat_infos, emitted);

        let Some(trigger) =
            extract_banter_trigger_from_events(&active_mut.game, &seat_infos, emitted)
        else {
            return;
        };

        match trigger {
            BanterEventTrigger::HandSettled {
                event_seq,
                settlement,
            } => {
                // Immediately cancel any waiting 1s follow-up and abort any in-flight routine check-in
                // so HandSettled claims the slot right away.
                self.banter.clear_pending_followup();
                let _ = self.banter.preempt_routine_in_flight();
                if !self.banter.is_in_flight() {
                    // Discard any stale mid-hand high-priority intent (e.g. HumanMeld/QuickEmote/SlowThinkNudge
                    // queued while a routine check-in was in-flight) so it cannot leak onto BetweenHands
                    // or suppress HandSettled's 1s follow-up chain.
                    self.banter.clear_pending_high_priority();
                    let ctx = Self::build_banter_plan_context(
                        active_mut,
                        &seat_infos,
                        &seat_generation,
                        &self.persona_memory,
                        self.banter.previous_match_tail(),
                    );
                    if let Some(job) = plan_hand_settled_banter(&ctx, event_seq, *settlement) {
                        let _ = self.banter.enqueue_banter_job(job);
                    }
                } else {
                    let _ = self.banter.queue_high_priority(PendingHighPriorityBanter {
                        match_id: active_mut.match_id,
                        hand_generation: active_mut.hand_generation,
                        event_seq,
                        kind: PendingHighPriorityBanterKind::HandSettled { settlement },
                    });
                }
            }
            BanterEventTrigger::BaotingDeclared {
                event_seq,
                actor,
                tile,
                wall_remaining,
            } => {
                self.banter.clear_pending_followup();
                if !self.banter.is_in_flight() {
                    let ctx = Self::build_banter_plan_context(
                        active_mut,
                        &seat_infos,
                        &seat_generation,
                        &self.persona_memory,
                        self.banter.previous_match_tail(),
                    );
                    if let Some(job) =
                        plan_baoting_banter(&ctx, event_seq, actor, tile, wall_remaining)
                    {
                        let _ = self.banter.enqueue_banter_job(job);
                    }
                } else {
                    let _ = self.banter.queue_high_priority(PendingHighPriorityBanter {
                        match_id: active_mut.match_id,
                        hand_generation: active_mut.hand_generation,
                        event_seq,
                        kind: PendingHighPriorityBanterKind::BaotingDeclared {
                            actor,
                            tile,
                            wall_remaining,
                        },
                    });
                }
            }
            BanterEventTrigger::HumanMeld {
                event_seq,
                actor,
                meld,
                wall_remaining,
            } => {
                self.banter.clear_pending_followup();
                if !self.banter.is_in_flight() {
                    let ctx = Self::build_banter_plan_context(
                        active_mut,
                        &seat_infos,
                        &seat_generation,
                        &self.persona_memory,
                        self.banter.previous_match_tail(),
                    );
                    if let Some(job) =
                        plan_human_meld_banter(&ctx, event_seq, actor, meld, wall_remaining)
                    {
                        let _ = self.banter.enqueue_banter_job(job);
                    }
                } else {
                    let _ = self.banter.queue_high_priority(PendingHighPriorityBanter {
                        match_id: active_mut.match_id,
                        hand_generation: active_mut.hand_generation,
                        event_seq,
                        kind: PendingHighPriorityBanterKind::HumanMeld {
                            actor,
                            meld,
                            wall_remaining,
                        },
                    });
                }
            }
            BanterEventTrigger::RoutineAiDiscard {
                event_seq,
                speaker,
                persona_id,
                tile,
                wall_remaining,
            } => {
                if self.banter.should_skip_routine_checkin() {
                    return;
                }
                let ctx = Self::build_banter_plan_context(
                    active_mut,
                    &seat_infos,
                    &seat_generation,
                    &self.persona_memory,
                    self.banter.previous_match_tail(),
                );
                let job = plan_ai_discard_checkin(
                    &ctx,
                    event_seq,
                    speaker,
                    persona_id,
                    tile,
                    wall_remaining,
                );
                let _ = self.banter.enqueue_banter_job(job);
            }
        }
    }

    pub(crate) fn handle_set_slow_think_nudge(&mut self, conn_id: u64, enabled: bool) {
        if self
            .require_seated_human(conn_id, "updating slow-think nudge setting")
            .is_none()
        {
            return;
        }
        self.banter.set_slow_think_nudge_enabled(enabled);
        self.history.record_slow_think_nudge(enabled);
        self.broadcast_lobby_updated(None);
    }

    pub(crate) fn handle_send_quick_emote(&mut self, conn_id: u64, emote: QuickEmote) {
        let Some((seat, tx)) = self.require_seated_human(conn_id, "sending a quick emote") else {
            return;
        };
        if self.phase != TablePhase::InMatch {
            Self::send_action_rejected(&tx, "仅可在对局进行中发送快捷互动", self.seq);
            return;
        }
        let Some(active) = self.active_match.as_ref() else {
            Self::send_action_rejected(&tx, "当前没有进行中的对局", self.seq);
            return;
        };
        let current_seq = active.public_seq();
        let now = tokio::time::Instant::now();
        if !self.banter.try_record_quick_emote(seat, now) {
            Self::send_action_rejected(&tx, "快捷互动冷却中，请稍后再试", current_seq);
            return;
        }

        self.broadcast_all(ServerMessage::QuickEmoteBroadcast {
            seat,
            emote,
            text: emote.label().to_string(),
        });

        let seat_infos = self.seat_infos();
        if let Some(active_mut) = self.active_match.as_mut() {
            let anchor = format_view_anchor(&active_mut.game.project_view(seat));
            let speaker_name = seat_display_name(&seat_infos, seat);
            active_mut.banter_context.record_quick_emote(
                seat,
                speaker_name,
                emote,
                emote.label().to_string(),
                anchor,
            );
        }

        if self.has_llm_client() {
            self.banter.clear_pending_followup();
            let active = self
                .active_match
                .as_ref()
                .expect("active match checked above");
            let event_seq = active.game.seq();
            if !self.banter.is_in_flight() {
                let ctx = Self::build_banter_plan_context(
                    active,
                    &seat_infos,
                    &self.seat_generation,
                    &self.persona_memory,
                    self.banter.previous_match_tail(),
                );
                if let Some(job) = plan_quick_emote_reply(&ctx, event_seq, seat, emote) {
                    let _ = self.banter.enqueue_banter_job(job);
                }
            } else {
                let _ = self.banter.queue_high_priority(PendingHighPriorityBanter {
                    match_id: active.match_id,
                    hand_generation: active.hand_generation,
                    event_seq,
                    kind: PendingHighPriorityBanterKind::QuickEmote {
                        sender: seat,
                        emote,
                    },
                });
            }
        }
    }

    pub(crate) fn handle_send_table_chat(&mut self, conn_id: u64, text: String) {
        let Some((seat_opt, tx)) = self
            .connections
            .get(&conn_id)
            .map(|conn| (conn.seat, conn.tx.clone()))
        else {
            return;
        };
        let Some(seat) = seat_opt else {
            Self::send_action_rejected(&tx, "仅已入座人类玩家可发送牌桌插话", self.seq);
            return;
        };
        if self.seats[seat.index()].info.kind != SeatKind::Human {
            Self::send_action_rejected(&tx, "仅已入座人类玩家可发送牌桌插话", self.seq);
            return;
        }
        if self.phase != TablePhase::InMatch {
            Self::send_action_rejected(&tx, "仅可在牌局进行中发送牌桌插话", self.seq);
            return;
        }
        let Some(active) = self.active_match.as_ref() else {
            Self::send_action_rejected(&tx, "当前没有进行中的对局", self.seq);
            return;
        };
        let current_seq = active.public_seq();
        if active.game.project_view(seat).phase != PublicPhase::Playing {
            Self::send_action_rejected(&tx, "仅可在牌局进行中发送牌桌插话", current_seq);
            return;
        }

        let cleaned = sanitize_table_chat_text(&text);
        if cleaned.is_empty() {
            Self::send_action_rejected(&tx, "牌桌插话内容不能为空", current_seq);
            return;
        }
        if cleaned.chars().count() > TABLE_CHAT_MAX_CHARS {
            Self::send_action_rejected(
                &tx,
                format!("牌桌插话最多 {TABLE_CHAT_MAX_CHARS} 字"),
                current_seq,
            );
            return;
        }

        let now = tokio::time::Instant::now();
        if !self.banter.try_record_table_chat(seat, now) {
            Self::send_action_rejected(&tx, "牌桌插话冷却中，请稍后再试", current_seq);
            return;
        }

        self.broadcast_all(ServerMessage::TableChatBroadcast {
            seat,
            text: cleaned.clone(),
        });

        let seat_infos = self.seat_infos();
        if let Some(active_mut) = self.active_match.as_mut() {
            let anchor = format_view_anchor(&active_mut.game.project_view(seat));
            let speaker_name = seat_display_name(&seat_infos, seat);
            active_mut.banter_context.record_table_chat(
                seat,
                speaker_name,
                cleaned.clone(),
                anchor,
            );
        }

        if self.has_llm_client() {
            self.banter.clear_pending_followup();
            let active = self
                .active_match
                .as_ref()
                .expect("active match checked above");
            let event_seq = active.game.seq();
            if !self.banter.is_in_flight() {
                let ctx = Self::build_banter_plan_context(
                    active,
                    &seat_infos,
                    &self.seat_generation,
                    &self.persona_memory,
                    self.banter.previous_match_tail(),
                );
                if let Some(job) = plan_table_chat_reply(&ctx, event_seq, seat, &cleaned) {
                    let _ = self.banter.enqueue_banter_job(job);
                }
            } else {
                let _ = self.banter.queue_high_priority(PendingHighPriorityBanter {
                    match_id: active.match_id,
                    hand_generation: active.hand_generation,
                    event_seq,
                    kind: PendingHighPriorityBanterKind::TableChat {
                        sender: seat,
                        text: cleaned,
                    },
                });
            }
        }
    }

    pub(crate) fn collect_slow_think_nudge(&mut self) -> Option<SlowThinkTicket> {
        if self.phase != TablePhase::InMatch
            || !self.banter.slow_think_nudge_enabled
            || !self.has_llm_client()
        {
            self.banter.clear_active_nudge();
            return None;
        }
        let has_ai_persona = self
            .seats
            .iter()
            .any(|slot| slot.info.kind == SeatKind::Ai && slot.info.persona_id.is_some());
        if !has_ai_persona {
            self.banter.clear_active_nudge();
            return None;
        }
        let Some(active) = self.active_match.as_ref() else {
            self.banter.clear_active_nudge();
            return None;
        };
        if active.pending_release.is_some() {
            self.banter.clear_active_nudge();
            return None;
        }
        let Some(target_seat) = self.find_waiting_human_seat(active) else {
            self.banter.clear_active_nudge();
            return None;
        };

        let turn = NudgeTurnKey {
            match_id: active.match_id,
            hand_generation: active.hand_generation,
            event_seq: active.game.seq(),
            seat: target_seat,
        };
        let target_seat_generation = self.seat_generation[target_seat.index()];
        self.banter
            .schedule_slow_think_nudge(turn, target_seat_generation)
    }

    pub(crate) fn fire_slow_think_nudge(
        &mut self,
        ticket: SlowThinkTicket,
    ) -> Option<DispatchedBanterJob> {
        if !self.banter.consume_matching_nudge(ticket) {
            return None;
        }

        if self.phase != TablePhase::InMatch
            || !self.banter.slow_think_nudge_enabled
            || !self.has_llm_client()
        {
            return None;
        }
        let target_slot = &self.seats[ticket.target_seat.index()];
        if target_slot.info.kind != SeatKind::Human
            || target_slot.info.ai_assisted
            || !target_slot.info.connected
            || self.seat_generation[ticket.target_seat.index()] != ticket.target_seat_generation
        {
            return None;
        }
        let turn = NudgeTurnKey {
            match_id: ticket.match_id,
            hand_generation: ticket.hand_generation,
            event_seq: ticket.seq,
            seat: ticket.target_seat,
        };
        if self.banter.is_turn_already_nudged(turn) {
            return None;
        }

        let random_pick = self.next_random_u64();
        let seat_infos = self.seat_infos();
        let active = self.active_match.as_ref()?;
        if active.match_id != ticket.match_id
            || active.hand_generation != ticket.hand_generation
            || active.game.seq() != ticket.seq
            || active.pending_release.is_some()
        {
            return None;
        }
        let target_view = active.game.project_view(ticket.target_seat);
        if target_view.phase != PublicPhase::Playing || target_view.legal_actions.is_empty() {
            return None;
        }

        self.banter.clear_pending_followup();

        if self.banter.is_in_flight() {
            if self.banter.queue_high_priority(PendingHighPriorityBanter {
                match_id: ticket.match_id,
                hand_generation: ticket.hand_generation,
                event_seq: ticket.seq,
                kind: PendingHighPriorityBanterKind::SlowThinkNudge {
                    target_seat: ticket.target_seat,
                    target_seat_generation: ticket.target_seat_generation,
                    random_pick,
                },
            }) {
                self.banter.mark_turn_nudged(turn);
            }
            return None;
        }

        let ctx = Self::build_banter_plan_context(
            active,
            &seat_infos,
            &self.seat_generation,
            &self.persona_memory,
            self.banter.previous_match_tail(),
        );
        let job = plan_slow_think_nudge(&ctx, ticket.target_seat, random_pick)?;
        let dispatched = self.banter.dispatch_banter_job(job)?;
        self.banter.mark_turn_nudged(turn);
        Some(dispatched)
    }

    fn is_banter_guard_fresh(&self, guard: &BanterGuard) -> bool {
        let phase_ok = self.phase == TablePhase::InMatch
            || (guard.allow_finished_phase && self.phase == TablePhase::Finished);
        if !phase_ok {
            return false;
        }
        if guard.require_nudge_enabled {
            if !self.banter.slow_think_nudge_enabled {
                return false;
            }
            if let Some(target) = guard.reply_to_seat {
                let target_slot = &self.seats[target.index()];
                if target_slot.info.kind == SeatKind::Human
                    && (target_slot.info.ai_assisted || !target_slot.info.connected)
                {
                    return false;
                }
            }
        }
        if let Some((target_seat, target_gen)) = guard.target_seat_generation {
            if self.seat_generation[target_seat.index()] != target_gen {
                return false;
            }
        }
        let seat_slot = &self.seats[guard.seat.index()];
        if seat_slot.info.kind != SeatKind::Ai
            || seat_slot.info.persona_id != Some(guard.persona_id)
            || self.seat_generation[guard.seat.index()] != guard.seat_generation
        {
            return false;
        }
        self.active_match.as_ref().is_some_and(|active| {
            active.match_id == guard.match_id
                && active.hand_generation == guard.hand_generation
                && guard.max_seq_drift.is_none_or(|max_drift| {
                    active.game.seq().saturating_sub(guard.event_seq) <= max_drift
                })
        })
    }

    /// Validates and materializes the single pending high-priority banter trigger (if any) using
    /// the LATEST `TableTranscript` and table state after the previous in-flight job releases the slot.
    pub(crate) fn dequeue_pending_high_priority_banter(&mut self) -> Option<DispatchedBanterJob> {
        let intent = self.banter.take_pending_high_priority()?;
        if !self.has_llm_client() || self.banter.is_in_flight() {
            return None;
        }
        let seat_infos = self.seat_infos();
        let active = self.active_match.as_ref()?;
        if active.match_id != intent.match_id || active.hand_generation != intent.hand_generation {
            return None;
        }

        let ctx = Self::build_banter_plan_context(
            active,
            &seat_infos,
            &self.seat_generation,
            &self.persona_memory,
            self.banter.previous_match_tail(),
        );
        let event_seq = intent.event_seq;

        let job = match intent.kind {
            PendingHighPriorityBanterKind::HandSettled { settlement } => {
                let phase_ok =
                    self.phase == TablePhase::InMatch || self.phase == TablePhase::Finished;
                if !phase_ok {
                    return None;
                }
                plan_hand_settled_banter(&ctx, event_seq, *settlement)?
            }
            PendingHighPriorityBanterKind::BaotingDeclared {
                actor,
                tile,
                wall_remaining,
            } => {
                if self.phase != TablePhase::InMatch
                    || active.game.project_view(actor).phase != PublicPhase::Playing
                    || active.game.seq().saturating_sub(event_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT
                {
                    return None;
                }
                plan_baoting_banter(&ctx, event_seq, actor, tile, wall_remaining)?
            }
            PendingHighPriorityBanterKind::HumanMeld {
                actor,
                meld,
                wall_remaining,
            } => {
                if self.phase != TablePhase::InMatch
                    || active.game.project_view(actor).phase != PublicPhase::Playing
                    || active.game.seq().saturating_sub(event_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT
                {
                    return None;
                }
                plan_human_meld_banter(&ctx, event_seq, actor, meld, wall_remaining)?
            }
            PendingHighPriorityBanterKind::QuickEmote { sender, emote } => {
                if self.phase != TablePhase::InMatch
                    || active.game.seq().saturating_sub(event_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT
                {
                    return None;
                }
                plan_quick_emote_reply(&ctx, event_seq, sender, emote)?
            }
            PendingHighPriorityBanterKind::TableChat { sender, text } => {
                if self.phase != TablePhase::InMatch
                    || active.game.project_view(sender).phase != PublicPhase::Playing
                    || active.game.seq().saturating_sub(event_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT
                {
                    return None;
                }
                plan_table_chat_reply(&ctx, event_seq, sender, &text)?
            }
            PendingHighPriorityBanterKind::SlowThinkNudge {
                target_seat,
                target_seat_generation,
                random_pick,
            } => {
                if self.phase != TablePhase::InMatch
                    || !self.banter.slow_think_nudge_enabled
                    || active.game.seq() != event_seq
                    || active.pending_release.is_some()
                {
                    return None;
                }
                let target_slot = &self.seats[target_seat.index()];
                if target_slot.info.kind != SeatKind::Human
                    || target_slot.info.ai_assisted
                    || !target_slot.info.connected
                    || self.seat_generation[target_seat.index()] != target_seat_generation
                {
                    return None;
                }
                let target_view = active.game.project_view(target_seat);
                if target_view.phase != PublicPhase::Playing || target_view.legal_actions.is_empty()
                {
                    return None;
                }
                plan_slow_think_nudge(&ctx, target_seat, random_pick)?
            }
        };

        self.banter.dispatch_banter_job(job)
    }

    /// Materializes a deferred follow-up banter job AFTER the `~1s` delay elapses:
    /// verifies match/hand/seq freshness, selects 1 currently idle AI not yet in `spoken_seats`,
    /// claims its in-flight slot, and builds a fresh 6-block prompt from the latest table state.
    pub(crate) fn begin_delayed_followup(
        &mut self,
        followup: DelayedBanterFollowup,
    ) -> Option<DispatchedBanterJob> {
        if !self
            .banter
            .consume_matching_followup(followup.followup_generation)
        {
            return None;
        }
        if !self.has_llm_client()
            || self.banter.is_in_flight()
            || self.banter.has_pending_high_priority()
        {
            return None;
        }
        let phase_ok = self.phase == TablePhase::InMatch
            || (followup.chain.hands_revealed && self.phase == TablePhase::Finished);
        if !phase_ok {
            return None;
        }
        if followup.require_nudge_enabled {
            if !self.banter.slow_think_nudge_enabled {
                return None;
            }
            if let Some((target_seat, _)) = followup.target_seat_generation {
                let target_slot = &self.seats[target_seat.index()];
                if target_slot.info.kind == SeatKind::Human
                    && (target_slot.info.ai_assisted || !target_slot.info.connected)
                {
                    return None;
                }
            }
        }
        if let Some((target_seat, target_gen)) = followup.target_seat_generation {
            if self.seat_generation[target_seat.index()] != target_gen {
                return None;
            }
        }

        let seat_infos = self.seat_infos();
        let active = self.active_match.as_ref()?;
        if active.match_id != followup.match_id
            || active.hand_generation != followup.hand_generation
        {
            return None;
        }
        if !followup.chain.hands_revealed {
            let max_drift = if followup.require_nudge_enabled {
                0
            } else {
                STRONG_RECENCY_MAX_SEQ_DRIFT
            };
            if active.game.seq().saturating_sub(followup.event_seq) > max_drift {
                return None;
            }
        }

        let ctx = Self::build_banter_plan_context(
            active,
            &seat_infos,
            &self.seat_generation,
            &self.persona_memory,
            self.banter.previous_match_tail(),
        );
        let job = plan_delayed_followup_job(&ctx, &followup)?;
        self.banter.dispatch_banter_job(job)
    }

    /// Checks whether a `speak: true` candidate line trips the synchronous tiered dedup guard
    /// against the current match's recent public banters and the in-memory previous-match tail.
    fn is_banter_dedup_duplicate(&self, candidate_text: &str) -> bool {
        let current_recent: Vec<&str> = self
            .active_match
            .as_ref()
            .map(|active| {
                active
                    .banter_context
                    .recent_banter_texts(DEDUP_CURRENT_MATCH_WINDOW)
            })
            .unwrap_or_default();
        let prev_tail = self
            .banter
            .previous_match_tail()
            .iter()
            .map(|line| line.text.as_str());
        is_banter_duplicate(candidate_text, current_recent.into_iter().chain(prev_tail))
    }

    /// Updates a seat's stored mood and broadcasts `PersonaMoodUpdated` when it changed.
    fn update_persona_mood_if_changed(
        &mut self,
        seat: Seat,
        persona_id: PersonaId,
        mood: PersonaMood,
    ) -> bool {
        let seat_info = &mut self.seats[seat.index()].info;
        if seat_info.mood == Some(mood) {
            return false;
        }
        seat_info.mood = Some(mood);
        self.broadcast_all(ServerMessage::PersonaMoodUpdated {
            seat,
            persona_id,
            mood,
        });
        true
    }

    pub(crate) fn commit_banter_result(
        &mut self,
        guard: BanterGuard,
        chain: Option<BanterChainContext>,
        result: Result<BanterOutput, LlmError>,
    ) -> BanterCommitOutcome {
        // Release the table-wide slot ONLY if it still matches `guard.job_id`.
        // If this job was already superseded/preempted/cancelled, drop its result without touching newer state.
        if !self.banter.release_active_slot(guard.job_id) {
            if let Ok(output) = result {
                emit_banter_commit_debug_log(
                    guard.seat,
                    guard.persona_id,
                    &output,
                    "dropped_stale",
                );
            }
            return BanterCommitOutcome::default();
        }

        let phase_ok = self.phase == TablePhase::InMatch
            || (guard.allow_finished_phase && self.phase == TablePhase::Finished);
        let match_ok = self
            .active_match
            .as_ref()
            .is_some_and(|active| active.match_id == guard.match_id);

        let mut tts_job = None;
        let mut spoken_for_followup = None;

        match result {
            Err(err) => {
                if phase_ok && match_ok {
                    if let Some(notice) = self.banter.record_llm_failure(&err.to_string()) {
                        self.broadcast_all(notice);
                    }
                }
            }
            Ok(output) => {
                if let Some(notice) = self.banter.record_llm_recovery() {
                    self.broadcast_all(notice);
                }

                if !self.is_banter_guard_fresh(&guard) {
                    emit_banter_commit_debug_log(
                        guard.seat,
                        guard.persona_id,
                        &output,
                        "dropped_stale",
                    );
                } else if !output.speak {
                    let outcome = if self.update_persona_mood_if_changed(
                        guard.seat,
                        guard.persona_id,
                        output.mood,
                    ) {
                        "silent_mood_updated"
                    } else {
                        "silent_noop"
                    };
                    emit_banter_commit_debug_log(guard.seat, guard.persona_id, &output, outcome);
                } else if self.is_banter_dedup_duplicate(&output.text) {
                    // Silent downgrade: preserve mood change if any, skip TableBanter / transcript /
                    // TTS / follow-up chain / LLM retry, and let pending high-priority work drain below.
                    let _ = self.update_persona_mood_if_changed(
                        guard.seat,
                        guard.persona_id,
                        output.mood,
                    );
                    emit_banter_commit_debug_log(
                        guard.seat,
                        guard.persona_id,
                        &output,
                        "dedup_downgraded",
                    );
                } else {
                    emit_banter_commit_debug_log(guard.seat, guard.persona_id, &output, "spoken");

                    let now = tokio::time::Instant::now();
                    let (banter_id, seat_banter_generation) =
                        self.tts.allocate_banter_id(guard.seat);
                    self.cancel_in_flight_tts_for_seat(guard.seat, false);
                    self.seats[guard.seat.index()].info.mood = Some(output.mood);
                    self.broadcast_all(ServerMessage::TableBanter {
                        banter_id: banter_id.clone(),
                        seat: guard.seat,
                        persona_id: guard.persona_id,
                        mood: output.mood,
                        text: output.text.clone(),
                        event_seq: guard.event_seq,
                        reply_to_seat: guard.reply_to_seat,
                    });

                    let seat_infos = self.seat_infos();
                    if let Some(active_mut) = self.active_match.as_mut() {
                        let anchor = format_view_anchor(&active_mut.game.project_view(guard.seat));
                        let speaker_name = seat_display_name(&seat_infos, guard.seat);
                        active_mut.banter_context.record_banter(
                            guard.seat,
                            guard.persona_id,
                            speaker_name,
                            output.mood,
                            output.text.clone(),
                            anchor,
                        );
                    }

                    tts_job = if self.tts.should_dispatch(now) {
                        let deadline_ms = if guard.allow_finished_phase {
                            TTS_SETTLEMENT_DEADLINE_MS
                        } else {
                            TTS_IN_HAND_DEADLINE_MS
                        };
                        let job = PendingTtsJob {
                            guard: TtsGuard {
                                banter_id: banter_id.clone(),
                                match_id: guard.match_id,
                                hand_generation: guard.hand_generation,
                                seat: guard.seat,
                                seat_generation: guard.seat_generation,
                                seat_banter_generation,
                                persona_id: guard.persona_id,
                                allow_finished_phase: guard.allow_finished_phase,
                            },
                            request: TtsSynthesisRequest::new_stream(
                                banter_id,
                                guard.persona_id,
                                output.mood,
                                output.text.clone(),
                                deadline_ms,
                            ),
                            dispatched_at: now,
                            deadline_ms,
                        };
                        self.enqueue_tts_job(job, now)
                    } else {
                        None
                    };

                    spoken_for_followup = Some((output.mood, output.text));
                }
            }
        }

        // Priority: drain pending high-priority trigger FIRST (using the just-updated transcript);
        // only schedule a 1s delayed follow-up when no valid high-priority job takes the slot.
        if let Some(next_job) = self.dequeue_pending_high_priority_banter() {
            return BanterCommitOutcome {
                next_job: Some(next_job),
                followup: None,
                tts_job,
            };
        }

        let seat_infos = self.seat_infos();
        let followup = spoken_for_followup.and_then(|(mood, text)| {
            let chain = chain?;
            let current_seq = self.active_match.as_ref()?.game.seq();
            let mut scheduled = schedule_chain_followup(
                &seat_infos,
                guard,
                mood,
                &text,
                chain,
                current_seq,
                BANTER_CHAIN_REPLY_DELAY,
            )?;
            scheduled.followup_generation = self.banter.arm_delayed_followup();
            Some(scheduled)
        });

        BanterCommitOutcome {
            next_job: None,
            followup,
            tts_job,
        }
    }
}
