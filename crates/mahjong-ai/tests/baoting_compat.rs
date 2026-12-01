use mahjong_ai::eval::{run_duplicate_matchup, EvalConfig, EvalStrategy};
use mahjong_ai::{
    decide, AiDifficulty, AiStyle, DecisionBudget, DecisionContext, RandomBot, TileEfficiencyBot,
};
use mahjong_core::{
    project_view, AnyRuleset, Match, MatchMode, PlayerAction, PublicPhase, Seat, SeededWallProvider,
};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[test]
fn all_ai_bots_play_legal_panic_free_baoting_matches() {
    let mut baoting_count = 0usize;
    let mut locked_turns_checked = 0usize;
    let mut actions_count = 0usize;

    for (seed_offset, mode_kind) in [(1u64, 0u8), (2, 1), (3, 2), (4, 3)] {
        let mut game = Match::new(
            MatchMode::EastOnly,
            AnyRuleset::tuidaohu(true),
            SeededWallProvider::new(0xBA07_0000 + seed_offset),
        )
        .unwrap();
        let mut rng = ChaCha8Rng::seed_from_u64(0xA1_BA07 + seed_offset);

        loop {
            let views = Seat::ALL.map(|s| project_view(&game, s));
            if views[0].phase == PublicPhase::MatchFinished {
                break;
            }
            let (seat, view) = Seat::ALL
                .into_iter()
                .zip(views.iter())
                .find(|(_, v)| !v.legal_actions.is_empty())
                .expect("non-finished match must have at least one legal action");

            let action = match mode_kind {
                0 => RandomBot::decide(view, &mut rng),
                1 => TileEfficiencyBot::decide(view, &mut rng),
                2 => decide(
                    view,
                    &DecisionContext {
                        difficulty: AiDifficulty::Intermediate,
                        style: AiStyle::Balanced,
                        budget: DecisionBudget::Deterministic { max_samples: 32 },
                    },
                    &mut rng,
                ),
                _ => decide(
                    view,
                    &DecisionContext {
                        difficulty: AiDifficulty::Strong,
                        style: AiStyle::Balanced,
                        budget: DecisionBudget::Deterministic { max_samples: 32 },
                    },
                    &mut rng,
                ),
            };
            assert!(
                view.legal_actions.contains(&action),
                "mode {mode_kind} returned illegal action {action:?} not in {:?}",
                view.legal_actions
            );
            if view.phase == PublicPhase::Playing && view.seats[seat.index()].is_baoting {
                locked_turns_checked += 1;
                assert!(
                    matches!(
                        action,
                        PlayerAction::Tsumo
                            | PlayerAction::Ron { .. }
                            | PlayerAction::RobKongHu { .. }
                            | PlayerAction::Pass
                            | PlayerAction::Discard {
                                from_drawn: true,
                                ..
                            }
                            | PlayerAction::ConcealedKong { .. }
                    ),
                    "mode {mode_kind} emitted non-locked action {action:?} while baoting"
                );
            }
            if matches!(action, PlayerAction::DeclareBaoting { .. }) {
                baoting_count += 1;
            }
            game.apply_action(seat, action)
                .expect("legal AI action must apply cleanly");
            actions_count += 1;
        }
    }

    assert!(actions_count > 100);
    assert!(
        baoting_count > 0 && locked_turns_checked > 0,
        "bots should declare baoting and play locked turns during baoting EastOnly matches"
    );
}

#[test]
fn baoting_duplicate_self_play_is_deterministic_and_preserves_strength_gradient() {
    let budget = DecisionBudget::Deterministic { max_samples: 32 };
    let cfg_inter = EvalConfig {
        candidate: EvalStrategy::Intermediate,
        opponent: EvalStrategy::TileEfficiency,
        groups: 20,
        seed: 2026,
        threads: 4,
        budget,
        require_baoting: true,
    };
    let cfg_strong = EvalConfig {
        candidate: EvalStrategy::Strong,
        ..cfg_inter
    };
    let cfg_strong_t1 = EvalConfig {
        threads: 1,
        groups: 5,
        ..cfg_strong
    };
    let cfg_strong_t4 = EvalConfig {
        threads: 4,
        ..cfg_strong_t1
    };

    let rep_inter = run_duplicate_matchup(&cfg_inter).expect("Intermediate baoting eval succeeds");
    let rep_strong = run_duplicate_matchup(&cfg_strong).expect("Strong baoting eval succeeds");
    assert!(rep_inter.require_baoting);
    assert!(rep_strong.require_baoting);
    assert!(
        rep_strong.mean_net_score >= rep_inter.mean_net_score,
        "expected Intermediate ({:+.4}) <= Strong ({:+.4}) under mandatory baoting",
        rep_inter.mean_net_score,
        rep_strong.mean_net_score
    );
    assert!(
        rep_strong.mean_net_score > 0.0,
        "Strong should beat TileEfficiency under mandatory baoting, got {:+.4}",
        rep_strong.mean_net_score
    );
    assert!(
        rep_strong.deal_in_rate <= rep_inter.deal_in_rate + 0.02,
        "Strong deal-in rate ({:.2}%) should stay disciplined vs Intermediate ({:.2}%)",
        rep_strong.deal_in_rate * 100.0,
        rep_inter.deal_in_rate * 100.0
    );

    let rep_t1 = run_duplicate_matchup(&cfg_strong_t1).expect("baoting t1 succeeds");
    let rep_t4 = run_duplicate_matchup(&cfg_strong_t4).expect("baoting t4 succeeds");
    assert_eq!(
        rep_t1.mean_net_score.to_bits(),
        rep_t4.mean_net_score.to_bits(),
        "baoting duplicate eval must be bit-exact across 1 vs 4 threads"
    );
}
