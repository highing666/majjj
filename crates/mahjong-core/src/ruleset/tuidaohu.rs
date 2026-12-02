//! Initial Tuidaohu (`推倒胡`) ruleset implementation.

use crate::protocol::{
    HandOutcome, HandSettlement, KongKind, MatchMode, PlayerAction, RevealedMeld, RuleProfile,
    ScoreItem, TurnSource, WinKind, WinnerSettlement,
};
use crate::ruleset::{
    DiscardReactionContext, EvaluatedWin, HandProgression, HandProgressionInput, ReactionPriority,
    RobKongContext, Ruleset, SettleHandInput, TurnContext, WinEvalInput,
};
use crate::seat::Seat;
use crate::tile::Tile;

/// Standard 4-player classic Tuidaohu ruleset (`推倒胡`, `require_baoting = false`).
#[derive(Debug, Clone, Copy, Default)]
pub struct TuidaohuRuleset;

/// 4-player Tuidaohu ruleset with mandatory `报听` enabled (`require_baoting = true`).
#[derive(Debug, Clone, Copy, Default)]
pub struct TuidaohuBaotingRuleset;

impl Ruleset for TuidaohuRuleset {
    fn profile(&self) -> RuleProfile {
        profile_for(false)
    }

    fn deck(&self) -> Vec<Tile> {
        Tile::standard_deck_136()
    }

    fn legal_turn_actions(&self, ctx: &TurnContext<'_>) -> Vec<PlayerAction> {
        legal_turn_actions_for(false, ctx)
    }

    fn legal_discard_reactions(&self, ctx: &DiscardReactionContext<'_>) -> Vec<PlayerAction> {
        legal_discard_reactions_for(false, ctx)
    }

    fn legal_rob_kong_reactions(&self, ctx: &RobKongContext<'_>) -> Vec<PlayerAction> {
        legal_rob_kong_reactions_for(false, ctx)
    }

    fn reaction_priority(&self, action: &PlayerAction) -> ReactionPriority {
        tuidaohu_reaction_priority(action)
    }

    fn evaluate_win(&self, input: &WinEvalInput<'_>) -> Option<EvaluatedWin> {
        evaluate_tuidaohu_win(input)
    }

    fn kong_score_deltas(&self, kind: KongKind, actor: Seat, from_seat: Option<Seat>) -> [i32; 4] {
        tuidaohu_kong_score_deltas(kind, actor, from_seat)
    }

    fn settle_hand(&self, input: SettleHandInput) -> HandSettlement {
        tuidaohu_settle_hand(input)
    }

    fn advance_hand(&self, input: HandProgressionInput<'_>) -> HandProgression {
        tuidaohu_advance_hand(input)
    }
}

impl Ruleset for TuidaohuBaotingRuleset {
    fn profile(&self) -> RuleProfile {
        profile_for(true)
    }

    fn deck(&self) -> Vec<Tile> {
        Tile::standard_deck_136()
    }

    fn legal_turn_actions(&self, ctx: &TurnContext<'_>) -> Vec<PlayerAction> {
        legal_turn_actions_for(true, ctx)
    }

    fn legal_discard_reactions(&self, ctx: &DiscardReactionContext<'_>) -> Vec<PlayerAction> {
        legal_discard_reactions_for(true, ctx)
    }

    fn legal_rob_kong_reactions(&self, ctx: &RobKongContext<'_>) -> Vec<PlayerAction> {
        legal_rob_kong_reactions_for(true, ctx)
    }

    fn reaction_priority(&self, action: &PlayerAction) -> ReactionPriority {
        tuidaohu_reaction_priority(action)
    }

    fn evaluate_win(&self, input: &WinEvalInput<'_>) -> Option<EvaluatedWin> {
        evaluate_tuidaohu_win(input)
    }

    fn kong_score_deltas(&self, kind: KongKind, actor: Seat, from_seat: Option<Seat>) -> [i32; 4] {
        tuidaohu_kong_score_deltas(kind, actor, from_seat)
    }

    fn settle_hand(&self, input: SettleHandInput) -> HandSettlement {
        tuidaohu_settle_hand(input)
    }

    fn advance_hand(&self, input: HandProgressionInput<'_>) -> HandProgression {
        tuidaohu_advance_hand(input)
    }
}

const TUIDAOHU_FAN_CAP: u8 = 4;
const TUIDAOHU_ALLOW_QUAD_SEVEN_PAIRS: bool = true;

fn profile_for(require_baoting: bool) -> RuleProfile {
    RuleProfile {
        name: "Tuidaohu".to_string(),
        allow_chi: false,
        allow_four_of_kind_seven_pairs: TUIDAOHU_ALLOW_QUAD_SEVEN_PAIRS,
        allow_multi_ron: true,
        require_baoting,
        fan_cap: TUIDAOHU_FAN_CAP,
        wall_size: Tile::DECK_SIZE as u8,
        dead_wall_size: 0,
        starting_scores_east_only: [100; 4],
        starting_scores_free_table: [0; 4],
    }
}

fn legal_turn_actions_for(require_baoting: bool, ctx: &TurnContext<'_>) -> Vec<PlayerAction> {
    let mut actions = Vec::new();
    let tsumo_allowed_by_baoting =
        !require_baoting || ctx.is_baoting || ctx.source == TurnSource::InitialDealer;
    let can_tsumo = tsumo_allowed_by_baoting
        && matches!(
            ctx.source,
            TurnSource::InitialDealer | TurnSource::NormalDraw | TurnSource::ReplacementDraw
        )
        && evaluate_tuidaohu_win(&WinEvalInput {
            closed_tiles: ctx.closed_tiles,
            extra_tile: ctx.drawn_tile,
            melds: ctx.melds,
            win_kind: WinKind::Tsumo,
            turn_source: Some(ctx.source),
            wall_remaining: ctx.wall_remaining,
        })
        .is_some();
    if can_tsumo {
        actions.push(PlayerAction::Tsumo);
    }

    if require_baoting && ctx.is_baoting {
        if ctx.wall_remaining > 0 {
            if let Some(drawn) = ctx.drawn_tile {
                if can_baoting_concealed_kong(ctx.closed_tiles, drawn, ctx.melds) {
                    actions.push(PlayerAction::ConcealedKong { tile: drawn });
                }
            }
        }
        if let Some(drawn) = ctx.drawn_tile {
            actions.push(PlayerAction::Discard {
                tile: drawn,
                from_drawn: true,
            });
        }
        return actions;
    }

    let mut counts = [0u8; Tile::COUNT];
    for &tile in ctx.closed_tiles {
        counts[tile.index()] += 1;
    }
    if let Some(drawn) = ctx.drawn_tile {
        counts[drawn.index()] += 1;
    }

    if ctx.wall_remaining > 0 {
        for (idx, &count) in counts.iter().enumerate() {
            if count == 4 {
                let tile = Tile::new(idx as u8).expect("index bounded by Tile::COUNT");
                actions.push(PlayerAction::ConcealedKong { tile });
            }
        }
        for (idx, &count) in counts.iter().enumerate() {
            if count >= 1
                && ctx
                    .melds
                    .iter()
                    .any(|m| matches!(m, RevealedMeld::Pon { tile, .. } if tile.index() == idx))
            {
                let tile = Tile::new(idx as u8).expect("index bounded by Tile::COUNT");
                actions.push(PlayerAction::AddedKong { tile });
            }
        }
    }

    let mut last_seen: Option<Tile> = None;
    for &tile in ctx.closed_tiles {
        if last_seen != Some(tile) {
            actions.push(PlayerAction::Discard {
                tile,
                from_drawn: false,
            });
            last_seen = Some(tile);
        }
    }
    if let Some(drawn) = ctx.drawn_tile {
        actions.push(PlayerAction::Discard {
            tile: drawn,
            from_drawn: true,
        });
    }

    if require_baoting {
        let mut meld_counts = [0u8; Tile::COUNT];
        for meld in ctx.melds {
            add_meld_counts(meld, &mut meld_counts);
        }
        let mut total_counts = counts;
        for (total, &meld_count) in total_counts.iter_mut().zip(meld_counts.iter()) {
            *total += meld_count;
        }
        let mut can_baoting = [false; Tile::COUNT];
        for idx in 0..Tile::COUNT {
            if counts[idx] == 0 {
                continue;
            }
            counts[idx] -= 1;
            total_counts[idx] -= 1;
            can_baoting[idx] = winning_wait_mask(&mut counts, &total_counts, ctx.melds.len()) != 0;
            counts[idx] += 1;
            total_counts[idx] += 1;
        }

        let mut last_baoting: Option<Tile> = None;
        for &tile in ctx.closed_tiles {
            if last_baoting != Some(tile) {
                if can_baoting[tile.index()] {
                    actions.push(PlayerAction::DeclareBaoting {
                        tile,
                        from_drawn: false,
                    });
                }
                last_baoting = Some(tile);
            }
        }
        if let Some(drawn) = ctx.drawn_tile {
            if can_baoting[drawn.index()] {
                actions.push(PlayerAction::DeclareBaoting {
                    tile: drawn,
                    from_drawn: true,
                });
            }
        }
    }

    actions
}

fn can_baoting_concealed_kong(closed_tiles: &[Tile], drawn: Tile, melds: &[RevealedMeld]) -> bool {
    if melds.len() >= 4 {
        return false;
    }
    let mut closed_counts = [0u8; Tile::COUNT];
    for &tile in closed_tiles {
        closed_counts[tile.index()] += 1;
    }
    if closed_counts[drawn.index()] != 3 {
        return false;
    }
    let mut meld_counts = [0u8; Tile::COUNT];
    for meld in melds {
        add_meld_counts(meld, &mut meld_counts);
    }
    let mut before_total = closed_counts;
    for (total, &mc) in before_total.iter_mut().zip(meld_counts.iter()) {
        *total += mc;
    }
    if before_total[drawn.index()] != 3 {
        return false;
    }

    let waits_before = winning_wait_mask(&mut closed_counts, &before_total, melds.len());
    if waits_before == 0 {
        return false;
    }

    let mut after_closed = closed_counts;
    after_closed[drawn.index()] -= 3;
    let mut after_total = before_total;
    after_total[drawn.index()] = 4;
    let waits_after = winning_wait_mask(&mut after_closed, &after_total, melds.len() + 1);
    waits_after == waits_before
}

fn winning_wait_mask(
    closed_counts: &mut [u8; Tile::COUNT],
    total_counts: &[u8; Tile::COUNT],
    melds_len: usize,
) -> u64 {
    if melds_len > 4 {
        return 0;
    }
    let expected_closed = (4 - melds_len) * 3 + 1;
    let actual_closed: usize = closed_counts.iter().map(|&c| usize::from(c)).sum();
    if actual_closed != expected_closed {
        return 0;
    }
    if total_counts.iter().any(|&c| c > 4) {
        return 0;
    }

    let mut mask = 0u64;
    for idx in 0..Tile::COUNT {
        if total_counts[idx] >= 4 {
            continue;
        }
        closed_counts[idx] += 1;
        let wins = (melds_len == 0
            && (is_thirteen_orphans(closed_counts)
                || check_seven_pairs(closed_counts, TUIDAOHU_ALLOW_QUAD_SEVEN_PAIRS).is_some()))
            || has_standard_decomposition(closed_counts);
        closed_counts[idx] -= 1;
        if wins {
            mask |= 1u64 << idx;
        }
    }
    mask
}

fn legal_discard_reactions_for(
    require_baoting: bool,
    ctx: &DiscardReactionContext<'_>,
) -> Vec<PlayerAction> {
    if ctx.actor == ctx.discarder {
        return Vec::new();
    }

    let mut actions = Vec::new();
    let ron_allowed_by_baoting = !require_baoting || ctx.is_baoting;
    if ron_allowed_by_baoting
        && !ctx.passed_hu_lock
        && evaluate_tuidaohu_win(&WinEvalInput {
            closed_tiles: ctx.closed_tiles,
            extra_tile: Some(ctx.tile),
            melds: ctx.melds,
            win_kind: WinKind::Ron,
            turn_source: None,
            wall_remaining: ctx.wall_remaining,
        })
        .is_some()
    {
        actions.push(PlayerAction::Ron { tile: ctx.tile });
    }

    if !(require_baoting && ctx.is_baoting) {
        let matching_count = ctx.closed_tiles.iter().filter(|&&t| t == ctx.tile).count();
        if ctx.wall_remaining > 0 && !ctx.passed_pon_locked && matching_count >= 2 {
            actions.push(PlayerAction::Pon { tile: ctx.tile });
        }
        if ctx.wall_remaining > 0 && matching_count >= 3 {
            actions.push(PlayerAction::ExposedKong { tile: ctx.tile });
        }
    }

    actions
}

fn legal_rob_kong_reactions_for(
    require_baoting: bool,
    ctx: &RobKongContext<'_>,
) -> Vec<PlayerAction> {
    if ctx.actor == ctx.kong_actor || ctx.passed_hu_lock || (require_baoting && !ctx.is_baoting) {
        return Vec::new();
    }
    if evaluate_tuidaohu_win(&WinEvalInput {
        closed_tiles: ctx.closed_tiles,
        extra_tile: Some(ctx.tile),
        melds: ctx.melds,
        win_kind: WinKind::RobKongHu,
        turn_source: None,
        wall_remaining: ctx.wall_remaining,
    })
    .is_some()
    {
        vec![PlayerAction::RobKongHu { tile: ctx.tile }]
    } else {
        Vec::new()
    }
}

fn tuidaohu_reaction_priority(action: &PlayerAction) -> ReactionPriority {
    match action {
        PlayerAction::Tsumo | PlayerAction::Ron { .. } | PlayerAction::RobKongHu { .. } => {
            ReactionPriority::Hu
        }
        PlayerAction::Pon { .. } | PlayerAction::ExposedKong { .. } => ReactionPriority::PonOrKong,
        PlayerAction::Chi { .. } => ReactionPriority::Chi,
        _ => ReactionPriority::Pass,
    }
}

fn evaluate_tuidaohu_win(input: &WinEvalInput<'_>) -> Option<EvaluatedWin> {
    if input.melds.len() > 4 {
        return None;
    }
    let expected_closed = (4 - input.melds.len()) * 3 + 2;
    let actual_closed = input.closed_tiles.len() + usize::from(input.extra_tile.is_some());
    if actual_closed != expected_closed {
        return None;
    }

    let mut closed_counts = [0u8; Tile::COUNT];
    for &tile in input.closed_tiles {
        closed_counts[tile.index()] += 1;
    }
    if let Some(extra) = input.extra_tile {
        closed_counts[extra.index()] += 1;
    }

    let mut total_counts = closed_counts;
    for meld in input.melds {
        add_meld_counts(meld, &mut total_counts);
    }
    if total_counts.iter().any(|&c| c > 4) {
        return None;
    }

    let fan_cap = TUIDAOHU_FAN_CAP;
    let mut best: Option<CandidateEval> = None;

    if input.melds.is_empty() {
        if is_thirteen_orphans(&closed_counts) {
            let mut items = vec![score_item("thirteen_orphans", "十三幺", 4)];
            append_situational_items(input, &mut items);
            best = pick_best(best, finalize_candidate(items, fan_cap));
        }
        if let Some(has_quad) = check_seven_pairs(&closed_counts, TUIDAOHU_ALLOW_QUAD_SEVEN_PAIRS) {
            let mut items = Vec::new();
            append_flush_item(&total_counts, &mut items);
            if has_quad {
                items.push(score_item("luxury_seven_pairs", "豪华七对", 2));
            } else {
                items.push(score_item("seven_pairs", "七对", 1));
            }
            append_situational_items(input, &mut items);
            best = pick_best(best, finalize_candidate(items, fan_cap));
        }
    }

    let (has_standard, has_all_pungs_closed) = analyze_standard_decompositions(&mut closed_counts);
    if has_standard {
        let is_all_pungs = input.melds.iter().all(meld_is_pung_or_kong) && has_all_pungs_closed;
        let is_menqing = input.melds.iter().all(meld_keeps_menqing);

        let mut items = Vec::new();
        append_flush_item(&total_counts, &mut items);
        if is_all_pungs {
            items.push(score_item("all_pungs", "碰碰胡", 1));
        }
        if is_menqing {
            items.push(score_item("menqing", "门前清", 1));
        }
        append_situational_items(input, &mut items);
        if items.is_empty() {
            items.push(score_item("basic_hu", "基本胡", 0));
        }
        best = pick_best(best, finalize_candidate(items, fan_cap));
    }

    best.map(|cand| cand.evaluated)
}

fn tuidaohu_kong_score_deltas(kind: KongKind, actor: Seat, from_seat: Option<Seat>) -> [i32; 4] {
    let mut deltas = [0i32; 4];
    match kind {
        KongKind::ExposedKong => {
            if let Some(payer) = from_seat {
                deltas[actor.index()] += 2;
                deltas[payer.index()] -= 2;
            }
        }
        KongKind::AddedKong => {
            for seat in Seat::ALL {
                if seat != actor {
                    deltas[seat.index()] -= 1;
                    deltas[actor.index()] += 1;
                }
            }
        }
        KongKind::ConcealedKong => {
            for seat in Seat::ALL {
                if seat != actor {
                    deltas[seat.index()] -= 2;
                    deltas[actor.index()] += 2;
                }
            }
        }
    }
    deltas
}

fn tuidaohu_settle_hand(input: SettleHandInput) -> HandSettlement {
    let mut score_deltas = [0i32; 4];
    for transfer in &input.kong_transfers {
        for (idx, delta) in transfer.score_deltas.iter().enumerate() {
            score_deltas[idx] += delta;
        }
    }

    let outcome = match input.win_details {
        None => HandOutcome::DrawGame,
        Some(details) => {
            let mut winners = Vec::with_capacity(details.winners.len());
            for candidate in details.winners {
                match candidate.win_kind {
                    WinKind::Tsumo => {
                        for seat in Seat::ALL {
                            if seat != candidate.seat {
                                score_deltas[seat.index()] -= candidate.evaluated.base_points;
                                score_deltas[candidate.seat.index()] +=
                                    candidate.evaluated.base_points;
                            }
                        }
                    }
                    WinKind::Ron | WinKind::RobKongHu => {
                        if let Some(payer) = details.discarder {
                            score_deltas[payer.index()] -= candidate.evaluated.base_points;
                            score_deltas[candidate.seat.index()] += candidate.evaluated.base_points;
                        }
                    }
                }
                winners.push(WinnerSettlement {
                    seat: candidate.seat,
                    win_kind: candidate.win_kind,
                    items: candidate.evaluated.items,
                    total_fan: candidate.evaluated.total_fan,
                    base_points: candidate.evaluated.base_points,
                });
            }
            HandOutcome::Win {
                winners,
                discarder: details.discarder,
                winning_tile: details.winning_tile,
            }
        }
    };

    let mut new_scores = input.current_scores;
    for (score, delta) in new_scores.iter_mut().zip(score_deltas.iter()) {
        *score += delta;
    }

    HandSettlement {
        wind_round: input.wind_round,
        hand_number: input.hand_number,
        dealer_streak: input.dealer_streak,
        dealer: input.dealer,
        outcome,
        kong_transfers: input.kong_transfers,
        score_deltas,
        new_scores,
        revealed_hands: input.revealed_hands,
    }
}

fn tuidaohu_advance_hand(input: HandProgressionInput<'_>) -> HandProgression {
    let dealer_won = match input.outcome {
        HandOutcome::Win { winners, .. } => winners.iter().any(|w| w.seat == input.dealer),
        HandOutcome::DrawGame => false,
    };

    if dealer_won {
        return HandProgression::NextHand {
            wind_round: input.wind_round,
            hand_number: input.hand_number,
            dealer_streak: input.dealer_streak + 1,
            dealer: input.dealer,
        };
    }

    if input.hand_number >= 4 {
        return match input.mode {
            MatchMode::EastOnly => HandProgression::FinishMatch,
            MatchMode::FreeTable => HandProgression::NextHand {
                wind_round: input.wind_round.next(),
                hand_number: 1,
                dealer_streak: 0,
                dealer: input.dealer.next(),
            },
        };
    }

    HandProgression::NextHand {
        wind_round: input.wind_round,
        hand_number: input.hand_number + 1,
        dealer_streak: 0,
        dealer: input.dealer.next(),
    }
}

struct CandidateEval {
    evaluated: EvaluatedWin,
    raw_fan: u16,
}

fn finalize_candidate(items: Vec<ScoreItem>, fan_cap: u8) -> CandidateEval {
    let raw_fan: u16 = items.iter().map(|item| u16::from(item.fan)).sum();
    let total_fan = raw_fan.min(u16::from(fan_cap)) as u8;
    let base_points = 1i32 << total_fan;
    CandidateEval {
        evaluated: EvaluatedWin {
            items,
            total_fan,
            base_points,
        },
        raw_fan,
    }
}

fn pick_best(best: Option<CandidateEval>, candidate: CandidateEval) -> Option<CandidateEval> {
    match best {
        None => Some(candidate),
        Some(prev) => {
            if (candidate.evaluated.total_fan, candidate.raw_fan)
                > (prev.evaluated.total_fan, prev.raw_fan)
            {
                Some(candidate)
            } else {
                Some(prev)
            }
        }
    }
}

fn is_thirteen_orphans(counts: &[u8; Tile::COUNT]) -> bool {
    counts.iter().enumerate().all(|(idx, &count)| {
        let tile = Tile::new(idx as u8).expect("index bounded by Tile::COUNT");
        if tile.is_terminal_or_honor() {
            count >= 1
        } else {
            count == 0
        }
    })
}

fn check_seven_pairs(counts: &[u8; Tile::COUNT], allow_quad: bool) -> Option<bool> {
    let mut has_quad = false;
    for &c in counts {
        match c {
            0 | 2 => {}
            4 if allow_quad => has_quad = true,
            _ => return None,
        }
    }
    Some(has_quad)
}

fn score_item(code: &str, label: &str, fan: u8) -> ScoreItem {
    ScoreItem {
        code: code.to_string(),
        label: label.to_string(),
        fan,
    }
}

fn add_meld_counts(meld: &RevealedMeld, counts: &mut [u8; Tile::COUNT]) {
    match *meld {
        RevealedMeld::Pon { tile, .. } => counts[tile.index()] += 3,
        RevealedMeld::ExposedKong { tile, .. }
        | RevealedMeld::AddedKong { tile, .. }
        | RevealedMeld::ConcealedKong { tile, .. } => counts[tile.index()] += 4,
        RevealedMeld::Chi { tiles, .. } => {
            for tile in tiles {
                counts[tile.index()] += 1;
            }
        }
    }
}

fn meld_is_pung_or_kong(meld: &RevealedMeld) -> bool {
    matches!(
        meld,
        RevealedMeld::Pon { .. }
            | RevealedMeld::ExposedKong { .. }
            | RevealedMeld::AddedKong { .. }
            | RevealedMeld::ConcealedKong { .. }
    )
}

fn meld_keeps_menqing(meld: &RevealedMeld) -> bool {
    matches!(meld, RevealedMeld::ConcealedKong { .. })
}

fn append_flush_item(total_counts: &[u8; Tile::COUNT], items: &mut Vec<ScoreItem>) {
    let has_man = total_counts[0..9].iter().any(|&c| c > 0);
    let has_bamboo = total_counts[9..18].iter().any(|&c| c > 0);
    let has_dot = total_counts[18..27].iter().any(|&c| c > 0);
    let has_honor = total_counts[27..Tile::COUNT].iter().any(|&c| c > 0);
    let number_suits = u8::from(has_man) + u8::from(has_bamboo) + u8::from(has_dot);

    if number_suits == 0 && has_honor {
        items.push(score_item("all_honors", "字一色", 4));
    } else if number_suits == 1 && !has_honor {
        items.push(score_item("full_flush", "清一色", 2));
    } else if number_suits == 1 && has_honor {
        items.push(score_item("half_flush", "混一色", 1));
    }
}

fn append_situational_items(input: &WinEvalInput<'_>, items: &mut Vec<ScoreItem>) {
    if input.win_kind == WinKind::Tsumo && input.turn_source == Some(TurnSource::ReplacementDraw) {
        items.push(score_item("self_draw_after_kong", "杠上开花", 1));
    }
    if input.win_kind == WinKind::RobKongHu {
        items.push(score_item("rob_kong_hu", "抢杠胡", 1));
    }
    if input.win_kind == WinKind::Tsumo
        && input.wall_remaining == 0
        && matches!(
            input.turn_source,
            Some(TurnSource::NormalDraw | TurnSource::ReplacementDraw)
        )
    {
        items.push(score_item("last_tile_tsumo", "海底捞月", 1));
    }
    if input.win_kind == WinKind::Ron && input.wall_remaining == 0 {
        items.push(score_item("last_tile_ron", "河底捞鱼", 1));
    }
}

fn analyze_standard_decompositions(counts: &mut [u8; Tile::COUNT]) -> (bool, bool) {
    let mut found_any = false;
    let mut found_all_pungs = false;

    for pair_idx in 0..Tile::COUNT {
        if counts[pair_idx] >= 2 {
            counts[pair_idx] -= 2;
            partition_melds(counts, true, &mut found_any, &mut found_all_pungs);
            counts[pair_idx] += 2;
        }
    }

    (found_any, found_all_pungs)
}

fn partition_melds(
    counts: &mut [u8; Tile::COUNT],
    all_triplets_so_far: bool,
    found_any: &mut bool,
    found_all_pungs: &mut bool,
) {
    let Some(first) = counts.iter().position(|&c| c > 0) else {
        *found_any = true;
        if all_triplets_so_far {
            *found_all_pungs = true;
        }
        return;
    };

    if counts[first] >= 3 {
        counts[first] -= 3;
        partition_melds(counts, all_triplets_so_far, found_any, found_all_pungs);
        counts[first] += 3;
    }

    if first < 27 && first % 9 <= 6 && counts[first + 1] > 0 && counts[first + 2] > 0 {
        counts[first] -= 1;
        counts[first + 1] -= 1;
        counts[first + 2] -= 1;
        partition_melds(counts, false, found_any, found_all_pungs);
        counts[first] += 1;
        counts[first + 1] += 1;
        counts[first + 2] += 1;
    }
}

/// Fast zero-allocation early-exit standard hand check for hot wait-mask generation
/// (kept separate from `analyze_standard_decompositions`, which exhaustively searches for all-pungs).
fn has_standard_decomposition(counts: &mut [u8; Tile::COUNT]) -> bool {
    for pair_idx in 0..Tile::COUNT {
        if counts[pair_idx] >= 2 {
            counts[pair_idx] -= 2;
            let ok = can_partition_melds(counts);
            counts[pair_idx] += 2;
            if ok {
                return true;
            }
        }
    }
    false
}

fn can_partition_melds(counts: &mut [u8; Tile::COUNT]) -> bool {
    let Some(first) = counts.iter().position(|&c| c > 0) else {
        return true;
    };

    if counts[first] >= 3 {
        counts[first] -= 3;
        let ok = can_partition_melds(counts);
        counts[first] += 3;
        if ok {
            return true;
        }
    }

    if first < 27 && first % 9 <= 6 && counts[first + 1] > 0 && counts[first + 2] > 0 {
        counts[first] -= 1;
        counts[first + 1] -= 1;
        counts[first + 2] -= 1;
        let ok = can_partition_melds(counts);
        counts[first] += 1;
        counts[first + 1] += 1;
        counts[first + 2] += 1;
        if ok {
            return true;
        }
    }

    false
}
