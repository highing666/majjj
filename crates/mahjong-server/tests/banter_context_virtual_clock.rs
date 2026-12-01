mod common;

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use common::{
    no_reaction_wall, pump_ai_turn, start_solo_east_table, tile, tiles, yield_tasks, PlannedReply,
    ScriptedLlmClient, TempDirGuard, VirtualClient,
};
use mahjong_core::{build_preset_wall, MatchMode, PlayerAction, PresetWallProvider, Seat};
use mahjong_server::banter::{build_system_prompt, BANTER_CHAIN_REPLY_DELAY, QUICK_EMOTE_COOLDOWN};
use mahjong_server::llm::{BanterHistoryMessage, BanterMessageRole, BanterOutput};
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::{PersonaId, PersonaMood};
use mahjong_server::persona_memory::{PersonaMemoryNoteTrigger, PersonaMemoryStore};
use mahjong_server::protocol::{ClientMessage, QuickEmote, ServerMessage, TablePhase};
use mahjong_server::session::{BoxedWallProvider, TableOptions, TableRuntime, WallProviderFactory};

const DEFAULT_CONTEXT_PERSONAS: [PersonaId; 3] = [
    PersonaId::QuickHothead,
    PersonaId::TeaSarcasm,
    PersonaId::TiltedMaster,
];

fn assert_system_prompt_contract(prompt: &str, persona_name: &str) {
    assert!(
        prompt.contains(persona_name),
        "missing persona name {persona_name}"
    );
    for mood in [
        "Smug", "Mocking", "Tilted", "Nervous", "Plotting", "Deadpan",
    ] {
        assert!(prompt.contains(mood), "missing mood anchor {mood}");
    }
    assert!(prompt.contains("<think>"));
    assert!(prompt.contains("1 到 8 字"));
    assert!(prompt.contains("单字感叹"));
    assert!(prompt.contains("12 字"));
    assert!(prompt.contains("10 到 14 字"));
    assert!(prompt.contains("情绪和直觉反应"));
    assert!(prompt.contains("换着花样来"));
    assert!(
        prompt.contains("话题翻篇"),
        "system prompt must state the topic-turn-page principle:\n{prompt}"
    );
    assert!(
        prompt.contains("口头禅"),
        "system prompt must explicitly allow natural catchphrases while banning topic repetition:\n{prompt}"
    );
    for removed_template in [
        "哎哟！",
        "嘶，悬了",
        "哈哈稳了",
        "诶？这就碰了？",
        "啧，卡死了",
    ] {
        assert!(
            !prompt.contains(removed_template),
            "hardcoded example template `{removed_template}` must be removed from system prompt:\n{prompt}"
        );
    }
    assert!(!prompt.contains("2 到 18 字"));
    assert!(!prompt.contains("4 到 14 字"));
    assert!(!prompt.contains("10 到 26 字"));
    assert!(!prompt.contains("发牌员"));
    assert!(!prompt.contains("禁用词"));
    assert!(!prompt.contains("严禁使用"));
    assert!(
        !prompt.contains('切'),
        "system prompt for {persona_name} must not contain unintended '切':\n{prompt}"
    );
    assert!(prompt.contains("speak: false"));
    assert!(prompt.contains("不要在句首硬加对方姓名"));
    assert!(prompt.contains("15% 到 25%"));
    assert!(prompt.contains("严禁捏造"));
    assert!(prompt.contains("自家手牌与手感"));
    assert!(!prompt.contains("预计算手牌事实"));
    assert!(!prompt.contains("向听"));
    assert!(!prompt.contains("听口"));
}

fn assert_plain_language_banter_prompt(user_prompt: &str) {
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
    ] {
        assert!(
            !user_prompt.contains(forbidden),
            "banter prompt must not contain jargon token `{forbidden}`:\n{user_prompt}"
        );
    }
    for suit in ["万", "条", "筒"] {
        for count in 0..=9 {
            let exact_suit_count = format!("{suit}{count}/");
            assert!(
                !user_prompt.contains(&exact_suit_count),
                "banter prompt must not contain exact suit count `{exact_suit_count}`:\n{user_prompt}"
            );
        }
    }
    assert!(
        !user_prompt.contains("（自己）"),
        "banned self label found:\n{user_prompt}"
    );
    assert!(
        !user_prompt.contains("发牌员"),
        "dealer-rigged bias found:\n{user_prompt}"
    );
}

#[tokio::test(start_paused = true)]
async fn six_block_context_persists_across_hands_with_chronicle_river_trajectory_transcript_memory_and_time(
) {
    let temp_dir = TempDirGuard::new("majjj_six_block_ctx");
    let data_dir = temp_dir.path().to_path_buf();
    {
        let mut store = PersonaMemoryStore::open(&data_dir).expect("open persona memory");
        store.record_grudge_note(
            PersonaId::QuickHothead,
            "小王",
            "小王上回清一色把大川赢惨了",
            PersonaMemoryNoteTrigger::HighFan,
            1000,
        );
        store.record_grudge_note(
            PersonaId::QuickHothead,
            "老李",
            "老李未入座秘密旧账绝不能外传",
            PersonaMemoryNoteTrigger::MatchFinished,
            2000,
        );
    }

    // Hand 1: East instant high-fan Tsumo (清一色 + 碰碰胡 + 门前清 + 自摸).
    let east_h1 = tiles("111m 222m 333m 444m 55m");
    let other_h1 = tiles("68m 147s 147p E S W N B");
    let wall1 = build_preset_wall(&east_h1, &other_h1, &other_h1, &other_h1, &[], &[])
        .expect("hand 1 tsumo wall");

    // Hand 2: 2 clean rounds with no claims; East holds secret 红中 x3, West holds secret 发财 x2.
    let east_h2 = tiles("1p 4p 7m 8m 9m 6s 7s 8s 2p 3p 6p C C C");
    let south_h2 = tiles("123m 456m 78p 23s 55p 9s");
    let west_h2 = tiles("2m 5m 8m 5s 8s 3p 6p 9p E S W F F");
    let north_h2 = tiles("3m 6m 9m 4s 7s 1p 4p 7p E S W N B");
    let draws_h2 = tiles("9p B N 2m 5p N B 3m 6p B N 4m");
    let wall2 = build_preset_wall(&east_h2, &south_h2, &west_h2, &north_h2, &draws_h2, &[])
        .expect("hand 2 multi-round wall");

    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall1.clone(), wall2.clone()],
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // Hand 1 QuickEmote reply -> speaks, follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Mocking,
            text: "先别吹，看你这手有多大！".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 1 Settlement opener -> speaks, follow-up stays silent.
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Tilted,
            text: "清一色起手自摸，离谱！".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 2 Round 1: South (大川) speaks, follow-up silent, West silent, North silent.
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Plotting,
            text: "这手牌顺得很".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Nervous))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Hand 2 Round 2: South (大川), West, North all return silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Smug))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(77, factory)
        .with_pacing(PacingMode::Immediate)
        .with_data_dir(data_dir)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_CONTEXT_PERSONAS,
        false,
    )
    .await;

    // 1. Hand 1 QuickEmote -> recorded into cross-hand TableTranscript.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    // 2. Hand 1 East Tsumo -> settles Hand 1, records MatchChronicle + settlement banter in TableTranscript.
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
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            settled_seq = to_seq;
        }
    }
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    // 3. Confirm Hand 2 -> Chronicle & TableTranscript persist; trajectories reset for Hand 2.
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
    let mut cur_seq = settled_seq;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }

    // 4. Hand 2 Round 1 & Round 2 discards -> South (大川) speaks on R1, then checks in again on R2!
    for (idx, discard_tile) in [tile("1p"), tile("4p")].into_iter().enumerate() {
        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: cur_seq,
                client_action_id: format!("h2-d-{idx}"),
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
        tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
        yield_tasks().await;
        let _ = east.drain_all();
    }

    // Verify every captured trigger prompt across the 2-hand match is plain-language & jargon-free,
    // and that all 4 scene headers exercised here (QuickEmote, HandSettled, AiDiscard, ChainReply) appear.
    let captured = llm.captured();
    for req in &captured {
        assert_plain_language_banter_prompt(&req.user_prompt);
    }
    for expected_header in [
        "【快捷互动回应】",
        "【小局结算复盘】",
        "【自家出牌巡检】",
        "【牌友接茬判断】",
    ] {
        assert!(
            captured
                .iter()
                .any(|req| req.user_prompt.contains(expected_header)),
            "expected captured prompts to include scene header {expected_header}"
        );
    }

    // Find South (大川)'s Round 2 self-check-in request.
    let south_checkins: Vec<_> = captured
        .iter()
        .filter(|req| {
            req.system_prompt.contains("大川") && req.user_prompt.contains("【自家出牌巡检】")
        })
        .collect();
    assert!(
        south_checkins.len() >= 2,
        "expected >= 2 South self-check-ins across 2 rounds, got {}",
        south_checkins.len()
    );
    let r2_req = south_checkins[1];

    // System prompt contract assertions.
    assert_system_prompt_contract(&r2_req.system_prompt, "大川");

    let up = &r2_req.user_prompt;
    assert!(
        up.contains("你刚刚打出 "),
        "missing colloquial discard header:\n{up}"
    );

    // Block 1: Match chronicle persisted from Hand 1.
    assert!(
        up.contains("【1. 本场对局战况编年史】"),
        "missing Block 1:\n{up}"
    );
    assert!(up.contains("自由桌"), "missing mode:\n{up}");
    assert!(
        up.contains("本场已结 1 小局"),
        "missing settled count:\n{up}"
    );
    assert!(up.contains("第1名 上家 小王"), "missing ranking:\n{up}");
    assert!(
        up.contains("自摸") && up.contains("清一色"),
        "missing Hand 1 fan summary:\n{up}"
    );
    assert!(up.contains("庄家连庄"), "missing dealer streak note:\n{up}");

    // Block 2: Plain-language coarse table dynamics (no per-tile tags or exact suit counts),
    // tightened to only the latest 1 discard per seat (`ADR-0019`).
    assert!(
        up.contains("【2. 本小局场上动态】"),
        "missing Block 2:\n{up}"
    );
    assert!(up.contains("牌墙还剩 "), "missing wall progress:\n{up}");
    assert!(
        up.contains("场上亮牌："),
        "missing public melds line:\n{up}"
    );
    assert!(
        up.contains("各家出牌动向：") && up.contains("刚打出 "),
        "missing coarse table discard atmosphere in Block 2:\n{up}"
    );
    for line in up.lines().filter(|l| l.contains("刚打出 ")) {
        let after = line.split("刚打出 ").nth(1).unwrap_or("");
        assert!(
            !after.contains('、'),
            "Block 2 must show only 1 latest discard per seat, got line: {line}"
        );
    }

    // Block 3: Plain-language own hand & feel (no shanten/ukeire/wait jargon or numeric steps).
    assert!(
        up.contains("【3. 自家手牌与手感】"),
        "missing Block 3:\n{up}"
    );
    assert!(
        up.contains("仅供心里有数"),
        "missing intuition/mood-only guidance in Block 3:\n{up}"
    );
    assert!(up.contains("自家手牌："), "missing own hand:\n{up}");
    assert!(up.contains("当前手感："), "missing hand feel:\n{up}");
    assert!(
        up.contains("本小局起手手感："),
        "missing opening feel:\n{up}"
    );
    assert!(
        up.contains("近期牌运走势："),
        "missing recent feel trend:\n{up}"
    );
    assert!(
        up.contains("自家当前牌友情绪：阴险憋大招（Plotting）"),
        "missing current PersonaMood in Block 3:\n{up}"
    );

    // Block 4 is slimmed: keeps turn-interval hint & multi-turn pointer without duplicating transcript.
    assert!(
        up.contains("【4. 跨小局牌桌对话流"),
        "missing Block 4:\n{up}"
    );
    assert!(
        up.contains("你距离上次开口已过 1 轮"),
        "turns-since-last-spoke must equal 1 round after speaking in Round 1:\n{up}"
    );
    assert!(
        up.contains("多轮历史"),
        "slimmed Block 4 must point to multi-turn history above:\n{up}"
    );
    assert!(
        !up.contains("1 巡") && !up.contains("巡前"),
        "Block 4 must use `轮` instead of `巡`:\n{up}"
    );
    assert!(
        !up.contains(QuickEmote::GoingBig.label())
            && !up.contains("清一色起手自摸，离谱！")
            && !up.contains("这手牌顺得很"),
        "slimmed Block 4 must not duplicate rolling transcript lines:\n{up}"
    );
    assert!(
        !up.contains("下家 小晚（心虚紧绷）"),
        "silent speak:false mood update must never be recorded into TableTranscript:\n{up}"
    );

    // Multi-turn history carries cross-hand transcript with strict User/Assistant alternation!
    assert_strict_history_alternation(&r2_req.history);
    assert!(
        r2_req.history.iter().any(|m| {
            m.role == BanterMessageRole::User && m.content.contains(QuickEmote::GoingBig.label())
        }),
        "Hand 1 QuickEmote must appear in a User history turn: {:?}",
        r2_req.history
    );
    assert!(
        r2_req
            .history
            .iter()
            .any(|m| m.content.contains("清一色起手自摸，离谱！")),
        "Hand 1 settlement banter must persist into Hand 2 multi-turn history: {:?}",
        r2_req.history
    );
    assert!(
        r2_req.history.iter().any(|m| {
            m.role == BanterMessageRole::Assistant
                && m.content == r#"{"speak":true,"mood":"Plotting","text":"这手牌顺得很"}"#
        }),
        "South's own Hand 2 R1 spoken banter must appear as structured Assistant JSON: {:?}",
        r2_req.history
    );
    for hist in &r2_req.history {
        assert!(
            !hist.content.contains("心虚紧绷") && !hist.content.contains(r#""speak":false"#),
            "silent speak:false decisions must never enter multi-turn history: {hist:?}"
        );
        assert!(
            !hist.content.contains("红中") && !hist.content.contains("发财"),
            "opponent concealed tiles leaked into multi-turn history: {hist:?}"
        );
    }

    // Block 5: Scoped cross-match PersonaMemory (小王 included, unseated 老李 excluded).
    assert!(up.contains("【5. 跨对局牌友记忆"), "missing Block 5:\n{up}");
    assert!(
        up.contains("小王上回清一色把大川赢惨了"),
        "missing seated human's grudge note:\n{up}"
    );
    assert!(
        !up.contains("老李") && !up.contains("未入座秘密旧账"),
        "unseated player leaked into Block 5:\n{up}"
    );

    // Block 6: Host local weekday & time-of-day context.
    assert!(up.contains("【6. 现实时间语境】"), "missing Block 6:\n{up}");
    assert!(
        up.contains("当前现实时间：周"),
        "missing weekday/time:\n{up}"
    );

    // Natural separated direction + name (NO mechanical bracket labels).
    assert!(
        !up.contains("小王（上家）"),
        "mechanical bracket label found:\n{up}"
    );
    assert!(
        !up.contains("大川（自家）"),
        "mechanical bracket label found:\n{up}"
    );

    // Strict privacy redline: opponent hidden tiles MUST NOT leak!
    assert!(
        !up.contains("红中") && !up.contains("发财"),
        "opponent concealed tiles leaked into mid-hand prompt:\n{up}"
    );
}

#[tokio::test(start_paused = true)]
async fn privacy_redline_never_leaks_opponent_concealed_hand_or_concealed_kong_across_midhand_prompts(
) {
    // East holds 4x 发财 (will declare ConcealedKong!) + 3x 红中 (stays concealed in closed hand).
    // South holds 123m 456m 789p 23s 55p (no 红中, no 发财).
    let east_14 = tiles("F F F F C C C 1p 4p 7m 8m 9m 2s 5s");
    let south_13 = tiles("123m 456m 789p 23s 55p");
    let west_13 = tiles("2m 5m 8m 3s 6s 9s 2p 5p 8p E S W B");
    let north_13 = tiles("3m 6m 9m 4s 7s 1p 3p 6p 9p E S N B");
    // Replacement draw for East after ConcealedKong is 9s (wall tail); normal draws for South/West/North/East.
    let draws = tiles("8p N B 2m");
    let tail_draws = tiles("9s");
    let wall = build_preset_wall(
        &east_14,
        &south_13,
        &west_13,
        &north_13,
        &draws,
        &tail_draws,
    )
    .expect("concealed kong privacy wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. Reaction to East's ConcealedKong -> speaks (triggers 1s follow-up!).
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Nervous,
            text: "开局就暗杠，够狠的".to_string(),
        })),
        // 2. Follow-up on ConcealedKong -> silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 3-5. South, West, North discard self-check-ins (while East's ConcealedKong is on the table in Block 2!).
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(91, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_CONTEXT_PERSONAS,
        false,
    )
    .await;

    // 1. East declares ConcealedKong(F).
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
    let mut cur_seq = start_snap.seq;
    for msg in east.drain_all() {
        if let ServerMessage::EventBatch { to_seq, .. } = msg {
            cur_seq = to_seq;
        }
    }
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    // 2. East discards 1p -> South, West, North draw & discard (all 3 build Block 2 public melds portrait!).
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "east-d-1p".to_string(),
            action: PlayerAction::Discard {
                tile: tile("1p"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    let _ = east.drain_all();

    let captured = llm.captured();
    assert!(
        captured.len() >= 5,
        "expected ConcealedKong reaction + follow-up + 3 AI check-ins (>= 5), got {}",
        captured.len()
    );

    // Verify ConcealedKong reaction + follow-up scene headers and plain-language contract.
    assert!(
        captured[0].user_prompt.contains("【亮牌动态】"),
        "ConcealedKong reaction must use plain-language 【亮牌动态】 header:\n{}",
        captured[0].user_prompt
    );
    assert!(
        captured[1].user_prompt.contains("【牌友接茬判断】"),
        "ConcealedKong follow-up must use 【牌友接茬判断】 header:\n{}",
        captured[1].user_prompt
    );
    let chain_scene = captured[1]
        .user_prompt
        .split("【1. 本场对局战况编年史】")
        .next()
        .unwrap_or("");
    assert!(
        chain_scene.contains("拆台")
            && chain_scene.contains("补刀")
            && chain_scene.contains("转出新梗")
            && chain_scene.contains("严禁换个说法附和或复读"),
        "chain reply prompt must instruct fresh angles and forbid parroting:\n{chain_scene}"
    );

    // EVERY mid-hand prompt (including multi-turn history!) must stay jargon-free, mask East's
    // ConcealedKong (发财), and hide East's concealed 红中!
    for (idx, req) in captured.iter().enumerate() {
        assert_plain_language_banter_prompt(&req.user_prompt);
        assert!(
            !req.user_prompt.contains("发财"),
            "prompt #{idx} leaked opponent ConcealedKong tile 发财:\n{}",
            req.user_prompt
        );
        assert!(
            !req.user_prompt.contains("红中"),
            "prompt #{idx} leaked opponent concealed tile 红中:\n{}",
            req.user_prompt
        );
        assert!(
            req.user_prompt.contains("暗杠一手（牌面保密未知）"),
            "prompt #{idx} missing masked ConcealedKong notice:\n{}",
            req.user_prompt
        );
        for hist in &req.history {
            assert!(
                !hist.content.contains("发财") && !hist.content.contains("红中"),
                "prompt #{idx} multi-turn history leaked opponent concealed tiles: {hist:?}"
            );
        }
    }

    // Speaker's own concealed tiles DO appear in South's check-in prompt.
    let south_checkin = captured
        .iter()
        .find(|req| {
            req.system_prompt.contains("大川") && req.user_prompt.contains("【自家出牌巡检】")
        })
        .expect("South self-check-in present");
    assert!(
        south_checkin.user_prompt.contains("一万") && south_checkin.user_prompt.contains("五筒"),
        "speaker's own hand must be visible in Block 3:\n{}",
        south_checkin.user_prompt
    );
}

#[tokio::test(start_paused = true)]
async fn chronicle_and_table_transcript_reset_cleanly_on_disband_and_new_match() {
    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall_win =
        build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[]).expect("win wall");
    let wall_plain = no_reaction_wall();

    let match_num = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let factory: WallProviderFactory = Arc::new(move || {
        let idx = match_num.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let wall = if idx == 0 {
            wall_win.clone()
        } else {
            wall_plain.clone()
        };
        BoxedWallProvider(Box::new(PresetWallProvider::single(Seat::East, wall)))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // Match 1 Hand 1 settlement opener speaks a unique marker line; follow-up silent.
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Tilted,
            text: "第一场专属暗语绝不能带进下一场".to_string(),
        })),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // Match 2 QuickEmote reply.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(123, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let m1_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_CONTEXT_PERSONAS,
        false,
    )
    .await;

    // Match 1: East instant Tsumo -> settlement banter enters Match 1 transcript & chronicle.
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: m1_snap.seq,
            client_action_id: "m1-win".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    // Disband Match 1 back to Lobby.
    east.send(&runtime, &ClientMessage::RequestDisbandMatch)
        .await;
    let lobby_snap = east.recv_snapshot().await;
    assert_eq!(lobby_snap.phase, TablePhase::Lobby);
    let _ = east.drain_all();

    // Start Match 2 fresh and trigger a QuickEmote reply.
    llm.clear_captured();
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let m2_snap = east.recv_snapshot().await;
    assert_eq!(m2_snap.phase, TablePhase::InMatch);
    let _ = east.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    let m2_reqs = llm.captured();
    assert_eq!(m2_reqs.len(), 1, "expected 1 QuickEmote reply in Match 2");
    let up = &m2_reqs[0].user_prompt;
    assert!(
        up.contains("【快捷互动回应】"),
        "Match 2 QuickEmote prompt missing 【快捷互动回应】 header:\n{up}"
    );
    assert_plain_language_banter_prompt(up);
    assert!(
        up.contains("本场已结 0 小局") && up.contains("尚无已结算战绩"),
        "Match 2 chronicle must start clean:\n{up}"
    );
    assert!(
        up.contains("你本场对局还没开过口"),
        "Match 2 last-spoken tracker must start clean:\n{up}"
    );
    assert!(
        up.contains("上一场对局刚聊过的话题") && up.contains("第一场专属暗语绝不能带进下一场"),
        "Match 2 Block 4 must carry Match 1 public banter tail as anti-repetition cue:\n{up}"
    );
    assert!(
        m2_reqs[0].history.iter().all(
            |m| m.role != BanterMessageRole::Assistant && !m.content.contains("第一场专属暗语")
        ),
        "Match 1 banter tail must NEVER enter Match 2 multi-turn history or Assistant turns: {:?}",
        m2_reqs[0].history
    );
}

#[test]
fn all_five_humanized_personas_have_distinct_rich_bios_and_new_prompt_contract() {
    let persona_interjections: [(PersonaId, &[&str]); 5] = [
        (PersonaId::QuickHothead, &["诶哟", "啧", "稳咯", "搞啥子"]),
        (PersonaId::TeaSarcasm, &["哟", "哎呀", "嗯哼", "呀"]),
        (
            PersonaId::StubbornBlamer,
            &["嚯", "得", "嗨", "好家伙", "呗"],
        ),
        (
            PersonaId::ChaosInstigator,
            &["哇", "诶？", "不是吧", "笑死"],
        ),
        (
            PersonaId::TiltedMaster,
            &["啧", "嘶", "哎呀", "嗯…", "好家伙"],
        ),
    ];
    let mut prompts = HashSet::new();
    for (pid, expected_cues) in persona_interjections {
        let prompt = build_system_prompt(pid);
        assert_system_prompt_contract(&prompt, pid.display_name());
        for cue in expected_cues {
            assert!(
                prompt.contains(cue),
                "missing persona {pid:?} colloquial cue {cue}"
            );
        }
        assert!(
            prompts.insert(prompt),
            "duplicate system prompt for {pid:?}"
        );
    }
    assert_eq!(prompts.len(), 5);
}

#[tokio::test(start_paused = true)]
async fn off_turn_wakeups_preserve_hand_progression_and_never_inflate_stalled_streak() {
    // 3 humans (East, West, North) + 1 AI (South = 大川) so every off-turn QuickEmote deterministically wakes South!
    // South starts 1-shanten: 123m 456m 78p 23s 5p 8p 9s (needs 9p or 5p; on Turn 1 draws 5p -> enters tenpai!).
    // On Turn 2 South draws junk E -> discards E (1 stalled step: 本手原地踏步, stalled_streak == 1).
    let east_14 = tiles("1p 4p 7m 8m 9m 6s 7s 8s 2p 3p 6p C C C");
    let south_13 = tiles("123m 456m 789p 23s 5p 9s");
    let west_13 = tiles("2m 5m 8m 5s 8s 3p 6p 9p E S W F F");
    let north_13 = tiles("3m 6m 9m 4s 7s 1p 4p 7p E S W N B");
    // Draw order: South R1 draws 5p (enters tenpai! discards 9s), West draws N, North draws B, East draws 2m;
    // South R2 draws E (no improvement -> discards E, stalled_streak == 1), West draws N, North draws B, East draws 3m.
    let draws = tiles("5p N B 2m E N B 3m");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("off-turn progression wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. South R1 discard self-check-in (EnteredTenpai)
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Smug))),
        // 2. Off-turn QuickEmote #1 while South is freshly EnteredTenpai
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Smug))),
        // 3. South R2 discard self-check-in (Stalled, stalled_streak = 1)
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 4. Off-turn QuickEmote #2 while South has stalled_streak = 1
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(131, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
    let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
    for (client, seat) in [
        (&mut east, Seat::East),
        (&mut west, Seat::West),
        (&mut north, Seat::North),
    ] {
        client
            .send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
            .await;
        let _ = client.recv_snapshot().await;
    }
    east.send(
        &runtime,
        &ClientMessage::SetSeatPersona {
            seat: Seat::South,
            persona_id: Some(PersonaId::QuickHothead),
        },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::EastOnly,
            seating: mahjong_server::protocol::SeatingRule::KeepLobbySeats,
            ai_difficulty: mahjong_ai::AiDifficulty::Strong,
            pace: mahjong_server::protocol::TablePace::Standard,
            require_baoting: false,
        },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let mut cur_seq = east.recv_snapshot().await.seq;
    let _ = west.recv_snapshot().await;
    let _ = north.recv_snapshot().await;
    let _ = east.drain_all();

    // Round 1: East discards 1p -> South draws 5p and discards 9s, entering tenpai!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "r1-east".to_string(),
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

    // Off-turn QuickEmote immediately after South entered tenpai!
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    let after_r1 = llm.captured();
    assert_eq!(after_r1.len(), 2, "expected R1 check-in + off-turn emote");
    assert!(
        after_r1[0].user_prompt.contains("这手变化：刚刚听牌"),
        "South R1 check-in should report EnteredTenpai:\n{}",
        after_r1[0].user_prompt
    );
    assert!(
        after_r1[1].user_prompt.contains("这手变化：刚刚听牌"),
        "off-turn QuickEmote MUST preserve South's EnteredTenpai progression without re-comparing against itself:\n{}",
        after_r1[1].user_prompt
    );
    assert!(
        !after_r1[1].user_prompt.contains("这手没啥进展")
            && !after_r1[1].user_prompt.contains("没摸到好牌，卡住了"),
        "off-turn QuickEmote must NOT corrupt progression to Stalled:\n{}",
        after_r1[1].user_prompt
    );

    // Finish Round 1 (West & North discard) and play Round 2 so South takes a stalled step (stalled_streak == 1).
    for (client, cid, d_tile) in [
        (&west, "r1-west", tile("N")),
        (&north, "r1-north", tile("B")),
    ] {
        client
            .send(
                &runtime,
                &ClientMessage::SubmitAction {
                    expected_seq: cur_seq,
                    client_action_id: cid.to_string(),
                    action: PlayerAction::Discard {
                        tile: d_tile,
                        from_drawn: true,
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
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: cur_seq,
            client_action_id: "r2-east".to_string(),
            action: PlayerAction::Discard {
                tile: tile("2m"),
                from_drawn: true,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    let _ = east.drain_all();

    // Advance past quick-emote cooldown and send a second off-turn QuickEmote!
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    let after_r2 = llm.captured();
    assert_eq!(
        after_r2.len(),
        4,
        "expected R2 check-in + 2nd off-turn emote"
    );
    for req in &after_r2 {
        assert_plain_language_banter_prompt(&req.user_prompt);
    }
    assert!(after_r2[0].user_prompt.contains("【自家出牌巡检】"));
    assert!(after_r2[1].user_prompt.contains("【快捷互动回应】"));
    assert!(after_r2[2].user_prompt.contains("【自家出牌巡检】"));
    assert!(after_r2[3].user_prompt.contains("【快捷互动回应】"));
    assert!(
        after_r2[2].user_prompt.contains("这手变化：这手没啥进展"),
        "South R2 check-in should report single-step stall:\n{}",
        after_r2[2].user_prompt
    );
    assert!(
        after_r2[3].user_prompt.contains("这手变化：这手没啥进展")
            && !after_r2[3].user_prompt.contains("连续 2 手"),
        "off-turn QuickEmote must NOT inflate stalled_streak from 1 to 2:\n{}",
        after_r2[3].user_prompt
    );
}

#[tokio::test(start_paused = true)]
async fn public_pon_meld_emits_plain_language_liangpai_and_chain_reply_prompts() {
    // East holds 2x 发财 (F) so when South draws and discards F, East is offered Pon(F).
    // South starts in tenpai (123m 456m 789p 23s 55p) so South deterministically discards drawn F.
    let east_14 = tiles("F F 1m 4m 7m 1s 4s 7s 1p 4p 7p E S W");
    let south_13 = tiles("123m 456m 789p 23s 55p");
    let west_13 = tiles("2m 5m 8m 3s 6s 9s 2p 5p 8p E S N B");
    let north_13 = tiles("3m 6m 9m 4s 7s 1p 3p 6p 9p E S N B");
    let draws = tiles("F 8p N B");
    let wall = build_preset_wall(&east_14, &south_13, &west_13, &north_13, &draws, &[])
        .expect("public pon wall");
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. South's self-check-in after discarding F -> silent so South stays idle for Pon reaction.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 2. Victim South reacts to East's Pon(F) -> speaks, scheduling 1s chain follow-up.
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Tilted,
            text: "刚打就被碰！".to_string(),
        })),
        // 3. Follow-up AI reacts to the Pon banter chain -> silent.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Mocking))),
    ]);

    let options = TableOptions::with_wall_factory(149, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_CONTEXT_PERSONAS,
        false,
    )
    .await;

    // 1. East discards W -> South draws F and discards F -> East is offered Pon(F).
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "east-d-w".to_string(),
            action: PlayerAction::Discard {
                tile: tile("W"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;
    let mut pon_seq = None;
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
    let pon_seq = pon_seq.expect("East should be offered Pon on South's discarded F");

    // 2. East declares Pon(F) -> triggers 【亮牌动态】 + 1s follow-up 【牌友接茬判断】.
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
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    let captured = llm.captured();
    assert_eq!(
        captured.len(),
        3,
        "expected South check-in + Pon 【亮牌动态】 reaction + 【牌友接茬判断】 follow-up, got {}",
        captured.len()
    );
    for req in &captured {
        assert_plain_language_banter_prompt(&req.user_prompt);
    }

    assert!(
        captured[0].user_prompt.contains("【自家出牌巡检】"),
        "expected 【自家出牌巡检】 header:\n{}",
        captured[0].user_prompt
    );

    let meld_prompt = &captured[1].user_prompt;
    assert!(
        meld_prompt.contains("【亮牌动态】") && meld_prompt.contains("碰发财"),
        "public Pon reaction must use plain-language 【亮牌动态】 header with 碰发财:\n{meld_prompt}"
    );
    assert!(
        meld_prompt.contains("场上亮牌：") && meld_prompt.contains("上家 小王：碰发财"),
        "Block 2 must display East's public Pon meld:\n{meld_prompt}"
    );
    for heading in [
        "【1. 本场对局战况编年史】",
        "【2. 本小局场上动态】",
        "【3. 自家手牌与手感】",
        "【4. 跨小局牌桌对话流",
        "【5. 跨对局牌友记忆】",
        "【6. 现实时间语境】",
    ] {
        assert!(
            meld_prompt.contains(heading),
            "public Pon prompt missing {heading}:\n{meld_prompt}"
        );
    }

    let chain_prompt = &captured[2].user_prompt;
    assert!(
        chain_prompt.contains("【牌友接茬判断】")
            && chain_prompt.contains("碰发财")
            && chain_prompt.contains("刚打就被碰！"),
        "Pon follow-up chain reply must include 【牌友接茬判断】, meld summary, and prior line:\n{chain_prompt}"
    );
}

fn assert_strict_history_alternation(history: &[BanterHistoryMessage]) {
    for (idx, msg) in history.iter().enumerate() {
        let expected = if idx.is_multiple_of(2) {
            BanterMessageRole::User
        } else {
            BanterMessageRole::Assistant
        };
        assert_eq!(
            msg.role, expected,
            "multi-turn history violated strict User/Assistant alternation at #{idx}: {history:?}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn multiturn_history_retains_24_entries_and_excludes_silent_decisions_end_to_end() {
    // 3 humans (East, West, North) + 1 AI (South = 大川) so every QuickEmote wakes South cleanly.
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });

    // 14 rounds of QuickEmote + South reply (13 distinct spoken + 1 silent -> 14 emotes + 13 spoken = 27 entries;
    // rolling 24-entry cap evicts the oldest 3 entries!).
    let distinct_tails = [
        "开场试水",
        "筒子先探",
        "条子铺路",
        "万字跟进",
        "沉默占位",
        "东南起风",
        "红中藏锋",
        "白板稳住",
        "手气渐热",
        "暗搓憋招",
        "听口逼近",
        "防炮紧盯",
        "节奏拉满",
        "收尾反击",
    ];
    let mut replies = Vec::new();
    for (i, tail) in distinct_tails.iter().enumerate() {
        let idx = i + 1;
        if idx == 5 {
            replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
                PersonaMood::Nervous,
            ))));
        } else {
            replies.push(PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                format!("第{idx}轮{tail}"),
            ))));
        }
    }
    // 15th QuickEmote captures the full 24-entry projected history.
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
        PersonaMood::Deadpan,
    ))));

    let llm = ScriptedLlmClient::from_replies(replies);
    let options = TableOptions::with_wall_factory(4141, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿哲").await;
    let mut north = VirtualClient::connect(&runtime, "n1", "小美").await;
    for (client, seat) in [
        (&mut east, Seat::East),
        (&mut west, Seat::West),
        (&mut north, Seat::North),
    ] {
        client
            .send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
            .await;
        let _ = client.recv_snapshot().await;
    }
    east.send(
        &runtime,
        &ClientMessage::SetSeatPersona {
            seat: Seat::South,
            persona_id: Some(PersonaId::QuickHothead),
        },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::EastOnly,
            seating: mahjong_server::protocol::SeatingRule::KeepLobbySeats,
            ai_difficulty: mahjong_ai::AiDifficulty::Strong,
            pace: mahjong_server::protocol::TablePace::Standard,
            require_baoting: false,
        },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let _ = east.recv_snapshot().await;
    let _ = west.recv_snapshot().await;
    let _ = north.recv_snapshot().await;
    let _ = east.drain_all();
    let _ = west.drain_all();
    let _ = north.drain_all();

    let emotes = [QuickEmote::GoingBig, QuickEmote::IsThatIt];
    for idx in 0..15usize {
        if idx > 0 {
            tokio::time::advance(QUICK_EMOTE_COOLDOWN + Duration::from_secs(1)).await;
        }
        let emote = emotes[idx % emotes.len()];
        match idx % 3 {
            0 => {
                east.send(&runtime, &ClientMessage::SendQuickEmote { emote })
                    .await
            }
            1 => {
                west.send(&runtime, &ClientMessage::SendQuickEmote { emote })
                    .await
            }
            _ => {
                north
                    .send(&runtime, &ClientMessage::SendQuickEmote { emote })
                    .await
            }
        }
        yield_tasks().await;
        let _ = east.drain_all();
    }

    let captured = llm.captured();
    assert_eq!(captured.len(), 15);
    let final_req = &captured[14];
    assert_strict_history_alternation(&final_req.history);

    let joined: String = final_req
        .history
        .iter()
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    // Entry #1 (emote #1), #2 (第1轮接茬), #3 (emote #2), #4 (第2轮接茬) -> Wait:
    // Before 15th request's banter is committed, 15 emotes + 13 spoken = 28 entries were pushed!
    // Rolling cap 24 evicts the oldest 4 entries: emote #1, 第1轮接茬, emote #2, 第2轮接茬.
    assert!(
        !joined.contains("第1轮开场试水") && !joined.contains("第2轮筒子先探"),
        "entries older than 24-entry rolling window must be evicted:\n{joined}"
    );
    assert!(
        joined.contains("第3轮条子铺路") && joined.contains("第14轮收尾反击"),
        "recent entries within 24-entry window must be retained:\n{joined}"
    );
    assert!(
        !joined.contains("第5轮沉默占位") && !joined.contains(r#""speak":false"#),
        "silent speak:false decision on round 5 must never enter multi-turn history:\n{joined}"
    );

    // Every own spoken reply in history is formatted as valid compact BanterOutput JSON in Assistant role.
    let assistant_turns: Vec<_> = final_req
        .history
        .iter()
        .filter(|m| m.role == BanterMessageRole::Assistant)
        .collect();
    // Rounds 3..=14 minus silent round 5 = 11 spoken replies inside the 24-entry window!
    assert_eq!(
        assistant_turns.len(),
        11,
        "expected 11 spoken Assistant turns inside 24-entry rolling window, got {}: {assistant_turns:?}",
        assistant_turns.len()
    );
    for turn in &assistant_turns {
        let parsed: BanterOutput = serde_json::from_str(&turn.content)
            .expect("Assistant history turn must be valid BanterOutput JSON");
        assert!(parsed.speak, "Assistant turn must only contain speak:true");
    }

    // Slimmed Block 4 does not duplicate the transcript entries.
    assert!(final_req.user_prompt.contains("【4. 跨小局牌桌对话流"));
    assert!(final_req.user_prompt.contains("多轮历史"));
    assert!(!final_req.user_prompt.contains("第14轮收尾反击"));
}

#[tokio::test(start_paused = true)]
async fn cross_match_tail_injected_in_block4_never_assistant_and_never_persisted_to_disk() {
    let temp = TempDirGuard::new("majjj_cross_match_tail_no_disk");
    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall_win =
        build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[]).expect("win wall");
    let wall_plain = no_reaction_wall();

    let match_num = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let factory: WallProviderFactory = Arc::new(move || {
        let idx = match_num.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let wall = if idx == 1 {
            wall_win.clone()
        } else {
            wall_plain.clone()
        };
        BoxedWallProvider(Box::new(PresetWallProvider::single(Seat::East, wall)))
    });

    // 10 completely distinct spoken lines in Match 1 (the 8-line cross-match tail keeps lines 3..=10).
    let match1_lines = [
        "甲号暖场开局试水",
        "乙号清风吹过筒子",
        "丙号条子堆成小山",
        "丁号万字悄悄冒头",
        "戊号东南西北齐聚",
        "己号红中白板躲着",
        "庚号摸牌手气发烫",
        "辛号暗搓搓憋大招",
        "壬号听牌气息逼人",
        "癸号收尾吐槽留念",
    ];
    // Match 1: 4 QuickEmotes across 3 AI personas -> 3 + 3 + 3 + 1 = 10 spoken lines,
    // followed by 1 silent follow-up on Emote 4.
    let mut replies: Vec<PlannedReply> = match1_lines
        .iter()
        .map(|text| {
            PlannedReply::Immediate(Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                (*text).to_string(),
            )))
        })
        .collect();
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
        PersonaMood::Deadpan,
    ))));
    // Match 2:
    // - QuickEmote #1 -> silent (lets us inspect Match 1's 8-line tail in Match 2's first prompt)
    // - Hand 1 settlement (East instant Tsumo) -> speaks a unique Match 2 settlement line
    // - Settlement follow-up -> silent
    // Match 3 (direct StartMatch from Finished without ReturnToLobby):
    // - QuickEmote #1 -> silent (lets us inspect Match 2's tail carried over directly!)
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
        PersonaMood::Deadpan,
    ))));
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::spoken(
        PersonaMood::Tilted,
        "第二场终局结算专属冷笑话".to_string(),
    ))));
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
        PersonaMood::Deadpan,
    ))));
    replies.push(PlannedReply::Immediate(Ok(BanterOutput::silent(
        PersonaMood::Deadpan,
    ))));

    let llm = ScriptedLlmClient::from_replies(replies);
    let options = TableOptions::with_wall_factory(5252, factory)
        .with_pacing(PacingMode::Immediate)
        .with_data_dir(temp.path().to_path_buf())
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);

    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let _m1_snap = start_solo_east_table(
        &runtime,
        &mut east,
        MatchMode::FreeTable,
        DEFAULT_CONTEXT_PERSONAS,
        false,
    )
    .await;

    // Emit 4 QuickEmotes; each triggers opener + up to 2 follow-ups (3 + 3 + 3 + 1 spoken = 10 spoken + 1 silent).
    let emotes = [QuickEmote::GoingBig, QuickEmote::IsThatIt];
    for idx in 0..4usize {
        if idx > 0 {
            tokio::time::advance(QUICK_EMOTE_COOLDOWN + Duration::from_secs(1)).await;
            yield_tasks().await;
        }
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: emotes[idx % emotes.len()],
            },
        )
        .await;
        yield_tasks().await;
        // Let both serial 1s delayed follow-ups complete.
        for _ in 0..2 {
            tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
            yield_tasks().await;
        }
        let _ = east.drain_all();
    }
    let m1_captured = llm.captured();
    assert_eq!(
        m1_captured.len(),
        11,
        "expected 10 spoken + 1 silent follow-up in Match 1, got {}",
        m1_captured.len()
    );

    // 1) Disband Match 1 back to Lobby -> Start Match 2.
    east.send(&runtime, &ClientMessage::RequestDisbandMatch)
        .await;
    let lobby_snap = east.recv_snapshot().await;
    assert_eq!(lobby_snap.phase, TablePhase::Lobby);
    let _ = east.drain_all();

    llm.clear_captured();
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let m2_snap = east.recv_snapshot().await;
    assert_eq!(m2_snap.phase, TablePhase::InMatch);
    let _ = east.drain_all();

    // Trigger first banter in Match 2.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    let m2_reqs = llm.captured();
    assert_eq!(m2_reqs.len(), 1, "expected 1 QuickEmote request in Match 2");
    let m2_prompt = &m2_reqs[0].user_prompt;
    assert!(
        m2_prompt.contains("上一场对局刚聊过的话题"),
        "Match 2 Block 4 must contain cross-match tail section:\n{m2_prompt}"
    );
    // Lines 1..=2 evicted by 8-line cap; lines 3..=10 retained with speaker persona names!
    for evicted in &match1_lines[0..2] {
        assert!(
            !m2_prompt.contains(evicted),
            "line '{evicted}' older than 8-line cross-match tail must not appear:\n{m2_prompt}"
        );
    }
    for kept in &match1_lines[2..10] {
        assert!(
            m2_prompt.contains(kept),
            "line '{kept}' inside 8-line cross-match tail must appear in Block 4:\n{m2_prompt}"
        );
    }
    // Speaker persona names must accompany the cross-match tail lines (and QuickEmote labels excluded).
    let tail_section = m2_prompt
        .split("上一场对局刚聊过的话题")
        .nth(1)
        .unwrap_or("")
        .split("【5. 跨对局牌友记忆】")
        .next()
        .unwrap_or("");
    assert!(
        tail_section.contains("大川")
            || tail_section.contains("小晚")
            || tail_section.contains("大鹏"),
        "cross-match tail lines must include speaker persona names:\n{tail_section}"
    );
    assert!(
        !tail_section.contains(QuickEmote::GoingBig.label())
            && !tail_section.contains(QuickEmote::IsThatIt.label()),
        "cross-match tail must exclude QuickEmote entries:\n{tail_section}"
    );
    // Cross-match tail must NEVER be injected into Assistant turns or multi-turn history!
    assert!(
        m2_reqs[0]
            .history
            .iter()
            .all(|msg| msg.role != BanterMessageRole::Assistant),
        "Match 2 opening request must have zero Assistant history turns: {:?}",
        m2_reqs[0].history
    );
    for line in &match1_lines {
        assert!(
            m2_reqs[0]
                .history
                .iter()
                .all(|msg| !msg.content.contains(line)),
            "Match 1 line '{line}' leaked into Match 2 multi-turn history: {:?}",
            m2_reqs[0].history
        );
    }

    // Verify ZERO disk writes of cross-match banter tail in data_dir!
    for entry in std::fs::read_dir(temp.path()).expect("read temp data_dir") {
        let path = entry.expect("dir entry").path();
        if path.is_file() {
            let content = std::fs::read_to_string(&path).unwrap_or_default();
            for line in &match1_lines {
                assert!(
                    !content.contains(line),
                    "cross-match banter tail line '{line}' must NEVER be persisted to disk ({path:?})"
                );
            }
        }
    }

    // 2) Finish Match 2 normally (East instant Tsumo -> settlement banter -> EndFreeTable -> Finished),
    // then start Match 3 DIRECTLY from TablePhase::Finished (without ReturnToLobby).
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: m2_snap.seq,
            client_action_id: "m2-win".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();

    east.send(&runtime, &ClientMessage::RequestEndFreeTable)
        .await;
    yield_tasks().await;
    let end_msgs = east.drain_all();
    assert!(
        end_msgs.iter().any(|msg| matches!(
            msg,
            ServerMessage::TableSnapshot(snap) if snap.phase == TablePhase::Finished
        )),
        "expected TableSnapshot(Finished) after RequestEndFreeTable, got: {end_msgs:?}"
    );

    // Direct StartMatch from TablePhase::Finished!
    llm.clear_captured();
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let m3_snap = east.recv_snapshot().await;
    assert_eq!(m3_snap.phase, TablePhase::InMatch);
    let _ = east.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    let m3_reqs = llm.captured();
    assert_eq!(m3_reqs.len(), 1, "expected 1 QuickEmote request in Match 3");
    assert!(
        m3_reqs[0].user_prompt.contains("上一场对局刚聊过的话题")
            && m3_reqs[0]
                .user_prompt
                .contains("第二场终局结算专属冷笑话"),
        "direct StartMatch from Finished must carry Match 2's settlement banter tail into Match 3 Block 4:\n{}",
        m3_reqs[0].user_prompt
    );
    assert!(
        m3_reqs[0]
            .history
            .iter()
            .all(|msg| msg.role != BanterMessageRole::Assistant
                && !msg.content.contains("第二场终局结算专属冷笑话")),
        "Match 2 tail must never enter Match 3 multi-turn history: {:?}",
        m3_reqs[0].history
    );
    // Double-check disk again after persona_memory.json IS written by HandSettled!
    let persona_mem_path = temp.path().join("persona_memory.json");
    assert!(
        persona_mem_path.exists(),
        "persona_memory.json should exist after HandSettled so disk check is meaningful"
    );
    let mem_content = std::fs::read_to_string(&persona_mem_path).expect("read persona_memory.json");
    assert!(
        !mem_content.contains("第二场终局结算专属冷笑话"),
        "cross-match banter tail must NEVER be persisted into persona_memory.json"
    );
}

#[tokio::test(start_paused = true)]
async fn baoting_declaration_triggers_banter_and_injects_public_status_without_leaking_hidden_hand_or_waits(
) {
    // East holds 111m 222m 333m 44m C C 9p; discarding 9p declares baoting waiting on 4m & C.
    // All 3 AI hands contain zero Man tiles and zero Red Dragon (C), so any appearance of
    // 一万/二万/三万/四万/红中 in AI prompts proves hidden-hand or wait leakage.
    let east_hand = tiles("111m 222m 333m 44m C C 9p");
    let south_hand = tiles("147s 258s 369s 147p E");
    let west_hand = tiles("147s 258s 369s 258p S");
    let north_hand = tiles("147s 258s 369s 369p W");
    let draws = tiles("B N B N B N");
    let wall = build_preset_wall(
        &east_hand,
        &south_hand,
        &west_hand,
        &north_hand,
        &draws,
        &[],
    )
    .expect("baoting banter preset wall");

    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall.clone()],
        )))
    });

    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. High-priority reaction to East declaring baoting -> speaks
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Nervous,
            text: "哟，这就报听了？我得悠着点打！".to_string(),
        })),
        // 2. 1s follow-up chain reply -> silent
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Plotting))),
        // 3. Subsequent South routine discard check-in -> silent
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);

    let options = TableOptions::with_wall_factory(88, factory)
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8791, None, options);
    let mut east = VirtualClient::connect(&runtime, "e-bt", "小王").await;

    // Join East, assign AI personas, enable require_baoting=true, and start match.
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    for (seat, persona_id) in [
        (Seat::South, DEFAULT_CONTEXT_PERSONAS[0]),
        (Seat::West, DEFAULT_CONTEXT_PERSONAS[1]),
        (Seat::North, DEFAULT_CONTEXT_PERSONAS[2]),
    ] {
        east.send(
            &runtime,
            &ClientMessage::SetSeatPersona {
                seat,
                persona_id: Some(persona_id),
            },
        )
        .await;
    }
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::EastOnly,
            seating: mahjong_server::protocol::SeatingRule::KeepLobbySeats,
            ai_difficulty: mahjong_ai::AiDifficulty::Strong,
            pace: mahjong_server::protocol::TablePace::Standard,
            require_baoting: true,
        },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let start_snap = east.recv_snapshot().await;
    assert_eq!(start_snap.phase, TablePhase::InMatch);
    let _ = east.drain_all();

    // East declares baoting by discarding 9p.
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "east-baoting".to_string(),
            action: PlayerAction::DeclareBaoting {
                tile: tile("9p"),
                from_drawn: false,
            },
        },
    )
    .await;
    yield_tasks().await;
    // Allow the 1s follow-up chain to fire too.
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;

    let reqs = llm.captured();
    assert!(
        reqs.len() >= 2,
        "expected baoting reaction + follow-up chain requests, got {}",
        reqs.len()
    );

    let reaction_prompt = &reqs[0].user_prompt;
    assert_plain_language_banter_prompt(reaction_prompt);
    assert!(
        reaction_prompt.contains("刚刚报听") && reaction_prompt.contains("九筒"),
        "baoting reaction prompt must include event summary with actor discard:\n{reaction_prompt}"
    );
    assert!(
        reaction_prompt.contains("场上报听") && reaction_prompt.contains("已报听"),
        "Block 2 must include public baoting status:\n{reaction_prompt}"
    );

    let followup_prompt = &reqs[1].user_prompt;
    assert_plain_language_banter_prompt(followup_prompt);
    assert!(
        followup_prompt.contains("宣布报听") && followup_prompt.contains("场上报听"),
        "follow-up prompt must carry baoting summary and public status:\n{followup_prompt}"
    );

    // Zero hidden-hand or wait leakage across every captured AI prompt.
    for (idx, req) in reqs.iter().enumerate() {
        assert_plain_language_banter_prompt(&req.user_prompt);
        for secret in ["一万", "二万", "三万", "四万", "红中"] {
            assert!(
                !req.user_prompt.contains(secret),
                "request #{idx} leaked secret East hand/wait tile `{secret}`:\n{}",
                req.user_prompt
            );
        }
    }
}
