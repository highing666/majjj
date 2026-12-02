mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{
    no_reaction_wall, pump_ai_turn, start_solo_east_table, tile, tiles, yield_tasks, PlannedReply,
    ScriptedLlmClient, VirtualClient,
};
use mahjong_ai::DecisionBudget;
use mahjong_core::{
    build_preset_wall, HandOutcome, HandSettlement, MatchMode, PlayerAction, PlayerEventKind,
    PresetWallProvider, Seat,
};
use mahjong_server::banter::{
    ASYNC_BANTER_TIMEOUT, BANTER_CHAIN_REPLY_DELAY, SLOW_THINK_NUDGE_DELAY,
    STRONG_RECENCY_MAX_SEQ_DRIFT, TABLE_CHAT_COOLDOWN,
};
use mahjong_server::llm::{BanterOutput, LlmError};
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::{PersonaId, PersonaMood};
use mahjong_server::protocol::{ClientMessage, ServerMessage, TablePace, TablePhase};
use mahjong_server::session::{BoxedWallProvider, TableOptions, TableRuntime, WallProviderFactory};
use mahjong_server::tts::{
    PcmAudioFormat, TtsAudioOutput, TtsAudioStream, TtsClient, TtsError, TtsFuture,
    TtsHealthStatus, TtsSynthesisRequest, DEFAULT_TTS_SAMPLE_RATE,
};
use tokio::sync::Notify;

const DEFAULT_MIDHAND_PERSONAS: [PersonaId; 3] = [
    PersonaId::QuickHothead,
    PersonaId::TeaSarcasm,
    PersonaId::ChaosInstigator,
];

#[tokio::test(start_paused = true)]
async fn ai_self_checkin_fires_once_per_ai_discard_never_on_draw_and_dedups_single_in_flight() {
    // East holds 3 secret 红中 (never discarded); West holds 2 secret 发财 (never discarded).
    // No Pon/Kong/Ron across 3 full rounds so each round has exact 1 discard by East, South, West, North.
    let east_14 = tiles("1p 4p 7m 8m 9m 6s 7s 8s 2p 3p 6p C C C");
    let south_13 = tiles("123m 456m 78p 23s 55p 9s");
    let west_13 = tiles("2m 5m 8m 5s 8s 3p 6p 9p E S W F F");
    let north_13 = tiles("3m 6m 9m 4s 7s 1p 4p 7p E S W N B");
    // Draw order after East discards: South, West, North, East (4 tiles per round).
    let draws = tiles("9p B N 2m 5p N B 3m 6p B N 4m");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("preset self-checkin wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    // Gate South's Round 1 self-check-in so the single table-wide in-flight slot stays occupied
    // across West & North in Round 1 and all 3 AIs in Round 2.
    let south_gate = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // Round 1: South (gated) occupies the sole table-wide slot; West & North skip.
        // Round 2: South, West, North all skip while South is still in-flight.
        PlannedReply::Gated(
            Arc::clone(&south_gate),
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Plotting,
                text: "嘿嘿，这手牌突然顺起来了！".to_string(),
            }),
        ),
        // Follow-up after South speaks (fires after 1s delay) stays silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Round 3 (after South's gate releases and 1s follow-up finishes): South, West, North all check in!
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Smug))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(42, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut cur_seq = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await
    .seq;

    // 0 calls on HandStarted.
    yield_tasks().await;
    assert_eq!(llm.captured().len(), 0);

    // Round 1: East discards 1p -> South claims the sole table-wide in-flight slot (gated);
    // West & North routine check-ins are skipped while South is in-flight!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-r1".to_string(),
            action: PlayerAction::Discard {
                tile: tile("1p"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    let after_r1 = llm.captured();
    assert_eq!(
        after_r1.len(),
        1,
        "table-wide single-in-flight must allow only 1 LLM call while South is gated (West & North skip), got {}",
        after_r1.len()
    );
    // Verify South's check-in carries precomputed hand facts and NEVER leaks opponent hidden 红中 / 发财.
    let south_req = &after_r1[0];
    assert!(south_req.system_prompt.contains("大川"));
    assert!(
        south_req.user_prompt.contains("自家出牌巡检")
            && south_req.user_prompt.contains("当前手感：")
            && south_req.user_prompt.contains("一条")
            && south_req.user_prompt.contains("四条"),
        "South self-check-in missing own facts: {}",
        south_req.user_prompt
    );
    assert!(
        !south_req.user_prompt.contains("红中") && !south_req.user_prompt.contains("发财"),
        "mid-hand self-check-in leaked opponent hidden tiles: {}",
        south_req.user_prompt
    );

    // Round 2 while South is STILL in-flight: all 3 AI discard check-ins are skipped (still 1 total)!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-r2".to_string(),
            action: PlayerAction::Discard {
                tile: tile("4p"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    let after_r2 = llm.captured();
    assert_eq!(
        after_r2.len(),
        1,
        "all routine AI discard check-ins must skip while table slot is busy (expected 1), got {}",
        after_r2.len()
    );

    // Release South's Round 1 gate -> South's self-check-in finishes and releases the table slot!
    south_gate.notify_waiters();
    yield_tasks().await;
    let released_msgs = east.drain_all();
    assert!(
        released_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::South,
                mood: PersonaMood::Plotting,
                text,
                ..
            } if text.contains("顺起来了")
        )),
        "South's in-hand self-check-in must deliver cleanly once gate opens: {released_msgs:?}"
    );

    // Let South's 1s delayed follow-up complete (silent) so the table returns fully idle.
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        2,
        "delayed follow-up should run once after South spoke"
    );

    // Round 3: table is now idle and replies are immediate silent -> all 3 AIs check in (+3 calls, total = 5)!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-r3".to_string(),
            action: PlayerAction::Discard {
                tile: tile("2m"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    let _ = east.drain_all();
    let after_r3 = llm.captured();
    assert_eq!(
        after_r3.len(),
        5,
        "after releasing in-flight slot and finishing follow-up, all 3 AIs must check in again on Round 3 (2 + 3 = 5), got {}",
        after_r3.len()
    );
    assert!(
        after_r3[2].system_prompt.contains("大川"),
        "Round 3 first check-in should be South (大川)"
    );
}

#[tokio::test(start_paused = true)]
async fn key_table_moments_human_meld_concealed_kong_table_chat_and_settlement_wake_one_idle_ai() {
    // Hand 1: East holds 4x 发财 (can declare ConcealedKong right on turn 1!) + 11m (can Pon South's 1m later).
    // Let's test ConcealedKong privacy + Human Pon victim preference!
    let east_14 = tiles("F F F F 1m 1m 4m 7m 1s 4s 7s 1p 4p 7p");
    let south_13 = tiles("1m 2m 5m 8m 2s 5s 8s 2p 5p 8p E S W");
    let west_13 = tiles("3m 6m 9m 3s 6s 9s 3p 6p 9p E S W B");
    let north_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S N B");
    let draws = tiles("9m 3m 6m 9p");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("human concealed kong wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let gate_busy = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. Human TableChat claims the table-wide slot (gated so table is busy when Human declares ConcealedKong!)
        PlannedReply::Gated(
            Arc::clone(&gate_busy),
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Mocking,
                text: "先听听你这句大话！".to_string(),
            }),
        ),
        // 2. Queued Human ConcealedKong materializes AFTER TableChat commits (seeing its fresh line, hiding 发财!)
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Nervous,
            text: "上来就暗杠，心里有点慌！".to_string(),
        })),
        // Follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(51, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await;

    // 1. Human TableChat claims the sole table-wide in-flight slot (gated).
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "这把我要胡大的".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        1,
        "TableChat must claim the sole table-wide slot"
    );

    // 2. While TableChat is still in-flight, Human declares ConcealedKong(F):
    //    MUST NOT interrupt the in-flight TableChat; instead queues in the single high-priority pending slot!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "east-ckong".to_string(),
            action: PlayerAction::ConcealedKong { tile: tile("F") },
        },
    )
    .await;
    yield_tasks().await;
    let while_busy_msgs = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        1,
        "ConcealedKong must wait in single pending slot instead of running in parallel"
    );
    assert!(
        !while_busy_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "no banter should emit before gated TableChat finishes: {while_busy_msgs:?}"
    );

    // 3. Release TableChat gate -> TableChat commits FIRST, then ConcealedKong immediately
    //    materializes a FRESH prompt containing TableChat's just-committed line and dispatches!
    gate_busy.notify_waiters();
    yield_tasks().await;
    let after_release_msgs = east.drain_all();
    assert!(
        after_release_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("先听听你这句大话")
        )),
        "in-flight TableChat must finish and commit normally: {after_release_msgs:?}"
    );
    assert!(
        after_release_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("上来就暗杠")
        )),
        "queued ConcealedKong must immediately dispatch after TableChat commits: {after_release_msgs:?}"
    );
    let after_kong = llm.captured();
    assert_eq!(
        after_kong.len(),
        2,
        "expected exactly TableChat followed serially by queued ConcealedKong"
    );
    assert!(
        after_kong[1]
            .history
            .iter()
            .any(|m| m.content.contains("先听听你这句大话")),
        "queued high-priority request MUST be built fresh with previous committed banter in multi-turn history:\nhistory={:?}\nuser_prompt={}",
        after_kong[1].history,
        after_kong[1].user_prompt
    );
    assert!(
        after_kong[1]
            .user_prompt
            .contains("暗杠一手（牌面保密未知）")
            && !after_kong[1].user_prompt.contains("发财"),
        "opponent ConcealedKong tile must stay hidden even when deferred: {}",
        after_kong[1].user_prompt
    );
}

#[tokio::test(start_paused = true)]
async fn serial_followup_chain_waits_1s_caps_at_2_rounds_never_repeats_and_stops_on_silent() {
    // Hand 1: East instant Tsumo -> full 2-round serial chain (3 total lines from 3 distinct AIs).
    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall1 = build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[])
        .expect("tsumo wall");

    // Hand 2: Plain hand for TableChat chain early-stop test (round 1 returns speak: false!).
    let wall2 = no_reaction_wall();

    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall1.clone(), wall2.clone()],
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // Hand 1 HandSettled: Opener + Follow-up #1 + Follow-up #2 (all speak: true)
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Tilted,
            text: "起手自摸红中？手气也太离谱了！".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Mocking,
            text: "别急嘛，这才第一小局呢。".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Plotting,
            text: "哈哈哈打起来打起来，瓜子我都备好了！".to_string(),
        })),
        // Hand 2 TableChat: Opener speaks -> Follow-up #1 returns speak: false (Tilted) -> chain ends!
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "有本事你先胡个大的看看！".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Tilted))),
        // Should NEVER be consumed because chain ended on speak: false!
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "这句绝不该被调用！".to_string(),
        })),
    ]);

    let options = TableOptions::with_wall_factory(17, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await;

    // Disable slow-think nudge so advancing 10s tests pure chain capping.
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    let _ = east.drain_all();

    // 1. Hand 1 Tsumo -> HandSettled opener fires immediately at t=0.
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "h1-tsumo".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;

    let mut settled_seq = start_snap.seq;
    let mut settle_banters: Vec<(Seat, Option<Seat>, String)> = Vec::new();
    for msg in east.drain_all() {
        match msg {
            ServerMessage::EventBatch { to_seq, .. } => settled_seq = to_seq,
            ServerMessage::TableBanter {
                seat,
                reply_to_seat,
                text,
                ..
            } => settle_banters.push((seat, reply_to_seat, text)),
            _ => {}
        }
    }
    assert_eq!(
        settle_banters.len(),
        1,
        "expected immediate HandSettled opener"
    );
    let opener_seat = settle_banters[0].0;
    assert_eq!(settle_banters[0].1, None);

    // At +900ms (< 1s BANTER_CHAIN_REPLY_DELAY): follow-up #1 must NOT have fired yet!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY - Duration::from_millis(100)).await;
    yield_tasks().await;
    assert!(
        east.drain_all().is_empty(),
        "follow-up must wait full ~1s delay before dispatching"
    );

    // Crossing +1050ms: Follow-up #1 fires from a DIFFERENT AI targeting opener!
    tokio::time::advance(Duration::from_millis(150)).await;
    yield_tasks().await;
    for msg in east.drain_all() {
        if let ServerMessage::TableBanter {
            seat,
            reply_to_seat,
            text,
            ..
        } = msg
        {
            settle_banters.push((seat, reply_to_seat, text));
        }
    }
    assert_eq!(settle_banters.len(), 2, "expected 1st follow-up at ~1s");
    let reply1_seat = settle_banters[1].0;
    assert_ne!(reply1_seat, opener_seat);
    assert_eq!(settle_banters[1].1, Some(opener_seat));

    // Crossing another +1050ms: Follow-up #2 fires from the 3rd DISTINCT AI targeting reply1!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(50)).await;
    yield_tasks().await;
    for msg in east.drain_all() {
        if let ServerMessage::TableBanter {
            seat,
            reply_to_seat,
            text,
            ..
        } = msg
        {
            settle_banters.push((seat, reply_to_seat, text));
        }
    }
    assert_eq!(settle_banters.len(), 3, "expected 2nd follow-up at ~2s");
    let reply2_seat = settle_banters[2].0;
    assert_ne!(reply2_seat, opener_seat);
    assert_ne!(reply2_seat, reply1_seat);
    assert_eq!(settle_banters[2].1, Some(reply1_seat));

    // Advance 10 full seconds: MUST NEVER emit a 3rd follow-up (hard cap = 2 follow-up rounds / 3 utterances)!
    tokio::time::advance(Duration::from_secs(10)).await;
    yield_tasks().await;
    let extra = east.drain_all();
    assert!(
        !extra
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "chain must strictly cap at 2 follow-ups: {extra:?}"
    );

    // Verify Follow-up #2 prompt carries BOTH prior lines cleanly!
    let captured_h1 = llm.captured();
    assert_eq!(captured_h1.len(), 3);
    assert!(captured_h1[1]
        .user_prompt
        .contains("起手自摸红中？手气也太离谱了！"));
    assert!(
        captured_h1[2]
            .user_prompt
            .contains("起手自摸红中？手气也太离谱了！")
            && captured_h1[2]
                .user_prompt
                .contains("别急嘛，这才第一小局呢。"),
        "round-2 follow-up prompt should carry both prior chain lines: {}",
        captured_h1[2].user_prompt
    );

    // 2. Confirm Hand 2 -> TableChat opener speaks -> Follow-up #1 returns speak: false -> chain stops!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: settled_seq,
            client_action_id: "confirm-h2".to_string(),
            action: PlayerAction::ConfirmNextHand,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "就这？".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let h2_opener = east.drain_all();
    assert!(
        h2_opener.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("有本事你先胡个大的")
        )),
        "expected Hand 2 TableChat opener: {h2_opener:?}"
    );

    // At +1050ms: Follow-up #1 runs and returns speak: false (Tilted) -> emits PersonaMoodUpdated ONLY!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(50)).await;
    yield_tasks().await;
    let h2_r1 = east.drain_all();
    assert!(
        h2_r1.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Tilted,
                ..
            }
        )),
        "silent follow-up with changed mood should still emit PersonaMoodUpdated: {h2_r1:?}"
    );
    assert!(
        !h2_r1
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "silent follow-up must not emit TableBanter: {h2_r1:?}"
    );

    // Advance 10s -> ZERO Follow-up #2 (total LLM calls stays 3 + 2 = 5)!
    tokio::time::advance(Duration::from_secs(10)).await;
    yield_tasks().await;
    assert_eq!(
        llm.captured().len(),
        5,
        "chain must stop immediately once a follow-up returns speak: false"
    );
    assert!(east.drain_all().is_empty());
}

#[tokio::test(start_paused = true)]
async fn tiered_staleness_drops_strong_recency_past_drift_while_self_checkin_and_settlement_survive(
) {
    // Hand 1: Long no-reaction wall for >12 steps of play within the same hand.
    // Hand 2: East instant Tsumo -> test ConfirmNextHand drops stale settlement banter & silent mood.
    // Hand 3: Plain wall.
    let east_h1 = tiles("1m 4m 7m 1s 4s 7s 1p 4p 7p E S W N C");
    let base_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W N");
    let draws_h1 = tiles(
        "3m 6m 9m 3s \
         6s 9s 3p 6p \
         9p B F C \
         1m 4m 7m 1s",
    );
    let wall1 = build_preset_wall(&east_h1, &base_13, &base_13, &base_13, &draws_h1, &[])
        .expect("long drift wall");

    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall2 = build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[])
        .expect("tsumo wall 2");
    let wall3 = no_reaction_wall();

    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall1.clone(),
        )))
    });

    // Part A: Strong-recency TableChat reply gated past STRONG_RECENCY_MAX_SEQ_DRIFT (>10 steps) -> DROPPED!
    // Part B: Self-check-in (max_seq_drift: None) gated across >12 steps in SAME hand -> DELIVERED!
    let gate_emote_stale = Arc::new(Notify::new());
    let gate_self_checkin = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. TableChat reply (strong-recency, max_seq_drift = Some(10)) — gated while >10 steps elapse!
        PlannedReply::Gated(
            Arc::clone(&gate_emote_stale),
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "强时效过时回应不该再弹出！".to_string(),
            }),
        ),
        // 2. Round 1 first idle AI discard self-check-in (max_seq_drift = None) — gated across >12 steps!
        PlannedReply::Gated(
            Arc::clone(&gate_self_checkin),
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Plotting,
                text: "同小局自家巡检慢几巡也能自然落地！".to_string(),
            }),
        ),
    ]);

    let options = TableOptions::with_wall_factory(88, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut cur_seq = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await
    .seq;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    let _ = east.drain_all();

    // 1. Send TableChat at cur_seq -> 1 idle AI enters gate_emote_stale (strong-recency).
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "就这？".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(llm.captured().len(), 1);

    // 2. Advance 2 full rounds (16 game events > STRONG_RECENCY_MAX_SEQ_DRIFT = 10) within Hand 1!
    // Discard closed tiles East definitely holds (`C` and `1m`), with `from_drawn: false`.
    let start_round_seq = cur_seq;
    for (idx, discard_tile) in [tile("C"), tile("1m")].into_iter().enumerate() {
        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: cur_seq,
                client_action_id: format!("drift-d-{idx}"),
                action: PlayerAction::Discard {
                    tile: discard_tile,
                    from_drawn: false,
                },
            },
        )
        .await;
        pump_ai_turn().await;
        for msg in east.drain_all() {
            if let ServerMessage::EventBatch { to_seq, .. } = msg {
                cur_seq = to_seq;
            }
        }
    }
    assert!(
        cur_seq.saturating_sub(start_round_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT,
        "expected > {STRONG_RECENCY_MAX_SEQ_DRIFT} seq drift, got {}",
        cur_seq.saturating_sub(start_round_seq)
    );

    // Release strong-recency TableChat gate -> MUST be DROPPED and release the table-wide slot!
    gate_emote_stale.notify_waiters();
    yield_tasks().await;
    let after_stale_emote = east.drain_all();
    assert!(
        !after_stale_emote.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("强时效过时回应")
        )),
        "strong-recency reaction past max_seq_drift must be dropped: {after_stale_emote:?}"
    );

    // Part B (sequential under table-wide single-in-flight): table is now idle, so Round 3 AI discard
    // triggers gated self-check-in; advance another full round (>10 seq drift in SAME hand) -> MUST DELIVER!
    let self_start_seq = cur_seq;
    for (idx, discard_tile) in [tile("4m"), tile("7m")].into_iter().enumerate() {
        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: cur_seq,
                client_action_id: format!("self-drift-d-{idx}"),
                action: PlayerAction::Discard {
                    tile: discard_tile,
                    from_drawn: false,
                },
            },
        )
        .await;
        pump_ai_turn().await;
        for msg in east.drain_all() {
            if let ServerMessage::EventBatch { to_seq, .. } = msg {
                cur_seq = to_seq;
            }
        }
    }
    assert!(
        cur_seq.saturating_sub(self_start_seq) > STRONG_RECENCY_MAX_SEQ_DRIFT,
        "expected > {STRONG_RECENCY_MAX_SEQ_DRIFT} seq drift for self-check-in, got {}",
        cur_seq.saturating_sub(self_start_seq)
    );
    assert_eq!(
        llm.captured().len(),
        2,
        "Round 3 self-check-in should claim the sole slot while Round 4 skips"
    );

    // Release long-lived self-check-in gate (drifted >10 steps in same hand) -> MUST DELIVER!
    gate_self_checkin.notify_waiters();
    yield_tasks().await;
    let after_self = east.drain_all();
    assert!(
        after_self.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("同小局自家巡检慢几巡也能自然落地")
        )),
        "self-check-in (max_seq_drift: None) must still deliver within same hand: {after_self:?}"
    );

    // Part C: Hand change (`ConfirmNextHand`) drops previous hand's in-flight settlement banter AND silent mood update!
    let gate_settle_next_hand = Arc::new(Notify::new());
    let llm_hand_guard = ScriptedLlmClient::from_replies(vec![
        // Settlement returns silent Tilted, gated across ConfirmNextHand -> must be dropped!
        PlannedReply::Gated(
            Arc::clone(&gate_settle_next_hand),
            Ok(BanterOutput::silent(PersonaMood::Tilted)),
        ),
    ]);
    let factory_h2: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall2.clone(), wall3.clone()],
        )))
    });
    let rt2 = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(89, factory_h2)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm_hand_guard),
    );
    let mut east2 = VirtualClient::connect(&rt2, "e2", "小王").await;
    let snap2 = start_solo_east_table(
        &rt2,
        &mut east2,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await;

    // East declares Tsumo -> HandSettled starts gated silent mood update.
    east2
        .send(
            &rt2,
            &ClientMessage::SubmitAction {
                expected_seq: snap2.seq,
                client_action_id: "h1-win".to_string(),
                action: PlayerAction::Tsumo,
            },
        )
        .await;
    yield_tasks().await;
    let settled_seq = east2
        .drain_all()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::EventBatch { to_seq, .. } => Some(to_seq),
            _ => None,
        })
        .next_back()
        .expect("settled seq");

    // Advance into Hand 2 BEFORE settlement LLM finishes!
    east2
        .send(
            &rt2,
            &ClientMessage::SubmitAction {
                expected_seq: settled_seq,
                client_action_id: "confirm-h2".to_string(),
                action: PlayerAction::ConfirmNextHand,
            },
        )
        .await;
    yield_tasks().await;
    let _ = east2.drain_all();

    gate_settle_next_hand.notify_waiters();
    yield_tasks().await;
    let after_hand_change = east2.drain_all();
    assert!(
        !after_hand_change.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { .. } | ServerMessage::PersonaMoodUpdated { .. }
        )),
        "previous hand's in-flight settlement banter/silent mood must be dropped after ConfirmNextHand: {after_hand_change:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn human_pon_prefers_idle_ai_victim_and_humanized_ai_discard_triggers_checkin_once() {
    // East (Human) holds FF + junk; South (AI) holds near-tenpai hand and draws isolated F -> discards F!
    // Under PacingMode::Humanized:
    // 1. South draws F -> 0 LLM calls on draw.
    // 2. South discards F -> exactly 1 self-check-in for South (大川), even in Humanized mode.
    // 3. East (Human) Pons South's F -> wakes 1 idle AI preferring South (the victim whose discard was claimed)!
    let east_14 = tiles("W F F 1m 4m 7m 1s 4s 7s 1p 4p 7p E S");
    let south_13 = tiles("123m 456m 789s 23p 88p");
    let west_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 9p E S N B");
    let north_13 = tiles("3m 6m 9m 3s 6s 9s 3p 6p 9p E N B C");
    let draws = tiles("F C B 9m");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("human pon wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. South's own discard self-check-in (silent so South is idle when East Pons!)
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Smug))),
        // 2. East's Human Pon reaction (must prefer idle AI victim South = 大川!)
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Tilted,
            text: "刚打的发财就被你碰走！".to_string(),
        })),
        // Follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(64, factory)
        .with_pacing(PacingMode::Humanized)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await;

    // East discards W -> after discard release delay, South draws F, thinks, and discards F!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "east-w".to_string(),
            action: PlayerAction::Discard {
                tile: tile("W"),
                from_drawn: false,
            },
        },
    )
    .await;

    // Advance virtual clock in steps until East receives the Pon legal action for South's F.
    let mut pon_seq = None;
    for _ in 0..30 {
        tokio::time::advance(Duration::from_millis(400)).await;
        pump_ai_turn().await;
        for msg in east.drain_all() {
            if let ServerMessage::EventBatch {
                to_seq,
                updated_legal_actions,
                ..
            } = msg
            {
                if updated_legal_actions.contains(&PlayerAction::Pon { tile: tile("F") }) {
                    pon_seq = Some(to_seq);
                }
            }
        }
        if pon_seq.is_some() {
            break;
        }
    }
    let pon_seq = pon_seq.expect("East should be offered Pon on South's discarded F");

    // Exactly 1 LLM call so far (South's post-discard self-check-in; zero on draw!).
    let before_pon = llm.captured();
    assert_eq!(
        before_pon.len(),
        1,
        "expected exactly 1 AI self-check-in after South discarded in Humanized mode, got {}",
        before_pon.len()
    );
    assert!(before_pon[0].system_prompt.contains("大川"));
    assert!(before_pon[0].user_prompt.contains("自家出牌巡检"));

    // East declares Pon(F) -> wakes 1 idle AI preferring South (victim)!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: pon_seq,
            client_action_id: "east-pon-f".to_string(),
            action: PlayerAction::Pon { tile: tile("F") },
        },
    )
    .await;
    yield_tasks().await;
    let pon_msgs = east.drain_all();
    assert!(
        pon_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::South,
                persona_id: PersonaId::QuickHothead,
                mood: PersonaMood::Tilted,
                text,
                ..
            } if text.contains("发财就被你碰走")
        )),
        "Human Pon off South's discard must wake idle victim South (大川): {pon_msgs:?}"
    );
    assert_eq!(
        llm.captured().len(),
        2,
        "Human Pon must wake exactly 1 idle AI"
    );
}

#[tokio::test(start_paused = true)]
async fn slow_think_nudge_drops_if_human_acts_or_enables_ai_assist_before_llm_returns() {
    // Part A: SlowThinkNudge fires (LLM gated) -> human discards (seq advances by >= 1) -> LLM returns -> DROPPED (max_seq_drift == Some(0))!
    // Part B: SlowThinkNudge fires on a fresh turn (LLM gated) -> human enables AI assist (enabled: true) -> LLM returns -> DROPPED!
    let gate_after_action = Arc::new(Notify::new());
    let gate_after_assist = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. Turn 1 SlowThinkNudge (gated until East discards) -> MUST DROP!
        PlannedReply::Gated(
            Arc::clone(&gate_after_action),
            Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                "出完牌后这句催牌绝不该弹出！",
            )),
        ),
        // 2-4. South, West, North Round 1 self-check-ins (silent so all 3 are idle on East's Turn 2)
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 5. Turn 2 SlowThinkNudge (gated until East enables AI assist) -> MUST DROP!
        PlannedReply::Gated(
            Arc::clone(&gate_after_assist),
            Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                "托管接管后这句催牌绝不该弹出！",
            )),
        ),
        // Any subsequent AI self-check-ins stay silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let east_14 = tiles("1m 4m 7m 1s 4s 7s 1p 4p 7p E S W N C");
    let base_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W N");
    let draws = tiles("3m 6m 9m 3s 6s 9s 3p 6p");
    let wall = build_preset_wall(&east_14, &base_13, &base_13, &base_13, &draws, &[])
        .expect("nudge staleness wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let options = TableOptions::with_wall_factory(211, factory)
        .with_pacing(PacingMode::Humanized)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        true,
    )
    .await;

    // Part A: Wait past SLOW_THINK_NUDGE_DELAY so Turn 1 SlowThinkNudge is in-flight (gated).
    tokio::time::advance(SLOW_THINK_NUDGE_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    assert_eq!(
        llm.captured().len(),
        1,
        "Turn 1 SlowThinkNudge should be in-flight"
    );

    // East acts (discards a legal tile) BEFORE the gated SlowThinkNudge LLM returns!
    let legal_discard = start_snap
        .player_view
        .as_ref()
        .expect("player_view")
        .legal_actions
        .iter()
        .find(|a| matches!(a, PlayerAction::Discard { .. }))
        .copied()
        .expect("legal discard on Turn 1");
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "east-act-before-nudge".to_string(),
            action: legal_discard,
        },
    )
    .await;
    yield_tasks().await;
    let discard_msgs = east.drain_all();
    assert!(
        discard_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::EventBatch { .. })),
        "East discard must be accepted before releasing nudge gate: {discard_msgs:?}"
    );

    // Release Turn 1 SlowThinkNudge gate -> MUST be dropped because seq already advanced!
    gate_after_action.notify_waiters();
    yield_tasks().await;
    let after_a = east.drain_all();
    assert!(
        !after_a.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("出完牌后这句催牌")
        )),
        "SlowThinkNudge must drop if human already acted (max_seq_drift == Some(0)): {after_a:?}"
    );

    // Advance virtual clock through South/West/North humanized turns until East gets Turn 2.
    let mut turn2_ready = false;
    for _ in 0..40 {
        tokio::time::advance(Duration::from_millis(500)).await;
        pump_ai_turn().await;
        let _ = east.drain_all();
        east.send(&runtime, &ClientMessage::RequestSnapshot).await;
        let snap = east.recv_snapshot().await;
        if snap.seq > start_snap.seq
            && snap
                .player_view
                .as_ref()
                .is_some_and(|v| !v.legal_actions.is_empty())
        {
            turn2_ready = true;
            break;
        }
    }
    assert!(turn2_ready, "expected East to reach Turn 2");
    let _ = east.drain_all();

    // Part B: Wait past SLOW_THINK_NUDGE_DELAY on Turn 2 so SlowThinkNudge #2 is in-flight (gated).
    let calls_before_nudge2 = llm.captured().len();
    tokio::time::advance(SLOW_THINK_NUDGE_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    assert_eq!(
        llm.captured().len(),
        calls_before_nudge2 + 1,
        "Turn 2 SlowThinkNudge should be in-flight"
    );

    // Human enables AI assist (enabled: true) BEFORE LLM returns (and before AI finishes thinking)!
    east.send(
        &runtime,
        &ClientMessage::ToggleAiAssist {
            seat: Seat::East,
            enabled: true,
        },
    )
    .await;
    let _ = east.drain_all();

    // Immediately release Turn 2 SlowThinkNudge gate while AI assist is active (even before AI discards) -> MUST DROP!
    gate_after_assist.notify_waiters();
    yield_tasks().await;
    let after_b = east.drain_all();
    assert!(
        !after_b.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("托管接管后这句催牌")
        )),
        "SlowThinkNudge must drop when human enables AI assist: {after_b:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn humanized_final_tile_draw_game_skips_stale_ai_discard_checkin_and_wakes_settlement_cleanly(
) {
    // Construct a deterministic 136-tile wall guaranteed to reach DrawGame on South (AI)'s 69th draw:
    // - All 4 seats start with 1m 5m 9m 1s 5s 9s 1p 5p 9p E S W N (52 tiles; all 4 copies used).
    // - Dead wall (14) + East draws hold ALL 3m/7m/3s/7s/3p/7p so AIs can NEVER form sequences.
    // - Each AI draws at most 2 copies of at most 3 tile kinds (never 3 copies, never 7 pairs) -> ZERO wins!
    let base_13 = tiles("1m 5m 9m 1s 5s 9s 1p 5p 9p E S W N");
    let mut east_14 = base_13.clone();
    east_14.push(tile("C"));

    let tail = tiles("3m 3m 3m 3m 7m 7m 7m 7m 3s 3s 3s 3s 7s 7s");
    let east_draws = tiles("7s 7s 3p 3p 3p 3p 7p 7p 7p 7p 2m 4m 6m 8m 2s 4s 6s");
    let south_draws = tiles("2m 4m 6m 8m 2s 4s 6s 8s 2p 4p 6p 8p C F B 8s 2p 4p");
    let west_draws = tiles("2m 4m 6m 8m 2s 4s 6s 8s 2p 4p 6p 8p C F B 6p 8p");
    let north_draws = tiles("2m 4m 6m 8m 2s 4s 6s 8s 2p 4p 6p 8p C F B F B");

    let mut draws = Vec::with_capacity(69);
    for r in 0..17 {
        draws.push(south_draws[r]);
        draws.push(west_draws[r]);
        draws.push(north_draws[r]);
        draws.push(east_draws[r]);
    }
    draws.push(south_draws[17]);

    let wall = build_preset_wall(&east_14, &base_13, &base_13, &base_13, &draws, &tail)
        .expect("deterministic draw-game 136 wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    // Respond silently to all routine check-ins, and speak on HandSettled (小局结算复盘)!
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("小局结算复盘") {
            Ok(BanterOutput::spoken(
                PersonaMood::Deadpan,
                "牌墙摸穿了，荒庄白忙活！",
            ))
        } else {
            Ok(BanterOutput::silent(PersonaMood::Deadpan))
        }
    });

    let options = TableOptions::with_wall_factory(307, factory)
        .with_pacing(PacingMode::Humanized)
        .with_ai_budget(DecisionBudget::Deterministic { max_samples: 4 })
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let _ = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SetPace {
            pace: TablePace::Fast,
        },
    )
    .await;
    let _ = east.drain_all();

    // Play the hand in PacingMode::Humanized: East always discards its drawn tile until wall_remaining == 1,
    // then step in 50ms increments (< 120ms Fast discard_release_delay) to observe the exact split
    // between final AI TileDiscarded and deferred HandSettled(DrawGame).
    #[derive(Default)]
    struct DrawGameProbe {
        saw_draw_game: bool,
        saw_settlement_banter: bool,
        final_discard_seat: Option<Seat>,
        calls_right_after_final_discard: Option<usize>,
    }
    impl DrawGameProbe {
        fn process(
            &mut self,
            msgs: Vec<ServerMessage>,
            wall_remaining: u8,
            llm: &ScriptedLlmClient,
        ) {
            for msg in msgs {
                match msg {
                    ServerMessage::EventBatch { events, .. } => {
                        for ev in events {
                            match ev.kind {
                                PlayerEventKind::TileDiscarded { seat, .. }
                                    if seat != Seat::East && wall_remaining == 0 =>
                                {
                                    self.final_discard_seat = Some(seat);
                                    self.calls_right_after_final_discard =
                                        Some(llm.captured().len());
                                }
                                PlayerEventKind::HandSettled {
                                    settlement:
                                        HandSettlement {
                                            outcome: HandOutcome::DrawGame,
                                            ..
                                        },
                                } => {
                                    self.saw_draw_game = true;
                                }
                                _ => {}
                            }
                        }
                    }
                    ServerMessage::TableBanter { text, .. } if text.contains("荒庄白忙活") => {
                        self.saw_settlement_banter = true;
                    }
                    _ => {}
                }
            }
        }
    }

    let mut action_idx = 0usize;
    let mut probe = DrawGameProbe::default();
    let mut calls_before_final_discard = 0usize;
    let mut last_wall_remaining = u8::MAX;

    for _ in 0..4_000 {
        // Drain any AI EventBatch that finished on the Rayon pool between iterations
        // before sending RequestSnapshot so recv_snapshot never races with EventBatch.
        probe.process(east.drain_all(), last_wall_remaining, &llm);
        if probe.saw_draw_game {
            yield_tasks().await;
            probe.process(east.drain_all(), last_wall_remaining, &llm);
            break;
        }

        east.send(&runtime, &ClientMessage::RequestSnapshot).await;
        let snap = east.recv_snapshot().await;
        let Some(view) = snap.player_view.as_ref() else {
            break;
        };
        last_wall_remaining = view.wall_remaining;
        if let Some(discard) = view
            .legal_actions
            .iter()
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
                view.legal_actions
                    .iter()
                    .find(|a| matches!(a, PlayerAction::Discard { .. }))
            })
            .copied()
        {
            action_idx += 1;
            east.send(
                &runtime,
                &ClientMessage::SubmitAction {
                    expected_seq: snap.seq,
                    client_action_id: format!("dg-{action_idx}"),
                    action: discard,
                },
            )
            .await;
        } else if view.legal_actions.contains(&PlayerAction::Pass) {
            action_idx += 1;
            east.send(
                &runtime,
                &ClientMessage::SubmitAction {
                    expected_seq: snap.seq,
                    client_action_id: format!("dg-pass-{action_idx}"),
                    action: PlayerAction::Pass,
                },
            )
            .await;
        }

        if view.wall_remaining == 0 && probe.final_discard_seat.is_none() {
            calls_before_final_discard = llm.captured().len();
        }

        let step = if view.wall_remaining <= 1 {
            Duration::from_millis(50)
        } else {
            Duration::from_millis(600)
        };
        tokio::time::advance(step).await;
        yield_tasks().await;
        std::thread::sleep(Duration::from_millis(2));
        yield_tasks().await;

        probe.process(east.drain_all(), view.wall_remaining, &llm);

        if probe.saw_draw_game {
            yield_tasks().await;
            probe.process(east.drain_all(), view.wall_remaining, &llm);
            break;
        }
    }

    let DrawGameProbe {
        saw_draw_game,
        saw_settlement_banter,
        final_discard_seat,
        calls_right_after_final_discard,
    } = probe;

    assert!(
        saw_draw_game,
        "expected hand to settle as DrawGame (last_wall_remaining={last_wall_remaining}, action_idx={action_idx})"
    );
    assert!(
        saw_settlement_banter,
        "HandSettled(DrawGame) must wake an idle AI cleanly without being blocked"
    );
    let final_discard_seat =
        final_discard_seat.expect("expected final AI TileDiscarded at wall_remaining == 0");
    assert_eq!(
        calls_right_after_final_discard,
        Some(calls_before_final_discard),
        "final-tile DrawGame discard by {final_discard_seat:?} must NOT schedule a stale AiDiscard self-check-in"
    );
    let captured = llm.captured();
    let last_req = captured.last().expect("at least one LLM call");
    assert!(
        last_req.user_prompt.contains("小局结算复盘") && last_req.user_prompt.contains("荒庄"),
        "final LLM call must be HandSettled(DrawGame) recap, not a stale AiDiscard check-in:\n{}",
        last_req.user_prompt
    );
    // Verify the final-discarding AI NEVER got a stale AiDiscard check-in on that final wall_remaining == 0 discard.
    assert!(
        !captured.iter().any(|req| {
            req.seat == Some(final_discard_seat)
                && req.user_prompt.contains("自家出牌巡检")
                && req.user_prompt.contains("牌墙进度：剩余 0 张")
        }),
        "no AiDiscard self-check-in may fire for {final_discard_seat:?} on the final wall_remaining == 0 DrawGame discard"
    );
}

#[tokio::test(start_paused = true)]
async fn delayed_followup_1s_window_skips_routine_discards_and_preempts_on_high_priority() {
    // Part A: During the 1s delayed follow-up window after South speaks, routine AiDiscard
    // check-ins from West & North are SKIPPED so the follow-up chain fires cleanly at t=1s.
    let east_14 = tiles("1p 4p 7m 8m 9m 6s 7s 8s 2p 3p 6p C C C");
    let south_13 = tiles("123m 456m 78p 23s 55p 9s");
    let west_13 = tiles("2m 5m 8m 5s 8s 3p 6p 9p E S W F F");
    let north_13 = tiles("3m 6m 9m 4s 7s 1p 4p 7p E S W N B");
    let draws = tiles("9p B N 2m 5p N B 3m");
    let wall_a = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("followup beat protection wall");
    let factory_a: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall_a.clone(),
        )))
    });

    let llm_a = ScriptedLlmClient::from_replies(vec![
        // 1. South R1 routine check-in speaks immediately -> enters 1s follow-up window.
        //    West & North discard during t=0 (inside 1s window) -> MUST BE SKIPPED!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            "这手牌挺顺的呀！",
        ))),
        // 2. Follow-up at t=1s speaks cleanly!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "顺啥顺，等下就卡张！",
        ))),
        // 3. Round-2 follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let rt_a = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14205, factory_a)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm_a.clone()),
    );
    let mut east_a = VirtualClient::connect(&rt_a, "ea", "小王").await;
    let snap_a = start_solo_east_table(
        &rt_a,
        &mut east_a,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    // East discards 1p -> South discards & speaks (entering 1s follow-up window), then West & North discard at t=0.
    east_a
        .send(
            &rt_a,
            &ClientMessage::SubmitAction {
                expected_seq: snap_a.seq,
                client_action_id: "ea-d1".to_string(),
                action: PlayerAction::Discard {
                    tile: tile("1p"),
                    from_drawn: false,
                },
            },
        )
        .await;
    pump_ai_turn().await;
    let _ = east_a.drain_all();

    assert_eq!(
        llm_a.captured().len(),
        1,
        "West & North routine AiDiscard check-ins during South's 1s follow-up window must be skipped, got {}",
        llm_a.captured().len()
    );

    // Advance past 1s follow-up beat -> follow-up fires cleanly!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let followup_msgs = east_a.drain_all();
    assert!(
        followup_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                reply_to_seat: Some(Seat::South),
                text,
                ..
            } if text.contains("等下就卡张")
        )),
        "1s delayed follow-up must fire cleanly after routine discards yielded: {followup_msgs:?}"
    );
    let cap_a = llm_a.captured();
    assert_eq!(cap_a.len(), 2);
    assert!(cap_a[1].user_prompt.contains("【牌友接茬判断】"));

    // Part B: During the 1s delayed follow-up window, a high-priority TableChat arriving at t=+300ms
    // IMMEDIATELY cancels the waiting follow-up and runs instead; when t=+1100ms passes, the cancelled
    // follow-up MUST NOT fire (even though TableChat returned silent and the table is now idle)!
    let east_kong = tiles("F F F F 1p 4p 7m 8m 9m 2s 5s 8s 3p 6p");
    let south_b = tiles("123m 456m 789p 23s 55p");
    let west_b = tiles("2m 5m 8m 3s 6s 9s 2p 5p 8p E S W B");
    let north_b = tiles("3m 6m 9m 4s 7s 1p 3p 6p 9p E S N B");
    let draws_b = tiles("8p N B 2m");
    let tail_draws_b = tiles("9s");
    let wall_b = build_preset_wall(
        &east_kong,
        &south_b,
        &west_b,
        &north_b,
        &draws_b,
        &tail_draws_b,
    )
    .expect("followup preemption wall");
    let factory_b: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall_b.clone(),
        )))
    });

    let llm_b = ScriptedLlmClient::from_replies(vec![
        // 1. ConcealedKong(F) opener at t=0 speaks -> arms 1s follow-up window.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "开局暗杠这么猛！",
        ))),
        // 2. TableChat at t=+300ms cancels the waiting follow-up and runs immediately (returns silent,
        //    leaving the table completely idle BEFORE t=1s!).
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Sentinel: if the cancelled follow-up erroneously fired at t=1s, it would consume this reply!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "被抢占的旧接茬绝不该再触发！",
        ))),
    ]);

    let rt_b = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14206, factory_b)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm_b.clone()),
    );
    let mut east_b = VirtualClient::connect(&rt_b, "eb", "小王").await;
    let snap_b = start_solo_east_table(
        &rt_b,
        &mut east_b,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    // 1. ConcealedKong opener speaks at t=0 -> arms 1s follow-up window.
    east_b
        .send(
            &rt_b,
            &ClientMessage::SubmitAction {
                expected_seq: snap_b.seq,
                client_action_id: "eb-ckong".to_string(),
                action: PlayerAction::ConcealedKong { tile: tile("F") },
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_b.drain_all();
    assert_eq!(llm_b.captured().len(), 1);

    // 2. At t=+300ms: East sends TableChat -> IMMEDIATELY cancels waiting follow-up & dispatches!
    tokio::time::advance(Duration::from_millis(300)).await;
    east_b
        .send(
            &rt_b,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_b.drain_all();
    assert_eq!(llm_b.captured().len(), 2);
    assert!(llm_b.captured()[1].user_prompt.contains("【牌桌插话回应】"));

    // 3. Advance past t=1.1s -> the cancelled ConcealedKong follow-up MUST NOT fire!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY).await;
    yield_tasks().await;
    let late_msgs = east_b.drain_all();
    assert_eq!(
        llm_b.captured().len(),
        2,
        "preempted 1s follow-up must stay cancelled even after high-priority reply finishes silently"
    );
    assert!(
        !late_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "cancelled follow-up must emit no TableBanter: {late_msgs:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn hand_settled_aborts_in_flight_routine_checkin_and_dispatches_settlement_immediately() {
    // East starts 1 tile away from Tsumo (needs 1m on Round 1 draw after discarding 9p).
    // Round 1: East discards 9p -> South, West, North discard (South triggers gated routine AiDiscard check-in)
    // -> East draws 1m -> East declares Tsumo while South's routine check-in is STILL gated!
    let east_14 = tiles("11m 222m 333m 444m C C 9p");
    let south_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W B");
    let west_13 = tiles("3m 6m 9m 3s 6s 9s 3p 6p 9p E S W B");
    let north_13 = tiles("4m 7m 9m 4s 7s 9s 4p 7p 8p E S N B");
    // Draw order: South(N), West(N), North(F), East(1m -> Tsumo!).
    let draws = tiles("N N F 1m 5p 6p 7p 8p");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("settlement preemption wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let routine_gate = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. South's Round 1 routine AiDiscard check-in — gated in-flight when Tsumo arrives!
        PlannedReply::Gated(
            Arc::clone(&routine_gate),
            Ok(BanterOutput::spoken(
                PersonaMood::Plotting,
                "过时的局中吐槽绝对不许出现在结算屏！",
            )),
        ),
        // 2. HandSettled recap — MUST dispatch immediately after aborting routine check-in!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            "刚摸进来就自摸了，这手牌也太顺了吧！",
        ))),
        // Settlement follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(14202, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut cur_seq = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await
    .seq;

    // East discards 9p -> South discards (triggers gated routine check-in), West/North skip, East draws 1m!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-d1".to_string(),
            action: PlayerAction::Discard {
                tile: tile("9p"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    assert_eq!(
        llm.captured().len(),
        1,
        "only South's gated routine check-in should be in-flight before Tsumo"
    );
    assert!(llm.captured()[0].user_prompt.contains("【自家出牌巡检】"));

    // East declares Tsumo BEFORE routine_gate ever opens!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-tsumo".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    let settled_msgs = east.drain_all();

    // Settlement recap MUST have preempted South's routine check-in and dispatched immediately!
    let captured = llm.captured();
    assert_eq!(
        captured.len(),
        2,
        "HandSettled must abort in-flight routine check-in and dispatch immediately, got {} calls",
        captured.len()
    );
    assert!(
        captured[1].user_prompt.contains("【小局结算复盘】"),
        "second request must be HandSettled recap: {}",
        captured[1].user_prompt
    );
    assert!(
        settled_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("刚摸进来就自摸了")
        )),
        "settlement banter must deliver immediately without waiting for stale routine check-in: {settled_msgs:?}"
    );

    // Even if the stale routine check-in's gate later opens, its outdated line MUST NEVER appear!
    routine_gate.notify_waiters();
    yield_tasks().await;
    let late_msgs = east.drain_all();
    assert!(
        !late_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("过时的局中吐槽")
        )),
        "aborted routine check-in must never appear on settlement screen: {late_msgs:?}"
    );
    assert!(
        !late_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                seat: Seat::South,
                mood: PersonaMood::Plotting,
                ..
            }
        )),
        "aborted routine check-in must not emit stale mood updates: {late_msgs:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn high_priority_pending_keeps_latest_midhand_and_never_overwrites_hand_settled() {
    // Part A: While TableChat #1 is gated in-flight, TableChat #2 arrives (queued) and then
    // Human ConcealedKong arrives (overwrites TableChat #2) -> only ConcealedKong runs next!
    let east_kong = tiles("F F F F 1m 4m 7m 1s 4s 7s 1p 4p 7p 9p");
    let other_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W B");
    let draws = tiles("3m 6m 9m 3s");
    let tail_draws = tiles("9s");
    let wall_a = build_preset_wall(
        &east_kong,
        &other_13,
        &other_13,
        &other_13,
        &draws,
        &tail_draws,
    )
    .expect("overwrite test wall");
    let factory_a: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall_a.clone(),
        )))
    });

    let gate_a = Arc::new(Notify::new());
    let llm_a = ScriptedLlmClient::from_replies(vec![
        PlannedReply::Gated(
            Arc::clone(&gate_a),
            Ok(BanterOutput::spoken(
                PersonaMood::Smug,
                "第一条互动刚说完！",
            )),
        ),
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "只回应最新的暗杠！",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);
    let rt_a = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14203, factory_a)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm_a.clone()),
    );
    let mut east_a = VirtualClient::connect(&rt_a, "ea", "小王").await;
    let snap_a = start_solo_east_table(
        &rt_a,
        &mut east_a,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    // 1. TableChat #1 occupies the single table-wide slot.
    east_a
        .send(
            &rt_a,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_a.drain_all();
    assert_eq!(llm_a.captured().len(), 1);

    // 2. Advance past 4s TableChat cooldown and send TableChat #2 (enters pending slot),
    //    then immediately declare ConcealedKong(F) (overwrites TableChat #2 in pending slot!).
    tokio::time::advance(Duration::from_secs(5)).await;
    east_a
        .send(
            &rt_a,
            &ClientMessage::SendTableChat {
                text: "就这？".to_string(),
            },
        )
        .await;
    east_a
        .send(
            &rt_a,
            &ClientMessage::SubmitAction {
                expected_seq: snap_a.seq,
                client_action_id: "ea-ckong".to_string(),
                action: PlayerAction::ConcealedKong { tile: tile("F") },
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_a.drain_all();
    assert_eq!(llm_a.captured().len(), 1);

    // 3. Release gate_a -> TableChat #1 commits, then ONLY ConcealedKong runs (TableChat #2 was overwritten)!
    gate_a.notify_waiters();
    yield_tasks().await;
    let _ = east_a.drain_all();
    let cap_a = llm_a.captured();
    assert_eq!(
        cap_a.len(),
        2,
        "only the latest mid-hand high-priority event should run after in-flight releases, got {}",
        cap_a.len()
    );
    assert!(
        cap_a[1].user_prompt.contains("暗杠一手（牌面保密未知）")
            && !cap_a[1].user_prompt.contains("【牌桌插话回应】"),
        "expected ConcealedKong to overwrite earlier pending TableChat:\n{}",
        cap_a[1].user_prompt
    );
    assert!(
        cap_a[1]
            .history
            .iter()
            .any(|m| m.content.contains("第一条互动刚说完")),
        "dequeued ConcealedKong must see TableChat #1's newly committed banter in multi-turn history:\nhistory={:?}\nuser_prompt={}",
        cap_a[1].history,
        cap_a[1].user_prompt
    );

    // Part B: While TableChat #1 (HighPriority) is gated in-flight, East declares Tsumo (HandSettled
    // queues behind HighPriority). Then East sends TableChat #2 -> MUST NOT overwrite HandSettled!
    let east_win = tiles("111m 222m 333m 444m C C");
    let other_13_b = tiles("58m 147s 147p E S W N B");
    let wall_b = build_preset_wall(&east_win, &other_13_b, &other_13_b, &other_13_b, &[], &[])
        .expect("settlement priority wall");
    let factory_b: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall_b.clone(),
        )))
    });
    let gate_b = Arc::new(Notify::new());
    let llm_b = ScriptedLlmClient::from_replies(vec![
        PlannedReply::Gated(
            Arc::clone(&gate_b),
            Ok(BanterOutput::silent(PersonaMood::Deadpan)),
        ),
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            "结算复盘绝不被后续插话顶掉！",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);
    let rt_b = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14204, factory_b)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm_b.clone()),
    );
    let mut east_b = VirtualClient::connect(&rt_b, "eb", "小王").await;
    let snap_b = start_solo_east_table(
        &rt_b,
        &mut east_b,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    // 1. TableChat #1 occupies the single table-wide slot (HighPriority).
    east_b
        .send(
            &rt_b,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_b.drain_all();
    assert_eq!(llm_b.captured().len(), 1);

    // 2. East declares Tsumo -> HandSettled queues in pending_high_priority (highest priority).
    east_b
        .send(
            &rt_b,
            &ClientMessage::SubmitAction {
                expected_seq: snap_b.seq,
                client_action_id: "eb-tsumo".to_string(),
                action: PlayerAction::Tsumo,
            },
        )
        .await;
    yield_tasks().await;
    let _ = east_b.drain_all();

    // 3. Advance past 4s TableChat cooldown and send TableChat #2 -> rejected in BetweenHands and MUST NOT overwrite HandSettled!
    tokio::time::advance(Duration::from_secs(5)).await;
    east_b
        .send(
            &rt_b,
            &ClientMessage::SendTableChat {
                text: "搞快点".to_string(),
            },
        )
        .await;
    yield_tasks().await;
    let rejected_b = east_b.drain_all();
    assert!(
        rejected_b
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "BetweenHands TableChat must be rejected: {rejected_b:?}"
    );
    assert_eq!(llm_b.captured().len(), 1);

    // 4. Release gate_b -> HandSettled MUST run next (NOT TableChat #2)!
    gate_b.notify_waiters();
    yield_tasks().await;
    let msgs_b = east_b.drain_all();
    let cap_b = llm_b.captured();
    assert_eq!(cap_b.len(), 2);
    assert!(
        cap_b[1].user_prompt.contains("【小局结算复盘】"),
        "pending HandSettled must NEVER be overwritten by TableChat:\n{}",
        cap_b[1].user_prompt
    );
    assert!(
        msgs_b.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("结算复盘绝不被后续插话顶掉")
        )),
        "expected HandSettled banter to deliver after gate_b releases: {msgs_b:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn timeout_transport_error_and_stale_drop_release_single_slot_and_drain_pending_high_priority(
) {
    let east_kong = tiles("F F F F 1m 4m 7m 1s 4s 7s 1p 4p 7p 9p");
    let other_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W B");
    let draws = tiles("3m 6m 9m 3s");
    let tail_draws = tiles("9s");
    let kong_wall = build_preset_wall(
        &east_kong,
        &other_13,
        &other_13,
        &other_13,
        &draws,
        &tail_draws,
    )
    .expect("kong wall");

    // Case 1: In-flight banter hits ASYNC_BANTER_TIMEOUT while ConcealedKong is queued ->
    // slot releases on timeout and queued ConcealedKong immediately dispatches & recovers!
    {
        let wall = kong_wall.clone();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let never_gate = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_replies(vec![
            PlannedReply::Gated(
                Arc::clone(&never_gate),
                Ok(BanterOutput::spoken(PersonaMood::Smug, "永远不会返回")),
            ),
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Nervous,
                "超时释放后暗杠接棒成功！",
            ))),
            PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        ]);
        let rt = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(14210, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone()),
        );
        let mut east = VirtualClient::connect(&rt, "e1", "小王").await;
        let snap = start_solo_east_table(
            &rt,
            &mut east,
            MatchMode::FreeTable,
            DEFAULT_MIDHAND_PERSONAS,
            false,
        )
        .await;

        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        east.send(
            &rt,
            &ClientMessage::SubmitAction {
                expected_seq: snap.seq,
                client_action_id: "t1-ckong".to_string(),
                action: PlayerAction::ConcealedKong { tile: tile("F") },
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();
        assert_eq!(llm.captured().len(), 1);

        tokio::time::advance(ASYNC_BANTER_TIMEOUT + Duration::from_millis(50)).await;
        yield_tasks().await;
        let msgs = east.drain_all();
        assert_eq!(
            llm.captured().len(),
            2,
            "timeout must release single slot and drain queued ConcealedKong"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::LlmStatusNotice {
                    available: false,
                    ..
                }
            )),
            "expected outage notice on timeout: {msgs:?}"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter { text, .. } if text.contains("超时释放后暗杠接棒成功")
            )),
            "queued ConcealedKong must deliver immediately after timeout releases slot: {msgs:?}"
        );
    }

    // Case 2: In-flight banter returns Err(LlmError::Transport) while ConcealedKong is queued ->
    // slot releases on error and queued ConcealedKong immediately dispatches!
    {
        let wall = kong_wall.clone();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let err_gate = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_replies(vec![
            PlannedReply::Gated(
                Arc::clone(&err_gate),
                Err(LlmError::Transport {
                    endpoint: "http://127.0.0.1:8081".to_string(),
                    reason: "connection reset".to_string(),
                }),
            ),
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                "报错释放后暗杠接棒成功！",
            ))),
            PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        ]);
        let rt = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(14211, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone()),
        );
        let mut east = VirtualClient::connect(&rt, "e2", "小王").await;
        let snap = start_solo_east_table(
            &rt,
            &mut east,
            MatchMode::FreeTable,
            DEFAULT_MIDHAND_PERSONAS,
            false,
        )
        .await;

        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        east.send(
            &rt,
            &ClientMessage::SubmitAction {
                expected_seq: snap.seq,
                client_action_id: "t2-ckong".to_string(),
                action: PlayerAction::ConcealedKong { tile: tile("F") },
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();
        assert_eq!(llm.captured().len(), 1);

        err_gate.notify_waiters();
        yield_tasks().await;
        let msgs = east.drain_all();
        assert_eq!(
            llm.captured().len(),
            2,
            "LLM error must release single slot and drain queued ConcealedKong"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter { text, .. } if text.contains("报错释放后暗杠接棒成功")
            )),
            "queued ConcealedKong must deliver immediately after LLM error releases slot: {msgs:?}"
        );
    }

    // Case 3: In-flight TableChat #1 drifts past STRONG_RECENCY_MAX_SEQ_DRIFT (stale-dropped on commit)
    // while a fresh TableChat #2 is queued -> stale job drops, slot releases, TableChat #2 dispatches!
    {
        let east_h1 = tiles("1m 4m 7m 1s 4s 7s 1p 4p 7p E S W N C");
        let base_13 = tiles("2m 5m 8m 2s 5s 8s 2p 5p 8p E S W N");
        let draws_h1 = tiles("3m 6m 9m 3s 6s 9s 3p 6p 9p B F C");
        let drift_wall = build_preset_wall(&east_h1, &base_13, &base_13, &base_13, &draws_h1, &[])
            .expect("drift wall");
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                drift_wall.clone(),
            )))
        });
        let stale_gate = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_replies(vec![
            PlannedReply::Gated(
                Arc::clone(&stale_gate),
                Ok(BanterOutput::spoken(
                    PersonaMood::Smug,
                    "过时的第一条插话必须丢弃！",
                )),
            ),
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Plotting,
                "过时丢弃后新鲜插话立刻接棒！",
            ))),
            PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        ]);
        let rt = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(14212, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone()),
        );
        let mut east = VirtualClient::connect(&rt, "e3", "小王").await;
        let mut cur_seq = start_solo_east_table(
            &rt,
            &mut east,
            MatchMode::FreeTable,
            DEFAULT_MIDHAND_PERSONAS,
            false,
        )
        .await
        .seq;

        // Send TableChat #1 (gated).
        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "就这？".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();
        assert_eq!(llm.captured().len(), 1);

        // Advance 2 rounds (> STRONG_RECENCY_MAX_SEQ_DRIFT = 10) while TableChat #1 is still gated.
        for (idx, discard_tile) in [tile("C"), tile("1m")].into_iter().enumerate() {
            east.send(
                &rt,
                &ClientMessage::SubmitAction {
                    expected_seq: cur_seq,
                    client_action_id: format!("stale-d-{idx}"),
                    action: PlayerAction::Discard {
                        tile: discard_tile,
                        from_drawn: false,
                    },
                },
            )
            .await;
            pump_ai_turn().await;
            for msg in east.drain_all() {
                if let ServerMessage::EventBatch { to_seq, .. } = msg {
                    cur_seq = to_seq;
                }
            }
        }

        // Advance past 4s TableChat cooldown and queue fresh TableChat #2 at current seq.
        tokio::time::advance(Duration::from_secs(5)).await;
        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "搞快点".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();
        assert_eq!(llm.captured().len(), 1);

        // Release stale TableChat #1 -> dropped_stale, slot releases, fresh TableChat #2 dispatches!
        stale_gate.notify_waiters();
        yield_tasks().await;
        let msgs = east.drain_all();
        assert_eq!(
            llm.captured().len(),
            2,
            "stale-dropped job must release single slot and drain queued fresh TableChat"
        );
        assert!(
            !msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter { text, .. } if text.contains("过时的第一条插话")
            )),
            "stale TableChat #1 must not emit: {msgs:?}"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter { text, .. } if text.contains("过时丢弃后新鲜插话立刻接棒")
            )),
            "fresh TableChat #2 must deliver after stale job releases slot: {msgs:?}"
        );
    }
}

#[derive(Debug, Default)]
struct RecordingTtsClient {
    captured: std::sync::Mutex<Vec<TtsSynthesisRequest>>,
}

impl RecordingTtsClient {
    fn captured(&self) -> Vec<TtsSynthesisRequest> {
        self.captured.lock().expect("tts lock").clone()
    }
}

impl TtsClient for RecordingTtsClient {
    fn endpoint(&self) -> &str {
        "http://recording-tts.local:8081"
    }

    fn health_check(&self) -> TtsFuture<'_, Result<TtsHealthStatus, TtsError>> {
        Box::pin(async {
            Ok(TtsHealthStatus {
                endpoint: "http://recording-tts.local:8081".to_string(),
                backend: Some("mock".to_string()),
                model: Some("mock-tts".to_string()),
            })
        })
    }

    fn synthesize(
        &self,
        request: TtsSynthesisRequest,
    ) -> TtsFuture<'_, Result<TtsAudioOutput, TtsError>> {
        self.captured.lock().expect("tts lock").push(request);
        Box::pin(async {
            Ok(TtsAudioOutput {
                wav_bytes: Vec::new(),
                duration_ms: 100,
            })
        })
    }

    fn synthesize_stream(
        &self,
        request: TtsSynthesisRequest,
    ) -> TtsFuture<'_, Result<TtsAudioStream, TtsError>> {
        self.captured.lock().expect("tts lock").push(request);
        Box::pin(async {
            let chunk: Result<hyper::body::Bytes, TtsError> =
                Ok(hyper::body::Bytes::from_static(&[0u8; 64]));
            let stream = futures_util::stream::iter(vec![chunk]);
            Ok(TtsAudioStream {
                format: PcmAudioFormat::mono(DEFAULT_TTS_SAMPLE_RATE),
                chunks: Box::pin(stream),
            })
        })
    }
}

#[tokio::test(start_paused = true)]
async fn dedup_allows_repeated_short_catchphrases_within_four_effective_chars() {
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    // Each short catchphrase has <= 4 effective chars after stripping punctuation & spaces,
    // repeated consecutively — ALL must broadcast as TableBanter without dedup interception.
    let catchphrases = [
        "稳咯！",
        "稳咯！",
        "哇！",
        "哇！",
        "啧",
        "啧",
        "没毛病",
        "没毛病！",
        "挺好的",
        "挺好的！",
    ];
    let mut replies = Vec::new();
    for phrase in catchphrases {
        replies.push(PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            phrase,
        ))));
        // Silence the 1s follow-up so each TableChat maps 1:1 to one catchphrase.
        replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
            PersonaMood::Deadpan,
        ))));
    }

    let llm = ScriptedLlmClient::from_replies(replies);
    let rt = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14301, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm.clone()),
    );
    let mut east = VirtualClient::connect(&rt, "e1", "小王").await;
    let _ = start_solo_east_table(
        &rt,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    let mut delivered_texts = Vec::new();
    for (idx, expected) in catchphrases.iter().enumerate() {
        if idx > 0 {
            tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
            yield_tasks().await;
            let _ = east.drain_all();
        }
        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        for msg in east.drain_all() {
            if let ServerMessage::TableBanter { text, .. } = msg {
                delivered_texts.push(text);
            }
        }
        // Let silent follow-up clear before next emote.
        tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
        yield_tasks().await;
        let _ = east.drain_all();
        assert_eq!(
            delivered_texts.last().map(String::as_str),
            Some(*expected),
            "short catchphrase #{idx} ('{expected}') must never be blocked by dedup"
        );
    }

    assert_eq!(
        delivered_texts.len(),
        catchphrases.len(),
        "all repeated <=4-char short catchphrases must broadcast: {delivered_texts:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn dedup_silently_downgrades_exact_and_near_duplicate_long_lines_preserving_mood_skipping_tts_and_cross_match(
) {
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let tts = Arc::new(RecordingTtsClient::default());

    let llm = ScriptedLlmClient::from_replies(vec![
        // Match 1, Emote 1 (opener): first occurrence -> MUST broadcast + trigger TTS.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "这风刮得把人冻坏了！",
        ))),
        // Match 1, Emote 1 follow-up -> silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Match 1, Emote 2: near-duplicate ("这北风刮得人冻坏了！") with NEW mood Tilted ->
        // MUST be silently downgraded (NO TableBanter, NO TTS, NO follow-up, NO retry, YES PersonaMoodUpdated).
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            "这北风刮得人冻坏了！",
        ))),
        // Match 1, Emote 3: exact normalized repeat with different punctuation & NEW mood Nervous ->
        // MUST be silently downgraded (NO TableBanter, NO TTS, YES PersonaMoodUpdated).
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "这风刮得把人冻坏了。",
        ))),
        // Match 2, Emote 1: near-duplicate against Match 1's cross-match tail with NEW mood Tilted ->
        // MUST be silently downgraded!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            "这北风刮得人冻坏了！",
        ))),
        // Match 2, Emote 2: exact repeat against Match 1's cross-match tail with NEW mood Nervous ->
        // MUST be silently downgraded!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "这风刮得把人冻坏了！",
        ))),
    ]);

    let rt = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14302, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm.clone())
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&rt, "e1", "小王").await;
    let _ = start_solo_east_table(
        &rt,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    // 1. Match 1, Emote 1 -> broadcasts original line & dispatches 1 TTS request.
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "这把我要胡大的".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let msgs1 = east.drain_all();
    assert!(
        msgs1.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text == "这风刮得把人冻坏了！"
        )),
        "first long line must broadcast: {msgs1:?}"
    );
    assert_eq!(
        tts.captured().len(),
        1,
        "first spoken line must invoke TTS once"
    );
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        2,
        "opener + silent follow-up = 2 LLM calls"
    );

    // 2. Match 1, Emote 2 -> near-duplicate ("这北风刮得人冻坏了！") silently downgraded!
    tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "就这？".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let msgs2 = east.drain_all();
    assert!(
        !msgs2
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "near-duplicate long line must NOT emit TableBanter: {msgs2:?}"
    );
    assert!(
        msgs2.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Tilted,
                ..
            }
        )),
        "dedup downgrade must still emit PersonaMoodUpdated when mood changed: {msgs2:?}"
    );
    assert_eq!(
        tts.captured().len(),
        1,
        "dedup downgrade must NOT trigger TTS synthesis"
    );
    // Advance past 1s follow-up window -> NO follow-up chain & NO LLM retry!
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(200)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        3,
        "dedup downgrade must NOT trigger follow-up chain or second LLM retry"
    );

    // 3. Match 1, Emote 3 -> exact normalized repeat with different punctuation silently downgraded!
    tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "这把我要胡大的".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let msgs3 = east.drain_all();
    assert!(
        !msgs3
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "exact normalized repeat must NOT emit TableBanter: {msgs3:?}"
    );
    assert!(
        msgs3.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Nervous,
                ..
            }
        )),
        "exact repeat downgrade must still emit PersonaMoodUpdated: {msgs3:?}"
    );
    assert_eq!(tts.captured().len(), 1);
    assert_eq!(llm.captured().len(), 4);

    // 4. Disband Match 1 -> Start Match 2 -> cross-match tail MUST also trigger dedup!
    east.send(&rt, &ClientMessage::RequestDisbandMatch).await;
    let lobby = east.recv_snapshot().await;
    assert_eq!(lobby.phase, TablePhase::Lobby);
    let _ = east.drain_all();

    east.send(&rt, &ClientMessage::StartMatch).await;
    let m2 = east.recv_snapshot().await;
    assert_eq!(m2.phase, TablePhase::InMatch);
    let _ = east.drain_all();

    // Match 2, Emote 1 -> near-duplicate of Match 1's cross-match tail!
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "这把我要胡大的".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let m2_msgs1 = east.drain_all();
    assert!(
        !m2_msgs1
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "near-duplicate of Match 1 cross-match tail must NOT emit TableBanter: {m2_msgs1:?}"
    );
    assert!(
        m2_msgs1.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Tilted,
                ..
            }
        )),
        "cross-match dedup downgrade must still emit PersonaMoodUpdated: {m2_msgs1:?}"
    );
    assert_eq!(tts.captured().len(), 1);
    assert_eq!(llm.captured().len(), 5);

    // Match 2, Emote 2 -> exact repeat of Match 1's cross-match tail!
    tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "就这？".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let m2_msgs2 = east.drain_all();
    assert!(
        !m2_msgs2
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "exact repeat of Match 1 cross-match tail must NOT emit TableBanter: {m2_msgs2:?}"
    );
    assert!(
        m2_msgs2.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Nervous,
                ..
            }
        )),
        "cross-match exact repeat downgrade must still emit PersonaMoodUpdated: {m2_msgs2:?}"
    );
    assert_eq!(tts.captured().len(), 1);
    assert_eq!(llm.captured().len(), 6);
}

#[tokio::test(start_paused = true)]
async fn dedup_allows_distinct_long_lines_and_downgrade_releases_slot_for_queued_high_priority() {
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let gate = Arc::new(Notify::new());

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. Short catchphrase ("没毛病！") + silent follow-up.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(PersonaMood::Smug, "没毛病！"))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 2. Distinct long line #1 + silent follow-up.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            "这手牌看着挺顺的，稳稳当当摸下去",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 3. Distinct long line #2 (shares "这手牌" but totally different meaning) + silent follow-up.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "这手牌全拆散了，今天运气真背",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 4. Distinct long line #3 (contains earlier <=4-char catchphrase "没毛病") + silent follow-up.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "没毛病，我顺手把七条给碰下来",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 5. Gated TableChat -> resolves with a DUPLICATE long line! Must downgrade, release slot,
        //    and immediately drain queued TableChat #6!
        PlannedReply::Gated(
            Arc::clone(&gate),
            Ok(BanterOutput::spoken(
                PersonaMood::Tilted,
                "这手牌看着挺顺的，稳稳当当摸下去！",
            )),
        ),
        // 6. Queued high-priority TableChat -> dequeues right after #5 downgrades and broadcasts!
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            "刚才那把不算数，下巡看我自摸清一色！",
        ))),
    ]);

    let rt = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(14303, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm.clone()),
    );
    let mut east = VirtualClient::connect(&rt, "e1", "小王").await;
    let _ = start_solo_east_table(
        &rt,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await;

    let expected_distinct = [
        "没毛病！",
        "这手牌看着挺顺的，稳稳当当摸下去",
        "这手牌全拆散了，今天运气真背",
        "没毛病，我顺手把七条给碰下来",
    ];
    for (idx, expected) in expected_distinct.iter().enumerate() {
        if idx > 0 {
            tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
            yield_tasks().await;
            let _ = east.drain_all();
        }
        east.send(
            &rt,
            &ClientMessage::SendTableChat {
                text: "这把我要胡大的".to_string(),
            },
        )
        .await;
        yield_tasks().await;
        let msgs = east.drain_all();
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter { text, .. } if text == expected
            )),
            "distinct banter #{idx} ('{expected}') must NOT be falsely blocked: {msgs:?}"
        );
        tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
        yield_tasks().await;
        let _ = east.drain_all();
    }

    // Trigger gated TableChat #5.
    tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "就这？".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(llm.captured().len(), 9, "gated #5 should be in-flight");

    // While #5 is still in-flight, advance past TableChat cooldown and send high-priority #6.
    tokio::time::advance(TABLE_CHAT_COOLDOWN + Duration::from_secs(1)).await;
    east.send(
        &rt,
        &ClientMessage::SendTableChat {
            text: "搞快点".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        9,
        "high-priority #6 must wait in pending slot while #5 is in-flight"
    );

    // Release #5 -> dedup downgrades #5, releases the single slot, and immediately dispatches #6!
    gate.notify_waiters();
    yield_tasks().await;
    let drained = east.drain_all();
    assert_eq!(
        llm.captured().len(),
        10,
        "dedup downgrade must release table-wide slot and drain queued high-priority #6"
    );
    assert!(
        !drained.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("稳稳当当摸下去")
        )),
        "duplicate #5 must NOT emit TableBanter: {drained:?}"
    );
    assert!(
        drained.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Tilted,
                ..
            }
        )),
        "downgraded #5 must still emit PersonaMoodUpdated: {drained:?}"
    );
    assert!(
        drained.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text == "刚才那把不算数，下巡看我自摸清一色！"
        )),
        "queued high-priority #6 must broadcast after #5 dedup downgrade releases slot: {drained:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn hand_settled_preempting_routine_clears_stale_pending_human_meld_and_preserves_followup_chain(
) {
    // Turn 1: East discards 9p -> South's routine AiDiscard check-in claims the table-wide slot (gated).
    // Turn 2: East draws C, declares ConcealedKong(F) -> HumanMeld queues into pending_high_priority
    //         while routine check-in is still in-flight -> kong draw gives East a second C -> East Tsumos!
    // HandSettled preempts the routine check-in and dispatches immediately; stale mid-hand HumanMeld
    // MUST NOT fire on BetweenHands and MUST NOT suppress the 1s HandSettled follow-up chain.
    let east_14 = tiles("111m 222m 333m F F F F 9p");
    let south_13 = tiles("4m 7m 1s 4s 7s 1p 4p 7p E S W N B");
    let west_13 = tiles("5m 8m 2s 5s 8s 2p 5p 8p E S W N B");
    let north_13 = tiles("6m 9m 3s 6s 9s 3p 6p 9p E S W N B");
    let head_draws = tiles("4m 5m 6m C");
    let tail_draws = tiles("C");
    let wall = build_preset_wall(
        &east_14,
        &south_13,
        &west_13,
        &north_13,
        &head_draws,
        &tail_draws,
    )
    .expect("preset kong-tsumo wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let routine_gate = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. South's routine AiDiscard check-in (gated; will be preempted by HandSettled).
        PlannedReply::Gated(
            Arc::clone(&routine_gate),
            Ok(BanterOutput::spoken(
                PersonaMood::Deadpan,
                "被抢占的常态巡检不该落地！",
            )),
        ),
        // 2. HandSettled opener (dispatches immediately after preempting routine check-in).
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            "杠上开花自摸红中，这也太离谱了！",
        ))),
        // 3. HandSettled 1s follow-up (must NOT be suppressed by stale HumanMeld).
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "笑死，这把纯属天选之子！",
        ))),
        // 4. Stop chain on 2nd follow-up.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let rt = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(13801, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm.clone()),
    );
    let mut east = VirtualClient::connect(&rt, "e1", "小王").await;
    let mut cur_seq = start_solo_east_table(
        &rt,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_MIDHAND_PERSONAS,
        false,
    )
    .await
    .seq;

    // Round 1: East discards 9p -> South's routine AiDiscard check-in enters routine_gate.
    east.send(
        &rt,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-discard-9p".to_string(),
            action: PlayerAction::Discard {
                tile: tile("9p"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    assert_eq!(
        llm.captured().len(),
        1,
        "South's routine check-in should occupy the sole in-flight slot"
    );

    // Round 2: East declares ConcealedKong(F) while routine check-in is STILL in-flight.
    // HumanMeld queues in pending_high_priority (cannot preempt routine check-in).
    east.send(
        &rt,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-concealed-kong".to_string(),
            action: PlayerAction::ConcealedKong { tile: tile("F") },
        },
    )
    .await;
    yield_tasks().await;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    assert_eq!(
        llm.captured().len(),
        1,
        "mid-hand HumanMeld must wait in pending_high_priority while routine check-in is in-flight"
    );

    // Immediately after ConcealedKong replacement draw (C), East declares Tsumo -> HandSettled!
    east.send(
        &rt,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-tsumo".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    let settle_msgs = east.drain_all();

    // HandSettled opener must broadcast immediately, and stale HumanMeld MUST NOT fire on BetweenHands.
    assert!(
        settle_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text == "杠上开花自摸红中，这也太离谱了！"
        )),
        "HandSettled opener must fire immediately after preempting routine check-in: {settle_msgs:?}"
    );
    let captured_at_settle = llm.captured();
    assert_eq!(
        captured_at_settle.len(),
        2,
        "only preempted routine check-in (#0) + HandSettled opener (#1) should have run before 1s beat; stale HumanMeld must NOT drain on BetweenHands. prompts={:?}",
        captured_at_settle
            .iter()
            .map(|r| r.user_prompt.lines().next().unwrap_or(""))
            .collect::<Vec<_>>()
    );
    assert!(
        !captured_at_settle
            .iter()
            .any(|req| req.user_prompt.contains("【亮牌动态】")),
        "stale mid-hand HumanMeld must never be materialized after HandSettled"
    );

    // Advance past 1s follow-up beat -> HandSettled follow-up chain MUST fire (not suppressed!).
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let followup_msgs = east.drain_all();
    assert!(
        followup_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text == "笑死，这把纯属天选之子！"
        )),
        "HandSettled 1s follow-up chain must NOT be suppressed: {followup_msgs:?}"
    );
    let captured_after_followup = llm.captured();
    assert_eq!(
        captured_after_followup.len(),
        3,
        "expected routine (#0) + HandSettled opener (#1) + HandSettled follow-up (#2)"
    );
    assert!(
        captured_after_followup[2]
            .user_prompt
            .contains("牌友接茬判断")
            && captured_after_followup[2]
                .user_prompt
                .contains("杠上开花自摸红中"),
        "follow-up prompt must be the HandSettled chain reply, got: {}",
        captured_after_followup[2].user_prompt
    );

    // Release the preempted routine check-in gate -> must stay completely dropped.
    routine_gate.notify_waiters();
    yield_tasks().await;
    let after_release = east.drain_all();
    assert!(
        !after_release.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { text, .. } if text.contains("被抢占")
        )),
        "preempted routine check-in must remain dropped: {after_release:?}"
    );
}
