//! `TableSession` mandatory `报听` auto-tsumogiri scheduling, eligibility validation,
//! and ticket completion.

use mahjong_core::{PlayerAction, PlayerView, PublicPhase, Seat, Tile};

use crate::ai_pool::ScheduledWork;
use crate::pacing::{baoting_auto_discard_delay, BaotingAutoDiscardTicket};
use crate::protocol::{SeatKind, TablePhase};
use crate::session::TableSession;

impl TableSession {
    /// Returns the sole drawn discard tile when `seat` is locked in `报听` with only
    /// a mandatory auto-tsumogiri (`from_drawn: true`) action available.
    pub(crate) fn baoting_auto_discard_tile(view: &PlayerView, seat: Seat) -> Option<Tile> {
        if !view.seats[seat.index()].is_baoting {
            return None;
        }
        match view.legal_actions.as_slice() {
            [PlayerAction::Discard {
                tile,
                from_drawn: true,
            }] => Some(*tile),
            _ => None,
        }
    }

    pub(crate) fn collect_baoting_auto_discard(&mut self) -> Option<BaotingAutoDiscardTicket> {
        if self.phase != TablePhase::InMatch {
            self.in_flight_auto_discard = None;
            return None;
        }
        let Some(active) = self.active_match.as_ref() else {
            self.in_flight_auto_discard = None;
            return None;
        };
        if active.pending_release.is_some() {
            return None;
        }
        if active.game.project_view(Seat::East).phase != PublicPhase::Playing {
            self.in_flight_auto_discard = None;
            return None;
        }
        let match_id = active.match_id;
        let seq = active.game.seq();

        for seat in Seat::ALL {
            let info = &self.seats[seat.index()].info;
            if info.kind != SeatKind::Human || info.ai_assisted {
                continue;
            }
            let view = active.game.project_view(seat);
            let Some(tile) = Self::baoting_auto_discard_tile(&view, seat) else {
                continue;
            };
            let seat_generation = self.seat_generation[seat.index()];
            if self.in_flight_auto_discard.is_some_and(|existing| {
                existing.match_id == match_id
                    && existing.seq == seq
                    && existing.seat == seat
                    && existing.seat_generation == seat_generation
                    && existing.tile == tile
            }) {
                return None;
            }
            let delay = baoting_auto_discard_delay(self.pacing_mode());
            let ticket = BaotingAutoDiscardTicket {
                match_id,
                seq,
                seat,
                seat_generation,
                tile,
                fire_at: tokio::time::Instant::now() + delay,
            };
            self.in_flight_auto_discard = Some(ticket);
            return Some(ticket);
        }

        self.in_flight_auto_discard = None;
        None
    }

    pub(crate) fn complete_baoting_auto_discard(
        &mut self,
        ticket: BaotingAutoDiscardTicket,
    ) -> ScheduledWork {
        if self.in_flight_auto_discard == Some(ticket) {
            self.in_flight_auto_discard = None;
        }
        if self.phase != TablePhase::InMatch {
            return ScheduledWork::default();
        }
        let info = &self.seats[ticket.seat.index()].info;
        if info.kind != SeatKind::Human
            || info.ai_assisted
            || self.seat_generation[ticket.seat.index()] != ticket.seat_generation
        {
            return ScheduledWork::default();
        }
        let matches_state = self.active_match.as_ref().is_some_and(|active| {
            active.match_id == ticket.match_id
                && active.pending_release.is_none()
                && active.game.seq() == ticket.seq
                && Self::baoting_auto_discard_tile(
                    &active.game.project_view(ticket.seat),
                    ticket.seat,
                ) == Some(ticket.tile)
        });
        if !matches_state {
            return ScheduledWork::default();
        }

        self.apply_match_step(
            ticket.seat,
            PlayerAction::Discard {
                tile: ticket.tile,
                from_drawn: true,
            },
            None,
        );
        self.collect_scheduled_work()
    }
}
