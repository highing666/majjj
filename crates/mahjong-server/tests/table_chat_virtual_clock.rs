mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{
    make_pcm16_mono_wav, no_reaction_wall, tiles, yield_tasks, PlannedReply, ScriptedLlmClient,
    VirtualClient,
};
use mahjong_ai::AiDifficulty;
use mahjong_core::{
    build_preset_wall, MatchMode, PlayerAction, PresetWallProvider, PublicPhase, Seat,
};
use mahjong_server::banter::{BANTER_CHAIN_REPLY_DELAY, TABLE_CHAT_COOLDOWN, TABLE_CHAT_MAX_CHARS};
use mahjong_server::llm::{BanterMessageRole, BanterOutput};
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::PersonaMood;
use mahjong_server::protocol::{ClientMessage, SeatingRule, ServerMessage, TablePace, TablePhase};
use mahjong_server::session::{BoxedWallProvider, TableOptions, TableRuntime, WallProviderFactory};
use mahjong_server::tts::{
    PcmAudioFormat, TtsAudioOutput, TtsAudioStream, TtsClient, TtsError, TtsFuture,
    TtsHealthStatus, TtsSynthesisRequest,
};
use tokio::sync::Notify;

#[derive(Debug, Default)]
struct RecordingTtsClient {
    captured: Mutex<Vec<TtsSynthesisRequest>>,
}

impl RecordingTtsClient {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn captured(&self) -> Vec<TtsSynthesisRequest> {
        self.captured.lock().expect("lock captured tts").clone()
    }
}

impl TtsClient for RecordingTtsClient {
    fn endpoint(&self) -> &str {
        "http://virtual-tts.local:8081"
    }

    fn health_check(&self) -> TtsFuture<'_, Result<TtsHealthStatus, TtsError>> {
        Box::pin(async {
            Ok(TtsHealthStatus {
                endpoint: "http://virtual-tts.local:8081".to_string(),
                backend: Some("virtual-qwen3-tts".to_string()),
                model: Some("Qwen3-TTS-12Hz-0.6B-CustomVoice".to_string()),
            })
        })
    }

    fn synthesize(
        &self,
        request: TtsSynthesisRequest,
    ) -> TtsFuture<'_, Result<TtsAudioOutput, TtsError>> {
        self.captured
            .lock()
            .expect("lock captured tts")
            .push(request);
        Box::pin(async {
            Ok(TtsAudioOutput {
                wav_bytes: make_pcm16_mono_wav(120, 0x22),
                duration_ms: 100,
            })
        })
    }

    fn synthesize_stream(
        &self,
        request: TtsSynthesisRequest,
    ) -> TtsFuture<'_, Result<TtsAudioStream, TtsError>> {
        self.captured
            .lock()
            .expect("lock captured tts")
            .push(request);
        Box::pin(async {
            let chunk = hyper::body::Bytes::from(vec![0x11_u8; 64]);
            let stream = futures_util::stream::iter(vec![Ok(chunk)]);
            Ok(TtsAudioStream {
                format: PcmAudioFormat::PCM_S16LE_24KHZ_MONO,
                chunks: Box::pin(stream),
            })
        })
    }
}

fn immediate_tsumo_wall_factory() -> WallProviderFactory {
    let east_14 = tiles("123m 456m 789m 234s 55p");
    let other_13 = tiles("1m 4m 7m 1s 4s 7s 1p 4p 7p E S W N");
    let wall = build_preset_wall(&east_14, &other_13, &other_13, &other_13, &[], &[])
        .expect("valid tsumo preset wall");
    Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    })
}

#[tokio::test(start_paused = true)]
async fn virtual_clock_table_chat_phase_guards_validation_cooldown_and_zero_tts() {
    let tts = RecordingTtsClient::new();
    let options = TableOptions::with_wall_factory(15601, immediate_tsumo_wall_factory())
        .with_pacing(PacingMode::Immediate)
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8789, None, options);

    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut south = VirtualClient::connect(&runtime, "s1", "小李").await;
    let mut spectator = VirtualClient::connect(&runtime, "spec1", "旁观者").await;

    // 1. Unseated client must receive ActionRejected (not disconnect / not ErrorNotice).
    spectator
        .send(
            &runtime,
            &ClientMessage::SendTableChat {
                text: "我也来插一句".to_string(),
            },
        )
        .await;
    let unseated_msgs = spectator.drain_all();
    assert!(
        unseated_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "unseated SendTableChat must return ActionRejected: {unseated_msgs:?}"
    );
    assert!(
        !unseated_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableChatBroadcast { .. })),
        "unseated SendTableChat must not broadcast: {unseated_msgs:?}"
    );

    // Join East & South, remain in Lobby.
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    south
        .send(
            &runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::South),
            },
        )
        .await;
    let _ = south.recv_snapshot().await;
    let _ = east.drain_all();
    let _ = south.drain_all();

    // 2. Lobby phase must reject with ActionRejected without disconnecting.
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "大厅里先聊两句".to_string(),
        },
    )
    .await;
    let lobby_msgs = east.drain_all();
    assert!(
        lobby_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "Lobby SendTableChat must return ActionRejected: {lobby_msgs:?}"
    );

    // Start FreeTable match so East has an immediate Tsumo available in Playing phase.
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
            require_baoting: false,
        },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let start_snap = east.recv_snapshot().await;
    let _ = south.recv_snapshot().await;
    assert_eq!(start_snap.phase, TablePhase::InMatch);
    assert_eq!(
        start_snap.player_view.as_ref().map(|v| v.phase),
        Some(PublicPhase::Playing)
    );
    let _ = east.drain_all();
    let _ = south.drain_all();
    let _ = spectator.drain_all();

    // 3. Unseated client during InMatch/Playing is still rejected with ActionRejected.
    spectator
        .send(
            &runtime,
            &ClientMessage::SendTableChat {
                text: "旁观插话".to_string(),
            },
        )
        .await;
    assert!(spectator
        .drain_all()
        .iter()
        .any(|m| matches!(m, ServerMessage::ActionRejected { .. })));

    // 4. Empty / whitespace / control-only text rejected without consuming cooldown.
    for invalid in ["", "   \n\t  ", "\u{0000}\u{0007}\r\n"] {
        east.send(
            &runtime,
            &ClientMessage::SendTableChat {
                text: invalid.to_string(),
            },
        )
        .await;
        let msgs = east.drain_all();
        assert!(
            msgs.iter()
                .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
            "blank/control text {invalid:?} must be rejected: {msgs:?}"
        );
    }

    // 5. >40 Unicode chars rejected without consuming cooldown.
    let too_long: String = "牌".repeat(TABLE_CHAT_MAX_CHARS + 1);
    east.send(&runtime, &ClientMessage::SendTableChat { text: too_long })
        .await;
    let over_msgs = east.drain_all();
    assert!(
        over_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "41-char text must be rejected: {over_msgs:?}"
    );
    assert!(south.drain_all().is_empty());

    // 6. Control-char / newline normalization & single-line sanitization (and cooldown wasn't consumed by rejections!).
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "  今天手气\n\t太好了\u{0007}  哈哈  ".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let east_msgs = east.drain_all();
    let south_msgs = south.drain_all();
    let expected_clean = "今天手气 太好了 哈哈";
    for (who, msgs) in [("east", &east_msgs), ("south", &south_msgs)] {
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableChatBroadcast {
                    seat: Seat::East,
                    text,
                } if text == expected_clean
            )),
            "{who} expected sanitized TableChatBroadcast {expected_clean:?}, got {msgs:?}"
        );
    }

    // 7. Cooldown rejects rapid repeat from East, while South can send independently.
    tokio::time::advance(Duration::from_millis(500)).await;
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "再来一句".to_string(),
        },
    )
    .await;
    let east_cd = east.drain_all();
    assert!(
        east_cd.iter().any(|m| matches!(
            m,
            ServerMessage::ActionRejected { reason, .. } if reason.contains("冷却")
        )),
        "rapid repeat within 4s must hit cooldown: {east_cd:?}"
    );
    assert!(south.drain_all().is_empty());

    let exact_40: String = "稳".repeat(TABLE_CHAT_MAX_CHARS);
    south
        .send(
            &runtime,
            &ClientMessage::SendTableChat {
                text: exact_40.clone(),
            },
        )
        .await;
    yield_tasks().await;
    let south_ok = east.drain_all();
    let _ = south.drain_all();
    assert!(
        south_ok.iter().any(|m| matches!(
            m,
            ServerMessage::TableChatBroadcast {
                seat: Seat::South,
                text,
            } if text == &exact_40
        )),
        "exact 40-char chat from peer seat must broadcast independently: {south_ok:?}"
    );

    // 8. After full TABLE_CHAT_COOLDOWN, East can send again.
    tokio::time::advance(TABLE_CHAT_COOLDOWN).await;
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "冷却过了再说一句".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    assert!(east.drain_all().iter().any(|m| matches!(
        m,
        ServerMessage::TableChatBroadcast {
            seat: Seat::East,
            text,
        } if text == "冷却过了再说一句"
    )));
    let _ = south.drain_all();

    // 9. Zero TTS requests triggered for human TableChat.
    assert!(
        tts.captured().is_empty(),
        "human TableChat must never invoke TtsClient, got: {:?}",
        tts.captured()
    );

    // 10. Win immediately to enter BetweenHands; TableChat MUST be rejected!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "win-1".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    let _ = south.drain_all();

    tokio::time::advance(TABLE_CHAT_COOLDOWN).await;
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "结算弹窗里试试插话".to_string(),
        },
    )
    .await;
    let between_msgs = east.drain_all();
    assert!(
        between_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "BetweenHands SendTableChat must return ActionRejected: {between_msgs:?}"
    );
    assert!(
        !south
            .drain_all()
            .iter()
            .any(|m| matches!(m, ServerMessage::TableChatBroadcast { .. })),
        "BetweenHands SendTableChat must never broadcast"
    );

    // 11. End FreeTable to enter TablePhase::Finished; TableChat MUST be rejected!
    east.send(&runtime, &ClientMessage::RequestEndFreeTable)
        .await;
    yield_tasks().await;
    let snap_after_req = east.recv_snapshot().await;
    let _ = south.recv_snapshot().await;
    if let Some(op) = snap_after_req.pending_destructive_op {
        south
            .send(
                &runtime,
                &ClientMessage::ConfirmDestructiveOp {
                    op_id: op.op_id,
                    accept: true,
                },
            )
            .await;
        yield_tasks().await;
        let _ = east.drain_all();
        let _ = south.drain_all();
        east.send(&runtime, &ClientMessage::RequestSnapshot).await;
        let finished_snap = east.recv_snapshot().await;
        assert_eq!(finished_snap.phase, TablePhase::Finished);
    }
    let _ = east.drain_all();
    let _ = south.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "总结算后再试试".to_string(),
        },
    )
    .await;
    let finished_msgs = east.drain_all();
    assert!(
        finished_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::ActionRejected { .. })),
        "MatchFinished SendTableChat must return ActionRejected: {finished_msgs:?}"
    );
}

fn no_reaction_factory() -> WallProviderFactory {
    let wall = no_reaction_wall();
    Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    })
}

#[tokio::test(start_paused = true)]
async fn virtual_clock_table_chat_wakes_ai_high_priority_records_transcript_and_keeps_human_zero_tts(
) {
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::spoken(
                PersonaMood::Mocking,
                "我附议，算你请客！",
            ));
        }
        Ok(BanterOutput::spoken(PersonaMood::Smug, "谁点炮谁请宵夜！"))
    });
    let tts = RecordingTtsClient::new();
    let options = TableOptions::with_wall_factory(15602, no_reaction_factory())
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone())
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8789, None, options);

    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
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
    yield_tasks().await;
    let _ = east.drain_all();
    llm.clear_captured();

    let chat_line = "今晚谁请吃宵夜？";
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: chat_line.to_string(),
        },
    )
    .await;
    yield_tasks().await;

    let immediate_msgs = east.drain_all();
    assert!(
        immediate_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableChatBroadcast {
                seat: Seat::East,
                text,
            } if text == chat_line
        )),
        "expected TableChatBroadcast, got {immediate_msgs:?}"
    );
    let opener_banters: Vec<_> = immediate_msgs
        .iter()
        .filter_map(|m| match m {
            ServerMessage::TableBanter {
                seat,
                text,
                reply_to_seat,
                ..
            } => Some((*seat, text.clone(), *reply_to_seat)),
            _ => None,
        })
        .collect();
    assert_eq!(
        opener_banters.len(),
        1,
        "expected 1 immediate AI reply to TableChat, got {opener_banters:?}"
    );
    assert_eq!(opener_banters[0].2, Some(Seat::East));

    let captured_after_opener = llm.captured();
    assert_eq!(captured_after_opener.len(), 1);
    let opener_req = &captured_after_opener[0];
    assert!(
        opener_req.user_prompt.contains(chat_line),
        "AI opener prompt must include human TableChat text, got: {}",
        opener_req.user_prompt
    );
    assert!(
        opener_req.history.iter().any(|turn| {
            turn.role == BanterMessageRole::User
                && turn.content.contains("小王")
                && turn.content.contains(chat_line)
        }),
        "TableChat must enter 24-entry multi-turn transcript as User turn with nickname & text: {:?}",
        opener_req.history
    );

    // Advance 1s to allow serial follow-up chain (1-2 additional AI replies).
    tokio::time::advance(BANTER_CHAIN_REPLY_DELAY).await;
    yield_tasks().await;
    let followup_msgs = east.drain_all();
    assert!(
        followup_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanter { .. })),
        "expected serial AI follow-up reply after 1s beat: {followup_msgs:?}"
    );

    // TTS must have been called ONLY for AI banter lines, NEVER for the human TableChat line.
    let tts_requests = tts.captured();
    assert!(
        !tts_requests.is_empty(),
        "AI TableBanter replies should still trigger TTS when TTS client is configured"
    );
    assert!(
        tts_requests.iter().all(|req| !req.text.contains(chat_line)),
        "human TableChat must never be sent to TtsClient: {tts_requests:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn virtual_clock_table_chat_queues_behind_in_flight_banter_and_dispatches_on_release() {
    let gate = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::from_replies(vec![
        PlannedReply::Gated(
            Arc::clone(&gate),
            Ok(BanterOutput::spoken(PersonaMood::Deadpan, "先摸一张看看")),
        ),
        PlannedReply::Immediate(Ok(BanterOutput::spoken(
            PersonaMood::Mocking,
            "急什么，马上打！",
        ))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);
    let options = TableOptions::with_wall_factory(15603, no_reaction_factory())
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm.clone());
    let runtime = TableRuntime::with_options(8789, None, options);

    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut south = VirtualClient::connect(&runtime, "s1", "小李").await;
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    south
        .send(
            &runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::South),
            },
        )
        .await;
    let _ = south.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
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
    let _ = south.recv_snapshot().await;
    yield_tasks().await;
    let _ = east.drain_all();
    let _ = south.drain_all();

    // Trigger first gated in-flight banter via East TableChat.
    east.send(
        &runtime,
        &ClientMessage::SendTableChat {
            text: "第一句先占住槽位".to_string(),
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    let _ = south.drain_all();
    assert_eq!(llm.captured().len(), 1);

    // While first job is still in-flight, South sends a second TableChat.
    // Broadcast happens immediately; AI reply queues into single HighPriority pending slot.
    south
        .send(
            &runtime,
            &ClientMessage::SendTableChat {
                text: "别磨蹭快打！".to_string(),
            },
        )
        .await;
    yield_tasks().await;
    let during_flight = east.drain_all();
    let _ = south.drain_all();
    assert!(
        during_flight.iter().any(|m| matches!(
            m,
            ServerMessage::TableChatBroadcast {
                seat: Seat::South,
                text,
            } if text == "别磨蹭快打！"
        )),
        "TableChatBroadcast must emit immediately even while banter is in-flight: {during_flight:?}"
    );
    assert_eq!(
        llm.captured().len(),
        1,
        "second TableChat must wait in pending high-priority slot while first job is in-flight"
    );

    // Release gate -> first banter commits, queued TableChat immediately dispatches second AI reply!
    gate.notify_one();
    yield_tasks().await;
    let after_release = east.drain_all();
    let captured = llm.captured();
    assert_eq!(
        captured.len(),
        2,
        "queued TableChat must dispatch immediately when in-flight slot releases"
    );
    assert!(
        captured[1].user_prompt.contains("别磨蹭快打！"),
        "queued TableChat prompt must carry South's text, got: {}",
        captured[1].user_prompt
    );
    assert!(
        after_release.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter {
                text,
                reply_to_seat: Some(Seat::South),
                ..
            } if text == "急什么，马上打！"
        )),
        "expected queued AI reply targeting South, got: {after_release:?}"
    );
}
