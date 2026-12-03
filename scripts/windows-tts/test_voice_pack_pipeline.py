"""Offline pure-stdlib unit & contract tests for the 1.7B VoicePack batch pipeline."""

from __future__ import annotations

import json
import math
import pathlib
import re
import struct
import sys
import tempfile
import unicodedata
import unittest
import wave
from typing import Any, Dict, List, Tuple

THIS_DIR = pathlib.Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parent.parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

import generate_voice_packs as gvp  # noqa: E402


def _make_sine_pcm16(
    duration_sec: float,
    *,
    freq_hz: float = 440.0,
    amplitude: float = 0.5,
    sample_rate: int = 24000,
) -> bytes:
    total = int(round(duration_sec * sample_rate))
    samples = [
        int(round(max(-1.0, min(1.0, amplitude * math.sin(2.0 * math.pi * freq_hz * i / sample_rate))) * 32767.0))
        for i in range(total)
    ]
    return struct.pack(f"<{len(samples)}h", *samples)


def _pcm16_rms_dbfs(pcm16_bytes: bytes) -> float:
    count = len(pcm16_bytes) // 2
    if count == 0:
        return -120.0
    samples = struct.unpack(f"<{count}h", pcm16_bytes)
    mean_sq = sum((s / 32767.0) ** 2 for s in samples) / count
    if mean_sq <= 1e-12:
        return -120.0
    return 10.0 * math.log10(mean_sq)


def _pcm16_peak_dbfs(pcm16_bytes: bytes) -> float:
    count = len(pcm16_bytes) // 2
    if count == 0:
        return -120.0
    samples = struct.unpack(f"<{count}h", pcm16_bytes)
    peak = max(abs(s) / 32767.0 for s in samples)
    if peak <= 1e-12:
        return -120.0
    return 20.0 * math.log10(peak)


def _parse_ts_slot_texts(schema_path: pathlib.Path) -> Dict[str, str]:
    """Independent source of truth parsed from web/src/lib/audio/voicePackSchema.ts."""
    src = schema_path.read_text(encoding="utf-8")
    match = re.search(
        r"export const VOICE_SLOT_SPEECH_TEXT:\s*Record<VoiceSlotId,\s*string>\s*=\s*\{(.*?)\};",
        src,
        re.DOTALL,
    )
    if not match:
        raise AssertionError("Failed to locate VOICE_SLOT_SPEECH_TEXT in voicePackSchema.ts")
    body = match.group(1)
    pairs = re.findall(r'([a-z0-9_]+)\s*:\s*"([^"]+)"', body)
    return dict(pairs)


def _fake_m4a_encoder(wav_path: pathlib.Path, m4a_path: pathlib.Path, bitrate_bps: int) -> None:
    """Deterministic fake AAC encoder writing a valid minimal MP4 ftyp header + PCM payload."""
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        pcm_bytes = wf.readframes(frames)
    header = struct.pack(">I4s4sI", 20, b"ftyp", b"M4A ", 0) + b"M4A "
    meta = f"FAKE_M4A:frames={frames}:rate={rate}:bitrate={bitrate_bps}\n".encode("ascii")
    m4a_path.write_bytes(header + meta + pcm_bytes)


def _fake_m4a_decoder(m4a_path: pathlib.Path, sample_rate: int) -> bytes:
    """Matching fake decoder recovering raw PCM16 bytes written by `_fake_m4a_encoder`."""
    raw = m4a_path.read_bytes()
    marker = b"FAKE_M4A:"
    idx = raw.index(marker)
    nl = raw.index(b"\n", idx)
    header_line = raw[idx:nl].decode("ascii")
    assert f"rate={sample_rate}" in header_line, f"unexpected rate in {header_line}"
    return raw[nl + 1 :]


class CanonicalSchemaParityTests(unittest.TestCase):
    def test_pack_specs_match_personas_json_and_17b_models(self) -> None:
        personas_json = json.loads(
            (THIS_DIR / "server" / "personas.json").read_text(encoding="utf-8")
        )
        expected_ai_speakers = {
            entry["voice_pack_id"]: entry["speaker"]
            for entry in personas_json["personas"].values()
        }

        pack_ids = [spec.pack_id for spec in gvp.CANONICAL_PACK_SPECS]
        self.assertEqual(
            pack_ids,
            [
                "quick_hothead",
                "tea_sarcasm",
                "stubborn_blamer",
                "chaos_instigator",
                "tilted_master",
                "human_male",
                "human_female",
            ],
        )

        for spec in gvp.CANONICAL_PACK_SPECS:
            if spec.kind == "ai":
                self.assertEqual(spec.model_repo, gvp.MODEL_17B_CUSTOM_VOICE)
                self.assertEqual(spec.speaker, expected_ai_speakers[spec.pack_id])
                self.assertTrue(spec.export_reference_clip)
            else:
                self.assertEqual(spec.kind, "human")
                self.assertEqual(spec.model_repo, gvp.MODEL_17B_VOICE_DESIGN)
                self.assertIsNone(spec.speaker)
                self.assertTrue(spec.voice_design_instruct.strip())
                self.assertFalse(spec.export_reference_clip)

    def test_47_canonical_slots_match_voice_pack_schema_ts_with_human_only_baoting(self) -> None:
        schema_path = REPO_ROOT / "web" / "src" / "lib" / "audio" / "voicePackSchema.ts"
        ts_slots = _parse_ts_slot_texts(schema_path)
        self.assertEqual(len(ts_slots), 47)
        self.assertEqual(len(gvp.CANONICAL_SLOTS), 47)

        py_slots = {slot.slot_id: slot.text for slot in gvp.CANONICAL_SLOTS}
        self.assertEqual(py_slots, ts_slots)
        self.assertEqual(py_slots["baoting"], "听！")

        baoting_spec = gvp.CANONICAL_SLOTS_BY_ID["baoting"]
        self.assertTrue(baoting_spec.human_only)
        self.assertEqual(baoting_spec.category, "action")
        self.assertEqual(
            baoting_spec.effective_synth_text,
            unicodedata.normalize("NFC", "t\u00ecng！"),
        )

        for pack in gvp.CANONICAL_PACK_SPECS:
            pack_slot_ids = [s.slot_id for s in gvp.slots_for_pack(pack)]
            if pack.kind == "ai":
                self.assertEqual(len(pack_slot_ids), 46)
                self.assertNotIn("baoting", pack_slot_ids)
            else:
                self.assertEqual(len(pack_slot_ids), 47)
                self.assertIn("baoting", pack_slot_ids)


class AudioProcessingTests(unittest.TestCase):
    def test_trim_silence_removes_leading_and_trailing_silence(self) -> None:
        sr = 24000
        lead_silence = b"\x00\x00" * int(sr * 0.40)
        tone = _make_sine_pcm16(0.30, freq_hz=440.0, amplitude=0.45, sample_rate=sr)
        trail_silence = b"\x00\x00" * int(sr * 0.50)

        trimmed = gvp.trim_silence(lead_silence + tone + trail_silence, sample_rate=sr)
        trimmed_sec = (len(trimmed) // 2) / sr

        # Original was 1.20s, speech was 0.30s; trimmed should be ~0.34s (speech + small head/tail pad)
        self.assertGreaterEqual(trimmed_sec, 0.29)
        self.assertLess(trimmed_sec, 0.45)

    def test_normalize_loudness_equalizes_rms_and_respects_peak_ceiling(self) -> None:
        quiet = _make_sine_pcm16(0.25, freq_hz=500.0, amplitude=0.05)
        loud = _make_sine_pcm16(0.25, freq_hz=500.0, amplitude=0.95)

        norm_quiet = gvp.normalize_loudness(quiet, target_dbfs=-16.0, peak_limit_dbfs=-1.5)
        norm_loud = gvp.normalize_loudness(loud, target_dbfs=-16.0, peak_limit_dbfs=-1.5)

        self.assertAlmostEqual(_pcm16_rms_dbfs(norm_quiet), -16.0, delta=0.6)
        self.assertAlmostEqual(_pcm16_rms_dbfs(norm_loud), -16.0, delta=0.6)
        self.assertLessEqual(_pcm16_peak_dbfs(norm_quiet), -1.4)
        self.assertLessEqual(_pcm16_peak_dbfs(norm_loud), -1.4)

    def test_stitch_audio_sprite_produces_non_overlapping_slices_within_duration(self) -> None:
        clips = [
            ("m1", _make_sine_pcm16(0.20, freq_hz=330.0)),
            ("pong", _make_sine_pcm16(0.35, freq_hz=440.0)),
            ("emote_hurry_up", _make_sine_pcm16(0.50, freq_hz=550.0)),
        ]
        master_pcm, sprites, total_dur = gvp.stitch_audio_sprite(
            clips, sample_rate=24000, gap_sec=0.08, tail_pad_sec=0.06
        )

        self.assertGreater(len(master_pcm), 0)
        self.assertEqual(set(sprites.keys()), {"m1", "pong", "emote_hurry_up"})
        ordered = sorted(sprites.values(), key=lambda pair: pair[0])
        for idx, (start, dur) in enumerate(ordered):
            self.assertGreaterEqual(start, 0.0)
            self.assertGreater(dur, 0.0)
            self.assertLessEqual(start + dur, total_dur + 1e-4)
            if idx > 0:
                prev_start, prev_dur = ordered[idx - 1]
                self.assertGreaterEqual(start, prev_start + prev_dur + 0.07)


class BatchPipelineEndToEndTests(unittest.TestCase):
    def test_dry_run_single_and_all_packs_with_ref_clips_and_idempotent_rerun(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            out_dir = root / "vo"
            voices_dir = root / "voices"

            # 1. Single-pack run
            single_results = gvp.generate_voice_packs(
                pack_ids=["quick_hothead"],
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=gvp.DryRunSynthesizer(),
                encoder=_fake_m4a_encoder,
                bitrate_bps=24000,
            )
            self.assertEqual([r.pack_id for r in single_results], ["quick_hothead"])
            self.assertTrue((out_dir / "quick_hothead" / "sprite.m4a").is_file())
            self.assertTrue((out_dir / "quick_hothead" / "manifest.json").is_file())
            self.assertTrue((voices_dir / "quick_hothead_ref.wav").is_file())
            self.assertTrue((voices_dir / "quick_hothead_ref.txt").is_file())

            first_manifest_text = (out_dir / "quick_hothead" / "manifest.json").read_text(encoding="utf-8")

            # 2. All-7-packs idempotent rerun
            all_results = gvp.generate_voice_packs(
                pack_ids=None,
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=gvp.DryRunSynthesizer(),
                encoder=_fake_m4a_encoder,
                bitrate_bps=24000,
            )
            self.assertEqual(len(all_results), 7)

            # Rerun for quick_hothead produced identical deterministic manifest
            second_manifest_text = (out_dir / "quick_hothead" / "manifest.json").read_text(encoding="utf-8")
            self.assertEqual(first_manifest_text, second_manifest_text)

            # Verify every pack's manifest & reference clip contract (asymmetric 46 AI / 47 human)
            for spec in gvp.CANONICAL_PACK_SPECS:
                expected_slot_ids = [s.slot_id for s in gvp.slots_for_pack(spec)]
                pack_dir = out_dir / spec.pack_id
                manifest_path = pack_dir / "manifest.json"
                sprite_path = pack_dir / "sprite.m4a"
                self.assertTrue(manifest_path.is_file(), f"missing {manifest_path}")
                self.assertTrue(sprite_path.is_file(), f"missing {sprite_path}")
                self.assertGreater(sprite_path.stat().st_size, 16)

                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                self.assertEqual(manifest["pack_id"], spec.pack_id)
                self.assertEqual(manifest["version"], 1)
                self.assertEqual(manifest["audio"], "sprite.m4a")
                self.assertEqual(manifest["sample_rate"], 24000)
                self.assertGreater(manifest["duration"], 0.0)
                self.assertEqual(list(manifest["sprites"].keys()), expected_slot_ids)
                if spec.kind == "ai":
                    self.assertNotIn("baoting", manifest["sprites"])
                else:
                    self.assertIn("baoting", manifest["sprites"])

                # Verify non-overlapping bounds
                slices = list(manifest["sprites"].values())
                for idx, (start, dur) in enumerate(slices):
                    self.assertGreaterEqual(start, 0.0)
                    self.assertGreater(dur, 0.0)
                    self.assertLessEqual(start + dur, manifest["duration"] + 1e-3)
                    if idx > 0:
                        prev_start, prev_dur = slices[idx - 1]
                        self.assertGreaterEqual(start, prev_start + prev_dur)

                ref_wav = voices_dir / f"{spec.pack_id}_ref.wav"
                if spec.export_reference_clip:
                    self.assertTrue(ref_wav.is_file(), f"missing AI reference clip {ref_wav}")
                    with wave.open(str(ref_wav), "rb") as wf:
                        self.assertEqual(wf.getnchannels(), 1)
                        self.assertEqual(wf.getsampwidth(), 2)
                        self.assertEqual(wf.getframerate(), 24000)
                        self.assertGreater(wf.getnframes(), 2400)
                else:
                    self.assertFalse(ref_wav.exists(), f"human pack should not export AI ref clip: {ref_wav}")

    def test_unknown_pack_id_raises_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            with self.assertRaises(ValueError):
                gvp.generate_voice_packs(
                    pack_ids=["nonexistent_pack"],
                    output_dir=root / "vo",
                    voices_dir=root / "voices",
                    synthesizer=gvp.DryRunSynthesizer(),
                    encoder=_fake_m4a_encoder,
                )

    def test_qwen3_17b_synthesizer_routes_ai_to_custom_voice_and_human_to_voice_design(self) -> None:
        loaded_models: List[Tuple[str, Dict[str, Any]]] = []
        calls: List[Tuple[str, Dict[str, Any]]] = []

        class FakeCuda:
            @staticmethod
            def is_available() -> bool:
                return True

            @staticmethod
            def empty_cache() -> None:
                pass

        class FakeTorch:
            bfloat16 = "bf16"
            cuda = FakeCuda()

        class FakeModel:
            def __init__(self, repo: str) -> None:
                self.repo = repo

            def generate_custom_voice(self, **kwargs: Any) -> Tuple[List[List[float]], int]:
                calls.append(("custom_voice", kwargs))
                return ([[0.25] * 2400], 24000)

            def generate_voice_design(self, **kwargs: Any) -> Tuple[List[List[float]], int]:
                calls.append(("voice_design", kwargs))
                return ([[0.20] * 2400], 24000)

        def fake_loader(repo: str, **kwargs: Any) -> FakeModel:
            loaded_models.append((repo, kwargs))
            return FakeModel(repo)

        synth = gvp.Qwen3Offline17BSynthesizer(
            torch_module=FakeTorch(),
            model_loader=fake_loader,
        )

        ai_spec = gvp.PACK_SPECS_BY_ID["quick_hothead"]
        human_spec = gvp.PACK_SPECS_BY_ID["human_female"]

        ai_pcm, ai_sr = synth.synthesize_slot(ai_spec, gvp.CANONICAL_SLOTS[0])
        human_pcm, human_sr = synth.synthesize_slot(human_spec, gvp.CANONICAL_SLOTS[0])
        baoting_pcm, baoting_sr = synth.synthesize_slot(
            human_spec, gvp.CANONICAL_SLOTS_BY_ID["baoting"]
        )

        self.assertEqual(ai_sr, 24000)
        self.assertEqual(human_sr, 24000)
        self.assertEqual(baoting_sr, 24000)
        self.assertEqual(len(ai_pcm), 2400 * 2)
        self.assertEqual(len(human_pcm), 2400 * 2)
        self.assertEqual(len(baoting_pcm), 2400 * 2)

        self.assertEqual(loaded_models[0][0], gvp.MODEL_17B_CUSTOM_VOICE)
        self.assertEqual(loaded_models[0][1]["attn_implementation"], "sdpa")
        self.assertEqual(loaded_models[0][1]["dtype"], "bf16")

        self.assertEqual(loaded_models[1][0], gvp.MODEL_17B_VOICE_DESIGN)
        self.assertEqual(loaded_models[1][1]["attn_implementation"], "sdpa")
        self.assertEqual(loaded_models[1][1]["dtype"], "bf16")

        self.assertEqual(calls[0][0], "custom_voice")
        self.assertEqual(calls[0][1]["speaker"], "Eric")
        self.assertEqual(calls[0][1]["text"], "一万")
        self.assertEqual(calls[0][1]["max_new_tokens"], gvp.SLOT_MAX_NEW_TOKENS["tile"])
        self.assertEqual(calls[1][0], "voice_design")
        self.assertEqual(calls[1][1]["text"], "一万")
        self.assertEqual(calls[1][1]["max_new_tokens"], gvp.SLOT_MAX_NEW_TOKENS["tile"])
        self.assertIn("女声", calls[1][1]["instruct"])

        # Human baoting slot explicitly passes 4th-tone NFC `tìng！` to Qwen3 VoiceDesign
        self.assertEqual(calls[2][0], "voice_design")
        self.assertEqual(calls[2][1]["text"], unicodedata.normalize("NFC", "t\u00ecng！"))
        self.assertEqual(calls[2][1]["max_new_tokens"], gvp.SLOT_MAX_NEW_TOKENS["action"])
        self.assertIn("女声", calls[2][1]["instruct"])

    def test_human_only_generation_and_incremental_baoting_patch_preserve_existing_slices_and_ai_packs(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            out_dir = root / "vo"
            voices_dir = root / "voices"

            # Seed an existing 46-slot AI pack and a legacy 46-slot human pack (before baoting existed)
            base_slots = [s for s in gvp.CANONICAL_SLOTS if not s.human_only]
            dry = gvp.DryRunSynthesizer()
            for pid in ("quick_hothead", "human_male"):
                spec = gvp.PACK_SPECS_BY_ID[pid]
                clips = []
                for slot in base_slots:
                    raw_pcm, _ = dry.synthesize_slot(spec, slot)
                    clips.append(
                        (
                            slot.slot_id,
                            gvp.normalize_loudness(gvp.trim_silence(raw_pcm, sample_rate=24000)),
                        )
                    )
                master_pcm, sprites, total_dur = gvp.stitch_audio_sprite(clips, sample_rate=24000)
                pack_dir = out_dir / pid
                pack_dir.mkdir(parents=True, exist_ok=True)
                wav_tmp = root / f"{pid}_seed.wav"
                wav_tmp.write_bytes(gvp.encode_wav_pcm16(master_pcm, sample_rate=24000))
                _fake_m4a_encoder(wav_tmp, pack_dir / "sprite.m4a", 24000)
                (pack_dir / "manifest.json").write_text(
                    json.dumps(
                        {
                            "pack_id": pid,
                            "version": 1,
                            "audio": "sprite.m4a",
                            "sample_rate": 24000,
                            "duration": total_dur,
                            "sprites": sprites,
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                    + "\n",
                    encoding="utf-8",
                )

            ai_manifest_before = (out_dir / "quick_hothead" / "manifest.json").read_bytes()
            ai_sprite_before = (out_dir / "quick_hothead" / "sprite.m4a").read_bytes()
            human_manifest_before = json.loads(
                (out_dir / "human_male" / "manifest.json").read_text(encoding="utf-8")
            )
            human_pcm_before = _fake_m4a_decoder(out_dir / "human_male" / "sprite.m4a", 24000)

            synthesized_calls: List[Tuple[str, str]] = []

            class CountingDrySynthesizer(gvp.DryRunSynthesizer):
                def synthesize_slot(
                    self, pack: gvp.VoicePackSpec, slot: gvp.VoiceSlotSpec
                ) -> Tuple[bytes, int]:
                    synthesized_calls.append((pack.pack_id, slot.slot_id))
                    return super().synthesize_slot(pack, slot)

            # Incremental patch of `baoting` across both packs: skips AI pack, synthesizes ONLY `baoting` for human_male
            patch_results = gvp.generate_voice_packs(
                pack_ids=["quick_hothead", "human_male"],
                patch_slots=["baoting"],
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=CountingDrySynthesizer(),
                encoder=_fake_m4a_encoder,
                decoder=_fake_m4a_decoder,
                bitrate_bps=24000,
            )
            self.assertEqual([r.pack_id for r in patch_results], ["human_male"])
            self.assertEqual(synthesized_calls, [("human_male", "baoting")])

            # AI pack is completely untouched (bytes identical)
            self.assertEqual(
                (out_dir / "quick_hothead" / "manifest.json").read_bytes(),
                ai_manifest_before,
            )
            self.assertEqual(
                (out_dir / "quick_hothead" / "sprite.m4a").read_bytes(),
                ai_sprite_before,
            )

            # Human pack preserves all 46 original timestamps & PCM prefix verbatim and appends non-overlapping baoting
            patched_manifest = json.loads(
                (out_dir / "human_male" / "manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(patched_manifest["sprites"]), 47)
            for slot in base_slots:
                self.assertEqual(
                    patched_manifest["sprites"][slot.slot_id],
                    human_manifest_before["sprites"][slot.slot_id],
                )
            baoting_start, baoting_dur = patched_manifest["sprites"]["baoting"]
            max_base_end = max(
                s + d for s, d in human_manifest_before["sprites"].values()
            )
            self.assertGreaterEqual(baoting_start, max_base_end + 0.07)
            self.assertGreater(baoting_dur, 0.0)
            self.assertLessEqual(baoting_start + baoting_dur, patched_manifest["duration"] + 1e-3)

            patched_pcm = _fake_m4a_decoder(out_dir / "human_male" / "sprite.m4a", 24000)
            self.assertEqual(patched_pcm[: len(human_pcm_before)], human_pcm_before)

            # Re-patching `baoting` replaces only the appended tail slot cleanly without drifting duration or prior 46 slices
            synthesized_calls.clear()
            repatch_results = gvp.generate_voice_packs(
                pack_ids=["human_male"],
                patch_slots=["baoting"],
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=CountingDrySynthesizer(),
                encoder=_fake_m4a_encoder,
                decoder=_fake_m4a_decoder,
                bitrate_bps=24000,
            )
            self.assertEqual(len(repatch_results), 1)
            self.assertEqual(synthesized_calls, [("human_male", "baoting")])
            repatched_manifest = json.loads(
                (out_dir / "human_male" / "manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(repatched_manifest["sprites"]), 47)
            for slot in base_slots:
                self.assertEqual(
                    repatched_manifest["sprites"][slot.slot_id],
                    human_manifest_before["sprites"][slot.slot_id],
                )
            self.assertLessEqual(
                repatched_manifest["duration"],
                patched_manifest["duration"] + 0.01,
            )

    def test_interior_slot_patch_restitches_in_canonical_order_and_preserves_untouched_clips(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            out_dir = root / "vo"
            voices_dir = root / "voices"

            gvp.generate_voice_packs(
                pack_ids=["human_male"],
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=gvp.DryRunSynthesizer(),
                encoder=_fake_m4a_encoder,
                bitrate_bps=24000,
            )

            manifest_before = json.loads(
                (out_dir / "human_male" / "manifest.json").read_text(encoding="utf-8")
            )
            pcm_before = _fake_m4a_decoder(out_dir / "human_male" / "sprite.m4a", 24000)

            def _slice_pcm(pcm: bytes, sprite_entry: List[float]) -> bytes:
                start_sec, dur_sec = sprite_entry
                total_samples = len(pcm) // 2
                lo = max(0, min(total_samples, int(round(start_sec * 24000))))
                hi = max(lo + 1, min(total_samples, int(round((start_sec + dur_sec) * 24000))))
                return pcm[lo * 2 : hi * 2]

            m1_pcm_before = _slice_pcm(pcm_before, manifest_before["sprites"]["m1"])
            kong_pcm_before = _slice_pcm(pcm_before, manifest_before["sprites"]["kong"])
            pong_start_before, pong_dur_before = manifest_before["sprites"]["pong"]
            kong_start_before, kong_dur_before = manifest_before["sprites"]["kong"]

            synthesized_calls: List[Tuple[str, str]] = []

            class LongerPongSynthesizer(gvp.DryRunSynthesizer):
                def synthesize_slot(
                    self, pack: gvp.VoicePackSpec, slot: gvp.VoiceSlotSpec
                ) -> Tuple[bytes, int]:
                    synthesized_calls.append((pack.pack_id, slot.slot_id))
                    if slot.slot_id == "pong":
                        return self._tone_pcm16(0.70, 880.0, amplitude=0.40), self.sample_rate
                    return super().synthesize_slot(pack, slot)

            patch_results = gvp.generate_voice_packs(
                pack_ids=["human_male"],
                patch_slots=["pong"],
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=LongerPongSynthesizer(),
                encoder=_fake_m4a_encoder,
                decoder=_fake_m4a_decoder,
                bitrate_bps=24000,
            )

            self.assertEqual([r.pack_id for r in patch_results], ["human_male"])
            self.assertEqual(synthesized_calls, [("human_male", "pong")])

            manifest_after = json.loads(
                (out_dir / "human_male" / "manifest.json").read_text(encoding="utf-8")
            )
            pcm_after = _fake_m4a_decoder(out_dir / "human_male" / "sprite.m4a", 24000)

            expected_slot_ids = [
                s.slot_id for s in gvp.slots_for_pack(gvp.PACK_SPECS_BY_ID["human_male"])
            ]
            self.assertEqual(list(manifest_after["sprites"].keys()), expected_slot_ids)

            # Verify non-overlapping bounds with uniform gap across all 47 re-stitched slots
            ordered_slices = list(manifest_after["sprites"].values())
            for idx, (start, dur) in enumerate(ordered_slices):
                self.assertGreaterEqual(start, 0.0)
                self.assertGreater(dur, 0.0)
                self.assertLessEqual(start + dur, manifest_after["duration"] + 1e-3)
                if idx > 0:
                    prev_start, prev_dur = ordered_slices[idx - 1]
                    self.assertGreaterEqual(start, prev_start + prev_dur + 0.07)

            # Patched interior slot `pong` grew and shifted subsequent slots right
            pong_start_after, pong_dur_after = manifest_after["sprites"]["pong"]
            kong_start_after, kong_dur_after = manifest_after["sprites"]["kong"]
            self.assertAlmostEqual(pong_start_after, pong_start_before, delta=1e-3)
            self.assertGreater(pong_dur_after, pong_dur_before + 0.30)
            self.assertGreater(kong_start_after, kong_start_before + 0.30)
            self.assertAlmostEqual(kong_dur_after, kong_dur_before, delta=1e-3)

            # Untouched slots before and after `pong` retain their original audio content
            self.assertEqual(_slice_pcm(pcm_after, manifest_after["sprites"]["m1"]), m1_pcm_before)
            self.assertAlmostEqual(
                _pcm16_rms_dbfs(_slice_pcm(pcm_after, manifest_after["sprites"]["kong"])),
                _pcm16_rms_dbfs(kong_pcm_before),
                delta=0.1,
            )
            self.assertEqual(
                len(_slice_pcm(pcm_after, manifest_after["sprites"]["kong"])),
                len(kong_pcm_before),
            )

    def test_runaway_slot_duration_triggers_retry_and_keeps_shortest_clip(self) -> None:
        attempts: Dict[str, int] = {}

        class RunawayOnceSynthesizer(gvp.DryRunSynthesizer):
            def synthesize_slot(
                self, pack: gvp.VoicePackSpec, slot: gvp.VoiceSlotSpec
            ) -> Tuple[bytes, int]:
                attempts[slot.slot_id] = attempts.get(slot.slot_id, 0) + 1
                if slot.slot_id == "s4" and attempts[slot.slot_id] == 1:
                    # Simulate a 4.0s runaway hallucination on a tile slot (ceiling 2.2s)
                    return self._tone_pcm16(4.0, 320.0, amplitude=0.35), self.sample_rate
                return super().synthesize_slot(pack, slot)

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            results = gvp.generate_voice_packs(
                pack_ids=["tea_sarcasm"],
                output_dir=root / "vo",
                voices_dir=root / "voices",
                synthesizer=RunawayOnceSynthesizer(),
                encoder=_fake_m4a_encoder,
                bitrate_bps=24000,
            )
            self.assertEqual(len(results), 1)
            self.assertEqual(attempts["s4"], 2)
            manifest = json.loads((root / "vo" / "tea_sarcasm" / "manifest.json").read_text(encoding="utf-8"))
            self.assertLess(manifest["sprites"]["s4"][1], 1.0)

    def test_exported_reference_clips_load_cleanly_in_cosyvoice3_and_qwen3_base_clone(self) -> None:
        server_dir = THIS_DIR / "server"
        if str(server_dir) not in sys.path:
            sys.path.insert(0, str(server_dir))

        from backends import (  # type: ignore[import-not-found]
            BACKEND_COSYVOICE3,
            BACKEND_QWEN3_BASE_CLONE,
            create_backend,
        )
        from personas import PersonaRegistry  # type: ignore[import-not-found]

        registry = PersonaRegistry.from_file(server_dir / "personas.json")

        class FakeCuda:
            @staticmethod
            def is_available() -> bool:
                return True

            @staticmethod
            def set_per_process_memory_fraction(fraction: float, device: int = 0) -> None:
                pass

        class FakeTorch:
            bfloat16 = "bf16"
            cuda = FakeCuda()

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            out_dir = root / "vo"
            voices_dir = root / "voices"

            gvp.generate_voice_packs(
                pack_ids=None,
                output_dir=out_dir,
                voices_dir=voices_dir,
                synthesizer=gvp.DryRunSynthesizer(),
                encoder=_fake_m4a_encoder,
                bitrate_bps=24000,
            )

            cosy_refs: List[pathlib.Path] = []

            class FakeCosy:
                sample_rate = 24000

                def extract_speaker_features(self, ref_audio_path: str) -> Dict[str, str]:
                    path = pathlib.Path(ref_audio_path)
                    self.assert_exists(path)
                    cosy_refs.append(path)
                    return {"ref_audio_path": ref_audio_path}

                @staticmethod
                def assert_exists(path: pathlib.Path) -> None:
                    if not path.is_file():
                        raise FileNotFoundError(f"Missing reference audio: {path}")

            cosy_backend = create_backend(
                BACKEND_COSYVOICE3,
                registry=registry,
                voices_dir=voices_dir,
                torch_module=FakeTorch(),
                model_loader=lambda model_path, **kwargs: FakeCosy(),
            )
            cosy_backend.load()
            self.assertEqual(len(cosy_refs), 5)
            self.assertEqual(
                {p.name for p in cosy_refs},
                {f"{p.voice_pack_id}_ref.wav" for p in registry.list_personas()},
            )

            base_calls: List[Tuple[pathlib.Path, str]] = []

            class FakeBase:
                def create_voice_clone_prompt(
                    self, *, ref_audio: str, ref_text: str, x_vector_only_mode: bool
                ) -> Dict[str, Any]:
                    path = pathlib.Path(ref_audio)
                    if not path.is_file():
                        raise FileNotFoundError(f"Missing reference audio: {path}")
                    base_calls.append((path, ref_text))
                    return {"ref_audio": ref_audio, "ref_text": ref_text}

                def generate_voice_clone(
                    self, *, text: str, language: str, voice_clone_prompt: Dict[str, Any], max_new_tokens: int
                ) -> Tuple[List[List[float]], int]:
                    return ([[0.0, 0.1]], 24000)

            base_backend = create_backend(
                BACKEND_QWEN3_BASE_CLONE,
                registry=registry,
                voices_dir=voices_dir,
                torch_module=FakeTorch(),
                model_loader=lambda model_path, **kwargs: FakeBase(),
            )
            base_backend.load()
            self.assertEqual(len(base_calls), 30)
            for ref_path, ref_text in base_calls:
                self.assertTrue(ref_path.name.endswith("_ref.wav"))
                expected_txt = ref_path.with_suffix(".txt").read_text(encoding="utf-8").strip()
                self.assertEqual(ref_text, expected_txt)

    def test_resolve_local_hf_snapshot_and_bundled_ffmpeg_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo_id = "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"

            # 1. Uncached repo passes through unchanged
            self.assertEqual(
                gvp.resolve_local_hf_snapshot(repo_id, base_dir=root, env={}),
                repo_id,
            )

            # 2. Existing local directory passes through unchanged
            direct_dir = root / "direct-model"
            direct_dir.mkdir()
            self.assertEqual(
                gvp.resolve_local_hf_snapshot(str(direct_dir), base_dir=root, env={}),
                str(direct_dir),
            )

            # 3. Resolves from base_dir/cache/huggingface/hub when refs/main is present
            base_model_cache = (
                root
                / "cache"
                / "huggingface"
                / "hub"
                / "models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign"
            )
            snap_a = base_model_cache / "snapshots" / "aaa111"
            snap_b = base_model_cache / "snapshots" / "bbb222"
            snap_a.mkdir(parents=True)
            snap_b.mkdir(parents=True)
            (base_model_cache / "refs").mkdir(parents=True)
            (base_model_cache / "refs" / "main").write_text("aaa111\n", encoding="utf-8")

            self.assertEqual(
                gvp.resolve_local_hf_snapshot(repo_id, base_dir=root, env={}),
                str(snap_a),
            )

            # 4. HF_HOME takes precedence over base_dir cache
            hf_home = root / "custom-hf"
            hf_snap = (
                hf_home
                / "hub"
                / "models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign"
                / "snapshots"
                / "ccc333"
            )
            hf_snap.mkdir(parents=True)
            self.assertEqual(
                gvp.resolve_local_hf_snapshot(
                    repo_id, base_dir=root, env={"HF_HOME": str(hf_home)}
                ),
                str(hf_snap),
            )

            # 5. Bundled <base_dir>/bin/ffmpeg.exe fallback when PATH lacks ffmpeg
            bundled_ffmpeg = root / "bin" / "ffmpeg.exe"
            bundled_ffmpeg.parent.mkdir(parents=True)
            bundled_ffmpeg.write_bytes(b"")
            orig_which = gvp.shutil.which
            try:
                gvp.shutil.which = lambda _name: None  # type: ignore[assignment]
                self.assertEqual(gvp.resolve_ffmpeg_bin(base_dir=root), str(bundled_ffmpeg))
                self.assertIsNone(gvp.resolve_ffmpeg_bin(base_dir=root / "missing"))
            finally:
                gvp.shutil.which = orig_which


if __name__ == "__main__":
    unittest.main()
