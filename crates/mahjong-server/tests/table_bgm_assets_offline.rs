//! Offline single-binary embedding gate for `TableBgm` (`牌桌配乐`) assets (ADR-0018).
//!
//! Verifies that `rust-embed` (`EmbeddedStaticAssets`) compiles and serves `manifest.json`
//! and both seamless-loop `.m4a` tracks (`audio/mp4`, valid MP4 `ftyp` header, <= 2.5 MiB each,
//! <= 5.0 MiB total), and returns `None` (HTTP 404, never SPA `index.html`) for unknown paths.

use mahjong_server::static_assets::{EmbeddedStaticAssets, StaticAssetError, StaticAssetSource};

const MAX_BGM_TRACK_BYTES: usize = 2_621_440; // 2.5 MiB per ADR-0018
const MAX_BGM_TOTAL_BYTES: usize = 5 * 1024 * 1024; // 5.0 MiB total per ADR-0018
const BGM_SCHEMA_TS: &str = include_str!("../../../web/src/lib/audio/bgmSchema.ts");

fn canonical_bgm_track_ids_from_schema() -> Vec<&'static str> {
    let (_, after_marker) = BGM_SCHEMA_TS
        .split_once("export const BGM_TRACK_IDS")
        .expect("BGM_TRACK_IDS declaration in bgmSchema.ts");
    let (_, body) = after_marker
        .split_once('[')
        .expect("opening bracket for BGM_TRACK_IDS");
    let (entries, _) = body
        .split_once("] as const;")
        .expect("closing bracket for BGM_TRACK_IDS");

    let ids: Vec<&'static str> = entries
        .split(',')
        .filter_map(|raw| {
            let trimmed = raw.trim();
            trimmed.strip_prefix('"')?.strip_suffix('"')
        })
        .collect();
    assert!(
        !ids.is_empty(),
        "bgmSchema.ts must define at least one canonical TableBgm track id"
    );
    ids
}

#[test]
fn embedded_assets_serve_all_table_bgm_tracks_within_budget_and_404_unknown() {
    let assets = EmbeddedStaticAssets;
    let canonical_ids = canonical_bgm_track_ids_from_schema();

    let manifest_asset = assets
        .resolve("/assets/bgm/manifest.json")
        .expect("resolve TableBgm manifest path")
        .expect(
            "missing embedded /assets/bgm/manifest.json; run `npm --prefix web run build` first",
        );
    assert_eq!(
        manifest_asset.content_type,
        "application/json; charset=utf-8"
    );
    assert_eq!(manifest_asset.cache_control, "no-cache");

    let manifest: serde_json::Value = serde_json::from_slice(&manifest_asset.bytes)
        .expect("valid JSON in /assets/bgm/manifest.json");
    let default_track_id = manifest["defaultTrackId"]
        .as_str()
        .expect("defaultTrackId string");
    assert!(
        canonical_ids.contains(&default_track_id),
        "defaultTrackId '{default_track_id}' must be canonical"
    );

    let tracks = manifest["tracks"]
        .as_array()
        .expect("tracks array in /assets/bgm/manifest.json");
    let mut total_m4a_bytes = 0usize;

    for track_id in &canonical_ids {
        let entry = tracks
            .iter()
            .find(|t| t["id"].as_str() == Some(*track_id))
            .unwrap_or_else(|| panic!("missing canonical TableBgm track '{track_id}' in manifest"));
        assert_eq!(
            entry["loop"].as_bool(),
            Some(true),
            "TableBgm track '{track_id}' must set loop: true"
        );
        let file = entry["file"]
            .as_str()
            .unwrap_or_else(|| panic!("missing file for TableBgm track '{track_id}'"));
        assert!(file.ends_with(".m4a"), "TableBgm file must be .m4a: {file}");

        let uri = format!("/assets/bgm/{file}");
        let audio = assets
            .resolve(&uri)
            .expect("resolve TableBgm audio path")
            .unwrap_or_else(|| panic!("missing embedded TableBgm audio {uri}"));
        assert_eq!(audio.content_type, "audio/mp4");
        assert!(audio.bytes.len() > 1024, "{uri} must be non-empty audio");
        assert!(
            audio.bytes.len() <= MAX_BGM_TRACK_BYTES,
            "{uri} size {} exceeds 2.5 MiB budget",
            audio.bytes.len()
        );
        assert_eq!(
            &audio.bytes[4..8],
            b"ftyp",
            "{uri} must start with valid MP4 ftyp box"
        );
        if let Some(expected_bytes) = entry["sizeBytes"].as_u64() {
            assert_eq!(
                audio.bytes.len() as u64,
                expected_bytes,
                "{uri} embedded byte size mismatch with manifest sizeBytes"
            );
        }
        total_m4a_bytes += audio.bytes.len();
    }

    assert!(
        total_m4a_bytes <= MAX_BGM_TOTAL_BYTES,
        "embedded TableBgm total {total_m4a_bytes} bytes exceeds 5.0 MiB budget"
    );

    // Non-existent TableBgm routes under /assets/bgm/ must return None (404), never SPA fallback HTML.
    assert!(assets
        .resolve("/assets/bgm/nonexistent.m4a")
        .expect("resolve nonexistent bgm track")
        .is_none());

    // Traversal attempts under /assets/bgm/ must be rejected.
    assert!(matches!(
        assets.resolve("/assets/bgm/../index.html"),
        Err(StaticAssetError::InvalidPath)
    ));
}
