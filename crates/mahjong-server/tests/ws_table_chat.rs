mod common;

use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;

use common::{
    connect_and_hello, no_reaction_wall, recv_msg, recv_snapshot, send_msg, ScriptedLlmClient,
    TempDirGuard,
};
use mahjong_ai::AiDifficulty;
use mahjong_core::{MatchMode, PresetWallProvider, Seat};
use mahjong_server::llm::BanterOutput;
use mahjong_server::pacing::PacingMode;
use mahjong_server::persona::PersonaMood;
use mahjong_server::protocol::{ClientMessage, SeatingRule, ServerMessage, TablePace, TablePhase};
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
async fn real_ws_table_chat_sanitizes_broadcasts_rejects_cooldown_and_triggers_ai_reply() {
    let temp = TempDirGuard::new("majjj_ws_table_chat");
    let llm = ScriptedLlmClient::with_banter_fn(|req| {
        if req.user_prompt.contains("牌友接茬判断") {
            return Ok(BanterOutput::silent(PersonaMood::Deadpan));
        }
        Ok(BanterOutput::spoken(PersonaMood::Mocking, "别急，慢慢摸！"))
    });

    let server = ServerConfig::default()
        .with_bind(IpAddr::V4(Ipv4Addr::LOCALHOST))
        .with_port(0)
        .with_data_dir(temp.path())
        .with_llm_client(llm.clone())
        .spawn_with_options(
            TableOptions::with_wall_factory(15604, no_reaction_factory())
                .with_pacing(PacingMode::Immediate),
        )
        .await
        .expect("spawn ws table chat server");

    let mut east = connect_and_hello(server.addr(), "ws-tc-e1", "小王").await;
    let mut south = connect_and_hello(server.addr(), "ws-tc-s1", "小李").await;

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

    // Lobby rejection without disconnecting.
    send_msg(
        &mut east,
        &ClientMessage::SendTableChat {
            text: "还没开局呢".to_string(),
        },
    )
    .await;
    loop {
        match recv_msg(&mut east).await {
            ServerMessage::ActionRejected { .. } => break,
            ServerMessage::LobbyUpdated { .. } | ServerMessage::ServerPing { .. } => {}
            other => panic!("expected ActionRejected in Lobby, got {other:?}"),
        }
    }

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

    // Send multi-line human TableChat over real WS.
    send_msg(
        &mut east,
        &ClientMessage::SendTableChat {
            text: "  今天谁敢\n放我胡？  ".to_string(),
        },
    )
    .await;

    let mut east_saw_broadcast = false;
    let mut east_saw_ai_reply = false;
    while !(east_saw_broadcast && east_saw_ai_reply) {
        match recv_msg(&mut east).await {
            ServerMessage::TableChatBroadcast { seat, text } => {
                assert_eq!(seat, Seat::East);
                assert_eq!(text, "今天谁敢 放我胡？");
                east_saw_broadcast = true;
            }
            ServerMessage::TableBanter {
                seat,
                text,
                reply_to_seat: Some(Seat::East),
                ..
            } => {
                assert!(matches!(seat, Seat::West | Seat::North));
                assert_eq!(text, "别急，慢慢摸！");
                east_saw_ai_reply = true;
            }
            ServerMessage::TableBanter { .. }
            | ServerMessage::PersonaMoodUpdated { .. }
            | ServerMessage::TableBanterAudioReady { .. }
            | ServerMessage::TableBanterAudioFallback { .. }
            | ServerMessage::TtsStatusNotice { .. }
            | ServerMessage::LobbyUpdated { .. }
            | ServerMessage::ServerPing { .. } => {}
            other => panic!("unexpected WS message for east: {other:?}"),
        }
    }

    // Peer (South) must also receive the sanitized TableChatBroadcast.
    loop {
        match recv_msg(&mut south).await {
            ServerMessage::TableChatBroadcast { seat, text } => {
                assert_eq!(seat, Seat::East);
                assert_eq!(text, "今天谁敢 放我胡？");
                break;
            }
            ServerMessage::TableBanter { .. }
            | ServerMessage::PersonaMoodUpdated { .. }
            | ServerMessage::TableBanterAudioReady { .. }
            | ServerMessage::TableBanterAudioFallback { .. }
            | ServerMessage::TtsStatusNotice { .. }
            | ServerMessage::LobbyUpdated { .. }
            | ServerMessage::ServerPing { .. } => {}
            other => panic!("unexpected WS message for south: {other:?}"),
        }
    }

    // Immediate second message hits 4s cooldown -> ActionRejected.
    send_msg(
        &mut east,
        &ClientMessage::SendTableChat {
            text: "连发第二句".to_string(),
        },
    )
    .await;
    loop {
        match recv_msg(&mut east).await {
            ServerMessage::ActionRejected { reason, .. } => {
                assert!(reason.contains("冷却"), "unexpected reason: {reason}");
                break;
            }
            ServerMessage::TableBanter { .. }
            | ServerMessage::PersonaMoodUpdated { .. }
            | ServerMessage::TableBanterAudioReady { .. }
            | ServerMessage::TableBanterAudioFallback { .. }
            | ServerMessage::ServerPing { .. } => {}
            other => panic!("expected cooldown ActionRejected, got {other:?}"),
        }
    }

    server.shutdown().await;
}
