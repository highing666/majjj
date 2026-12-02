mod common;

use common::{tile, tiles};
use mahjong_core::{
    build_preset_wall, project_event, project_view, AnyRuleset, HandOutcome, Match, MatchError,
    MatchMode, PlayerAction, PlayerEventKind, PresetWallProvider, PublicPhase, Ruleset, Seat,
    TuidaohuBaotingRuleset, TuidaohuRuleset, WinKind,
};

#[test]
fn classic_vs_baoting_profile_and_initial_dealer_tenhou_exemption() {
    assert!(!TuidaohuRuleset.profile().require_baoting);
    assert!(!AnyRuleset::default().profile().require_baoting);
    assert!(!AnyRuleset::tuidaohu(false).profile().require_baoting);
    assert!(TuidaohuBaotingRuleset.profile().require_baoting);
    assert!(AnyRuleset::tuidaohu(true).profile().require_baoting);

    // East (dealer) has a winning 14-tile starting hand (天胡).
    let east = tiles("123m 456m 789s 234p 55p");
    let south = tiles("111s 222s 333p 444p 9m");
    let west = tiles("666m 777m 888p 999p 1p");
    let north = tiles("EEE SSS WWW NNN C");
    let wall = build_preset_wall(&east, &south, &west, &north, &[], &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();

    let east_view = project_view(&game, Seat::East);
    assert!(east_view.rule_profile.require_baoting);
    assert!(
        east_view.legal_actions.contains(&PlayerAction::Tsumo),
        "InitialDealer 14-tile winning hand must be exempt from mandatory baoting"
    );

    game.apply_action(Seat::East, PlayerAction::Tsumo).unwrap();
    let settled = project_view(&game, Seat::East);
    assert_eq!(settled.phase, PublicPhase::BetweenHands);
    let settlement = settled.last_settlement.unwrap();
    match settlement.outcome {
        HandOutcome::Win { winners, .. } => {
            assert_eq!(winners.len(), 1);
            assert_eq!(winners[0].seat, Seat::East);
            assert_eq!(winners[0].win_kind, WinKind::Tsumo);
        }
        HandOutcome::DrawGame => panic!("expected dealer tenhou win"),
    }
}

#[test]
fn classic_mode_allows_wins_without_baoting_and_never_offers_baoting() {
    // East starts tenpai after discarding 9p; South starts tenpai waiting on 9p.
    let east = tiles("123m 456m 789s 234p 5p 9p");
    let south = tiles("123s 456s 123p 456p 9p");
    let west = tiles("111m 222m 333m 444m 7m");
    let north = tiles("EEE SSS WWW NNN C");
    let wall = build_preset_wall(&east, &south, &west, &north, &[], &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(false),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();

    let east_view = project_view(&game, Seat::East);
    assert!(!east_view.rule_profile.require_baoting);
    assert!(
        !east_view
            .legal_actions
            .iter()
            .any(|a| matches!(a, PlayerAction::DeclareBaoting { .. })),
        "classic Tuidaohu must never offer DeclareBaoting"
    );

    // East discards 9p; South can immediately Ron without baoting.
    game.apply_action(
        Seat::East,
        PlayerAction::Discard {
            tile: tile("9p"),
            from_drawn: false,
        },
    )
    .unwrap();
    let south_view = project_view(&game, Seat::South);
    assert!(south_view
        .legal_actions
        .contains(&PlayerAction::Ron { tile: tile("9p") }));
}

#[test]
fn baoting_mode_blocks_unbaoting_tsumo_ron_and_rob_kong_hu() {
    // East discards 9p (South's winning tile, un-baoting -> NO Ron).
    // South draws 9p (winning tile on NormalDraw, un-baoting -> NO Tsumo).
    // West has 3x 1p in hand? Let's test RobKongHu too:
    // Give East a Pon of 8m later and try AddedKong of 8m while South is waiting on 8m un-baoting.
    let east = tiles("123m 456m 789s 234p 8m 9m");
    let south = tiles("123s 456s 123p 456p 8m");
    let west = tiles("555s 666s 777p 999p 7m");
    let north = tiles("EEE SSS WWW NNN C");
    let head = tiles("8m 9p F B");
    let wall = build_preset_wall(&east, &south, &west, &north, &head, &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();

    // East discards 8m (un-baoting South waits on 8m, must NOT get Ron!).
    game.apply_action(
        Seat::East,
        PlayerAction::Discard {
            tile: tile("8m"),
            from_drawn: false,
        },
    )
    .unwrap();
    let south_view = project_view(&game, Seat::South);
    assert!(
        !south_view
            .legal_actions
            .contains(&PlayerAction::Ron { tile: tile("8m") }),
        "un-baoting seat must not be allowed to Ron"
    );
    // Because no seat had a legal reaction, South immediately drew 8m (NormalDraw)!
    assert_eq!(south_view.turn.active_seat, Some(Seat::South));
    assert_eq!(south_view.hand.drawn_tile, Some(tile("8m")));
    assert!(
        !south_view.legal_actions.contains(&PlayerAction::Tsumo),
        "un-baoting seat must not be allowed to Tsumo on NormalDraw"
    );

    // Now test RobKongHu blocked for un-baoting seat:
    // East has 88m, West discards 8m -> East Pons 8m -> East discards -> later East draws 8m and AddedKongs 8m
    // while South is waiting on 8m (un-baoting).
    let east2 = tiles("123m 456m 789s 234p 88m");
    let south2 = tiles("123s 456s 123p 79m 55p");
    let west2 = tiles("555s 666s 777p 999p 8m");
    let north2 = tiles("EEE SSS WWW NNN C");
    let head3 = tiles("F B F B F 8m B");
    let wall3 = build_preset_wall(&east2, &south2, &west2, &north2, &head3, &[]).unwrap();
    let mut game3 = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall3),
    )
    .unwrap();
    game3
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("2p"),
                from_drawn: false,
            },
        )
        .unwrap();
    game3
        .apply_action(
            Seat::South,
            PlayerAction::Discard {
                tile: tile("F"),
                from_drawn: true,
            },
        )
        .unwrap();
    game3
        .apply_action(
            Seat::West,
            PlayerAction::Discard {
                tile: tile("8m"),
                from_drawn: false,
            },
        )
        .unwrap();
    game3
        .apply_action(Seat::East, PlayerAction::Pon { tile: tile("8m") })
        .unwrap();
    game3
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("3p"),
                from_drawn: false,
            },
        )
        .unwrap();
    game3
        .apply_action(
            Seat::South,
            PlayerAction::Discard {
                tile: tile("F"),
                from_drawn: true,
            },
        )
        .unwrap();
    game3
        .apply_action(
            Seat::West,
            PlayerAction::Discard {
                tile: tile("B"),
                from_drawn: true,
            },
        )
        .unwrap();
    game3
        .apply_action(
            Seat::North,
            PlayerAction::Discard {
                tile: tile("F"),
                from_drawn: true,
            },
        )
        .unwrap();
    // Now East drew 8m and can AddedKong 8m. South waits on 8m, un-baoting -> NO RobKongHu window!
    let east_v = project_view(&game3, Seat::East);
    assert!(east_v
        .legal_actions
        .contains(&PlayerAction::AddedKong { tile: tile("8m") }));
    let emitted = game3
        .apply_action(Seat::East, PlayerAction::AddedKong { tile: tile("8m") })
        .unwrap();
    assert!(
        !emitted.iter().any(|ev| matches!(
            project_event(ev, Seat::South).kind,
            PlayerEventKind::AddedKongAttempted { .. }
        )),
        "un-baoting South must not trigger RobKongHu window"
    );
    assert_eq!(
        project_view(&game3, Seat::East).turn.active_seat,
        Some(Seat::East)
    );
}

#[test]
fn baoting_allowed_on_initial_dealer_after_meld_and_replacement_draw_with_optional_delay() {
    // 1. InitialDealer can both DeclareBaoting and normal Discard (optional delay).
    let east = tiles("123m 456m 789s 234p 5p 9p");
    let south = tiles("111s 222s 333p 444p 8m");
    let west = tiles("555s 666s 777p 888p 9m");
    let north = tiles("EEE SSS WWW NNN C");
    let wall = build_preset_wall(&east, &south, &west, &north, &[], &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();

    let east_v = project_view(&game, Seat::East);
    assert!(east_v
        .legal_actions
        .contains(&PlayerAction::DeclareBaoting {
            tile: tile("9p"),
            from_drawn: false,
        }));
    assert!(east_v.legal_actions.contains(&PlayerAction::Discard {
        tile: tile("9p"),
        from_drawn: false,
    }));
    // East delays baoting by choosing normal Discard.
    let emitted = game
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("9p"),
                from_drawn: false,
            },
        )
        .unwrap();
    let ev = project_event(&emitted[0], Seat::East);
    assert!(matches!(
        ev.kind,
        PlayerEventKind::TileDiscarded {
            seat: Seat::East,
            is_baoting: false,
            ..
        }
    ));
    let east_after_delay = project_view(&game, Seat::East);
    assert!(!east_after_delay.seats[Seat::East.index()].is_baoting);
    assert_eq!(east_after_delay.seats[Seat::East.index()].baoting_seq, None);

    // 2. Non-门前清 AfterMeld (after Pon) can declare baoting!
    let east2 = tiles("123m 456m 789s 234p 5p C");
    let south2 = tiles("123s 456s 789p CC 5m 9m");
    let west2 = tiles("111p 222p 333p 444p 6m");
    let north2 = tiles("EEE SSS WWW NNN B");
    let wall2 = build_preset_wall(&east2, &south2, &west2, &north2, &[], &[]).unwrap();
    let mut game2 = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall2),
    )
    .unwrap();
    game2
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
    // South Pons C (non-门前清), enters AfterMeld holding 123s 456s 789p 5m 9m (11 tiles) -> discard 5m or 9m for tenpai!
    game2
        .apply_action(Seat::South, PlayerAction::Pon { tile: tile("C") })
        .unwrap();
    let south_after_pon = project_view(&game2, Seat::South);
    assert!(south_after_pon
        .legal_actions
        .contains(&PlayerAction::DeclareBaoting {
            tile: tile("5m"),
            from_drawn: false,
        }));
    let emitted_bt = game2
        .apply_action(
            Seat::South,
            PlayerAction::DeclareBaoting {
                tile: tile("5m"),
                from_drawn: false,
            },
        )
        .unwrap();
    let bt_ev = project_event(&emitted_bt[0], Seat::East);
    let bt_seq = bt_ev.seq;
    assert!(matches!(
        bt_ev.kind,
        PlayerEventKind::TileDiscarded {
            seat: Seat::South,
            tile: t,
            is_tsumogiri: false,
            is_baoting: true,
        } if t == tile("5m")
    ));
    let east_view2 = project_view(&game2, Seat::East);
    let south_pub = &east_view2.seats[Seat::South.index()];
    assert!(south_pub.is_baoting);
    assert_eq!(south_pub.baoting_seq, Some(bt_seq));
    assert!(south_pub.river.last().unwrap().is_baoting_declare);

    // 3. Non-门前清 ReplacementDraw (after ExposedKong) can declare baoting!
    let east3 = tiles("123m 456m 789s 234p 5p C");
    let south3 = tiles("123s 456s 789p CCC 5m");
    let west3 = tiles("111p 222p 333p 444p 6m");
    let north3 = tiles("EEE SSS WWW NNN B");
    let tail3 = tiles("9m"); // Replacement draw for South after ExposedKong(C)
    let wall3 = build_preset_wall(&east3, &south3, &west3, &north3, &[], &tail3).unwrap();
    let mut game3 = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall3),
    )
    .unwrap();
    game3
        .apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
    game3
        .apply_action(Seat::South, PlayerAction::ExposedKong { tile: tile("C") })
        .unwrap();
    let south_repl = project_view(&game3, Seat::South);
    assert_eq!(south_repl.hand.drawn_tile, Some(tile("9m")));
    assert!(south_repl
        .legal_actions
        .contains(&PlayerAction::DeclareBaoting {
            tile: tile("9m"),
            from_drawn: true,
        }));
    assert!(south_repl
        .legal_actions
        .contains(&PlayerAction::DeclareBaoting {
            tile: tile("5m"),
            from_drawn: false,
        }));
}

#[test]
fn post_baoting_locks_hand_forbids_pon_exposed_kong_added_kong_and_allows_wins() {
    // East has Pon(C) later, declares baoting on 123m 456m 789s 5p (10 tiles + Pon(C)), waiting on 5p.
    // Wait: let's also give East a pair/triplet (say 777s -> can Pon/ExposedKong 7s if another 7s is discarded?
    // Actually with 777s, opponent discarding 7s would offer Pon & ExposedKong if not locked!).
    // East starts 14 tiles: 123m 456m 777s CC 5p 8p 9p -> discards 8p -> South discards C -> East Pons C ->
    // East has 123m 456m 777s 5p 9p + Pon(C) -> East DeclaresBaoting discarding 9p (waiting on 5p).
    let east = tiles("123m 456m 777s CC 5p 8p 9p");
    let south = tiles("123s 456s 123p 456p C");
    let west = tiles("111p 222p 333p 444p 7s");
    let north = tiles("EEE SSS WWW NNN B");
    // Draws:
    // 1. South draws F, discards C -> East Pons C, East DeclareBaoting(9p)
    // 2. South draws B, discards B
    // 3. West draws 9s, discards 7s (East holds 777s -> must NOT get Pon or ExposedKong!)
    // 4. North draws 8s, discards 8s
    // 5. East draws C (matches Pon(C) -> must NOT get AddedKong(C), and must NOT get from_drawn: false!)
    // 6. South draws 5p, discards 5p -> East CAN Ron(5p)!
    let head = tiles("F B 9s 8s C 5p");
    let wall = build_preset_wall(&east, &south, &west, &north, &head, &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();

    game.apply_action(
        Seat::East,
        PlayerAction::Discard {
            tile: tile("8p"),
            from_drawn: false,
        },
    )
    .unwrap();
    game.apply_action(
        Seat::South,
        PlayerAction::Discard {
            tile: tile("C"),
            from_drawn: false,
        },
    )
    .unwrap();
    game.apply_action(Seat::East, PlayerAction::Pon { tile: tile("C") })
        .unwrap();
    game.apply_action(
        Seat::East,
        PlayerAction::DeclareBaoting {
            tile: tile("9p"),
            from_drawn: false,
        },
    )
    .unwrap();
    assert!(project_view(&game, Seat::East).seats[Seat::East.index()].is_baoting);

    // South draws B & discards B.
    game.apply_action(
        Seat::South,
        PlayerAction::Discard {
            tile: tile("B"),
            from_drawn: true,
        },
    )
    .unwrap();

    // West draws 9s & discards 7s. East holds 777s, but is baoting -> NO Pon or ExposedKong!
    game.apply_action(
        Seat::West,
        PlayerAction::Discard {
            tile: tile("7s"),
            from_drawn: false,
        },
    )
    .unwrap();
    let east_after_7s = project_view(&game, Seat::East);
    assert!(east_after_7s.legal_actions.is_empty());
    assert_eq!(east_after_7s.turn.active_seat, Some(Seat::North));

    // North draws 8s & discards 8s -> East draws C (4th copy of Pon(C)).
    game.apply_action(
        Seat::North,
        PlayerAction::Discard {
            tile: tile("8s"),
            from_drawn: true,
        },
    )
    .unwrap();
    let east_locked = project_view(&game, Seat::East);
    assert_eq!(east_locked.hand.drawn_tile, Some(tile("C")));
    assert_eq!(
        east_locked.legal_actions,
        vec![PlayerAction::Discard {
            tile: tile("C"),
            from_drawn: true,
        }],
        "baoting seat drawing 4th Pon tile must only be allowed to tsumogiri (no AddedKong, no hand discard)"
    );
    assert!(matches!(
        game.apply_action(
            Seat::East,
            PlayerAction::Discard {
                tile: tile("5p"),
                from_drawn: false,
            }
        ),
        Err(MatchError::IllegalAction { .. })
    ));
    assert!(matches!(
        game.apply_action(Seat::East, PlayerAction::AddedKong { tile: tile("C") }),
        Err(MatchError::IllegalAction { .. })
    ));

    // East tsumogiris C -> South draws 5p & discards 5p -> East CAN Ron!
    game.apply_action(
        Seat::East,
        PlayerAction::Discard {
            tile: tile("C"),
            from_drawn: true,
        },
    )
    .unwrap();
    game.apply_action(
        Seat::South,
        PlayerAction::Discard {
            tile: tile("5p"),
            from_drawn: true,
        },
    )
    .unwrap();
    let east_ron_view = project_view(&game, Seat::East);
    assert!(east_ron_view
        .legal_actions
        .contains(&PlayerAction::Ron { tile: tile("5p") }));
    game.apply_action(Seat::East, PlayerAction::Ron { tile: tile("5p") })
        .unwrap();

    // Verify 0 extra fan for baoting itself: East had 1 Pon(C) + sequences + pair -> basic_hu (0 fan, 1 pt).
    let settled = project_view(&game, Seat::East).last_settlement.unwrap();
    match settled.outcome {
        HandOutcome::Win { winners, .. } => {
            assert_eq!(winners.len(), 1);
            assert_eq!(winners[0].total_fan, 0);
            assert_eq!(winners[0].base_points, 1);
            assert_eq!(winners[0].items.len(), 1);
            assert_eq!(winners[0].items[0].code, "basic_hu");
        }
        HandOutcome::DrawGame => panic!("expected East Ron win"),
    }
}

#[test]
fn post_baoting_concealed_kong_requires_exact_wait_set_invariance() {
    let south = tiles("111s 555s 666p 777p B");
    let west = tiles("222p 333p 444p 888p F");
    let north = tiles("EEE SSS WWW NNN C");

    // Case A (ALLOWED): Isolated triplet 999p, waits {1p, 4p}. Draws 9p -> ConcealedKong(9p) ALLOWED!
    {
        let east = tiles("999p 234s 567m 88m 23p C");
        let head = tiles("F B F 9p");
        let tail = tiles("1p"); // Replacement draw wins via Tsumo!
        let wall = build_preset_wall(&east, &south, &west, &north, &head, &tail).unwrap();
        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();
        game.apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
        for s in [Seat::South, Seat::West, Seat::North] {
            let drawn = project_view(&game, s).hand.drawn_tile.unwrap();
            game.apply_action(
                s,
                PlayerAction::Discard {
                    tile: drawn,
                    from_drawn: true,
                },
            )
            .unwrap();
        }
        let east_v = project_view(&game, Seat::East);
        assert_eq!(east_v.hand.drawn_tile, Some(tile("9p")));
        assert!(
            east_v
                .legal_actions
                .contains(&PlayerAction::ConcealedKong { tile: tile("9p") }),
            "wait-preserving ConcealedKong on drawn 4th tile must be allowed"
        );
        game.apply_action(Seat::East, PlayerAction::ConcealedKong { tile: tile("9p") })
            .unwrap();
        let after_kong = project_view(&game, Seat::East);
        assert!(after_kong.seats[Seat::East.index()].is_baoting);
        assert!(after_kong.legal_actions.contains(&PlayerAction::Tsumo));
    }

    // Case B (REJECTED - shrinks waits): 111m 23m 456s 789p 88p (waits {1m, 4m}). Draws 1m -> NO ConcealedKong!
    {
        let east = tiles("111m 23m 456s 789p 88p C");
        let west_b = tiles("222p 333p 444p 999m F");
        let head = tiles("F B F 1m");
        let wall = build_preset_wall(&east, &south, &west_b, &north, &head, &[]).unwrap();
        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();
        game.apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
        for s in [Seat::South, Seat::West, Seat::North] {
            let drawn = project_view(&game, s).hand.drawn_tile.unwrap();
            game.apply_action(
                s,
                PlayerAction::Discard {
                    tile: drawn,
                    from_drawn: true,
                },
            )
            .unwrap();
        }
        let east_v = project_view(&game, Seat::East);
        assert!(east_v.legal_actions.contains(&PlayerAction::Tsumo));
        assert!(
            !east_v
                .legal_actions
                .contains(&PlayerAction::ConcealedKong { tile: tile("1m") }),
            "ConcealedKong that shrinks wait set from {{1m,4m}} to {{4m}} must be rejected"
        );
    }

    // Case C (REJECTED - mixed triplet/sequence wait loss): 1m 222m 345m 678s 999p (waits {1m, 3m, 6m}).
    // Draws 2m (NOT even a win!) -> konging 2m would lose 3m & 6m waits, leaving only {1m} -> REJECTED!
    {
        let east = tiles("1m 222m 345m 678s 999p C");
        let head = tiles("F B F 2m");
        let wall = build_preset_wall(&east, &south, &west, &north, &head, &[]).unwrap();
        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();
        game.apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
        for s in [Seat::South, Seat::West, Seat::North] {
            let drawn = project_view(&game, s).hand.drawn_tile.unwrap();
            game.apply_action(
                s,
                PlayerAction::Discard {
                    tile: drawn,
                    from_drawn: true,
                },
            )
            .unwrap();
        }
        let east_v = project_view(&game, Seat::East);
        assert_eq!(east_v.hand.drawn_tile, Some(tile("2m")));
        assert!(
            !east_v
                .legal_actions
                .contains(&PlayerAction::ConcealedKong { tile: tile("2m") }),
            "ConcealedKong that loses 3m/6m waits from 1222345m must be rejected"
        );
    }

    // Case D (REJECTED - breaks seven pairs / 豪华七对): 111m 22s 33s 44p 55p 66p (waits {1m}).
    // Draws 1m -> Tsumo allowed, ConcealedKong(1m) REJECTED!
    {
        let east = tiles("111m 22s 33s 44p 55p 66p C");
        let south_d = tiles("888s 999s 111p 999p B");
        let west_d = tiles("222m 333m 444m 555m F");
        let head = tiles("F B F 1m");
        let wall = build_preset_wall(&east, &south_d, &west_d, &north, &head, &[]).unwrap();
        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();
        game.apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
        for s in [Seat::South, Seat::West, Seat::North] {
            let drawn = project_view(&game, s).hand.drawn_tile.unwrap();
            game.apply_action(
                s,
                PlayerAction::Discard {
                    tile: drawn,
                    from_drawn: true,
                },
            )
            .unwrap();
        }
        let east_v = project_view(&game, Seat::East);
        assert!(east_v.legal_actions.contains(&PlayerAction::Tsumo));
        assert!(
            !east_v
                .legal_actions
                .contains(&PlayerAction::ConcealedKong { tile: tile("1m") }),
            "ConcealedKong that destroys seven pairs wait must be rejected"
        );
    }

    // Case E (REJECTED - 4 copies already in closed hand while drawing a different tile):
    // East holds 1111m 23m 456s 789p 8m -> 111m + 123m + 456s + 789p + 8m (waits {8m}).
    // Draws 9s -> must NOT kong 1m (would absorb 9s into closed hand!).
    {
        let east = tiles("1111m 23m 456s 789p 8m C");
        let head = tiles("F B F 9s");
        let wall = build_preset_wall(&east, &south, &west, &north, &head, &[]).unwrap();
        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();
        game.apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("C"),
                from_drawn: false,
            },
        )
        .unwrap();
        for s in [Seat::South, Seat::West, Seat::North] {
            let drawn = project_view(&game, s).hand.drawn_tile.unwrap();
            game.apply_action(
                s,
                PlayerAction::Discard {
                    tile: drawn,
                    from_drawn: true,
                },
            )
            .unwrap();
        }
        let east_v = project_view(&game, Seat::East);
        assert_eq!(east_v.hand.drawn_tile, Some(tile("9s")));
        assert_eq!(
            east_v.legal_actions,
            vec![PlayerAction::Discard {
                tile: tile("9s"),
                from_drawn: true,
            }]
        );
    }
}

#[test]
fn baoting_persists_when_declaration_discard_is_claimed_by_pon_or_exposed_kong() {
    for use_exposed_kong in [false, true] {
        let east = tiles("123m 456m 789s 234p 5p 9m");
        let south = if use_exposed_kong {
            tiles("111s 222s 333p 999m 6p")
        } else {
            tiles("111s 222s 333p 99m 6p 7p")
        };
        let west = tiles("555s 666s 777p 888p 1p");
        let north = tiles("EEE SSS WWW NNN C");
        let wall = build_preset_wall(&east, &south, &west, &north, &[], &[]).unwrap();

        let mut game = Match::new(
            MatchMode::FreeTable,
            AnyRuleset::tuidaohu(true),
            PresetWallProvider::single(Seat::East, wall),
        )
        .unwrap();

        let emitted = game
            .apply_action(
                Seat::East,
                PlayerAction::DeclareBaoting {
                    tile: tile("9m"),
                    from_drawn: false,
                },
            )
            .unwrap();
        let baoting_seq = emitted[0].seq();

        if use_exposed_kong {
            game.apply_action(Seat::South, PlayerAction::ExposedKong { tile: tile("9m") })
                .unwrap();
        } else {
            game.apply_action(Seat::South, PlayerAction::Pon { tile: tile("9m") })
                .unwrap();
        }

        let view = project_view(&game, Seat::East);
        let east_pub = &view.seats[Seat::East.index()];
        assert!(
            east_pub.is_baoting,
            "baoting must remain active after declaration discard is claimed"
        );
        assert_eq!(east_pub.baoting_seq, Some(baoting_seq));
        assert_eq!(east_pub.river.len(), 1);
        assert!(east_pub.river[0].is_baoting_declare);
        assert_eq!(east_pub.river[0].claimed_by, Some(Seat::South));
    }
}

#[test]
fn baoting_draw_game_has_no_chajiao_and_pass_hu_clears_on_next_draw() {
    // 1. Single-turn pass-hu lock (过水胡) after baoting:
    // East declares baoting waiting on 5p. South discards 5p -> East passes -> West discards 5p ->
    // East blocked by 过水胡 -> North discards -> East draws & discards -> South discards 5p -> East CAN Ron!
    let east = tiles("123m 456m 789s 234p 5p 9m");
    let south = tiles("111s 222s 333p 444p 5p");
    let west = tiles("555s 666s 777p 888p 5p");
    let north = tiles("EEE SSS WWW NNN C");
    let head = tiles("F B C 6m 5p");
    let wall = build_preset_wall(&east, &south, &west, &north, &head, &[]).unwrap();

    let mut game = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall),
    )
    .unwrap();
    game.apply_action(
        Seat::East,
        PlayerAction::DeclareBaoting {
            tile: tile("9m"),
            from_drawn: false,
        },
    )
    .unwrap();
    // South draws F, discards 5p -> East gets Ron(5p), chooses Pass.
    game.apply_action(
        Seat::South,
        PlayerAction::Discard {
            tile: tile("5p"),
            from_drawn: false,
        },
    )
    .unwrap();
    assert!(project_view(&game, Seat::East)
        .legal_actions
        .contains(&PlayerAction::Ron { tile: tile("5p") }));
    game.apply_action(Seat::East, PlayerAction::Pass).unwrap();

    // West draws B, discards 5p -> East is under single-turn 过水胡, must NOT get Ron(5p).
    game.apply_action(
        Seat::West,
        PlayerAction::Discard {
            tile: tile("5p"),
            from_drawn: false,
        },
    )
    .unwrap();
    assert_eq!(
        project_view(&game, Seat::East).turn.active_seat,
        Some(Seat::North)
    );

    // North draws C, discards C -> East draws 6m (clears 过水胡!) & tsumogiris 6m.
    game.apply_action(
        Seat::North,
        PlayerAction::Discard {
            tile: tile("C"),
            from_drawn: true,
        },
    )
    .unwrap();
    game.apply_action(
        Seat::East,
        PlayerAction::Discard {
            tile: tile("6m"),
            from_drawn: true,
        },
    )
    .unwrap();

    // South draws 5p & discards 5p -> East CAN Ron(5p) now!
    game.apply_action(
        Seat::South,
        PlayerAction::Discard {
            tile: tile("5p"),
            from_drawn: true,
        },
    )
    .unwrap();
    assert!(project_view(&game, Seat::East)
        .legal_actions
        .contains(&PlayerAction::Ron { tile: tile("5p") }));

    // 2. DrawGame (荒庄) with East baoting settles with zero chajiao (score_deltas == [0; 4]).
    let east_d = tiles("123m 456m 789s 234p 5p 9m");
    let south_d = tiles("111s 222s 333p 444p 1p");
    let west_d = tiles("555s 666s 777p 888p 9p");
    let north_d = tiles("EEE SSS WWW NNN C");
    let wall_d = build_preset_wall(&east_d, &south_d, &west_d, &north_d, &[], &[]).unwrap();
    let mut game_d = Match::new(
        MatchMode::FreeTable,
        AnyRuleset::tuidaohu(true),
        PresetWallProvider::single(Seat::East, wall_d),
    )
    .unwrap();
    game_d
        .apply_action(
            Seat::East,
            PlayerAction::DeclareBaoting {
                tile: tile("9m"),
                from_drawn: false,
            },
        )
        .unwrap();
    // Play all remaining draws by tsumogiri / pass until DrawGame.
    loop {
        let views = Seat::ALL.map(|s| project_view(&game_d, s));
        if views[0].phase != PublicPhase::Playing {
            break;
        }
        let (seat, act) = Seat::ALL
            .into_iter()
            .find_map(|s| {
                let legal = &views[s.index()].legal_actions;
                if legal.is_empty() {
                    return None;
                }
                if legal.contains(&PlayerAction::Pass) {
                    return Some((s, PlayerAction::Pass));
                }
                let discard = legal
                    .iter()
                    .copied()
                    .find(|a| {
                        matches!(
                            a,
                            PlayerAction::Discard {
                                from_drawn: true,
                                ..
                            }
                        )
                    })
                    .or_else(|| {
                        legal
                            .iter()
                            .copied()
                            .find(|a| matches!(a, PlayerAction::Discard { .. }))
                    })
                    .unwrap();
                Some((s, discard))
            })
            .unwrap();
        game_d.apply_action(seat, act).unwrap();
    }
    let settled = project_view(&game_d, Seat::East).last_settlement.unwrap();
    assert_eq!(settled.outcome, HandOutcome::DrawGame);
    assert_eq!(settled.score_deltas, [0, 0, 0, 0]);
}
