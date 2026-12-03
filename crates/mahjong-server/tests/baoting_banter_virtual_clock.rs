mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{
    pump_ai_turn, tile, tiles, yield_tasks, PlannedReply, RecordingTtsClient, ScriptedLlmClient,
    VirtualClient,
};
use mahjong_ai::AiDifficulty;
use mahjong_core::{build_preset_wall, MatchMode, PlayerAction, PresetWallProvider, Seat};
use mahjong_server::banter::BANTER_CHAIN_REPLY_DELAY;
use mahjong_server::llm::BanterOutput;
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::{PersonaId, PersonaMood};
use mahjong_server::protocol::{
    ClientMessage, SeatingRule, ServerMessage, TablePace, TablePhase, TableSnapshot,
};
use mahjong_server::session::{BoxedWallProvider, TableOptions, TableRuntime, WallProviderFactory};

const AI_TABLE_PERSONAS: [(Seat, PersonaId); 3] = [
    (Seat::East, PersonaId::QuickHothead),
    (Seat::West, PersonaId::TeaSarcasm),
    (Seat::North, PersonaId::TiltedMaster),
];

fn assert_plain_language_baoting_prompt(user_prompt: &str) {
    for forbidden in [
        "(摸)",
        "(手)",
        "向听",
        "有效进张",
        "听口",
        "绝张空听",
        "预计算手牌事实",
        "近舍",
        "共舍",
        "舍出",
        "集中舍",
        "连摸打",
        "连手打",
        "第1巡",
        "第2巡",
        "第3巡",
        "1 巡",
        "巡前",
        "（自己）",
        "发牌员",
    ] {
        assert!(
            !user_prompt.contains(forbidden),
            "baoting prompt must not contain jargon token `{forbidden}`:\n{user_prompt}"
        );
    }
    assert!(
        !user_prompt.contains('切'),
        "baoting prompt must not contain unintended '切':\n{user_prompt}"
    );
}

fn east_ai_instant_baoting_wall() -> Vec<mahjong_core::Tile> {
    // East (AI dealer) holds 111m 222m 333m 44m C C 9p -> discards 9p to DeclareBaoting
    // immediately on Hand start (waits on 4m and C).
    // South (Human) draws B and pauses the hand cleanly with no further AI actions.
    let east_hand = tiles("111m 222m 333m 44m C C 9p");
    let south_hand = tiles("4m 147s 258s 369s 147p");
    let west_hand = tiles("147s 258s 369s 258p S");
    let north_hand = tiles("147s 258s 369s 369p W");
    let draws = tiles("B N B N B N");
    build_preset_wall(
        &east_hand,
        &south_hand,
        &west_hand,
        &north_hand,
        &draws,
        &[],
    )
    .expect("east ai instant baoting preset wall")
}

async fn start_south_human_table_with_baoting(
    runtime: &TableRuntime,
    south: &mut VirtualClient,
    require_baoting: bool,
) -> TableSnapshot {
    south
        .send(
            runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::South),
            },
        )
        .await;
    let _ = south.recv_snapshot().await;
    for (seat, persona_id) in AI_TABLE_PERSONAS {
        south
            .send(
                runtime,
                &ClientMessage::SetSeatPersona {
                    seat,
                    persona_id: Some(persona_id),
                },
            )
            .await;
    }
    south
        .send(
            runtime,
            &ClientMessage::UpdateLobbyConfig {
                mode: MatchMode::FreeTable,
                seating: SeatingRule::KeepLobbySeats,
                ai_difficulty: AiDifficulty::Strong,
                pace: TablePace::Standard,
                require_baoting,
            },
        )
        .await;
    south
        .send(
            runtime,
            &ClientMessage::SetSlowThinkNudge { enabled: false },
        )
        .await;
    south.send(runtime, &ClientMessage::StartMatch).await;
    let snap = south.recv_snapshot().await;
    assert_eq!(snap.phase, TablePhase::InMatch);
    snap
}

#[tokio::test(start_paused = true)]
async fn ai_baoting_routes_first_to_actor_with_highlight_prompt_triggers_tts_and_caps_followup_at_one(
) {
    let wall = east_ai_instant_baoting_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall.clone()],
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. Baoting AI (East / QuickHothead) speaks its own highlight line.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(PersonaMood::Smug, "听！"))),
        // 2. Delayed follow-up AI reacts after East speaks.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            "哟，这就听啦？我可得盯紧点！",
        ))),
        // 3. Should NEVER be reached because follow-up chain is capped at 1 other AI.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "不应出现的第二条跟茬",
        ))),
    ]);
    let tts = RecordingTtsClient::new();

    let options = TableOptions::with_wall_factory(16201, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone())
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8791, None, options);
    let mut south = VirtualClient::connect(&runtime, "s-162-1", "小王").await;

    let _ = start_south_human_table_with_baoting(&runtime, &mut south, true).await;
    pump_ai_turn().await;
    yield_tasks().await;

    // 1. First turn MUST route to the baoting AI itself (East / QuickHothead).
    let reqs_after_opener = llm.captured();
    assert_eq!(
        reqs_after_opener.len(),
        1,
        "expected exactly 1 immediate banter request on AI baoting, got {}",
        reqs_after_opener.len()
    );
    let opener_req = &reqs_after_opener[0];
    assert_eq!(
        opener_req.seat,
        Some(Seat::East),
        "AI baoting first-turn banter must route to the baoting AI seat itself"
    );
    assert_eq!(
        opener_req.persona_id,
        Some(PersonaId::QuickHothead),
        "AI baoting first-turn banter must use the baoting AI's persona"
    );
    assert_plain_language_baoting_prompt(&opener_req.user_prompt);
    assert!(
        opener_req.user_prompt.contains("刚刚报听")
            && opener_req.user_prompt.contains("九筒")
            && opener_req.user_prompt.contains("高光")
            && opener_req.user_prompt.contains("听！")
            && opener_req.user_prompt.contains("speak: true/false")
            && opener_req.user_prompt.contains("mood"),
        "baoting actor prompt must highlight this hand's climax, suggest calling out 「听！」, and preserve autonomous speak/mood:\n{}",
        opener_req.user_prompt
    );

    let opener_msgs = south.drain_all();
    assert!(
        opener_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::East,
                persona_id: PersonaId::QuickHothead,
                mood: PersonaMood::Smug,
                text,
                ..
            } if text == "听！"
        )),
        "baoting AI opener must broadcast TableBanter for Seat::East: {opener_msgs:?}"
    );
    let tts_after_opener = tts.captured();
    assert_eq!(
        tts_after_opener.len(),
        1,
        "baoting AI opener must dispatch 1 online TTS request"
    );
    assert_eq!(tts_after_opener[0].persona_id, PersonaId::QuickHothead);
    assert_eq!(tts_after_opener[0].text, "听！");

    // 2. After BANTER_CHAIN_REPLY_DELAY, 1 other AI follows up.
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;

    let reqs_after_followup = llm.captured();
    assert_eq!(
        reqs_after_followup.len(),
        2,
        "expected 1 follow-up AI request after baoting AI spoke, got {}",
        reqs_after_followup.len()
    );
    let followup_req = &reqs_after_followup[1];
    assert_ne!(
        followup_req.seat,
        Some(Seat::East),
        "follow-up speaker must be another seated AI, not the baoting AI itself"
    );
    assert_plain_language_baoting_prompt(&followup_req.user_prompt);
    assert!(
        followup_req.user_prompt.contains("听！"),
        "follow-up prompt should carry the baoting AI's opening utterance:\n{}",
        followup_req.user_prompt
    );

    let followup_msgs = south.drain_all();
    assert!(
        followup_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat,
                text,
                ..
            } if *seat != Seat::East && text == "哟，这就听啦？我可得盯紧点！"
        )),
        "follow-up AI must broadcast TableBanter after baoting AI spoke: {followup_msgs:?}"
    );
    assert_eq!(
        tts.captured().len(),
        2,
        "follow-up AI spoken reply must trigger a 2nd online TTS request"
    );

    // 3. Advancing past another chain delay MUST NOT trigger a 2nd follow-up (capped at 1).
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(500)).await;
    yield_tasks().await;
    assert_eq!(
        llm.captured().len(),
        2,
        "AI baoting chain must cap follow-ups at 1 other AI"
    );
    assert_eq!(
        tts.captured().len(),
        2,
        "no 3rd TTS request should be dispatched after follow-up cap is reached"
    );
}

fn update_seq(seq: &mut u64, msgs: &[ServerMessage]) {
    for msg in msgs {
        match msg {
            ServerMessage::EventBatch { to_seq, .. } => *seq = (*seq).max(*to_seq),
            ServerMessage::TableSnapshot(snap) => *seq = (*seq).max(snap.seq),
            _ => {}
        }
    }
}

async fn settle_hand_by_ron_and_start_next(
    runtime: &TableRuntime,
    south: &mut VirtualClient,
    cur_seq: &mut u64,
    hand_idx: usize,
) {
    // South discards 4m -> baoting East wins by Ron -> Hand settles.
    south
        .send(
            runtime,
            &ClientMessage::SubmitAction {
                expected_seq: *cur_seq,
                client_action_id: format!("h{hand_idx}-feed-ron"),
                action: PlayerAction::Discard {
                    tile: tile("4m"),
                    from_drawn: false,
                },
            },
        )
        .await;
    pump_ai_turn().await;
    yield_tasks().await;
    let settled_msgs = south.drain_all();
    update_seq(cur_seq, &settled_msgs);

    // Advance past any potential chain window and confirm next hand.
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let extra = south.drain_all();
    update_seq(cur_seq, &extra);

    south
        .send(
            runtime,
            &ClientMessage::SubmitAction {
                expected_seq: *cur_seq,
                client_action_id: format!("h{hand_idx}-confirm-next"),
                action: PlayerAction::ConfirmNextHand,
            },
        )
        .await;
    pump_ai_turn().await;
    yield_tasks().await;
}

#[tokio::test(start_paused = true)]
async fn ai_baoting_first_turn_exempts_dedup_across_consecutive_hands_while_followup_remains_deduped(
) {
    let wall = east_ai_instant_baoting_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall.clone(), wall.clone(), wall.clone(), wall.clone()],
        )))
    });

    const SHORT_LINE: &str = "听！";
    const LONG_BAOTING_LINE: &str = "哈哈，老子这小局先听啦！";
    const LONG_FOLLOWUP_LINE: &str = "哟，看你这架势怕是要胡大的！";

    let llm = ScriptedLlmClient::from_replies(vec![
        // Hand 1: East baoting short "听！" + silent follow-up + silent settlement.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(PersonaMood::Smug, SHORT_LINE))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 2: East baoting repeats short "听！" + silent follow-up + silent settlement.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(PersonaMood::Smug, SHORT_LINE))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 3: East baoting speaks long line + follow-up speaks long line + silent settlement.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            LONG_BAOTING_LINE,
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Nervous,
            LONG_FOLLOWUP_LINE,
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 4: East baoting repeats EXACT same >=5-char line (MUST exempt dedup -> broadcast + TTS)
        //         + follow-up repeats EXACT same >=5-char line with NEW mood Tilted (MUST be dedup-downgraded).
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Smug,
            LONG_BAOTING_LINE,
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Tilted,
            LONG_FOLLOWUP_LINE,
        ))),
    ]);
    let tts = RecordingTtsClient::new();

    let options = TableOptions::with_wall_factory(16202, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone())
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8791, None, options);
    let mut south = VirtualClient::connect(&runtime, "s-162-2", "小王").await;

    let start_snap = start_south_human_table_with_baoting(&runtime, &mut south, true).await;
    let mut cur_seq = start_snap.seq;

    // --- Hand 1: short "听！" ---
    pump_ai_turn().await;
    yield_tasks().await;
    let h1_msgs = south.drain_all();
    update_seq(&mut cur_seq, &h1_msgs);
    assert!(
        h1_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::East,
                text,
                ..
            } if text == SHORT_LINE
        )),
        "Hand 1 short baoting line must broadcast: {h1_msgs:?}"
    );
    assert_eq!(tts.captured().len(), 1);
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    update_seq(&mut cur_seq, &south.drain_all());

    settle_hand_by_ron_and_start_next(&runtime, &mut south, &mut cur_seq, 1).await;

    // --- Hand 2: repeated short "听！" ---
    let h2_msgs = south.drain_all();
    update_seq(&mut cur_seq, &h2_msgs);
    assert!(
        h2_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::East,
                text,
                ..
            } if text == SHORT_LINE
        )),
        "Hand 2 repeated short baoting line must broadcast: {h2_msgs:?}"
    );
    assert_eq!(tts.captured().len(), 2);
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    update_seq(&mut cur_seq, &south.drain_all());

    settle_hand_by_ron_and_start_next(&runtime, &mut south, &mut cur_seq, 2).await;

    // --- Hand 3: first >=5-char baoting line + first >=5-char follow-up ---
    let h3_opener_msgs = south.drain_all();
    update_seq(&mut cur_seq, &h3_opener_msgs);
    assert!(
        h3_opener_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::East,
                text,
                ..
            } if text == LONG_BAOTING_LINE
        )),
        "Hand 3 first long baoting line must broadcast: {h3_opener_msgs:?}"
    );
    assert_eq!(tts.captured().len(), 3);
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let h3_followup_msgs = south.drain_all();
    update_seq(&mut cur_seq, &h3_followup_msgs);
    assert!(
        h3_followup_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat,
                text,
                ..
            } if *seat != Seat::East && text == LONG_FOLLOWUP_LINE
        )),
        "Hand 3 follow-up line must broadcast: {h3_followup_msgs:?}"
    );
    assert_eq!(tts.captured().len(), 4);

    settle_hand_by_ron_and_start_next(&runtime, &mut south, &mut cur_seq, 3).await;

    // --- Hand 4: repeated >=5-char baoting line MUST be EXEMPT from dedup! ---
    let h4_opener_msgs = south.drain_all();
    update_seq(&mut cur_seq, &h4_opener_msgs);
    assert!(
        h4_opener_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                seat: Seat::East,
                text,
                ..
            } if text == LONG_BAOTING_LINE
        )),
        "Hand 4 repeated >=5-char baoting opener MUST exempt ADR-0019 dedup and broadcast: {h4_opener_msgs:?}"
    );
    assert_eq!(
        tts.captured().len(),
        5,
        "Hand 4 repeated >=5-char baoting opener MUST dispatch online TTS"
    );
    assert_eq!(tts.captured()[4].text, LONG_BAOTING_LINE);

    // --- Hand 4 follow-up: repeated >=5-char follow-up MUST STILL be dedup-downgraded! ---
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let h4_followup_msgs = south.drain_all();
    assert!(
        !h4_followup_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "Hand 4 repeated follow-up line MUST still be dedup-downgraded without TableBanter: {h4_followup_msgs:?}"
    );
    assert!(
        h4_followup_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                seat,
                mood: PersonaMood::Tilted,
                ..
            } if *seat != Seat::East
        )),
        "dedup-downgraded follow-up must still broadcast PersonaMoodUpdated: {h4_followup_msgs:?}"
    );
    assert_eq!(
        tts.captured().len(),
        5,
        "dedup-downgraded follow-up must NOT trigger online TTS"
    );
}

#[tokio::test(start_paused = true)]
async fn ai_baoting_silent_reply_updates_mood_without_banter_tts_or_followup() {
    let wall = east_ai_instant_baoting_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall.clone()],
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // Baoting AI (East) autonomously chooses silence with a changed mood (Plotting != default Deadpan).
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Plotting))),
        // Should NEVER be called because silent opener must not trigger a follow-up chain.
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "沉默后不应触发的跟茬",
        ))),
    ]);
    let tts = RecordingTtsClient::new();

    let options = TableOptions::with_wall_factory(16203, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone())
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8791, None, options);
    let mut south = VirtualClient::connect(&runtime, "s-162-3", "小王").await;

    let _ = start_south_human_table_with_baoting(&runtime, &mut south, true).await;
    pump_ai_turn().await;
    yield_tasks().await;

    let reqs = llm.captured();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].seat, Some(Seat::East));

    let msgs = south.drain_all();
    assert!(
        !msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "silent baoting AI must NOT broadcast TableBanter: {msgs:?}"
    );
    assert!(
        msgs.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                seat: Seat::East,
                persona_id: PersonaId::QuickHothead,
                mood: PersonaMood::Plotting,
            }
        )),
        "silent baoting AI with changed mood must broadcast PersonaMoodUpdated: {msgs:?}"
    );
    assert!(
        tts.captured().is_empty(),
        "silent baoting AI must NOT dispatch online TTS"
    );

    // Advance well past BANTER_CHAIN_REPLY_DELAY: no follow-up AI may be scheduled.
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(500)).await;
    yield_tasks().await;
    assert_eq!(
        llm.captured().len(),
        1,
        "silent baoting AI must NOT schedule a follow-up AI"
    );
    assert!(tts.captured().is_empty());
}

async fn start_two_human_east_south_table(
    runtime: &TableRuntime,
    east: &mut VirtualClient,
    south: &mut VirtualClient,
    require_baoting: bool,
) -> TableSnapshot {
    east.send(
        runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    south
        .send(
            runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::South),
            },
        )
        .await;
    let _ = south.recv_snapshot().await;
    let _ = east.drain_all();

    for (seat, persona_id) in [
        (Seat::West, PersonaId::TeaSarcasm),
        (Seat::North, PersonaId::TiltedMaster),
    ] {
        east.send(
            runtime,
            &ClientMessage::SetSeatPersona {
                seat,
                persona_id: Some(persona_id),
            },
        )
        .await;
    }
    east.send(
        runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
            require_baoting,
        },
    )
    .await;
    east.send(
        runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(runtime, &ClientMessage::StartMatch).await;
    let snap = east.recv_snapshot().await;
    assert_eq!(snap.phase, TablePhase::InMatch);
    let _ = east.drain_all();
    let _ = south.drain_all();
    snap
}

#[tokio::test(start_paused = true)]
async fn human_and_ai_assisted_human_baoting_wake_seated_ai_and_never_dispatch_tts_for_human() {
    // --- Sub-case A: manual human East declares baoting ---
    {
        let wall = east_ai_instant_baoting_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::new(
                Seat::East,
                vec![wall.clone()],
            )))
        });
        let llm = ScriptedLlmClient::from_replies(vec![
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Nervous,
                "哟，这就报听啦？我得小心点！",
            ))),
            PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        ]);
        let tts = RecordingTtsClient::new();

        let runtime = TableRuntime::with_options(
            8791,
            None,
            TableOptions::with_wall_factory(16204, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone())
                .with_tts_client(tts.clone()),
        );
        let mut east = VirtualClient::connect(&runtime, "e-162-4a", "小王").await;
        let mut south = VirtualClient::connect(&runtime, "s-162-4a", "小李").await;
        let start_snap =
            start_two_human_east_south_table(&runtime, &mut east, &mut south, true).await;

        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: start_snap.seq,
                client_action_id: "human-east-baoting".to_string(),
                action: PlayerAction::DeclareBaoting {
                    tile: tile("9p"),
                    from_drawn: false,
                },
            },
        )
        .await;
        yield_tasks().await;

        let reqs = llm.captured();
        assert_eq!(reqs.len(), 1);
        assert!(
            matches!(reqs[0].seat, Some(Seat::West | Seat::North)),
            "human baoting must wake a seated AI (West/North), got {:?}",
            reqs[0].seat
        );
        assert!(
            reqs[0].user_prompt.contains("牌友刚刚报听") && reqs[0].user_prompt.contains("九筒"),
            "human baoting must use the reacting-AI prompt framing:\n{}",
            reqs[0].user_prompt
        );
        assert_plain_language_baoting_prompt(&reqs[0].user_prompt);

        let msgs = east.drain_all();
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter {
                    seat: Seat::West | Seat::North,
                    text,
                    ..
                } if text == "哟，这就报听啦？我得小心点！"
            )),
            "seated AI reaction must broadcast TableBanter: {msgs:?}"
        );
        assert!(
            !msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter {
                    seat: Seat::East,
                    ..
                }
            )),
            "human baoting seat must NEVER broadcast TableBanter"
        );
        let tts_reqs = tts.captured();
        assert_eq!(tts_reqs.len(), 1);
        assert!(
            matches!(
                tts_reqs[0].persona_id,
                PersonaId::TeaSarcasm | PersonaId::TiltedMaster
            ),
            "TTS must only be dispatched for the reacting AI persona, got {:?}",
            tts_reqs[0].persona_id
        );
    }

    // --- Sub-case B: AI-assisted human East declares baoting via ToggleAiAssist ---
    {
        let wall = east_ai_instant_baoting_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::new(
                Seat::East,
                vec![wall.clone()],
            )))
        });
        let llm = ScriptedLlmClient::from_replies(vec![
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                "托管都这么快报听，离谱！",
            ))),
            PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        ]);
        let tts = RecordingTtsClient::new();

        let runtime = TableRuntime::with_options(
            8791,
            None,
            TableOptions::with_wall_factory(16205, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone())
                .with_tts_client(tts.clone()),
        );
        let mut east = VirtualClient::connect(&runtime, "e-162-4b", "小王").await;
        let mut south = VirtualClient::connect(&runtime, "s-162-4b", "小李").await;
        let _ = start_two_human_east_south_table(&runtime, &mut east, &mut south, true).await;

        east.send(
            &runtime,
            &ClientMessage::ToggleAiAssist {
                seat: Seat::East,
                enabled: true,
            },
        )
        .await;
        pump_ai_turn().await;
        yield_tasks().await;

        let msgs = east.drain_all();
        assert!(
            msgs.iter().any(|m| match m {
                ServerMessage::EventBatch { events, .. } => events.iter().any(|ev| matches!(
                    ev.kind,
                    mahjong_core::PlayerEventKind::TileDiscarded {
                        seat: Seat::East,
                        is_baoting: true,
                        ..
                    }
                )),
                _ => false,
            }),
            "AI-assisted human East must have publicly declared baoting: {msgs:?}"
        );

        let reqs = llm.captured();
        assert_eq!(reqs.len(), 1);
        assert!(
            matches!(reqs[0].seat, Some(Seat::West | Seat::North)),
            "AI-assisted human baoting must wake a seated AI, never impersonate East: {:?}",
            reqs[0].seat
        );
        assert!(
            !msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanter {
                    seat: Seat::East,
                    ..
                }
            )),
            "AI-assisted human seat must NEVER emit AI TableBanter"
        );
        let tts_reqs = tts.captured();
        assert_eq!(tts_reqs.len(), 1);
        assert!(
            matches!(
                tts_reqs[0].persona_id,
                PersonaId::TeaSarcasm | PersonaId::TiltedMaster
            ),
            "AI-assisted human seat must NEVER trigger online TTS for itself, got {:?}",
            tts_reqs[0].persona_id
        );
    }
}

#[tokio::test(start_paused = true)]
async fn private_tenpai_with_require_baoting_disabled_never_triggers_baoting_banter_or_tts() {
    // --- Sub-case A: Human discards into private tenpai when require_baoting=false ---
    {
        let wall = east_ai_instant_baoting_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::new(
                Seat::East,
                vec![wall.clone()],
            )))
        });
        let llm = ScriptedLlmClient::from_replies(vec![]);
        let tts = RecordingTtsClient::new();

        let runtime = TableRuntime::with_options(
            8791,
            None,
            TableOptions::with_wall_factory(16206, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone())
                .with_tts_client(tts.clone()),
        );
        let mut east = VirtualClient::connect(&runtime, "e-162-5a", "小王").await;
        let mut south = VirtualClient::connect(&runtime, "s-162-5a", "小李").await;
        let start_snap =
            start_two_human_east_south_table(&runtime, &mut east, &mut south, false).await;

        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: start_snap.seq,
                client_action_id: "human-private-tenpai".to_string(),
                action: PlayerAction::Discard {
                    tile: tile("9p"),
                    from_drawn: false,
                },
            },
        )
        .await;
        yield_tasks().await;
        tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(500)).await;
        yield_tasks().await;

        let msgs = east.drain_all();
        assert!(
            !msgs.iter().any(|m| match m {
                ServerMessage::EventBatch { events, .. } => events.iter().any(|ev| matches!(
                    ev.kind,
                    mahjong_core::PlayerEventKind::TileDiscarded {
                        is_baoting: true,
                        ..
                    }
                )),
                _ => false,
            }),
            "require_baoting=false must never emit is_baoting=true"
        );
        assert!(
            llm.captured().is_empty(),
            "human private tenpai must trigger zero banter LLM calls"
        );
        assert!(
            tts.captured().is_empty(),
            "human private tenpai must trigger zero online TTS calls"
        );
    }

    // --- Sub-case B: AI discards into private tenpai when require_baoting=false ---
    {
        let wall = east_ai_instant_baoting_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::new(
                Seat::East,
                vec![wall.clone()],
            )))
        });
        let llm = ScriptedLlmClient::from_replies(vec![PlannedReply::Immediate(Ok(
            BanterOutput::silent(PersonaMood::Deadpan),
        ))]);
        let tts = RecordingTtsClient::new();

        let runtime = TableRuntime::with_options(
            8791,
            None,
            TableOptions::with_wall_factory(16207, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm.clone())
                .with_tts_client(tts.clone()),
        );
        let mut south = VirtualClient::connect(&runtime, "s-162-5b", "小王").await;
        let _ = start_south_human_table_with_baoting(&runtime, &mut south, false).await;
        pump_ai_turn().await;
        yield_tasks().await;

        let msgs = south.drain_all();
        assert!(
            msgs.iter().any(|m| match m {
                ServerMessage::EventBatch { events, .. } => events.iter().any(|ev| matches!(
                    ev.kind,
                    mahjong_core::PlayerEventKind::TileDiscarded {
                        seat: Seat::East,
                        is_baoting: false,
                        ..
                    }
                )),
                _ => false,
            }),
            "AI East must have discarded into private tenpai with is_baoting=false: {msgs:?}"
        );
        assert!(
            !msgs.iter().any(|m| match m {
                ServerMessage::EventBatch { events, .. } => events.iter().any(|ev| matches!(
                    ev.kind,
                    mahjong_core::PlayerEventKind::TileDiscarded {
                        is_baoting: true,
                        ..
                    }
                )),
                _ => false,
            }),
            "AI discarding into private tenpai with require_baoting=false must never emit is_baoting=true"
        );
        for req in llm.captured() {
            assert!(
                !req.user_prompt.contains("刚刚报听")
                    && !req.user_prompt.contains("牌友刚刚报听")
                    && !req.user_prompt.contains("宣布报听"),
                "private tenpai must NEVER trigger a BaotingDeclared prompt:\n{}",
                req.user_prompt
            );
        }
        assert!(
            tts.captured().is_empty(),
            "private tenpai with silent routine check-in must trigger zero online TTS calls"
        );
    }
}
