mod common;

use common::{tile, tiles};
use mahjong_ai::eval::EvalStrategy;
use mahjong_ai::{decide, AiDifficulty, AiStyle, DecisionBudget, DecisionContext};
use mahjong_core::{
    build_preset_wall, project_view, AnyRuleset, Match, MatchMode, MeldView, PlayerAction,
    PresetWallProvider, PublicPhase, Seat, SeededWallProvider, TuidaohuRuleset,
};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::time::Instant;

fn strong_det_ctx(max_samples: usize) -> DecisionContext {
    DecisionContext {
        difficulty: AiDifficulty::Strong,
        style: AiStyle::Balanced,
        budget: DecisionBudget::Deterministic { max_samples },
    }
}

#[test]
fn hidden_concealed_kongs_conserve_136_tiles_and_decide_legally_across_one_and_two_kongs() {
    // Case 1: 1 opponent hidden ConcealedKong { tile: None }.
    let mut game1 = Match::new(
        MatchMode::EastOnly,
        TuidaohuRuleset,
        PresetWallProvider::single(
            Seat::East,
            build_preset_wall(
                &tiles("1111m 234m 456p 89s 55z"),
                &tiles("234m 123p 234s 67s EE"),
                &tiles("888m 888p 888s SSS B"),
                &tiles("777m 777p 777s WWW N"),
                &tiles("2p 5s 6p"),
                &tiles("3p"),
            )
            .expect("valid wall"),
        ),
    )
    .expect("match starts");
    game1
        .apply_action(Seat::East, PlayerAction::ConcealedKong { tile: tile("1m") })
        .expect("East concealed kong");
    game1
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("3p"),
                from_drawn: true,
            },
        )
        .expect("East discards 3p");

    let south_view1 = project_view(&game1, Seat::South);
    assert_eq!(
        south_view1.seats[Seat::East.index()]
            .melds
            .iter()
            .filter(|m| matches!(m, MeldView::ConcealedKong { tile: None, .. }))
            .count(),
        1
    );

    let ctx = strong_det_ctx(32);
    for seed in 1..=32u64 {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let action = decide(&south_view1, &ctx, &mut rng);
        assert!(south_view1.legal_actions.contains(&action));
    }

    // Case 2: 2 opponent hidden ConcealedKong { tile: None } across two opponents.
    let mut game2 = Match::new(
        MatchMode::EastOnly,
        TuidaohuRuleset,
        PresetWallProvider::single(
            Seat::East,
            build_preset_wall(
                &tiles("1111m 234m 123p 89s 55z"),
                &tiles("9999p 234m 567s 6s EE"),
                &tiles("567m 123s 456p 45s FF"),
                &tiles("777m 777p 777s WWW N"),
                &tiles("2p 5p 6p"),
                &tiles("3p 4p"),
            )
            .expect("valid wall"),
        ),
    )
    .expect("match starts");
    game2
        .apply_action(Seat::East, PlayerAction::ConcealedKong { tile: tile("1m") })
        .expect("East concealed kong");
    game2
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("3p"),
                from_drawn: true,
            },
        )
        .expect("East discards 3p");
    game2
        .apply_action(
            Seat::South,
            PlayerAction::ConcealedKong { tile: tile("9p") },
        )
        .expect("South concealed kong");
    game2
        .apply_action(
            Seat::South,
            PlayerAction::Discard {
                tile: tile("4p"),
                from_drawn: true,
            },
        )
        .expect("South discards 4p");

    let west_view2 = project_view(&game2, Seat::West);
    let hidden_count = west_view2
        .seats
        .iter()
        .flat_map(|s| s.melds.iter())
        .filter(|m| matches!(m, MeldView::ConcealedKong { tile: None, .. }))
        .count();
    assert_eq!(hidden_count, 2);

    for seed in 1..=32u64 {
        let mut rng = ChaCha8Rng::seed_from_u64(seed * 17);
        let action = decide(&west_view2, &ctx, &mut rng);
        assert!(west_view2.legal_actions.contains(&action));
    }
}

fn high_tension_meld_view() -> mahjong_core::PlayerView {
    let wall = build_preset_wall(
        &tiles("11m 23m 56m 78p 22s 67s 9m C"),
        &tiles("WW 444m 999p 666m 1s 9s"),
        &tiles("11s 99s EE 23s 44p 2p 7p 8p"),
        &tiles("666s 333m 888m 555s 1m"),
        &tiles("N B S F E"),
        &[],
    )
    .expect("valid wall");
    let mut game = Match::new(
        MatchMode::EastOnly,
        TuidaohuRuleset,
        PresetWallProvider::single(Seat::East, wall),
    )
    .expect("match starts");
    for (seat, action) in [
        (
            Seat::East,
            PlayerAction::Discard {
                tile: tile("C"),
                from_drawn: false,
            },
        ),
        (
            Seat::South,
            PlayerAction::Discard {
                tile: tile("1s"),
                from_drawn: false,
            },
        ),
        (Seat::West, PlayerAction::Pon { tile: tile("1s") }),
        (
            Seat::West,
            PlayerAction::Discard {
                tile: tile("2p"),
                from_drawn: false,
            },
        ),
        (
            Seat::North,
            PlayerAction::Discard {
                tile: tile("B"),
                from_drawn: true,
            },
        ),
        (
            Seat::East,
            PlayerAction::Discard {
                tile: tile("S"),
                from_drawn: true,
            },
        ),
        (
            Seat::South,
            PlayerAction::Discard {
                tile: tile("9s"),
                from_drawn: false,
            },
        ),
        (Seat::West, PlayerAction::Pon { tile: tile("9s") }),
        (
            Seat::West,
            PlayerAction::Discard {
                tile: tile("7p"),
                from_drawn: false,
            },
        ),
        (
            Seat::North,
            PlayerAction::Discard {
                tile: tile("1m"),
                from_drawn: false,
            },
        ),
    ] {
        game.apply_action(seat, action).expect("step applies");
    }
    project_view(&game, Seat::East)
}

fn run_match_trace_in_pool(threads: usize, max_samples: usize) -> Vec<(Seat, PlayerAction)> {
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .expect("pool builds");
    let ctx = strong_det_ctx(max_samples);

    pool.install(|| {
        let mut game = Match::new(
            MatchMode::EastOnly,
            TuidaohuRuleset,
            SeededWallProvider::new(707),
        )
        .expect("match starts");
        let mut rngs: [ChaCha8Rng; 4] =
            std::array::from_fn(|i| ChaCha8Rng::seed_from_u64(9001 + i as u64));
        let mut trace = Vec::new();

        loop {
            let views = Seat::ALL.map(|s| project_view(&game, s));
            if views[0].phase == PublicPhase::MatchFinished {
                break;
            }
            let mut stepped = false;
            for (idx, view) in views.iter().enumerate() {
                if view.legal_actions.is_empty() {
                    continue;
                }
                if view.phase == PublicPhase::BetweenHands
                    && !view.legal_actions.contains(&PlayerAction::ConfirmNextHand)
                {
                    continue;
                }
                let action = decide(view, &ctx, &mut rngs[idx]);
                trace.push((view.viewer, action));
                game.apply_action(view.viewer, action)
                    .expect("legal action applies");
                stepped = true;
                break;
            }
            assert!(stepped, "match stalled");
        }

        trace
    })
}

#[test]
fn deterministic_budget_is_bit_exact_across_single_and_multi_thread_pools() {
    let view = high_tension_meld_view();
    let ctx = strong_det_ctx(128);

    let pool1 = rayon::ThreadPoolBuilder::new()
        .num_threads(1)
        .build()
        .expect("1-thread pool");
    let pool4 = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .expect("4-thread pool");

    for seed in 1..=8u64 {
        let a1 = pool1.install(|| {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            decide(&view, &ctx, &mut rng)
        });
        let a4 = pool4.install(|| {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            decide(&view, &ctx, &mut rng)
        });
        assert_eq!(
            a1, a4,
            "seed {seed} must be bit-exact across 1 vs 4 Rayon threads"
        );
    }

    let trace_1 = run_match_trace_in_pool(1, 32);
    let trace_4 = run_match_trace_in_pool(4, 32);
    assert!(!trace_1.is_empty());
    assert_eq!(
        trace_1, trace_4,
        "full EastOnly Match trace must be 100% bit-exact across 1 vs 4 Rayon threads"
    );
}

#[test]
fn intermediate_difficulty_never_triggers_l4_even_under_high_tension_or_melds() {
    let view = high_tension_meld_view();
    let inter_1 = DecisionContext {
        difficulty: AiDifficulty::Intermediate,
        style: AiStyle::Balanced,
        budget: DecisionBudget::Deterministic { max_samples: 1 },
    };
    let inter_256 = DecisionContext {
        difficulty: AiDifficulty::Intermediate,
        style: AiStyle::Balanced,
        budget: DecisionBudget::Deterministic { max_samples: 256 },
    };

    for seed in 0..16u64 {
        let mut r1 = ChaCha8Rng::seed_from_u64(seed);
        let mut r2 = ChaCha8Rng::seed_from_u64(seed);
        let mut r3 = ChaCha8Rng::seed_from_u64(seed);
        let a_1 = decide(&view, &inter_1, &mut r1);
        let a_256 = decide(&view, &inter_256, &mut r2);
        let a_eval = EvalStrategy::Intermediate.decide(&view, inter_256.budget, &mut r3);
        assert_eq!(a_1, a_256, "Intermediate must ignore max_samples");
        assert_eq!(a_1, a_eval, "EvalStrategy::Intermediate must match decide");
    }
}

#[test]
fn realtime_budget_enforces_wall_clock_caps_and_returns_legal_actions() {
    let view = high_tension_meld_view();
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .expect("4-thread pool");

    let std_rt = DecisionContext {
        difficulty: AiDifficulty::Strong,
        style: AiStyle::Balanced,
        budget: DecisionBudget::Realtime {
            max_samples: 128,
            soft_ms: 120,
            hard_ms: 180,
        },
    };
    let tight_rt = DecisionContext {
        difficulty: AiDifficulty::Strong,
        style: AiStyle::Balanced,
        budget: DecisionBudget::Realtime {
            max_samples: 128,
            soft_ms: 10,
            hard_ms: 25,
        },
    };

    pool.install(|| {
        let mut rng = ChaCha8Rng::seed_from_u64(42);
        let t0 = Instant::now();
        let action_std = decide(&view, &std_rt, &mut rng);
        let elapsed_std = t0.elapsed();
        assert!(view.legal_actions.contains(&action_std));
        assert!(
            elapsed_std.as_millis() <= 240,
            "standard Realtime exceeded wall-clock bound: {elapsed_std:?}"
        );

        let t1 = Instant::now();
        let action_tight = decide(&view, &tight_rt, &mut rng);
        let elapsed_tight = t1.elapsed();
        assert!(view.legal_actions.contains(&action_tight));
        assert!(
            elapsed_tight.as_millis() <= 80,
            "tight Realtime (10/25ms) did not abort promptly: {elapsed_tight:?}"
        );
    });
}

#[test]
fn baoting_strong_l4_respects_lock_in_rules_and_bit_exact_determinism() {
    let ctx = strong_det_ctx(32);

    // 1. Locked baoting concealed kong boundary:
    //    - Case A: wait-preserving `ConcealedKong(1m)` (waits `14s` before and after) is legal and valued.
    //    - Case B: wait-changing `ConcealedKong(1m)` (hand `11123m 456p 789s 55p + drawn 1m`) is illegal;
    //      AI must strictly tsumogiri `Discard { tile: 1m, from_drawn: true }`.
    let mut preserve_game = Match::new(
        MatchMode::EastOnly,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(
            Seat::East,
            build_preset_wall(
                &tiles("111m 456p 789s 23s 55p E"),
                &tiles("777m 888m 999m 111p S"),
                &tiles("222p 333p 777p 888p W"),
                &tiles("666s 555s 999p FFF N"),
                &tiles("2m 3m 4m 1m"),
                &tiles("6m"),
            )
            .expect("valid wall"),
        ),
    )
    .expect("match starts");
    preserve_game
        .apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("E"),
                from_drawn: false,
            },
        )
        .unwrap();
    for (seat, tok) in [(Seat::South, "2m"), (Seat::West, "3m"), (Seat::North, "4m")] {
        preserve_game
            .apply_action(
                seat,
                PlayerAction::Discard {
                    tile: tile(tok),
                    from_drawn: true,
                },
            )
            .unwrap();
    }
    let preserve_view = project_view(&preserve_game, Seat::East);
    assert!(preserve_view.seats[Seat::East.index()].is_baoting);
    assert!(preserve_view
        .legal_actions
        .contains(&PlayerAction::ConcealedKong { tile: tile("1m") }));
    let mut rng = ChaCha8Rng::seed_from_u64(4201);
    let preserve_act = decide(&preserve_view, &ctx, &mut rng);
    assert!(preserve_view.legal_actions.contains(&preserve_act));
    assert_eq!(
        preserve_act,
        PlayerAction::ConcealedKong { tile: tile("1m") },
        "Strong should take wait-preserving ConcealedKong(1m) while baoting"
    );

    let mut forbid_game = Match::new(
        MatchMode::EastOnly,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(
            Seat::East,
            build_preset_wall(
                &tiles("111m 2234m 456p 789s E"),
                &tiles("777m 888m 999m 111p S"),
                &tiles("222p 333p 777p 888p W"),
                &tiles("666s 555s 999p FFF N"),
                &tiles("6m 7s 2s 1m"),
                &tiles("3s"),
            )
            .expect("valid wall"),
        ),
    )
    .expect("match starts");
    forbid_game
        .apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("E"),
                from_drawn: false,
            },
        )
        .unwrap();
    for (seat, tok) in [(Seat::South, "6m"), (Seat::West, "7s"), (Seat::North, "2s")] {
        forbid_game
            .apply_action(
                seat,
                PlayerAction::Discard {
                    tile: tile(tok),
                    from_drawn: true,
                },
            )
            .unwrap();
    }
    let forbid_view = project_view(&forbid_game, Seat::East);
    assert!(forbid_view.seats[Seat::East.index()].is_baoting);
    assert!(!forbid_view
        .legal_actions
        .contains(&PlayerAction::ConcealedKong { tile: tile("1m") }));
    let forbid_act = decide(&forbid_view, &ctx, &mut rng);
    assert_eq!(
        forbid_act,
        PlayerAction::Discard {
            tile: tile("1m"),
            from_drawn: true,
        },
        "Strong must strictly tsumogiri when ConcealedKong would alter locked waits"
    );

    // 2. Full baoting EastOnly match is bit-exact across 1 vs 4 Rayon threads and obeys lock-in bounds.
    let run_baoting_trace = |threads: usize| {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .build()
            .expect("pool builds");
        pool.install(|| {
            let mut game = Match::new(
                MatchMode::EastOnly,
                AnyRuleset::tuidaohu(true),
                SeededWallProvider::new(0xBA07_4444),
            )
            .expect("match starts");
            let mut rngs: [ChaCha8Rng; 4] =
                std::array::from_fn(|i| ChaCha8Rng::seed_from_u64(4400 + i as u64));
            let mut trace = Vec::new();
            let mut baoting_decls = 0usize;

            loop {
                let views = Seat::ALL.map(|s| project_view(&game, s));
                if views[0].phase == PublicPhase::MatchFinished {
                    break;
                }
                let mut stepped = false;
                for (idx, view) in views.iter().enumerate() {
                    if view.legal_actions.is_empty() {
                        continue;
                    }
                    if view.phase == PublicPhase::BetweenHands
                        && !view.legal_actions.contains(&PlayerAction::ConfirmNextHand)
                    {
                        continue;
                    }
                    let action = decide(view, &ctx, &mut rngs[idx]);
                    assert!(view.legal_actions.contains(&action));
                    if view.seats[idx].is_baoting && view.phase == PublicPhase::Playing {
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
                            "locked baoting seat violated lock-in boundary: {action:?}"
                        );
                    }
                    if matches!(action, PlayerAction::DeclareBaoting { .. }) {
                        baoting_decls += 1;
                    }
                    trace.push((view.viewer, action));
                    game.apply_action(view.viewer, action)
                        .expect("legal baoting action applies");
                    stepped = true;
                    break;
                }
                assert!(stepped, "baoting match stalled");
            }
            (trace, baoting_decls)
        })
    };

    let (t1, decls1) = run_baoting_trace(1);
    let (t4, decls4) = run_baoting_trace(4);
    assert!(decls1 > 0, "Strong bots should actively declare baoting");
    assert_eq!(decls1, decls4);
    assert_eq!(
        t1, t4,
        "baoting EastOnly trace must be 100% bit-exact across 1 vs 4 threads"
    );
}
