mod common;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{
    make_pcm16_mono_wav, no_reaction_wall, pump_ai_turn, tile, tiles, yield_tasks, PlannedReply,
    ScriptedLlmClient, VirtualClient,
};
use futures_util::StreamExt;
use hyper::body::Bytes;
use mahjong_ai::AiDifficulty;
use mahjong_core::{
    build_preset_wall, MatchMode, PlayerAction, PlayerEventKind, PresetWallProvider, Seat,
};
use mahjong_server::banter::SLOW_THINK_NUDGE_DELAY;
use mahjong_server::banter_audio::{BanterAudioCache, BanterAudioSource};
use mahjong_server::llm::BanterOutput;
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::{PersonaId, PersonaMood};
use mahjong_server::protocol::{
    ClientMessage, QuickEmote, SeatKind, SeatingRule, ServerMessage, TablePace, TablePhase,
};
use mahjong_server::session::{BoxedWallProvider, TableOptions, TableRuntime, WallProviderFactory};
use mahjong_server::tts::{
    PcmAudioFormat, TtsAudioOutput, TtsAudioStream, TtsClient, TtsError, TtsFuture,
    TtsHealthStatus, TtsSynthesisRequest, DEFAULT_TTS_SAMPLE_RATE, TTS_COOLDOWN_DURATION,
    TTS_IN_HAND_DEADLINE_MS, TTS_SETTLEMENT_DEADLINE_MS,
};
use tokio::sync::Notify;

fn make_sample_wav(tag: u8, payload_len: usize) -> Vec<u8> {
    make_pcm16_mono_wav(payload_len / 2, tag)
}

struct DropFlag(Arc<AtomicBool>);

impl Drop for DropFlag {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[derive(Debug)]
enum PlannedTtsReply {
    Immediate(Result<TtsAudioOutput, TtsError>),
    Delayed(Duration, Result<TtsAudioOutput, TtsError>),
    Gated(Arc<Notify>, Result<TtsAudioOutput, TtsError>),
    StreamChannel(u32, tokio::sync::mpsc::Receiver<Result<Bytes, TtsError>>),
    /// Hangs awaiting headers until dropped (sets `dropped` flag on drop).
    HangingHeaders(Arc<AtomicBool>),
}

struct ScriptedTtsClient {
    healthy: AtomicBool,
    fail_on_unhealthy_synth: AtomicBool,
    settlement_delay: Mutex<Option<(Duration, TtsAudioOutput)>>,
    health_calls: AtomicUsize,
    replies: Mutex<VecDeque<PlannedTtsReply>>,
    captured: Mutex<Vec<TtsSynthesisRequest>>,
}

impl std::fmt::Debug for ScriptedTtsClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ScriptedTtsClient").finish_non_exhaustive()
    }
}

impl ScriptedTtsClient {
    fn new(healthy: bool, replies: Vec<PlannedTtsReply>) -> Arc<Self> {
        Arc::new(Self {
            healthy: AtomicBool::new(healthy),
            fail_on_unhealthy_synth: AtomicBool::new(false),
            settlement_delay: Mutex::new(None),
            health_calls: AtomicUsize::new(0),
            replies: Mutex::new(replies.into()),
            captured: Mutex::new(Vec::new()),
        })
    }

    fn set_healthy(&self, healthy: bool) {
        self.healthy.store(healthy, Ordering::SeqCst);
    }

    fn set_fail_on_unhealthy_synth(&self, enabled: bool) {
        self.fail_on_unhealthy_synth
            .store(enabled, Ordering::SeqCst);
    }

    fn set_settlement_delay(&self, delay: Duration, output: TtsAudioOutput) {
        *self.settlement_delay.lock().expect("lock settlement delay") = Some((delay, output));
    }

    fn health_calls(&self) -> usize {
        self.health_calls.load(Ordering::SeqCst)
    }

    fn captured(&self) -> Vec<TtsSynthesisRequest> {
        self.captured.lock().expect("lock captured tts").clone()
    }
}

impl TtsClient for ScriptedTtsClient {
    fn endpoint(&self) -> &str {
        "http://virtual-tts.local:8081"
    }

    fn health_check(&self) -> TtsFuture<'_, Result<TtsHealthStatus, TtsError>> {
        self.health_calls.fetch_add(1, Ordering::SeqCst);
        let ok = self.healthy.load(Ordering::SeqCst);
        Box::pin(async move {
            if ok {
                Ok(TtsHealthStatus {
                    endpoint: "http://virtual-tts.local:8081".to_string(),
                    backend: Some("virtual-qwen3-tts".to_string()),
                    model: Some("Qwen3-TTS-12Hz-0.6B-CustomVoice".to_string()),
                })
            } else {
                Err(TtsError::Transport {
                    endpoint: "http://virtual-tts.local:8081".to_string(),
                    reason: "connection refused".to_string(),
                })
            }
        })
    }

    fn synthesize(
        &self,
        request: TtsSynthesisRequest,
    ) -> TtsFuture<'_, Result<TtsAudioOutput, TtsError>> {
        self.captured
            .lock()
            .expect("lock captured tts")
            .push(request.clone());
        let scripted = self.replies.lock().expect("lock tts replies").pop_front();
        let settlement_override = if request.deadline_ms == TTS_SETTLEMENT_DEADLINE_MS {
            self.settlement_delay
                .lock()
                .expect("lock settlement delay")
                .clone()
        } else {
            None
        };
        let fail_if_down = self.fail_on_unhealthy_synth.load(Ordering::SeqCst)
            && !self.healthy.load(Ordering::SeqCst);
        Box::pin(async move {
            if let Some(next) = scripted {
                return match next {
                    PlannedTtsReply::Immediate(res) => res,
                    PlannedTtsReply::Delayed(delay, res) => {
                        tokio::time::sleep(delay).await;
                        res
                    }
                    PlannedTtsReply::Gated(gate, res) => {
                        gate.notified().await;
                        res
                    }
                    PlannedTtsReply::StreamChannel(_, _) | PlannedTtsReply::HangingHeaders(_) => {
                        Err(TtsError::InvalidResponse {
                            reason: "StreamChannel/HangingHeaders reply is for synthesize_stream"
                                .to_string(),
                        })
                    }
                };
            }
            if fail_if_down {
                return Err(TtsError::Transport {
                    endpoint: "http://virtual-tts.local:8081".to_string(),
                    reason: "service unavailable".to_string(),
                });
            }
            if let Some((delay, output)) = settlement_override {
                tokio::time::sleep(delay).await;
                return Ok(output);
            }
            Ok(TtsAudioOutput {
                wav_bytes: make_sample_wav(0x2A, 960),
                duration_ms: 950,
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
            .push(request.clone());
        let scripted = self.replies.lock().expect("lock tts replies").pop_front();
        let settlement_override = if request.deadline_ms == TTS_SETTLEMENT_DEADLINE_MS {
            self.settlement_delay
                .lock()
                .expect("lock settlement delay")
                .clone()
        } else {
            None
        };
        let fail_if_down = self.fail_on_unhealthy_synth.load(Ordering::SeqCst)
            && !self.healthy.load(Ordering::SeqCst);
        Box::pin(async move {
            let output_to_stream = |output: TtsAudioOutput| {
                TtsAudioStream::from_chunks(
                    PcmAudioFormat::PCM_S16LE_24KHZ_MONO,
                    vec![Ok(Bytes::from(output.wav_bytes))],
                )
            };
            if let Some(next) = scripted {
                return match next {
                    PlannedTtsReply::Immediate(res) => res.map(output_to_stream),
                    PlannedTtsReply::Delayed(delay, res) => {
                        tokio::time::sleep(delay).await;
                        res.map(output_to_stream)
                    }
                    PlannedTtsReply::Gated(gate, res) => {
                        gate.notified().await;
                        res.map(output_to_stream)
                    }
                    PlannedTtsReply::StreamChannel(sample_rate, rx) => Ok(
                        TtsAudioStream::from_channel(PcmAudioFormat::mono(sample_rate), rx),
                    ),
                    PlannedTtsReply::HangingHeaders(dropped_flag) => {
                        let _guard = DropFlag(dropped_flag);
                        std::future::pending::<Result<TtsAudioStream, TtsError>>().await
                    }
                };
            }
            if fail_if_down {
                return Err(TtsError::Transport {
                    endpoint: "http://virtual-tts.local:8081".to_string(),
                    reason: "service unavailable".to_string(),
                });
            }
            if let Some((delay, output)) = settlement_override {
                tokio::time::sleep(delay).await;
                return Ok(output_to_stream(output));
            }
            Ok(output_to_stream(TtsAudioOutput {
                wav_bytes: make_sample_wav(0x2A, 960),
                duration_ms: 950,
            }))
        })
    }
}

fn pon_then_tsumo_walls() -> WallProviderFactory {
    // Hand 1: East discards 1m; South Pons 1m (highlight).
    let east_14 = tiles("1m 4m 7m 1s 4s 7s 1p 4p 7p E S W N C");
    let south_13 = tiles("11m 222m 333m 55s 67s 9p");
    let west_13 = tiles("6m 9m 2s 5s 8s 2p 5p 8p E S W N B");
    let north_13 = tiles("6m 9m 3s 6s 9s 3p 6p 9p E S W N F");
    let wall1 =
        build_preset_wall(&east_14, &south_13, &west_13, &north_13, &[], &[]).expect("pon wall");

    // Hand 2: East instant Tsumo (settlement).
    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall2 = build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[])
        .expect("tsumo wall");

    Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall1.clone(), wall2.clone()],
        )))
    })
}

fn instant_tsumo_then_no_reaction_walls() -> WallProviderFactory {
    let east_win = tiles("111m 222m 333m 444m CC");
    let other_13 = tiles("58m 147s 147p E S W N B");
    let wall1 = build_preset_wall(&east_win, &other_13, &other_13, &other_13, &[], &[])
        .expect("tsumo wall");
    let wall2 = no_reaction_wall();
    Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::new(
            Seat::East,
            vec![wall1.clone(), wall2.clone()],
        )))
    })
}

async fn start_solo_match(
    runtime: &TableRuntime,
    east: &mut VirtualClient,
) -> mahjong_server::protocol::TableSnapshot {
    east.send(
        runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    east.send(
        runtime,
        &ClientMessage::SetSeatPersona {
            seat: Seat::South,
            persona_id: Some(PersonaId::QuickHothead),
        },
    )
    .await;
    east.send(
        runtime,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
        },
    )
    .await;
    east.send(runtime, &ClientMessage::StartMatch).await;
    let snap = east.recv_snapshot().await;
    assert_eq!(snap.phase, TablePhase::InMatch);
    snap
}

#[tokio::test(start_paused = true)]
async fn banter_broadcasts_immediately_without_waiting_on_tts_and_synthesizes_once() {
    let wav_emote = make_sample_wav(0x11, 1200);
    let wav_pon = make_sample_wav(0x22, 1600);
    let llm = ScriptedLlmClient::from_replies(vec![
        // 1. QuickEmote reply (b-1)
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Plotting,
            text: "开局这牌有点东西！".to_string(),
        })),
        // b-1 1s follow-up stays silent so the table returns idle before East discards 1m.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        // 2. South post-Pon discard self-check-in (b-2)
        PlannedReply::Immediate(Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "碰你一万，节奏我拿捏了！".to_string(),
        })),
        // West / North / follow-ups stay silent so only b-1 & b-2 trigger TTS.
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
        PlannedReply::Immediate(Ok(BanterOutput::silent(PersonaMood::Deadpan))),
    ]);
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                wav_bytes: wav_emote.clone(),
                duration_ms: 820,
            })),
            // Slow TTS (1200ms) must NOT delay TableBanter or gameplay!
            PlannedTtsReply::Delayed(
                Duration::from_millis(1200),
                Ok(TtsAudioOutput {
                    wav_bytes: wav_pon.clone(),
                    duration_ms: 1180,
                }),
            ),
        ],
    );

    let options = TableOptions::with_wall_factory(101, pon_then_tsumo_walls())
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm)
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8789, None, options);

    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut observer = VirtualClient::connect(&runtime, "obs", "旁观者").await;
    let start_snap = start_solo_match(&runtime, &mut east).await;
    let _ = observer.recv_snapshot().await;

    // Trigger b-1 via QuickEmote.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;

    let open_msgs = east.drain_all();
    let _ = observer.drain_all();
    let open_id = open_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter { banter_id, .. } => Some(banter_id.clone()),
            _ => None,
        })
        .expect("emote TableBanter");
    assert_eq!(open_id, "b-1");
    assert!(
        open_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, audio_url, sample_rate, .. }
                if banter_id == "b-1" && audio_url == "/api/banter-audio/b-1" && *sample_rate == DEFAULT_TTS_SAMPLE_RATE
        )),
        "b-1 TableBanterAudioReady missing: {open_msgs:?}"
    );
    assert_eq!(
        runtime.get_banter_audio("b-1").as_deref(),
        Some(wav_emote.as_slice())
    );

    // Let b-1's 1s delayed follow-up beat elapse (silent) so South's routine discard check-in is eligible.
    tokio::time::advance(Duration::from_millis(1100)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    let _ = observer.drain_all();

    // East discards 1m -> South Pons 1m and immediately discards (b-2). LLM is immediate while TTS takes 1200ms.
    // TableBanter AND South's discard must proceed IMMEDIATELY at t=0 without waiting 1200ms!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "d-1m".to_string(),
            action: PlayerAction::Discard {
                tile: tile("1m"),
                from_drawn: false,
            },
        },
    )
    .await;
    pump_ai_turn().await;

    let immediate_msgs = east.drain_all();
    let obs_immediate = observer.drain_all();
    let pon_banter_id = immediate_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter {
                banter_id,
                seat: Seat::South,
                text,
                ..
            } if text.contains("碰你一万") => Some(banter_id.clone()),
            _ => None,
        })
        .expect("immediate South TableBanter must arrive before TTS completes");
    assert_eq!(pon_banter_id, "b-2");
    assert!(
        immediate_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::EventBatch { events, .. }
                if events.iter().any(|e| matches!(e.kind, PlayerEventKind::TileDiscarded { seat: Seat::South, .. }))
        )),
        "gameplay must proceed immediately without waiting on TTS: {immediate_msgs:?}"
    );
    assert!(
        !immediate_msgs
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-2")),
        "TableBanterAudioReady must not fire before TTS finishes"
    );
    assert!(obs_immediate
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanter { banter_id, .. } if banter_id == "b-2")));

    // Advance virtual clock 1200ms -> single synthesis completes, BOTH clients get TableBanterAudioReady.
    tokio::time::advance(Duration::from_millis(1200)).await;
    yield_tasks().await;

    let east_ready = east.drain_all();
    let obs_ready = observer.drain_all();
    for (label, msgs) in [("east", &east_ready), ("observer", &obs_ready)] {
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady {
                    banter_id,
                    seat: Seat::South,
                    audio_url,
                    sample_rate: DEFAULT_TTS_SAMPLE_RATE,
                } if banter_id == "b-2" && audio_url == "/api/banter-audio/b-2"
            )),
            "{label} missing TableBanterAudioReady for b-2: {msgs:?}"
        );
    }

    // Only ONE upstream TTS call per banter even with 2 connected clients!
    let captured = tts.captured();
    let b2_reqs: Vec<&TtsSynthesisRequest> =
        captured.iter().filter(|r| r.request_id == "b-2").collect();
    assert_eq!(b2_reqs.len(), 1);
    assert_eq!(b2_reqs[0].persona_id, PersonaId::QuickHothead);
    assert_eq!(b2_reqs[0].mood, PersonaMood::Smug);
    assert_eq!(b2_reqs[0].format, "pcm");
    assert!(b2_reqs[0].stream);
    assert_eq!(b2_reqs[0].deadline_ms, TTS_IN_HAND_DEADLINE_MS);
    assert_eq!(
        runtime.get_banter_audio("b-2").as_deref(),
        Some(wav_pon.as_slice())
    );
}

#[tokio::test(start_paused = true)]
async fn settlement_quick_emote_and_slow_think_nudge_use_expected_deadlines() {
    let wav_settle = make_sample_wav(0x33, 2000);
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        if req.user_prompt.contains("四家摊开手牌") || req.user_prompt.contains("结算") {
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Tilted,
                text: "开局自摸这也太离谱了！".to_string(),
            })
        } else if req.user_prompt.contains("快捷互动") {
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Mocking,
                text: "别急，这就打给你看！".to_string(),
            })
        } else {
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Deadpan,
                text: "局中正常吐槽一句。".to_string(),
            })
        }
    });
    let tts = ScriptedTtsClient::new(true, vec![]);
    // Settlement synthesis takes 5500ms (> 5000ms in-hand cap, <= 6500ms settlement cap) -> MUST succeed!
    tts.set_settlement_delay(
        Duration::from_millis(5500),
        TtsAudioOutput {
            wav_bytes: wav_settle.clone(),
            duration_ms: 2100,
        },
    );

    let options = TableOptions::with_wall_factory(102, instant_tsumo_then_no_reaction_walls())
        .with_pacing(PacingMode::Immediate)
        .with_llm_client(llm)
        .with_tts_client(tts.clone());
    let runtime = TableRuntime::with_options(8789, None, options);
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_match(&runtime, &mut east).await;
    yield_tasks().await;
    let _ = east.drain_all();

    // Quick emote trigger -> in-hand deadline 5000ms.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    // Slow-think nudge after 16s -> in-hand deadline 5000ms.
    tokio::time::advance(SLOW_THINK_NUDGE_DELAY + Duration::from_millis(100)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    let in_hand_tts_count = tts.captured().len();
    assert!(
        in_hand_tts_count >= 2,
        "expected quick-emote + slow-think nudge TTS calls, got {in_hand_tts_count}"
    );

    // East wins by Tsumo -> settlement banter (and any settlement chain reply) gets 5000ms deadline.
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "win-tsumo".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    let settle_msgs = east.drain_all();
    let settle_banter_id = settle_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter {
                banter_id, text, ..
            } if text.contains("开局自摸") => Some(banter_id.clone()),
            _ => None,
        })
        .expect("settlement TableBanter");

    // Advance 5500ms -> still within 6500ms settlement deadline -> audio ready!
    tokio::time::advance(Duration::from_millis(5500)).await;
    yield_tasks().await;
    let after_settle_tts = east.drain_all();
    assert!(
        after_settle_tts.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, sample_rate: DEFAULT_TTS_SAMPLE_RATE, .. }
                if banter_id == &settle_banter_id
        )),
        "settlement audio taking 5500ms must succeed under 6500ms deadline: {after_settle_tts:?}"
    );
    assert_eq!(
        runtime.get_banter_audio(&settle_banter_id).as_deref(),
        Some(wav_settle.as_slice())
    );

    let captured = tts.captured();
    assert!(
        captured.len() > in_hand_tts_count,
        "expected settlement TTS call(s), got {captured:?}"
    );
    assert_eq!(TTS_IN_HAND_DEADLINE_MS, 5000);
    assert_eq!(TTS_SETTLEMENT_DEADLINE_MS, 6500);
    for req in &captured[..in_hand_tts_count] {
        assert_eq!(
            req.deadline_ms, TTS_IN_HAND_DEADLINE_MS,
            "all in-hand banter must use 5000ms deadline: {req:?}"
        );
    }
    for req in &captured[in_hand_tts_count..] {
        assert_eq!(
            req.deadline_ms, TTS_SETTLEMENT_DEADLINE_MS,
            "all settlement banter and follow-ups must use 6500ms deadline: {req:?}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn stale_tts_is_discarded_on_deadline_same_seat_override_next_hand_takeover_and_disband() {
    // Part A: In-hand deadline_ms (5000ms) expiry drops late audio and emits TableBanterAudioFallback
    // without tripping TtsStatusNotice.
    {
        let llm = ScriptedLlmClient::from_outputs(vec![
            BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "超过五秒的语音必须静默回退".to_string(),
            },
            BanterOutput::silent(PersonaMood::Deadpan),
        ]);
        let tts = ScriptedTtsClient::new(
            true,
            vec![PlannedTtsReply::Delayed(
                Duration::from_millis(5500),
                Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0x44, 1000),
                    duration_ms: 1000,
                }),
            )],
        );
        let wall = no_reaction_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(201, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts),
        );
        let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
        let _ = start_solo_match(&runtime, &mut east).await;
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();

        tokio::time::advance(Duration::from_millis(6000)).await;
        yield_tasks().await;
        let msgs = east.drain_all();
        assert!(
            !msgs
                .iter()
                .any(|m| matches!(m, ServerMessage::TableBanterAudioReady { .. })),
            "expired >5000ms TTS must NOT broadcast TableBanterAudioReady: {msgs:?}"
        );
        assert!(
            msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioFallback { banter_id, .. } if banter_id == "b-1"
            )),
            "expired >5000ms TTS must emit TableBanterAudioFallback for hidden-bubble recovery: {msgs:?}"
        );
        assert!(
            !msgs
                .iter()
                .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })),
            "timeout must NOT trip TtsStatusNotice: {msgs:?}"
        );
        assert!(runtime.get_banter_audio("b-1").is_none());
    }

    // Part B: Same-seat override discards older gated TTS once newer line commits for same seat.
    {
        let gate_old = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_outputs(vec![
            BanterOutput {
                speak: true,
                mood: PersonaMood::Deadpan,
                text: "第一句同座旧台词".to_string(),
            },
            BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "第二句同座新台词覆盖！".to_string(),
            },
        ]);
        let tts = ScriptedTtsClient::new(
            true,
            vec![
                PlannedTtsReply::Gated(
                    Arc::clone(&gate_old),
                    Ok(TtsAudioOutput {
                        wav_bytes: make_sample_wav(0x55, 1000),
                        duration_ms: 700,
                    }),
                ),
                PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0x66, 1000),
                    duration_ms: 900,
                })),
            ],
        );
        // Only ONE AI seat (South) so both quick-emote replies come from Seat::South!
        let wall = no_reaction_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(202, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts),
        );
        let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
        let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
        let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
        east.send(
            &runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::East),
            },
        )
        .await;
        let _ = east.recv_snapshot().await;
        west.send(
            &runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::West),
            },
        )
        .await;
        let _ = west.recv_snapshot().await;
        north
            .send(
                &runtime,
                &ClientMessage::JoinSeat {
                    seat: Some(Seat::North),
                },
            )
            .await;
        let _ = north.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SetSeatPersona {
                seat: Seat::South,
                persona_id: Some(PersonaId::QuickHothead),
            },
        )
        .await;
        east.send(&runtime, &ClientMessage::StartMatch).await;
        let _ = east.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::NicePlay,
            },
        )
        .await;
        yield_tasks().await;
        let first_msgs = east.drain_all();
        assert!(first_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { banter_id, seat: Seat::South, .. } if banter_id == "b-1"
        )));

        // Advance 500ms (still within 5000ms deadline) and trigger West's quick emote -> South emits b-2!
        // Under #116 early-stop cancellation, same-seat b-2 immediately cancels in-flight b-1 and
        // promotes b-2 promptly without waiting on gate_old!
        tokio::time::advance(Duration::from_millis(500)).await;
        west.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
        yield_tasks().await;
        let second_msgs = east.drain_all();
        assert!(second_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { banter_id, seat: Seat::South, .. } if banter_id == "b-2"
        )));
        assert!(
            !second_msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
            )),
            "superseded same-seat TTS b-1 must be cancelled and discarded: {second_msgs:?}"
        );
        assert!(
            second_msgs.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, seat: Seat::South, .. } if banter_id == "b-2"
            )),
            "same-seat b-2 must immediately cancel b-1 and broadcast TableBanterAudioReady: {second_msgs:?}"
        );

        // Even if gate_old is later notified, cancelled b-1 never produces audio.
        gate_old.notify_waiters();
        yield_tasks().await;
        let after_release = east.drain_all();
        assert!(
            !after_release.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
            )),
            "superseded same-seat TTS b-1 must stay discarded: {after_release:?}"
        );
        assert!(runtime.get_banter_audio("b-1").is_none());
        assert!(runtime.get_banter_audio("b-2").is_some());
    }

    // Part C: Next hand (ConfirmNextHand) discards previous hand's in-flight settlement TTS.
    {
        let gate_settle = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_outputs(vec![
            BanterOutput {
                speak: true,
                mood: PersonaMood::Tilted,
                text: "上一小局结算迟到的语音".to_string(),
            },
            BanterOutput::silent(PersonaMood::Deadpan),
        ]);
        let tts = ScriptedTtsClient::new(
            true,
            vec![PlannedTtsReply::Gated(
                Arc::clone(&gate_settle),
                Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(2, 512),
                    duration_ms: 900,
                }),
            )],
        );
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(203, instant_tsumo_then_no_reaction_walls())
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts),
        );
        let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
        let start_snap = start_solo_match(&runtime, &mut east).await;
        yield_tasks().await;
        let _ = east.drain_all();

        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: start_snap.seq,
                client_action_id: "tsumo-h1".to_string(),
                action: PlayerAction::Tsumo,
            },
        )
        .await;
        yield_tasks().await;
        let settle_msgs = east.drain_all();
        let settled_seq = settle_msgs
            .iter()
            .filter_map(|m| match m {
                ServerMessage::EventBatch { to_seq, .. } => Some(*to_seq),
                _ => None,
            })
            .next_back()
            .expect("settled seq");

        // Confirm next hand BEFORE settlement TTS completes!
        east.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: settled_seq,
                client_action_id: "next-h2".to_string(),
                action: PlayerAction::ConfirmNextHand,
            },
        )
        .await;
        yield_tasks().await;
        let _ = east.drain_all();

        gate_settle.notify_waiters();
        yield_tasks().await;
        let after_next_hand = east.drain_all();
        assert!(
            !after_next_hand.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
            )),
            "previous hand TTS must be discarded after ConfirmNextHand: {after_next_hand:?}"
        );
        assert!(runtime.get_banter_audio("b-1").is_none());
    }

    // Part D: Takeover and Disband discard in-flight TTS cleanly.
    {
        let gate_takeover = Arc::new(Notify::new());
        let gate_disband = Arc::new(Notify::new());
        let llm = ScriptedLlmClient::from_outputs(vec![
            BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "接管前的话".to_string(),
            },
            BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "解散前的话".to_string(),
            },
        ]);
        let tts = ScriptedTtsClient::new(
            true,
            vec![
                PlannedTtsReply::Gated(
                    Arc::clone(&gate_takeover),
                    Ok(TtsAudioOutput {
                        wav_bytes: make_sample_wav(7, 512),
                        duration_ms: 500,
                    }),
                ),
                PlannedTtsReply::Gated(
                    Arc::clone(&gate_disband),
                    Ok(TtsAudioOutput {
                        wav_bytes: make_sample_wav(8, 512),
                        duration_ms: 500,
                    }),
                ),
            ],
        );
        let wall = no_reaction_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(204, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts),
        );
        let mut east = VirtualClient::connect(&runtime, "host", "房主").await;
        let mut observer = VirtualClient::connect(&runtime, "obs", "客串").await;
        let _ = start_solo_match(&runtime, &mut east).await;
        let _ = observer.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
        yield_tasks().await;
        let open_msgs = east.drain_all();
        let _ = observer.drain_all();
        let (b1_id, b1_seat) = open_msgs
            .iter()
            .find_map(|m| match m {
                ServerMessage::TableBanter {
                    banter_id, seat, ..
                } => Some((banter_id.clone(), *seat)),
                _ => None,
            })
            .expect("emote banter");

        // Observer takes over that exact AI seat.
        observer
            .send(
                &runtime,
                &ClientMessage::TakeOverSeat {
                    seat: b1_seat,
                    confirm: true,
                },
            )
            .await;
        let snap = observer.recv_snapshot().await;
        assert_eq!(snap.seats[b1_seat.index()].kind, SeatKind::Human);
        let _ = east.drain_all();

        gate_takeover.notify_waiters();
        yield_tasks().await;
        assert!(
            !east.drain_all().iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == &b1_id
            )),
            "TTS must be discarded after seat takeover"
        );
        assert!(runtime.get_banter_audio(&b1_id).is_none());

        // Disband match #2 while TTS is in-flight.
        runtime.on_disconnect(observer.conn_id).await;
        east.send(&runtime, &ClientMessage::RequestDisbandMatch)
            .await;
        let _ = east.recv_snapshot().await;
        east.send(&runtime, &ClientMessage::StartMatch).await;
        let _ = east.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::GoingBig,
            },
        )
        .await;
        yield_tasks().await;
        let match2_msgs = east.drain_all();
        let b2_id = match2_msgs
            .iter()
            .find_map(|m| match m {
                ServerMessage::TableBanter { banter_id, .. } => Some(banter_id.clone()),
                _ => None,
            })
            .expect("match2 banter");

        east.send(&runtime, &ClientMessage::RequestDisbandMatch)
            .await;
        let lobby = east.recv_snapshot().await;
        assert_eq!(lobby.phase, TablePhase::Lobby);
        let _ = east.drain_all();

        gate_disband.notify_waiters();
        yield_tasks().await;
        assert!(
            !east.drain_all().iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == &b2_id
            )),
            "TTS must be discarded after match disband"
        );
        assert!(runtime.get_banter_audio(&b2_id).is_none());
    }
}

#[tokio::test(start_paused = true)]
async fn consecutive_failures_enter_15s_cooldown_skip_upstream_and_recover_via_health_probe() {
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "继续互怼不停歇！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            // 1st synthesis fails (does not trip yet).
            PlannedTtsReply::Immediate(Err(TtsError::Transport {
                endpoint: "http://virtual-tts.local:8081".to_string(),
                reason: "reset by peer".to_string(),
            })),
            // 2nd consecutive synthesis fails -> trips breaker -> TtsStatusNotice(false) + 15s cooldown!
            PlannedTtsReply::Immediate(Err(TtsError::HttpStatus {
                endpoint: "http://virtual-tts.local:8081".to_string(),
                status: 503,
                body: "loading".to_string(),
            })),
        ],
    );
    tts.set_fail_on_unhealthy_synth(true);

    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(301, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let _ = start_solo_match(&runtime, &mut east).await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;

    // Startup health probe succeeded (1 call), first emote triggered failure #1 (no outage yet).
    assert_eq!(tts.health_calls(), 1);
    assert_eq!(tts.captured().len(), 1);
    let msgs_1 = east.drain_all();
    assert!(!msgs_1
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));

    // Mark TTS unhealthy so the 15s probe will initially fail too.
    tts.set_healthy(false);

    // Quick emote #2 (after 4s cooldown) triggers failure #2 -> trips breaker -> emits TtsStatusNotice(available=false)!
    tokio::time::advance(Duration::from_secs(5)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let msgs_2 = east.drain_all();
    assert!(
        msgs_2.iter().any(|m| matches!(
            m,
            ServerMessage::TtsStatusNotice {
                available: false,
                ..
            }
        )),
        "2nd consecutive TTS failure must emit TtsStatusNotice(available=false): {msgs_2:?}"
    );
    tokio::time::advance(Duration::from_secs(1)).await;
    yield_tasks().await;
    let _ = east.drain_all();
    let calls_at_trip = tts.captured().len();
    assert!(calls_at_trip >= 2);

    // During 15s cooldown (+5s), sending another quick emote emits TableBanter normally
    // while COMPLETELY SKIPPING upstream TTS calls!
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::HurryUp,
        },
    )
    .await;
    yield_tasks().await;
    let msgs_cooldown = east.drain_all();
    assert!(msgs_cooldown
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanter { .. })));
    assert_eq!(
        tts.captured().len(),
        calls_at_trip,
        "must skip upstream TTS synthesis during 15s cooldown"
    );

    // Advance past first 15s cooldown (+10s more = +16s total): probe runs while still unhealthy -> no recovery, no duplicate notice.
    tokio::time::advance(TTS_COOLDOWN_DURATION - Duration::from_secs(5)).await;
    yield_tasks().await;
    assert_eq!(tts.health_calls(), 2);
    let msgs_still_down = east.drain_all();
    assert!(!msgs_still_down
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));

    // Restore TTS health and advance another 15s -> background probe succeeds and broadcasts TtsStatusNotice(available=true)!
    tts.set_healthy(true);
    tokio::time::advance(TTS_COOLDOWN_DURATION).await;
    yield_tasks().await;
    assert_eq!(tts.health_calls(), 3);
    let msgs_recovered = east.drain_all();
    assert!(
        msgs_recovered.iter().any(|m| matches!(
            m,
            ServerMessage::TtsStatusNotice {
                available: true,
                ..
            }
        )),
        "expected recovery TtsStatusNotice(available=true): {msgs_recovered:?}"
    );

    // Subsequent quick emote resumes synthesizing audio!
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    let msgs_after_recovery = east.drain_all();
    assert!(
        tts.captured().len() > calls_at_trip,
        "synthesis must resume after recovery"
    );
    assert!(
        msgs_after_recovery
            .iter()
            .any(|m| matches!(m, ServerMessage::TableBanterAudioReady { .. })),
        "expected TableBanterAudioReady after TTS recovery: {msgs_after_recovery:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn startup_unhealthy_tts_notifies_hello_clients_without_blocking_and_recovers() {
    let llm = ScriptedLlmClient::with_banter_fn(|_| {
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Deadpan,
            text: "语音没开照样吐槽".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(false, vec![]);
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(401, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    // Let non-blocking startup probe fail.
    yield_tasks().await;
    assert_eq!(tts.health_calls(), 1);

    // Newly connecting client receives TtsStatusNotice(available=false) right after Hello snapshot.
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let hello_followup = east.drain_all();
    assert!(
        hello_followup.iter().any(|m| matches!(
            m,
            ServerMessage::TtsStatusNotice {
                available: false,
                ..
            }
        )),
        "client connecting after startup probe failure must receive TtsStatusNotice(false): {hello_followup:?}"
    );

    // Match starts cleanly and QuickEmote emits TableBanter without calling synthesize during cooldown.
    let _ = start_solo_match(&runtime, &mut east).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let open_msgs = east.drain_all();
    assert!(open_msgs
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanter { .. })));
    assert_eq!(tts.captured().len(), 0);

    // TTS comes online -> 15s probe recovers automatically!
    tts.set_healthy(true);
    tokio::time::advance(TTS_COOLDOWN_DURATION + Duration::from_millis(50)).await;
    yield_tasks().await;
    let rec = east.drain_all();
    assert!(rec.iter().any(|m| matches!(
        m,
        ServerMessage::TtsStatusNotice {
            available: true,
            ..
        }
    )));
}

#[tokio::test(start_paused = true)]
async fn runtime_audio_cache_respects_lru_ttl_and_no_tts_emits_banter_id_only() {
    // 1. Custom 2-entry / 60s / <5MiB cache verifies eviction through TableRuntime::get_banter_audio.
    let cache = Arc::new(Mutex::new(BanterAudioCache::with_limits(
        2,
        Duration::from_secs(60),
        5 * 1024 * 1024,
    )));
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "缓存淘汰测试".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(true, vec![]);
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(501, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm.clone())
            .with_tts_client(tts)
            .with_banter_audio_cache(cache),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let _ = start_solo_match(&runtime, &mut east).await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert!(runtime.get_banter_audio("b-1").is_some());

    // Trigger 2 more banter lines (spaced by quick emote cooldown) to fill and evict b-1.
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::HurryUp,
        },
    )
    .await;
    yield_tasks().await;
    assert!(
        runtime.get_banter_audio("b-1").is_none(),
        "b-1 must be evicted once cache exceeds its entry cap"
    );

    // Advance 61s -> all remaining cached clips expire by TTL.
    tokio::time::advance(Duration::from_secs(61)).await;
    assert!(runtime.get_banter_audio("b-2").is_none());
    assert!(runtime.get_banter_audio("b-3").is_none());

    // 2. No TTS configured (`--no-tts` mode): Hello immediately sends TtsStatusNotice(available=false)
    // so voice-first clients auto-restore bubbles, while TableBanter still carries banter_id
    // and zero audio synthesis events occur.
    let wall2 = no_reaction_wall();
    let factory2: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall2.clone(),
        )))
    });
    let runtime_no_tts = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(502, factory2)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm),
    );
    let mut east2 = VirtualClient::connect(&runtime_no_tts, "e2", "老李").await;
    let hello_msgs = east2.drain_all();
    assert!(
        hello_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TtsStatusNotice {
                available: false,
                message,
            } if message == "局域网语音合成已关闭，当前仅显示漫画气泡与离线角色语音包"
        )),
        "--no-tts must send TtsStatusNotice(available=false) on Hello: {hello_msgs:?}"
    );
    let _ = start_solo_match(&runtime_no_tts, &mut east2).await;
    east2
        .send(
            &runtime_no_tts,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
    yield_tasks().await;
    let msgs = east2.drain_all();
    assert!(msgs
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanter { banter_id, .. } if banter_id == "b-1")));
    assert!(!msgs.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioReady { .. } | ServerMessage::TtsStatusNotice { .. }
    )));
}

#[tokio::test(start_paused = true)]
async fn timeout_and_deadline_exceeded_emit_fallback_without_tripping_circuit_breaker() {
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "超时和408都不能误报服务不可用！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            // #1: Exceeds 5000ms in-hand deadline -> Timeout
            PlannedTtsReply::Delayed(
                Duration::from_millis(5500),
                Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0x71, 800),
                    duration_ms: 800,
                }),
            ),
            // #2: Upstream 408 DeadlineExceeded
            PlannedTtsReply::Immediate(Err(TtsError::DeadlineExceeded {
                endpoint: "http://virtual-tts.local:8081".to_string(),
            })),
            // #3: Explicit Timeout error
            PlannedTtsReply::Immediate(Err(TtsError::Timeout {
                endpoint: "http://virtual-tts.local:8081".to_string(),
                timeout_ms: 5000,
            })),
            // #4: Succeeds immediately (proves breaker never tripped!)
            PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                wav_bytes: make_sample_wav(0x74, 800),
                duration_ms: 910,
            })),
        ],
    );

    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(601, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
    let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    west.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::West),
        },
    )
    .await;
    let _ = west.recv_snapshot().await;
    north
        .send(
            &runtime,
            &ClientMessage::JoinSeat {
                seat: Some(Seat::North),
            },
        )
        .await;
    let _ = north.recv_snapshot().await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let _ = east.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    // #1 completes late at 5500ms (> 5000ms in-hand deadline) -> TableBanterAudioFallback("b-1"), zero TtsStatusNotice.
    tokio::time::advance(Duration::from_millis(5600)).await;
    yield_tasks().await;
    let m1 = east.drain_all();
    assert!(
        m1.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-1"
        )),
        "timeout #1 must emit TableBanterAudioFallback(b-1): {m1:?}"
    );
    assert!(
        !m1.iter()
            .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })),
        "timeout #1 must not emit TtsStatusNotice: {m1:?}"
    );

    // #2 returns 408 DeadlineExceeded -> TableBanterAudioFallback("b-2"), zero TtsStatusNotice.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let m2 = east.drain_all();
    assert!(
        m2.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-2"
        )),
        "408 #2 must emit TableBanterAudioFallback(b-2): {m2:?}"
    );
    assert!(
        !m2.iter()
            .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })),
        "408 #2 must not emit TtsStatusNotice: {m2:?}"
    );

    // #3 returns Timeout -> TableBanterAudioFallback("b-3"), still zero TtsStatusNotice!
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::HurryUp,
        },
    )
    .await;
    yield_tasks().await;
    let m3 = east.drain_all();
    assert!(
        m3.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-3"
        )),
        "timeout #3 must emit TableBanterAudioFallback(b-3): {m3:?}"
    );
    assert!(
        !m3.iter()
            .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })),
        "3 consecutive timeouts/408s must NEVER trip circuit breaker: {m3:?}"
    );

    // #4 still dispatches immediately and succeeds!
    tokio::time::advance(Duration::from_secs(5)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    let m4 = east.drain_all();
    assert!(
        m4.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, sample_rate: DEFAULT_TTS_SAMPLE_RATE, .. }
                if banter_id == "b-4"
        )),
        "synthesis #4 must succeed without cooldown after timeouts: {m4:?}"
    );
    assert_eq!(tts.captured().len(), 4);
}

#[tokio::test(start_paused = true)]
async fn single_in_flight_slot_supersedes_queued_line_and_emits_fallback() {
    let gate_first = Arc::new(Notify::new());
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "单在途加一槽最新顶替测试！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            PlannedTtsReply::Gated(
                Arc::clone(&gate_first),
                Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0x81, 800),
                    duration_ms: 810,
                }),
            ),
            PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                wav_bytes: make_sample_wav(0x83, 800),
                duration_ms: 830,
            })),
        ],
    );

    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(602, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
    for (c, seat) in [(&mut east, Seat::East), (&mut west, Seat::West)] {
        c.send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
            .await;
        let _ = c.recv_snapshot().await;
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
        &ClientMessage::SetSeatPersona {
            seat: Seat::North,
            persona_id: Some(PersonaId::TeaSarcasm),
        },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let _ = east.recv_snapshot().await;
    let _ = west.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;

    // 1. East QuickEmote(IsThatIt, idx 0) -> wakes AI seat A (b-1, TTS gated in-flight).
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let open_msgs = east.drain_all();
    let _ = west.drain_all();
    let (b1_id, b1_seat) = open_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter {
                banter_id, seat, ..
            } => Some((banter_id.clone(), *seat)),
            _ => None,
        })
        .expect("b-1 banter");
    assert_eq!(b1_id, "b-1");
    assert_eq!(tts.captured().len(), 1);

    // 2. West QuickEmote(HurryUp, idx 1) -> wakes the OTHER AI seat B (b-2, enters single pending slot).
    tokio::time::advance(Duration::from_millis(200)).await;
    west.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::HurryUp,
        },
    )
    .await;
    yield_tasks().await;
    let after_b2 = east.drain_all();
    let (b2_id, b2_seat) = after_b2
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter {
                banter_id, seat, ..
            } => Some((banter_id.clone(), *seat)),
            _ => None,
        })
        .expect("b-2 banter");
    assert_eq!(b2_id, "b-2");
    assert_ne!(b2_seat, b1_seat);
    assert_eq!(
        tts.captured().len(),
        1,
        "must keep strictly 1 in-flight request while b-1 is running and b-2 is in pending slot"
    );

    // 3. After East's 4s emote cooldown (t = 4.3s < 5s TTS deadline), East sends QuickEmote(IsThatIt, idx 0) ->
    // wakes seat A again (b-3): b-3 supersedes b-2 (different seat!) in the pending slot -> emits
    // TableBanterAudioFallback(b-2) immediately, cancels in-flight same-seat b-1 early, and promotes b-3!
    tokio::time::advance(Duration::from_millis(4100)).await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;

    let after_emotes = east.drain_all();
    assert!(
        after_emotes.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat }
                if banter_id == "b-2" && *seat == b2_seat
        )),
        "superseded queued b-2 must emit TableBanterAudioFallback immediately: {after_emotes:?}"
    );
    assert!(
        !after_emotes.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
        )),
        "b-1 was cancelled early by same-seat reply and must not broadcast stale audio: {after_emotes:?}"
    );
    assert!(
        after_emotes.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, sample_rate: DEFAULT_TTS_SAMPLE_RATE, .. }
                if banter_id == "b-3"
        )),
        "latest queued b-3 must promote immediately once same-seat b-1 is cancelled: {after_emotes:?}"
    );

    // Notifying gate_first afterwards is a no-op; b-2 was NEVER sent!
    gate_first.notify_waiters();
    yield_tasks().await;
    assert!(!east.drain_all().iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
    )));
    let sent_ids: Vec<String> = tts.captured().into_iter().map(|r| r.request_id).collect();
    assert_eq!(sent_ids, vec!["b-1".to_string(), "b-3".to_string()]);
}

#[tokio::test(start_paused = true)]
async fn silent_mood_decision_emits_persona_mood_updated_without_triggering_tts_or_banter() {
    let llm = ScriptedLlmClient::from_replies(vec![PlannedReply::Immediate(Ok(
        BanterOutput::silent(PersonaMood::Plotting),
    ))]);
    let tts = ScriptedTtsClient::new(
        true,
        vec![PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
            wav_bytes: make_sample_wav(0x77, 1600),
            duration_ms: 800,
        }))],
    );
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(91, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );

    let mut east = VirtualClient::connect(&runtime, "tts-silent-e", "房主").await;
    east.send(
        &runtime,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = east.recv_snapshot().await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let _ = east.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;

    let msgs = east.drain_all();
    assert!(
        msgs.iter().any(|m| matches!(
            m,
            ServerMessage::PersonaMoodUpdated {
                mood: PersonaMood::Plotting,
                ..
            }
        )),
        "expected PersonaMoodUpdated on silent mood change, got {msgs:?}"
    );
    assert!(
        !msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanter { .. }
                | ServerMessage::TableBanterAudioReady { .. }
                | ServerMessage::TableBanterAudioFallback { .. }
        )),
        "speak: false must never emit TableBanter or TTS audio messages: {msgs:?}"
    );
    assert!(
        tts.captured().is_empty(),
        "speak: false must never invoke TtsClient::synthesize, got {:?}",
        tts.captured()
    );
}

#[tokio::test(start_paused = true)]
async fn streaming_tts_broadcasts_ready_on_first_chunk_before_completion_and_fans_out_even_pcm() {
    let (chunk_tx, chunk_rx) = tokio::sync::mpsc::channel(8);
    let llm = ScriptedLlmClient::from_outputs(vec![BanterOutput {
        speak: true,
        mood: PersonaMood::Smug,
        text: "首包一到立刻开播！".to_string(),
    }]);
    let tts = ScriptedTtsClient::new(true, vec![PlannedTtsReply::StreamChannel(24_000, chunk_rx)]);
    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(601, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let _ = start_solo_match(&runtime, &mut east).await;
    yield_tasks().await;
    let _ = east.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;

    // TableBanter arrives immediately, while TableBanterAudioReady waits for the first complete PCM sample.
    let initial = east.drain_all();
    let banter_seat = initial
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanter {
                banter_id, seat, ..
            } if banter_id == "b-1" => Some(*seat),
            _ => None,
        })
        .expect("expected TableBanter b-1");
    assert!(!initial
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanterAudioReady { .. })));

    // Single odd byte cannot form a PCM16 sample yet -> still no TableBanterAudioReady.
    chunk_tx
        .send(Ok(Bytes::from_static(&[0x11])))
        .await
        .expect("send 1st odd byte");
    yield_tasks().await;
    assert!(!east
        .drain_all()
        .iter()
        .any(|m| matches!(m, ServerMessage::TableBanterAudioReady { .. })));

    // Next 4 bytes complete [0x11, 0x22, 0x33, 0x44] and carry 0x55 -> TableBanterAudioReady fires immediately!
    chunk_tx
        .send(Ok(Bytes::from_static(&[0x22, 0x33, 0x44, 0x55])))
        .await
        .expect("send 2nd chunk");
    yield_tasks().await;
    let ready_msgs = east.drain_all();
    assert!(
        ready_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady {
                banter_id,
                seat,
                audio_url,
                sample_rate: 24_000,
            } if banter_id == "b-1" && *seat == banter_seat && audio_url == "/api/banter-audio/b-1"
        )),
        "expected TableBanterAudioReady right after first complete PCM chunk: {ready_msgs:?}"
    );

    // Early reader subscribes while upstream is still open.
    let BanterAudioSource::Active {
        format,
        stream: early_stream,
    } = runtime.open_banter_audio("b-1").expect("open early stream")
    else {
        panic!("expected live Active stream before upstream EOF");
    };
    assert_eq!(format, PcmAudioFormat::PCM_S16LE_24KHZ_MONO);
    let mut early_rx = Box::pin(early_stream.into_chunk_stream());
    assert_eq!(
        early_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x11, 0x22, 0x33, 0x44])
    );

    // Push remaining bytes [0x66, 0x77, 0x88] -> joins carry 0x55 to emit [0x55, 0x66, 0x77, 0x88].
    chunk_tx
        .send(Ok(Bytes::from_static(&[0x66, 0x77, 0x88])))
        .await
        .expect("send tail chunk");
    yield_tasks().await;

    // Late reader connects mid-stream and catches up from byte 0.
    let BanterAudioSource::Active {
        stream: late_stream,
        ..
    } = runtime.open_banter_audio("b-1").expect("open late stream")
    else {
        panic!("expected live Active stream for late reader");
    };
    let mut late_rx = Box::pin(late_stream.into_chunk_stream());

    // Close upstream stream -> both readers drain to EOF and entry moves into LRU cache.
    drop(chunk_tx);
    yield_tasks().await;

    let mut early_rest = Vec::new();
    while let Some(Ok(chunk)) = early_rx.next().await {
        early_rest.extend_from_slice(&chunk);
    }
    assert_eq!(early_rest, vec![0x55, 0x66, 0x77, 0x88]);

    let mut late_all = Vec::new();
    while let Some(Ok(chunk)) = late_rx.next().await {
        late_all.extend_from_slice(&chunk);
    }
    assert_eq!(
        late_all,
        vec![0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]
    );

    let BanterAudioSource::Cached { pcm_bytes, .. } =
        runtime.open_banter_audio("b-1").expect("cached after EOF")
    else {
        panic!("expected Cached entry after upstream EOF");
    };
    assert_eq!(
        pcm_bytes.as_ref(),
        &[0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]
    );
    assert_eq!(tts.captured().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn stage1_ttfa_deadline_aborts_stalled_headers_and_first_chunk_without_tripping_breaker() {
    let headers_dropped = Arc::new(AtomicBool::new(false));
    let (stalled_chunk_tx, stalled_chunk_rx) = tokio::sync::mpsc::channel(4);
    let (settle_stalled_tx, settle_stalled_rx) = tokio::sync::mpsc::channel(4);

    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "首包超时必须截断且绝不熔断！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            // #1: Headers hang forever -> must abort at 5,000ms in-hand TTFA deadline.
            PlannedTtsReply::HangingHeaders(Arc::clone(&headers_dropped)),
            // #2: Headers arrive immediately, but first PCM chunk stalls forever -> must abort at 5,000ms.
            PlannedTtsReply::StreamChannel(24_000, stalled_chunk_rx),
            // #3: Post-hand settlement first chunk stalls forever -> must stay alive at 5,500ms, abort at 6,500ms.
            PlannedTtsReply::StreamChannel(24_000, settle_stalled_rx),
            // #4: Next synthesis immediately succeeds (proves 3 TTFA timeouts never tripped 15s breaker!).
            PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                wav_bytes: make_sample_wav(0x99, 640),
                duration_ms: 400,
            })),
        ],
    );

    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(701, instant_tsumo_then_no_reaction_walls())
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
    let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
    for (c, seat) in [
        (&mut east, Seat::East),
        (&mut west, Seat::West),
        (&mut north, Seat::North),
    ] {
        c.send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
            .await;
        let _ = c.recv_snapshot().await;
    }
    east.send(
        &runtime,
        &ClientMessage::SetSeatPersona {
            seat: Seat::South,
            persona_id: Some(PersonaId::QuickHothead),
        },
    )
    .await;
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let start_snap = east.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;

    // #1: Headers stall past 5000ms -> aborted right at 5000ms, TableBanterAudioFallback("b-1"), no breaker.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert!(!headers_dropped.load(Ordering::SeqCst));

    tokio::time::advance(Duration::from_millis(4900)).await;
    yield_tasks().await;
    assert!(
        !headers_dropped.load(Ordering::SeqCst),
        "must not abort before 5000ms in-hand deadline"
    );

    tokio::time::advance(Duration::from_millis(150)).await;
    yield_tasks().await;
    assert!(
        headers_dropped.load(Ordering::SeqCst),
        "must abort stalled upstream header request at 5000ms TTFA deadline"
    );
    let m1 = east.drain_all();
    assert!(
        m1.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-1"
        )),
        "expected TableBanterAudioFallback(b-1): {m1:?}"
    );
    assert!(!m1
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));

    // #2: Headers arrive immediately, first chunk stalls past 5000ms -> upstream channel closed at 5000ms.
    west.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();
    assert!(!stalled_chunk_tx.is_closed());

    tokio::time::advance(Duration::from_millis(5050)).await;
    yield_tasks().await;
    assert!(
        stalled_chunk_tx.is_closed(),
        "must drop upstream stream when first PCM chunk exceeds 5000ms TTFA deadline"
    );
    let m2 = east.drain_all();
    assert!(
        m2.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-2"
        )),
        "expected TableBanterAudioFallback(b-2): {m2:?}"
    );
    assert!(!m2
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));

    // #3: Post-hand settlement uses 6500ms TTFA deadline: still open at 5500ms, aborted at 6500ms.
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "win-h1".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    let settle_msgs = east.drain_all();
    let settled_seq = settle_msgs
        .iter()
        .filter_map(|m| match m {
            ServerMessage::EventBatch { to_seq, .. } => Some(*to_seq),
            _ => None,
        })
        .next_back()
        .expect("settled seq");
    assert!(!settle_stalled_tx.is_closed());

    tokio::time::advance(Duration::from_millis(5500)).await;
    yield_tasks().await;
    assert!(
        !settle_stalled_tx.is_closed(),
        "settlement TTFA must remain open past 5500ms (6500ms deadline)"
    );

    tokio::time::advance(Duration::from_millis(1050)).await;
    yield_tasks().await;
    assert!(
        settle_stalled_tx.is_closed(),
        "settlement TTFA must abort stalled first chunk at 6500ms deadline"
    );
    let m3 = east.drain_all();
    assert!(
        m3.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioFallback { banter_id, seat: Seat::South }
                if banter_id == "b-3"
        )),
        "expected TableBanterAudioFallback(b-3): {m3:?}"
    );
    assert!(!m3
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));

    // #4: Confirm next hand and trigger immediate synthesis -> succeeds with ZERO breaker cooldown!
    for (c, cid) in [
        (&mut east, "ok-e"),
        (&mut west, "ok-w"),
        (&mut north, "ok-n"),
    ] {
        c.send(
            &runtime,
            &ClientMessage::SubmitAction {
                expected_seq: settled_seq,
                client_action_id: cid.to_string(),
                action: PlayerAction::ConfirmNextHand,
            },
        )
        .await;
    }
    yield_tasks().await;
    let _ = east.drain_all();

    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    let m4 = east.drain_all();
    assert!(
        m4.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-4"
        )),
        "synthesis after 3 TTFA timeouts must succeed without breaker cooldown: {m4:?}"
    );
    assert!(!m4
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));
}

#[tokio::test(start_paused = true)]
async fn stage2_inter_chunk_idle_cap_and_mid_stream_error_close_cleanly_without_fallback_or_breaker(
) {
    let (idle_tx, idle_rx) = tokio::sync::mpsc::channel(8);
    let (cap_tx, cap_rx) = tokio::sync::mpsc::channel(16);
    let (err_tx, err_rx) = tokio::sync::mpsc::channel(8);

    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "播中超时与异常只平滑收尾不弹字不熔断！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            PlannedTtsReply::StreamChannel(24_000, idle_rx),
            PlannedTtsReply::StreamChannel(24_000, cap_rx),
            PlannedTtsReply::StreamChannel(24_000, err_rx),
            PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                wav_bytes: make_sample_wav(0xAA, 640),
                duration_ms: 400,
            })),
        ],
    );

    let wall = no_reaction_wall();
    let factory: WallProviderFactory = Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    });
    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(702, factory)
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
    let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
    for (c, seat) in [
        (&mut east, Seat::East),
        (&mut west, Seat::West),
        (&mut north, Seat::North),
    ] {
        c.send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
            .await;
        let _ = c.recv_snapshot().await;
    }
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let _ = east.recv_snapshot().await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;

    // Subcase A: Inter-chunk idle timeout (~3,000ms) after chunk 1.
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    idle_tx
        .send(Ok(Bytes::from_static(&[0x10, 0x20, 0x30, 0x40])))
        .await
        .expect("send chunk 1");
    yield_tasks().await;
    let ready1 = east.drain_all();
    assert!(ready1.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
    )));
    let BanterAudioSource::Active { stream: s1, .. } =
        runtime.open_banter_audio("b-1").expect("open b-1 active")
    else {
        panic!("expected active stream b-1");
    };
    let mut s1_rx = Box::pin(s1.into_chunk_stream());
    assert_eq!(
        s1_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x10, 0x20, 0x30, 0x40])
    );

    // Advance 3,050ms with no new chunks -> upstream aborted, downstream cleanly hits EOF, no fallback, no breaker.
    tokio::time::advance(Duration::from_millis(3050)).await;
    yield_tasks().await;
    assert!(
        idle_tx.is_closed(),
        "inter-chunk 3000ms idle timeout must abort upstream stream"
    );
    assert!(
        s1_rx.next().await.is_none(),
        "downstream subscriber must cleanly converge to EOF on idle timeout"
    );
    let after_idle = east.drain_all();
    assert!(!after_idle.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioFallback { .. } | ServerMessage::TtsStatusNotice { .. }
    )));

    // Subcase B: Total stream duration hard cap (~15s) even while chunks keep trickling every 2s.
    west.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::IsThatIt,
        },
    )
    .await;
    yield_tasks().await;
    cap_tx
        .send(Ok(Bytes::from_static(&[0x01, 0x02])))
        .await
        .expect("cap chunk 0");
    yield_tasks().await;
    let ready2 = east.drain_all();
    assert!(ready2.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-2"
    )));
    let BanterAudioSource::Active { stream: s2, .. } =
        runtime.open_banter_audio("b-2").expect("open b-2 active")
    else {
        panic!("expected active stream b-2");
    };
    let mut s2_rx = Box::pin(s2.into_chunk_stream());
    assert_eq!(
        s2_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x01, 0x02])
    );

    // Send a chunk every 2s up to 14s (stays alive), then advance past 15s cap!
    for i in 0..7u8 {
        tokio::time::advance(Duration::from_secs(2)).await;
        yield_tasks().await;
        assert!(
            !cap_tx.is_closed(),
            "stream must remain open before 15s hard cap (tick {i})"
        );
        cap_tx
            .send(Ok(Bytes::from(vec![i, i + 1])))
            .await
            .expect("trickle chunk");
        yield_tasks().await;
    }
    tokio::time::advance(Duration::from_millis(1100)).await;
    yield_tasks().await;
    assert!(
        cap_tx.is_closed(),
        "15s hard cap must abort upstream stream even with active trickling chunks"
    );
    while s2_rx.next().await.is_some() {}
    let after_cap = east.drain_all();
    assert!(!after_cap.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioFallback { .. } | ServerMessage::TtsStatusNotice { .. }
    )));

    // Subcase C: Mid-stream transport error after chunk 1 -> clean EOF, no fallback, no breaker trip.
    north
        .send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::HurryUp,
            },
        )
        .await;
    yield_tasks().await;
    err_tx
        .send(Ok(Bytes::from_static(&[0xAA, 0xBB])))
        .await
        .expect("err chunk 1");
    yield_tasks().await;
    let ready3 = east.drain_all();
    assert!(ready3.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-3"
    )));
    let BanterAudioSource::Active { stream: s3, .. } =
        runtime.open_banter_audio("b-3").expect("open b-3 active")
    else {
        panic!("expected active stream b-3");
    };
    let mut s3_rx = Box::pin(s3.into_chunk_stream());
    assert_eq!(
        s3_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0xAA, 0xBB])
    );

    err_tx
        .send(Err(TtsError::Transport {
            endpoint: "http://virtual-tts.local:8081".to_string(),
            reason: "connection reset mid-stream".to_string(),
        }))
        .await
        .expect("send mid-stream transport error");
    yield_tasks().await;
    assert!(
        s3_rx.next().await.is_none(),
        "downstream must cleanly EOF on mid-stream upstream error"
    );
    let after_err = east.drain_all();
    assert!(!after_err.iter().any(|m| matches!(
        m,
        ServerMessage::TableBanterAudioFallback { .. } | ServerMessage::TtsStatusNotice { .. }
    )));

    // Subcase D: Immediate next banter synthesizes cleanly (proves none of Stage 2 failures tripped breaker).
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::GoingBig,
        },
    )
    .await;
    yield_tasks().await;
    let after_next = east.drain_all();
    assert!(
        after_next.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-4"
        )),
        "subsequent banter must succeed without breaker cooldown: {after_next:?}"
    );
    assert!(!after_next
        .iter()
        .any(|m| matches!(m, ServerMessage::TtsStatusNotice { .. })));
}

#[tokio::test(start_paused = true)]
async fn early_stop_cancels_in_flight_stream_on_same_seat_preemption_and_takeover_while_promoting_valid_pending(
) {
    // Part A: Same-seat preemption immediately closes upstream stream, converges downstream to EOF,
    // and schedules the new same-seat banter promptly.
    {
        let (tx1, rx1) = tokio::sync::mpsc::channel(4);
        let llm = ScriptedLlmClient::with_banter_fn(|req| {
            if req.user_prompt.contains("牌友接茬判断") {
                return Ok(BanterOutput::silent(PersonaMood::Deadpan));
            }
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "同座新台词立刻打断旧流！".to_string(),
            })
        });
        let tts = ScriptedTtsClient::new(
            true,
            vec![
                PlannedTtsReply::StreamChannel(24_000, rx1),
                PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0xB2, 640),
                    duration_ms: 400,
                })),
            ],
        );
        let wall = no_reaction_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(703, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts.clone()),
        );
        let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
        let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
        let mut north = VirtualClient::connect(&runtime, "n1", "阿北").await;
        for (c, seat) in [
            (&mut east, Seat::East),
            (&mut west, Seat::West),
            (&mut north, Seat::North),
        ] {
            c.send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
                .await;
            let _ = c.recv_snapshot().await;
        }
        east.send(&runtime, &ClientMessage::StartMatch).await;
        let _ = east.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SetSlowThinkNudge { enabled: false },
        )
        .await;

        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::NicePlay,
            },
        )
        .await;
        yield_tasks().await;
        tx1.send(Ok(Bytes::from_static(&[0x11, 0x22, 0x33, 0x44])))
            .await
            .expect("send b-1 chunk 1");
        yield_tasks().await;
        let ready1 = east.drain_all();
        assert!(ready1.iter().any(|m| matches!(
            m,
            ServerMessage::TableBanterAudioReady { banter_id, .. } if banter_id == "b-1"
        )));
        let BanterAudioSource::Active { stream: s1, .. } =
            runtime.open_banter_audio("b-1").expect("open active b-1")
        else {
            panic!("expected active stream for b-1");
        };
        let mut s1_rx = Box::pin(s1.into_chunk_stream());
        assert_eq!(
            s1_rx.next().await.unwrap().unwrap(),
            Bytes::from_static(&[0x11, 0x22, 0x33, 0x44])
        );
        assert!(!tx1.is_closed());

        // Same AI seat (South) produces b-2 -> b-1 upstream must close immediately, downstream EOFs, b-2 runs!
        west.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
        yield_tasks().await;
        assert!(
            tx1.is_closed(),
            "same-seat preemption must immediately close in-flight upstream stream"
        );
        assert!(
            s1_rx.next().await.is_none(),
            "cancelled stream subscriber must cleanly converge to EOF"
        );
        let ready2 = east.drain_all();
        assert!(
            ready2.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, seat: Seat::South, .. }
                    if banter_id == "b-2"
            )),
            "preempting same-seat banter b-2 must be scheduled immediately: {ready2:?}"
        );
        assert_eq!(tts.captured().len(), 2);
    }

    // Part B: Human takeover of in-flight AI seat cancels its upstream stream AND immediately
    // promotes another AI seat's valid pending-slot task!
    {
        let (tx_active, rx_active) = tokio::sync::mpsc::channel(4);
        let llm = ScriptedLlmClient::with_banter_fn(|req| {
            if req.user_prompt.contains("牌友接茬判断") {
                return Ok(BanterOutput::silent(PersonaMood::Deadpan));
            }
            Ok(BanterOutput {
                speak: true,
                mood: PersonaMood::Smug,
                text: "接管某座后其他座待发语音立刻顶上！".to_string(),
            })
        });
        let tts = ScriptedTtsClient::new(
            true,
            vec![
                PlannedTtsReply::StreamChannel(24_000, rx_active),
                PlannedTtsReply::Immediate(Ok(TtsAudioOutput {
                    wav_bytes: make_sample_wav(0xC2, 640),
                    duration_ms: 400,
                })),
            ],
        );
        let wall = no_reaction_wall();
        let factory: WallProviderFactory = Arc::new(move || {
            BoxedWallProvider(Box::new(PresetWallProvider::single(
                Seat::East,
                wall.clone(),
            )))
        });
        let runtime = TableRuntime::with_options(
            8789,
            None,
            TableOptions::with_wall_factory(704, factory)
                .with_pacing(PacingMode::Immediate)
                .with_llm_client(llm)
                .with_tts_client(tts.clone()),
        );
        let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
        let mut west = VirtualClient::connect(&runtime, "w1", "阿西").await;
        let mut observer = VirtualClient::connect(&runtime, "obs", "客串").await;
        for (c, seat) in [(&mut east, Seat::East), (&mut west, Seat::West)] {
            c.send(&runtime, &ClientMessage::JoinSeat { seat: Some(seat) })
                .await;
            let _ = c.recv_snapshot().await;
        }
        east.send(&runtime, &ClientMessage::StartMatch).await;
        let _ = east.recv_snapshot().await;
        let _ = west.recv_snapshot().await;
        let _ = observer.recv_snapshot().await;
        east.send(
            &runtime,
            &ClientMessage::SetSlowThinkNudge { enabled: false },
        )
        .await;

        // 1. East triggers AI seat A -> b-1 streams chunk 1 and stays open.
        east.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::IsThatIt,
            },
        )
        .await;
        yield_tasks().await;
        tx_active
            .send(Ok(Bytes::from_static(&[0x55, 0x66])))
            .await
            .expect("send active chunk 1");
        yield_tasks().await;
        let m1 = east.drain_all();
        let b1_seat = m1
            .iter()
            .find_map(|m| match m {
                ServerMessage::TableBanter {
                    banter_id, seat, ..
                } if banter_id == "b-1" => Some(*seat),
                _ => None,
            })
            .expect("b-1 seat");
        let BanterAudioSource::Active { stream: s1, .. } =
            runtime.open_banter_audio("b-1").expect("open active b-1")
        else {
            panic!("expected active stream b-1");
        };
        let mut s1_rx = Box::pin(s1.into_chunk_stream());
        assert_eq!(
            s1_rx.next().await.unwrap().unwrap(),
            Bytes::from_static(&[0x55, 0x66])
        );

        // 2. West triggers OTHER AI seat B -> b-2 enters pending slot (tts.captured().len() stays 1).
        west.send(
            &runtime,
            &ClientMessage::SendQuickEmote {
                emote: QuickEmote::HurryUp,
            },
        )
        .await;
        yield_tasks().await;
        let m2 = east.drain_all();
        let b2_seat = m2
            .iter()
            .find_map(|m| match m {
                ServerMessage::TableBanter {
                    banter_id, seat, ..
                } if banter_id == "b-2" => Some(*seat),
                _ => None,
            })
            .expect("b-2 seat");
        assert_ne!(b2_seat, b1_seat);
        assert_eq!(tts.captured().len(), 1);

        // 3. Observer takes over AI seat A -> b-1 upstream closes immediately, subscriber EOFs,
        //    AND valid pending b-2 on seat B promotes immediately!
        let _ = observer.drain_all();
        observer
            .send(
                &runtime,
                &ClientMessage::TakeOverSeat {
                    seat: b1_seat,
                    confirm: true,
                },
            )
            .await;
        let _ = observer.recv_snapshot().await;
        yield_tasks().await;
        assert!(
            tx_active.is_closed(),
            "human takeover of AI seat must immediately close its in-flight upstream stream"
        );
        assert!(
            s1_rx.next().await.is_none(),
            "downstream subscriber for taken-over seat must cleanly hit EOF"
        );
        let after_takeover = east.drain_all();
        assert!(
            after_takeover.iter().any(|m| matches!(
                m,
                ServerMessage::TableBanterAudioReady { banter_id, seat, .. }
                    if banter_id == "b-2" && *seat == b2_seat
            )),
            "other seat's valid pending b-2 must promote immediately after takeover cancels b-1: {after_takeover:?}"
        );
        assert_eq!(tts.captured().len(), 2);
    }
}

#[tokio::test(start_paused = true)]
async fn early_stop_cancels_in_flight_stream_and_clears_pending_on_round_switch_disband_and_return_to_lobby(
) {
    let (tx_round, rx_round) = tokio::sync::mpsc::channel(4);
    let (tx_disband, rx_disband) = tokio::sync::mpsc::channel(4);
    let (tx_lobby, rx_lobby) = tokio::sync::mpsc::channel(4);

    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput {
            speak: true,
            mood: PersonaMood::Smug,
            text: "切小局、解散、回大厅都要立刻断流早停！".to_string(),
        })
    });
    let tts = ScriptedTtsClient::new(
        true,
        vec![
            PlannedTtsReply::StreamChannel(24_000, rx_round),
            PlannedTtsReply::StreamChannel(24_000, rx_disband),
            PlannedTtsReply::StreamChannel(24_000, rx_lobby),
        ],
    );

    let runtime = TableRuntime::with_options(
        8789,
        None,
        TableOptions::with_wall_factory(705, instant_tsumo_then_no_reaction_walls())
            .with_pacing(PacingMode::Immediate)
            .with_llm_client(llm)
            .with_tts_client(tts.clone()),
    );
    let mut east = VirtualClient::connect(&runtime, "e1", "小王").await;
    let start_snap = start_solo_match(&runtime, &mut east).await;
    east.send(
        &runtime,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    yield_tasks().await;
    let _ = east.drain_all();

    // 1. Round transition (ConfirmNextHand): settlement stream + pending banter both stop cleanly!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: start_snap.seq,
            client_action_id: "tsumo-1".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    tx_round
        .send(Ok(Bytes::from_static(&[0x10, 0x20])))
        .await
        .expect("send round chunk 1");
    yield_tasks().await;
    let settle_msgs = east.drain_all();
    let settled_seq = settle_msgs
        .iter()
        .filter_map(|m| match m {
            ServerMessage::EventBatch { to_seq, .. } => Some(*to_seq),
            _ => None,
        })
        .next_back()
        .expect("settled seq");
    let round_banter_id = settle_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanterAudioReady { banter_id, .. } => Some(banter_id.clone()),
            _ => None,
        })
        .expect("settlement audio ready");
    let BanterAudioSource::Active {
        stream: round_stream,
        ..
    } = runtime
        .open_banter_audio(&round_banter_id)
        .expect("open settlement stream")
    else {
        panic!("expected active settlement stream");
    };
    let mut round_rx = Box::pin(round_stream.into_chunk_stream());
    assert_eq!(
        round_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x10, 0x20])
    );
    let calls_before_next_hand = tts.captured().len();
    assert_eq!(calls_before_next_hand, 1);

    // ConfirmNextHand -> Hand 2 starts -> settlement stream cancelled & any pending settlement banter cleared!
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: settled_seq,
            client_action_id: "next-hand".to_string(),
            action: PlayerAction::ConfirmNextHand,
        },
    )
    .await;
    yield_tasks().await;
    assert!(
        tx_round.is_closed(),
        "round switch must immediately close previous round's upstream TTS stream"
    );
    assert!(
        round_rx.next().await.is_none(),
        "round switch must converge downstream subscriber to EOF"
    );
    assert_eq!(
        tts.captured().len(),
        calls_before_next_hand,
        "stale pending banter from previous round must be cleared, not dispatched"
    );
    let _ = east.drain_all();

    // 2. Match disband (RequestDisbandMatch): in-hand stream cancels immediately & pending cleared!
    east.send(
        &runtime,
        &ClientMessage::SendQuickEmote {
            emote: QuickEmote::NicePlay,
        },
    )
    .await;
    yield_tasks().await;
    tx_disband
        .send(Ok(Bytes::from_static(&[0x30, 0x40])))
        .await
        .expect("send disband chunk 1");
    yield_tasks().await;
    let disband_msgs = east.drain_all();
    let disband_banter_id = disband_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanterAudioReady { banter_id, .. } => Some(banter_id.clone()),
            _ => None,
        })
        .expect("disband audio ready");
    let BanterAudioSource::Active {
        stream: disband_stream,
        ..
    } = runtime
        .open_banter_audio(&disband_banter_id)
        .expect("open disband stream")
    else {
        panic!("expected active disband stream");
    };
    let mut disband_rx = Box::pin(disband_stream.into_chunk_stream());
    assert_eq!(
        disband_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x30, 0x40])
    );

    east.send(&runtime, &ClientMessage::RequestDisbandMatch)
        .await;
    let lobby_snap = east.recv_snapshot().await;
    assert_eq!(lobby_snap.phase, TablePhase::Lobby);
    yield_tasks().await;
    assert!(
        tx_disband.is_closed(),
        "match disband must immediately close in-flight upstream TTS stream"
    );
    assert!(
        disband_rx.next().await.is_none(),
        "match disband must converge downstream subscriber to EOF"
    );
    let _ = east.drain_all();

    // 3. Return to lobby from Finished phase: start new match, finish via Tsumo + EndFreeTable,
    //    stream post-match banter, then ReturnToLobby -> closes upstream & downstream immediately!
    east.send(&runtime, &ClientMessage::StartMatch).await;
    let match2_snap = east.recv_snapshot().await;
    assert_eq!(match2_snap.phase, TablePhase::InMatch);
    east.send(
        &runtime,
        &ClientMessage::SubmitAction {
            expected_seq: match2_snap.seq,
            client_action_id: "tsumo-2".to_string(),
            action: PlayerAction::Tsumo,
        },
    )
    .await;
    yield_tasks().await;
    tx_lobby
        .send(Ok(Bytes::from_static(&[0x50, 0x60])))
        .await
        .expect("send lobby chunk 1");
    yield_tasks().await;
    let finish_msgs = east.drain_all();
    let lobby_banter_id = finish_msgs
        .iter()
        .find_map(|m| match m {
            ServerMessage::TableBanterAudioReady { banter_id, .. } => Some(banter_id.clone()),
            _ => None,
        })
        .expect("post-hand audio ready before EndFreeTable");

    // End free table -> enters TablePhase::Finished while settlement stream is still live!
    east.send(&runtime, &ClientMessage::RequestEndFreeTable)
        .await;
    yield_tasks().await;
    let end_msgs = east.drain_all();
    assert!(
        end_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::TableSnapshot(snap) if snap.phase == TablePhase::Finished
        )),
        "expected Finished snapshot after RequestEndFreeTable: {end_msgs:?}"
    );
    assert!(
        !tx_lobby.is_closed(),
        "settlement stream should remain alive in Finished phase until ReturnToLobby"
    );

    let BanterAudioSource::Active {
        stream: lobby_stream,
        ..
    } = runtime
        .open_banter_audio(&lobby_banter_id)
        .expect("open lobby stream")
    else {
        panic!("expected active lobby stream");
    };
    let mut lobby_rx = Box::pin(lobby_stream.into_chunk_stream());
    assert_eq!(
        lobby_rx.next().await.unwrap().unwrap(),
        Bytes::from_static(&[0x50, 0x60])
    );

    east.send(&runtime, &ClientMessage::ReturnToLobby).await;
    let back_lobby = east.recv_snapshot().await;
    assert_eq!(back_lobby.phase, TablePhase::Lobby);
    yield_tasks().await;
    assert!(
        tx_lobby.is_closed(),
        "ReturnToLobby must immediately close in-flight upstream TTS stream"
    );
    assert!(
        lobby_rx.next().await.is_none(),
        "ReturnToLobby must converge downstream subscriber to EOF"
    );
}
