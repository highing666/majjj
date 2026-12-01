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
                        style: AiStyle::AggressiveFast,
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
        baoting_count > 0,
        "bots should declare baoting during baoting-enabled EastOnly matches"
    );
}
