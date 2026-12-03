mod common;

use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;

use common::{
    connect_and_hello, http_get, no_reaction_wall, recv_msg, recv_snapshot, send_msg,
    table_chat_nudge_responder, ScriptedLlmClient, TempDirGuard,
};
use hyper::StatusCode;
use mahjong_ai::AiDifficulty;
use mahjong_core::{MatchMode, PresetWallProvider, Seat};
use mahjong_server::history_dto::PreferencesData;
use mahjong_server::pacing::PacingMode;
use mahjong_server::protocol::{
    ClientMessage, SeatKind, SeatingRule, ServerMessage, TablePace, TablePhase,
};
use mahjong_server::session::{BoxedWallProvider, TableOptions, WallProviderFactory};
use mahjong_server::ServerConfig;

fn no_reaction_factory() -> WallProviderFactory {
    let wall = no_reaction_wall();
    Arc::new(move || {
        BoxedWallProvider(Box::new(PresetWallProvider::single(
            Seat::East,
            wall.clone(),
        )))
    })
}

#[tokio::test]
async fn real_ws_slow_think_nudge_toggle_broadcasts_and_persists_across_restart() {
    let temp = TempDirGuard::new("majjj_ws_nudge");
    let llm = ScriptedLlmClient::with_banter_fn(table_chat_nudge_responder);

    let server = ServerConfig::default()
        .with_bind(IpAddr::V4(Ipv4Addr::LOCALHOST))
        .with_port(0)
        .with_data_dir(temp.path())
        .with_llm_client(llm.clone())
        .spawn_with_options(
            TableOptions::with_wall_factory(404, no_reaction_factory())
                .with_pacing(PacingMode::Immediate),
        )
        .await
        .expect("spawn server 1");

    let mut east = connect_and_hello(server.addr(), "ws-e1", "小王").await;
    let mut south = connect_and_hello(server.addr(), "ws-s1", "小李").await;

    send_msg(
        &mut east,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::East),
        },
    )
    .await;
    let _ = recv_snapshot(&mut east).await;
    send_msg(
        &mut south,
        &ClientMessage::JoinSeat {
            seat: Some(Seat::South),
        },
    )
    .await;
    let _ = recv_snapshot(&mut south).await;

    send_msg(
        &mut east,
        &ClientMessage::UpdateLobbyConfig {
            mode: MatchMode::FreeTable,
            seating: SeatingRule::KeepLobbySeats,
            ai_difficulty: AiDifficulty::Strong,
            pace: TablePace::Standard,
            require_baoting: false,
        },
    )
    .await;
    send_msg(&mut east, &ClientMessage::StartMatch).await;
    let start_snap = recv_snapshot(&mut east).await;
    let _ = recv_snapshot(&mut south).await;
    assert_eq!(start_snap.phase, TablePhase::InMatch);
    assert!(start_snap.slow_think_nudge_enabled);

    // Toggle slow_think_nudge_enabled = false over real WS -> verify both HTTP /api/preferences and server restart!
    send_msg(
        &mut east,
        &ClientMessage::SetSlowThinkNudge { enabled: false },
    )
    .await;
    loop {
        match recv_msg(&mut south).await {
            ServerMessage::LobbyUpdated {
                slow_think_nudge_enabled,
                ..
            } => {
                assert!(!slow_think_nudge_enabled);
                break;
            }
            ServerMessage::TableBanter { .. }
            | ServerMessage::PersonaMoodUpdated { .. }
            | ServerMessage::TableBanterAudioReady { .. }
            | ServerMessage::TableBanterAudioFallback { .. }
            | ServerMessage::TtsStatusNotice { .. }
            | ServerMessage::ServerPing { .. } => {}
            other => panic!("expected LobbyUpdated on south WS, got {other:?}"),
        }
    }

    let (status, _, body) = http_get(server.addr(), "/api/preferences").await;
    assert_eq!(status, StatusCode::OK);
    let prefs: PreferencesData = serde_json::from_slice(&body).expect("parse PreferencesData");
    assert!(!prefs.slow_think_nudge_enabled);

    let _ = east.close(None).await;
    let _ = south.close(None).await;
    server.shutdown().await;

    // Restart server against the exact same data_dir -> new TableSnapshot MUST report slow_think_nudge_enabled == false!
    let server2 = ServerConfig::default()
        .with_bind(IpAddr::V4(Ipv4Addr::LOCALHOST))
        .with_port(0)
        .with_data_dir(temp.path())
        .with_llm_client(llm)
        .spawn_with_options(
            TableOptions::with_wall_factory(405, no_reaction_factory())
                .with_pacing(PacingMode::Immediate),
        )
        .await
        .expect("spawn server 2");

    let mut ws2 = connect_and_hello(server2.addr(), "ws-rejoin", "小王").await;
    send_msg(&mut ws2, &ClientMessage::RequestSnapshot).await;
    let snap2 = recv_snapshot(&mut ws2).await;
    assert!(!snap2.slow_think_nudge_enabled);
    assert_eq!(snap2.seats[Seat::East.index()].kind, SeatKind::Empty);

    let _ = ws2.close(None).await;
    server2.shutdown().await;
}
