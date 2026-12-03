//! Offline single-binary embedding gate for the 7 built-in `VoicePack` (`角色语音包`) assets.
//!
//! Verifies that `rust-embed` (`EmbeddedStaticAssets`) compiles and serves every canonical
//! VoicePack's `manifest.json` (valid JSON, asymmetric ADR-0022 contract: 47 slots incl. required
//! `baoting` for the 2 human packs and 46 base slots with optional `baoting` for the 5 AI packs,
//! non-overlapping bounds) and `sprite.m4a` (`audio/mp4`, valid MP4 header, total <= 2.0 MiB budget),
//! and returns `None` (HTTP 404, never SPA `index.html`) for unknown VoicePack paths.

use std::collections::HashSet;

use mahjong_server::persona::{PersonaId, HUMAN_VOICE_PACK_IDS};
use mahjong_server::static_assets::{EmbeddedStaticAssets, StaticAssetError, StaticAssetSource};

const MAX_TOTAL_M4A_BYTES: usize = 2 * 1024 * 1024; // 2.0 MiB budget ceiling

const VOICE_PACK_SCHEMA_TS: &str = include_str!("../../../web/src/lib/audio/voicePackSchema.ts");

fn canonical_voice_slots_from_schema() -> Vec<&'static str> {
    let (_, after_marker) = VOICE_PACK_SCHEMA_TS
        .split_once("export const VOICE_SLOT_SPEECH_TEXT:")
        .expect("VOICE_SLOT_SPEECH_TEXT declaration in voicePackSchema.ts");
    let (_, body) = after_marker
        .split_once('{')
        .expect("opening brace for VOICE_SLOT_SPEECH_TEXT");
    let (entries, _) = body
        .split_once("};")
        .expect("closing brace for VOICE_SLOT_SPEECH_TEXT");

    let slots: Vec<&'static str> = entries
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("//") {
                return None;
            }
            let (key, rest) = trimmed.split_once(':')?;
            if rest.trim_start().starts_with('"') {
                Some(key.trim())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(
        slots.len(),
        47,
        "voicePackSchema.ts must define 47 canonical slots"
    );
    slots
}

fn human_only_voice_slots_from_schema() -> Vec<&'static str> {
    let (_, after_marker) = VOICE_PACK_SCHEMA_TS
        .split_once("export const HUMAN_ONLY_VOICE_SLOTS")
        .expect("HUMAN_ONLY_VOICE_SLOTS declaration in voicePackSchema.ts");
    let (_, after_open) = after_marker
        .split_once('[')
        .expect("opening bracket for HUMAN_ONLY_VOICE_SLOTS");
    let (entries, after_close) = after_open
        .split_once(']')
        .expect("closing bracket for HUMAN_ONLY_VOICE_SLOTS");
    assert!(
        after_close.trim_start().starts_with("as const;"),
        "HUMAN_ONLY_VOICE_SLOTS must end with `as const;` in voicePackSchema.ts"
    );

    let mut slots = Vec::new();
    for line in entries.lines() {
        let code = line.split_once("//").map_or(line, |(before, _)| before);
        let mut rest = code;
        while let Some((_, after_open_quote)) = rest.split_once('"') {
            let (slot, after_close_quote) = after_open_quote
                .split_once('"')
                .expect("closing quote in HUMAN_ONLY_VOICE_SLOTS");
            assert!(
                !slot.is_empty()
                    && slot
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'),
                "invalid slot identifier '{slot}' in HUMAN_ONLY_VOICE_SLOTS"
            );
            slots.push(slot);
            rest = after_close_quote;
        }
    }
    assert!(
        !slots.is_empty(),
        "HUMAN_ONLY_VOICE_SLOTS in voicePackSchema.ts must not be empty"
    );
    slots
}

fn all_canonical_voice_pack_ids() -> Vec<&'static str> {
    let mut ids: Vec<&'static str> = PersonaId::ALL
        .iter()
        .map(|persona| persona.voice_pack_id())
        .collect();
    ids.extend(HUMAN_VOICE_PACK_IDS);
    ids
}

#[test]
fn embedded_assets_serve_all_seven_voice_packs_within_budget_and_404_unknown() {
    let assets = EmbeddedStaticAssets;
    let pack_ids = all_canonical_voice_pack_ids();
    assert_eq!(pack_ids.len(), 7);
    let canonical_slots = canonical_voice_slots_from_schema();
    let human_only_slots = human_only_voice_slots_from_schema();
    let canonical_set: HashSet<&str> = canonical_slots.iter().copied().collect();
    let human_only_set: HashSet<&str> = human_only_slots.iter().copied().collect();
    for &slot in &human_only_slots {
        assert!(
            canonical_set.contains(slot),
            "HUMAN_ONLY_VOICE_SLOTS entry '{slot}' must exist in VOICE_SLOT_SPEECH_TEXT"
        );
    }

    let mut total_m4a_bytes = 0usize;

    for pack_id in pack_ids {
        let manifest_uri = format!("/assets/vo/{pack_id}/manifest.json");
        let manifest_asset = assets
            .resolve(&manifest_uri)
            .expect("resolve manifest path")
            .unwrap_or_else(|| {
                panic!(
                    "missing embedded VoicePack manifest {manifest_uri}; run `npm --prefix web run build` first"
                )
            });
        assert_eq!(
            manifest_asset.content_type,
            "application/json; charset=utf-8"
        );
        assert_eq!(manifest_asset.cache_control, "no-cache");

        let manifest: serde_json::Value = serde_json::from_slice(&manifest_asset.bytes)
            .unwrap_or_else(|err| panic!("invalid JSON in {manifest_uri}: {err}"));
        assert_eq!(manifest["pack_id"].as_str(), Some(pack_id));
        assert_eq!(manifest["version"].as_u64(), Some(1));
        assert_eq!(manifest["audio"].as_str(), Some("sprite.m4a"));
        assert_eq!(manifest["sample_rate"].as_u64(), Some(24000));

        let duration = manifest["duration"]
            .as_f64()
            .expect("manifest duration must be finite float");
        assert!(duration > 0.0, "{pack_id} duration must be positive");

        let sprites = manifest["sprites"]
            .as_object()
            .expect("manifest sprites must be a JSON object");
        let is_human_pack = HUMAN_VOICE_PACK_IDS.contains(&pack_id);

        for key in sprites.keys() {
            assert!(
                canonical_set.contains(key.as_str()),
                "{pack_id} contains unexpected extra slot '{key}'"
            );
        }

        let mut slices = Vec::with_capacity(sprites.len());
        for &slot in &canonical_slots {
            let Some(raw_pair) = sprites.get(slot) else {
                assert!(
                    !is_human_pack && human_only_set.contains(slot),
                    "{pack_id} missing required canonical slot '{slot}'"
                );
                continue;
            };
            let pair = raw_pair
                .as_array()
                .unwrap_or_else(|| panic!("{pack_id}:{slot} must be [start, duration] array"));
            assert_eq!(pair.len(), 2, "{pack_id}:{slot} must be [start, duration]");
            let start = pair[0].as_f64().expect("start float");
            let dur = pair[1].as_f64().expect("duration float");
            assert!(
                start >= 0.0 && dur > 0.0,
                "{pack_id}:{slot} invalid slice [{start}, {dur}]"
            );
            assert!(
                start + dur <= duration + 0.001,
                "{pack_id}:{slot} end ({}) exceeds manifest duration ({duration})",
                start + dur
            );
            slices.push((slot, start, dur));
        }

        slices.sort_by(|a, b| a.1.total_cmp(&b.1));
        for pair in slices.windows(2) {
            let (prev_slot, prev_start, prev_dur) = pair[0];
            let (next_slot, next_start, _) = pair[1];
            assert!(
                next_start >= prev_start + prev_dur - 1e-6,
                "{pack_id}: slot '{next_slot}' ({next_start}) overlaps '{prev_slot}' ({})",
                prev_start + prev_dur
            );
        }

        let sprite_uri = format!("/assets/vo/{pack_id}/sprite.m4a");
        let sprite_asset = assets
            .resolve(&sprite_uri)
            .expect("resolve sprite path")
            .unwrap_or_else(|| panic!("missing embedded VoicePack audio {sprite_uri}"));
        assert_eq!(sprite_asset.content_type, "audio/mp4");
        assert!(
            sprite_asset.bytes.len() > 1024,
            "{sprite_uri} must be non-empty audio"
        );
        assert_eq!(
            &sprite_asset.bytes[4..8],
            b"ftyp",
            "{sprite_uri} must start with valid MP4 ftyp box"
        );
        total_m4a_bytes += sprite_asset.bytes.len();
    }

    assert!(
        total_m4a_bytes <= MAX_TOTAL_M4A_BYTES,
        "embedded 7-pack VoicePack total {total_m4a_bytes} bytes exceeds 2.0 MiB budget ({MAX_TOTAL_M4A_BYTES} bytes)"
    );

    // Non-existent VoicePack routes under /assets/vo/ must return None (404), never SPA fallback HTML.
    assert!(assets
        .resolve("/assets/vo/nonexistent/manifest.json")
        .expect("resolve nonexistent manifest")
        .is_none());
    assert!(assets
        .resolve("/assets/vo/nonexistent/sprite.m4a")
        .expect("resolve nonexistent sprite")
        .is_none());

    // Traversal attempts under /assets/vo/ must be rejected.
    assert!(matches!(
        assets.resolve("/assets/vo/../index.html"),
        Err(StaticAssetError::InvalidPath)
    ));
}
