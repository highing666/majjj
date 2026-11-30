#!/usr/bin/env python3
"""Offline audio asset mastering & post-processing helpers for scripts/gemini-assets/.

Subcommands:
  master-bgm    --in <file> --out <file.m4a> [--min-sec 60] [--max-sec 92] [--xfade-sec 2.5] [--bitrate 160000]
  slice-stinger --in <file> --out <file.wav> --duration <sec> [--start auto|<sec>] [--fade-out-ratio 0.25]
  extract-foley --in <file> --out-dir <dir> --prefix <name> [--max-hits 8] [--min-gap 0.22] [--max-dur 0.45]
  mix-hybrid    --impact <wav> --tail <wav> --out <wav> [--tail-delay-ms 20] [--impact-db 0] [--tail-db -1.5]
  polish-wav    --in <file> --out <file.wav> [--max-dur <sec>] [--highpass-hz 65] [--target-rms-db -15]
  finalize      --plan <plan.json>
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

SAMPLE_RATE = 44100
AFCONVERT = "/usr/bin/afconvert"
AFINFO = "/usr/bin/afinfo"


def decode_audio(src_path: Path, channels: int = 2, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Decode any CoreAudio-supported media file (WAV, MP3, M4A, MP4, MOV) to float64 PCM."""
    src = Path(src_path).resolve()
    if not src.is_file():
        raise FileNotFoundError(f"Audio source not found: {src}")

    with tempfile.TemporaryDirectory(prefix="majjj-decode-") as tmpdir:
        tmp_wav = Path(tmpdir) / "decoded.wav"
        cmd = [
            AFCONVERT,
            "-f",
            "WAVE",
            "-d",
            f"LEI16@{sample_rate}",
            "-c",
            str(channels),
            str(src),
            str(tmp_wav),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(
                f"afconvert failed decoding {src} (exit {proc.returncode}): {proc.stderr.strip()}"
            )
        return read_pcm_wav(tmp_wav)


def read_pcm_wav(wav_path: Path) -> np.ndarray:
    """Read 16-bit PCM WAV into a float64 array shaped (N, channels)."""
    with wave.open(str(wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)
    if sw != 2:
        raise ValueError(f"Expected 16-bit PCM WAV at {wav_path}, got {sw * 8}-bit")
    data = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    return data.reshape(-1, ch)


def write_pcm_wav(out_path: Path, samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> None:
    """Write float64 PCM array shaped (N,) or (N, ch) to 16-bit PCM WAV."""
    arr = np.asarray(samples, dtype=np.float64)
    if arr.ndim == 1:
        arr = arr[:, None]
    ch = arr.shape[1]
    clipped = np.clip(arr, -1.0, 1.0)
    pcm = np.round(clipped * 32767.0).astype("<i2")
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out), "wb") as wf:
        wf.setnchannels(ch)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())


def encode_m4a(wav_path: Path, out_m4a: Path, bitrate: int = 160000) -> None:
    """Encode a PCM WAV to AAC-LC .m4a using macOS afconvert."""
    out = Path(out_m4a)
    out.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            AFCONVERT,
            "-f",
            "m4af",
            "-d",
            "aac",
            "-b",
            str(int(bitrate)),
            str(wav_path),
            str(out),
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"afconvert failed encoding {out} (exit {proc.returncode}): {proc.stderr.strip()}"
        )


def probe_duration_sec(audio_path: Path) -> float:
    """Probe exact duration in seconds via macOS afinfo."""
    proc = subprocess.run([AFINFO, str(audio_path)], capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"afinfo failed on {audio_path}: {proc.stderr.strip()}")
    match = re.search(r"estimated duration:\s*([0-9.]+)\s*sec", proc.stdout)
    if not match:
        raise RuntimeError(f"Could not parse duration from afinfo for {audio_path}")
    return float(match.group(1))


def db_to_lin(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def lin_to_db(val: float, floor_db: float = -120.0) -> float:
    if val <= 1e-12:
        return floor_db
    return float(20.0 * math.log10(val))


def remove_dc(x: np.ndarray) -> np.ndarray:
    if x.size == 0:
        return x
    return x - np.mean(x, axis=0, keepdims=True)


def highpass_filter(x: np.ndarray, sample_rate: int = SAMPLE_RATE, cutoff_hz: float = 65.0) -> np.ndarray:
    """Zero-phase 2nd-order Butterworth high-pass filter per channel via FFT."""
    if x.shape[0] < 32 or cutoff_hz <= 0:
        return remove_dc(x)
    n = x.shape[0]
    freqs = np.fft.rfftfreq(n, d=1.0 / sample_rate)
    ratio = freqs / max(1.0, cutoff_hz)
    with np.errstate(divide="ignore"):
        gain = np.where(freqs == 0.0, 0.0, 1.0 / np.sqrt(1.0 + np.power(1.0 / np.maximum(ratio, 1e-9), 4.0)))
    spec = np.fft.rfft(x, axis=0) * gain[:, None]
    out = np.fft.irfft(spec, n=n, axis=0)
    return remove_dc(out)


def apply_fades(
    x: np.ndarray,
    sample_rate: int = SAMPLE_RATE,
    fade_in_ms: float = 2.0,
    fade_out_ms: float = 15.0,
) -> np.ndarray:
    """Apply smooth raised-cosine fade-in and fade-out to eliminate clicks."""
    out = x.copy()
    n = out.shape[0]
    if n == 0:
        return out
    fi = min(n // 2, max(0, int(round(fade_in_ms * sample_rate / 1000.0))))
    fo = min(n - fi, max(0, int(round(fade_out_ms * sample_rate / 1000.0))))
    if fi > 1:
        u = np.linspace(0.0, math.pi / 2.0, fi, dtype=np.float64)
        w = np.sin(u) ** 2
        out[:fi] *= w[:, None]
    if fo > 1:
        u = np.linspace(0.0, math.pi / 2.0, fo, dtype=np.float64)
        w = np.cos(u) ** 2
        out[n - fo :] *= w[:, None]
    return out


def normalize_rms_peak(
    x: np.ndarray,
    target_rms_db: float = -16.0,
    max_peak_db: float = -1.0,
    active_gate_db: float = -40.0,
) -> np.ndarray:
    """Normalize active RMS to target_rms_db while capping peak at max_peak_db."""
    if x.size == 0:
        return x
    mono = np.mean(x, axis=1)
    peak = float(np.max(np.abs(x)))
    if peak <= 1e-9:
        return x
    gate = peak * db_to_lin(active_gate_db)
    active = mono[np.abs(mono) >= gate]
    rms = float(np.sqrt(np.mean(active ** 2))) if active.size > 0 else float(np.sqrt(np.mean(mono ** 2)))
    if rms <= 1e-9:
        return x
    gain = db_to_lin(target_rms_db) / rms
    max_gain = db_to_lin(max_peak_db) / peak
    applied = min(gain, max_gain)
    return x * applied


def spectral_centroid_hz(mono: np.ndarray, sample_rate: int = SAMPLE_RATE) -> float:
    if mono.size < 64:
        return 0.0
    mag = np.abs(np.fft.rfft(mono * np.hanning(mono.size)))
    freqs = np.fft.rfftfreq(mono.size, d=1.0 / sample_rate)
    denom = float(np.sum(mag))
    if denom <= 1e-12:
        return 0.0
    return float(np.sum(freqs * mag) / denom)


def measure_audio_metrics(samples: np.ndarray, sample_rate: int = SAMPLE_RATE, *, include_centroid: bool = False) -> dict:
    """Compute duration, RMS dBFS, peak dBFS (and optional spectral centroid) for PCM audio."""
    metrics = {
        "durationSec": round(samples.shape[0] / sample_rate, 4),
        "rmsDb": round(lin_to_db(float(np.sqrt(np.mean(samples ** 2)))), 2),
        "peakDb": round(lin_to_db(float(np.max(np.abs(samples)))), 2),
    }
    if include_centroid:
        mono = samples[:, 0] if samples.ndim > 1 else samples
        metrics["centroidHz"] = round(spectral_centroid_hz(mono, sample_rate), 1)
    return metrics


def finalize_mono_wav(
    samples: np.ndarray,
    out_wav: Path,
    *,
    fade_in_ms: float,
    fade_out_ms: float,
    target_rms_db: float,
    max_peak_db: float = -1.0,
    include_centroid: bool = False,
) -> dict:
    """Apply DC removal, fades, RMS/peak normalization, write mono WAV, and return metrics."""
    out = remove_dc(samples)
    out = apply_fades(out, SAMPLE_RATE, fade_in_ms=fade_in_ms, fade_out_ms=fade_out_ms)
    out = normalize_rms_peak(out, target_rms_db=target_rms_db, max_peak_db=max_peak_db)
    write_pcm_wav(out_wav, out, SAMPLE_RATE)
    return measure_audio_metrics(out, SAMPLE_RATE, include_centroid=include_centroid)


def _compute_subband_features(mono: np.ndarray, sample_rate: int, hop_sec: float = 0.05) -> tuple[np.ndarray, float]:
    """Compute normalized 24-band log-magnitude spectral features per hop frame."""
    hop = int(round(hop_sec * sample_rate))
    win = hop * 2
    n_frames = max(0, (mono.size - win) // hop + 1)
    if n_frames == 0:
        return np.zeros((0, 24), dtype=np.float64), hop_sec
    window = np.hanning(win)
    freqs = np.fft.rfftfreq(win, d=1.0 / sample_rate)
    edges = np.geomspace(50.0, min(12000.0, sample_rate / 2.0 - 1.0), 25)
    bands = [(freqs >= edges[i]) & (freqs < edges[i + 1]) for i in range(24)]

    feats = np.zeros((n_frames, 24), dtype=np.float64)
    for idx in range(n_frames):
        s = idx * hop
        spec = np.abs(np.fft.rfft(mono[s : s + win] * window))
        for b_idx, mask in enumerate(bands):
            val = float(np.mean(spec[mask])) if np.any(mask) else 0.0
            feats[idx, b_idx] = math.log1p(val * 100.0)
    norms = np.linalg.norm(feats, axis=1, keepdims=True)
    feats = feats / np.maximum(norms, 1e-9)
    return feats, hop_sec


def master_bgm_loop(
    src_path: Path,
    out_m4a: Path,
    *,
    min_sec: float = 60.0,
    max_sec: float = 92.0,
    xfade_sec: float = 2.5,
    bitrate: int = 160000,
    target_rms_db: float = -16.5,
    wav_preview_out: Path | None = None,
) -> dict:
    """Find best musical loop boundaries, apply sample-continuous continuation crossfade, encode AAC."""
    audio = decode_audio(src_path, channels=2, sample_rate=SAMPLE_RATE)
    audio = remove_dc(audio)
    total_sec = audio.shape[0] / SAMPLE_RATE

    if total_sec < min_sec + xfade_sec + 4.0:
        # Track is shorter than requested range; adapt cleanly
        min_sec = max(12.0, total_sec * 0.55)
        max_sec = max(min_sec + 2.0, total_sec - xfade_sec - 4.0)

    mono = np.mean(audio, axis=1)
    hop_sec = 0.05
    feats, _ = _compute_subband_features(mono, SAMPLE_RATE, hop_sec=hop_sec)
    n_frames = feats.shape[0]
    xfade_frames = max(4, int(round(xfade_sec / hop_sec)))

    # RMS per frame to avoid silent intro/outro regions
    hop = int(round(hop_sec * SAMPLE_RATE))
    frame_rms = np.array(
        [float(np.sqrt(np.mean(mono[i * hop : (i + 1) * hop] ** 2))) for i in range(n_frames)],
        dtype=np.float64,
    )
    med_rms = float(np.median(frame_rms[frame_rms > 1e-5])) if np.any(frame_rms > 1e-5) else 1e-3

    # Search start in [8s, 36s] (step 0.5s) and loop length in [min_sec, max_sec] (step 0.1s)
    start_min_f = min(n_frames - 1, int(round(max(6.0, total_sec * 0.06) / hop_sec)))
    start_max_f = min(n_frames - 1, int(round(min(38.0, total_sec * 0.25) / hop_sec)))
    outro_guard_f = int(round(max(6.0, total_sec * 0.06) / hop_sec))
    len_min_f = int(round(min_sec / hop_sec))
    len_max_f = int(round(max_sec / hop_sec))

    best_score = -1e9
    best_s_f = start_min_f
    best_l_f = len_min_f

    for s_f in range(start_min_f, max(start_min_f + 1, start_max_f), 10):
        if frame_rms[s_f] < med_rms * 0.35:
            continue
        max_valid_l = min(len_max_f, n_frames - outro_guard_f - xfade_frames - s_f)
        if max_valid_l < len_min_f:
            continue
        head_win = feats[s_f : s_f + xfade_frames]  # (W, 24)
        for l_f in range(len_min_f, max_valid_l + 1, 2):
            tail_start = s_f + l_f
            if frame_rms[tail_start] < med_rms * 0.35:
                continue
            tail_win = feats[tail_start : tail_start + xfade_frames]
            # Mean cosine similarity across the crossfade zone
            sim = float(np.mean(np.sum(head_win * tail_win, axis=1)))
            # Energy continuity bonus (penalize loudness jump at loop point)
            e_head = float(np.mean(frame_rms[s_f : s_f + xfade_frames]))
            e_tail = float(np.mean(frame_rms[tail_start : tail_start + xfade_frames]))
            e_ratio = min(e_head, e_tail) / max(e_head, e_tail, 1e-9)
            score = sim * 0.85 + e_ratio * 0.15
            if score > best_score:
                best_score = score
                best_s_f = s_f
                best_l_f = l_f

    # Fine-tune loop length within +-0.12s at 1ms steps using waveform envelope + fine phase correlation
    s_idx = int(round(best_s_f * hop_sec * SAMPLE_RATE))
    xfade_samples = int(round(xfade_sec * SAMPLE_RATE))
    coarse_l = int(round(best_l_f * hop_sec * SAMPLE_RATE))

    search_rad = int(round(0.08 * SAMPLE_RATE))
    probe_len = min(int(round(0.4 * SAMPLE_RATE)), xfade_samples)
    ref_head = mono[s_idx : s_idx + probe_len]
    ref_norm = float(np.linalg.norm(ref_head)) + 1e-9
    best_l = coarse_l
    best_corr = -1e9
    for delta in range(-search_rad, search_rad + 1, 8):
        cand_l = coarse_l + delta
        if s_idx + cand_l + xfade_samples >= audio.shape[0]:
            continue
        seg = mono[s_idx + cand_l : s_idx + cand_l + probe_len]
        corr = float(np.dot(ref_head, seg)) / (ref_norm * (float(np.linalg.norm(seg)) + 1e-9))
        if corr > best_corr:
            best_corr = corr
            best_l = cand_l

    # Exact continuation crossfade:
    # out[0..X] transitions smoothly from buf[S+L..S+L+X] (continuation of end) into buf[S..S+X].
    # Thus out[L-1] -> out[0] is literally buf[S+L-1] -> buf[S+L] (sample-exact zero discontinuity!).
    loop = audio[s_idx : s_idx + best_l].copy()
    cont = audio[s_idx + best_l : s_idx + best_l + xfade_samples].copy()
    u = np.linspace(0.0, math.pi / 2.0, xfade_samples, dtype=np.float64)
    w_head = np.sin(u)[:, None]
    w_tail = np.cos(u)[:, None]
    loop[:xfade_samples] = cont * w_tail + loop[:xfade_samples] * w_head

    loop = remove_dc(loop)
    loop = normalize_rms_peak(loop, target_rms_db=target_rms_db, max_peak_db=-1.0)

    with tempfile.TemporaryDirectory(prefix="majjj-bgm-") as tmpdir:
        tmp_wav = Path(tmpdir) / "loop.wav"
        write_pcm_wav(tmp_wav, loop, SAMPLE_RATE)
        if wav_preview_out is not None:
            write_pcm_wav(wav_preview_out, loop, SAMPLE_RATE)
        encode_m4a(tmp_wav, out_m4a, bitrate=bitrate)

    dur_sec = probe_duration_sec(out_m4a)
    size_bytes = Path(out_m4a).stat().st_size
    metrics = measure_audio_metrics(loop, SAMPLE_RATE)
    seam_jump = float(np.max(np.abs(loop[0] - loop[-1])))

    return {
        "source": str(src_path),
        "output": str(out_m4a),
        "sourceDurationSec": round(total_sec, 3),
        "loopStartSec": round(s_idx / SAMPLE_RATE, 3),
        "loopDurationSec": round(best_l / SAMPLE_RATE, 3),
        "encodedDurationSec": round(dur_sec, 3),
        "sizeBytes": size_bytes,
        "seamScore": round(best_score, 4),
        "seamJumpAmplitude": round(seam_jump, 5),
        "rmsDb": metrics["rmsDb"],
        "peakDb": metrics["peakDb"],
    }


def slice_stinger(
    src_path: Path,
    out_wav: Path,
    *,
    duration_sec: float,
    start_sec: float | None = None,
    fade_in_ms: float = 3.0,
    fade_out_ratio: float = 0.28,
    target_rms_db: float = -13.5,
) -> dict:
    """Slice a punchy, zero-click mono stinger WAV from a Lyria 3.5 raw clip."""
    audio = decode_audio(src_path, channels=1, sample_rate=SAMPLE_RATE)
    audio = highpass_filter(audio, SAMPLE_RATE, cutoff_hz=45.0)
    mono = audio[:, 0]
    total_sec = mono.size / SAMPLE_RATE

    if start_sec is None:
        # Find the first strong musical attack onset near the opening (within first 12s)
        win = int(round(0.01 * SAMPLE_RATE))
        max_scan = min(mono.size, int(round(min(total_sec, 12.0) * SAMPLE_RATE)))
        env = np.sqrt(np.convolve(mono[:max_scan] ** 2, np.ones(win) / win, mode="same"))
        peak_env = float(np.max(env)) if env.size > 0 else 0.0
        thresh = max(peak_env * 0.14, 1e-4)
        above = np.flatnonzero(env >= thresh)
        onset_idx = int(above[0]) if above.size > 0 else 0
        # Back up 4ms before threshold crossing for crisp natural attack
        start_idx = max(0, onset_idx - int(round(0.004 * SAMPLE_RATE)))
    else:
        start_idx = max(0, min(mono.size - 1, int(round(start_sec * SAMPLE_RATE))))

    n_samples = int(round(duration_sec * SAMPLE_RATE))
    end_idx = min(mono.size, start_idx + n_samples)
    seg = audio[start_idx:end_idx].copy()

    fade_out_ms = max(25.0, duration_sec * fade_out_ratio * 1000.0)
    metrics = finalize_mono_wav(
        seg,
        out_wav,
        fade_in_ms=fade_in_ms,
        fade_out_ms=fade_out_ms,
        target_rms_db=target_rms_db,
        include_centroid=True,
    )

    return {
        "source": str(src_path),
        "output": str(out_wav),
        "startSec": round(start_idx / SAMPLE_RATE, 4),
        **metrics,
    }


def extract_foley_hits(
    src_path: Path,
    out_dir: Path,
    prefix: str,
    *,
    max_hits: int = 8,
    min_gap_sec: float = 0.22,
    max_dur_sec: float = 0.42,
    min_dur_sec: float = 0.055,
    highpass_hz: float = 75.0,
    target_rms_db: float = -15.0,
) -> list[dict]:
    """Extract clean individual bone-tile transient hits from a video/WAV foley recording."""
    audio = decode_audio(src_path, channels=1, sample_rate=SAMPLE_RATE)
    audio = highpass_filter(audio, SAMPLE_RATE, cutoff_hz=highpass_hz)
    mono = audio[:, 0]

    # Short-time energy envelope (5ms) + novelty (positive energy derivative)
    win = int(round(0.005 * SAMPLE_RATE))
    sq = mono ** 2
    rms_env = np.sqrt(np.convolve(sq, np.ones(win) / win, mode="same"))
    global_peak = float(np.max(rms_env))
    if global_peak <= 1e-6:
        return []

    noise_floor = float(np.percentile(rms_env, 25))
    peak_thresh = max(global_peak * 0.16, noise_floor * 4.5, 1e-4)

    # Greedy peak picking separated by min_gap_sec
    min_gap = int(round(min_gap_sec * SAMPLE_RATE))
    # Sort local maxima by energy descending
    cand_indices = []
    step = max(1, win // 2)
    for idx in range(step, mono.size - step, step):
        val = rms_env[idx]
        if val >= peak_thresh and val >= rms_env[idx - step] and val >= rms_env[idx + step]:
            cand_indices.append((val, idx))
    cand_indices.sort(key=lambda item: item[0], reverse=True)

    picked = []
    for val, idx in cand_indices:
        if all(abs(idx - p) >= min_gap for p in picked):
            picked.append(idx)
        if len(picked) >= max_hits:
            break
    picked.sort()

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    results = []
    pre_pad = int(round(0.006 * SAMPLE_RATE))
    max_samples = int(round(max_dur_sec * SAMPLE_RATE))
    min_samples = int(round(min_dur_sec * SAMPLE_RATE))

    for hit_num, peak_idx in enumerate(picked, start=1):
        # Walk backwards up to 40ms to find true onset before peak
        lookback = max(0, peak_idx - int(round(0.045 * SAMPLE_RATE)))
        onset_thresh = max(rms_env[peak_idx] * 0.12, noise_floor * 2.2)
        onset_idx = peak_idx
        for j in range(peak_idx, lookback, -1):
            if rms_env[j] <= onset_thresh:
                onset_idx = j
                break
        start_idx = max(0, onset_idx - pre_pad)

        # Walk forward until decay falls below threshold or hits max_dur_sec (or next hit)
        next_limit = mono.size
        if hit_num < len(picked):
            next_limit = min(next_limit, max(start_idx + min_samples, picked[hit_num] - int(round(0.025 * SAMPLE_RATE))))
        decay_thresh = max(rms_env[peak_idx] * 0.045, noise_floor * 1.8)
        end_idx = min(next_limit, start_idx + max_samples)
        sustain_min = min(end_idx, peak_idx + int(round(0.035 * SAMPLE_RATE)))
        for j in range(sustain_min, end_idx):
            if rms_env[j] <= decay_thresh:
                end_idx = min(next_limit, j + int(round(0.025 * SAMPLE_RATE)))
                break
        if end_idx - start_idx < min_samples:
            end_idx = min(next_limit, start_idx + min_samples)

        seg = audio[start_idx:end_idx].copy()
        fade_out_ms = min(35.0, max(12.0, (seg.shape[0] / SAMPLE_RATE) * 180.0))
        out_file = out_dir / f"{prefix}_{hit_num:02d}.wav"
        metrics = finalize_mono_wav(
            seg,
            out_file,
            fade_in_ms=1.5,
            fade_out_ms=fade_out_ms,
            target_rms_db=target_rms_db,
            include_centroid=True,
        )
        results.append(
            {
                "file": str(out_file),
                "name": out_file.name,
                "startSec": round(start_idx / SAMPLE_RATE, 4),
                **metrics,
            }
        )

    return results


def mix_hybrid_sfx(
    impact_wav: Path,
    tail_wav: Path,
    out_wav: Path,
    *,
    tail_delay_ms: float = 18.0,
    impact_db: float = 0.0,
    tail_db: float = -1.5,
    max_dur_sec: float | None = None,
    target_rms_db: float = -13.5,
) -> dict:
    """Layer a physical bone-tile impact WAV with a mastered Lyria musical stinger tail."""
    imp = decode_audio(impact_wav, channels=1, sample_rate=SAMPLE_RATE) * db_to_lin(impact_db)
    tail = decode_audio(tail_wav, channels=1, sample_rate=SAMPLE_RATE) * db_to_lin(tail_db)
    delay = max(0, int(round(tail_delay_ms * SAMPLE_RATE / 1000.0)))
    total_len = max(imp.shape[0], delay + tail.shape[0])
    if max_dur_sec is not None:
        total_len = min(total_len, int(round(max_dur_sec * SAMPLE_RATE)))

    mixed = np.zeros((total_len, 1), dtype=np.float64)
    n_imp = min(imp.shape[0], total_len)
    mixed[:n_imp] += imp[:n_imp]
    if delay < total_len:
        n_tail = min(tail.shape[0], total_len - delay)
        mixed[delay : delay + n_tail] += tail[:n_tail]

    metrics = finalize_mono_wav(
        mixed,
        out_wav,
        fade_in_ms=1.5,
        fade_out_ms=min(80.0, (total_len / SAMPLE_RATE) * 140.0),
        target_rms_db=target_rms_db,
    )

    return {
        "impact": str(impact_wav),
        "tail": str(tail_wav),
        "output": str(out_wav),
        **metrics,
    }


def polish_single_wav(
    src_path: Path,
    out_wav: Path,
    *,
    max_dur_sec: float | None = None,
    highpass_hz: float = 65.0,
    target_rms_db: float = -15.0,
    fade_in_ms: float = 1.5,
    fade_out_ms: float = 18.0,
) -> dict:
    """Clean, DC-remove, fade, and loudness-normalize a mono 44.1 kHz SFX master WAV."""
    audio = decode_audio(src_path, channels=1, sample_rate=SAMPLE_RATE)
    if highpass_hz > 0:
        audio = highpass_filter(audio, SAMPLE_RATE, cutoff_hz=highpass_hz)
    else:
        audio = remove_dc(audio)
    if max_dur_sec is not None:
        max_n = int(round(max_dur_sec * SAMPLE_RATE))
        if audio.shape[0] > max_n:
            audio = audio[:max_n].copy()
    metrics = finalize_mono_wav(
        audio,
        out_wav,
        fade_in_ms=fade_in_ms,
        fade_out_ms=fade_out_ms,
        target_rms_db=target_rms_db,
    )
    return {
        "source": str(src_path),
        "output": str(out_wav),
        **metrics,
    }


def run_finalize_plan(plan_path: Path) -> dict:
    """Execute a finalize-audio.mjs plan JSON to materialize BGM .m4a + SFX master WAVs + manifests."""
    plan = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    outputs: list[dict] = []

    bgm_tracks_manifest = []
    bgm_total_bytes = 0
    max_bgm_track_bytes = int(plan["maxBgmTrackBytes"])
    max_bgm_total_bytes = int(plan["maxBgmTotalBytes"])

    for track in plan["bgmTracks"]:
        src = Path(track["sourcePath"])
        dst = Path(track["outputPath"])
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.suffix.lower() == ".m4a":
            # Signed-off mastered .m4a: copy deterministically and verify duration/size
            dst.write_bytes(src.read_bytes())
        else:
            bitrate = int(track["bitrate"])
            with tempfile.TemporaryDirectory(prefix="majjj-fin-bgm-") as tmpdir:
                tmp_wav = Path(tmpdir) / "track.wav"
                pcm = decode_audio(src, channels=2, sample_rate=SAMPLE_RATE)
                pcm = remove_dc(pcm)
                write_pcm_wav(tmp_wav, pcm, SAMPLE_RATE)
                encode_m4a(tmp_wav, dst, bitrate=bitrate)

        size_bytes = dst.stat().st_size
        dur_sec = probe_duration_sec(dst)
        if size_bytes > max_bgm_track_bytes:
            raise ValueError(
                f"BGM track {track['id']} exceeds {max_bgm_track_bytes} bytes ({size_bytes} bytes)"
            )
        bgm_total_bytes += size_bytes
        bgm_tracks_manifest.append(
            {
                "id": track["id"],
                "title": track["title"],
                "style": track["style"],
                "file": dst.name,
                "durationSec": round(dur_sec, 3),
                "sizeBytes": size_bytes,
                "loop": True,
                "source": track.get("provenance", "Lyria 3.5"),
            }
        )
        outputs.append(
            {
                "kind": "bgm",
                "id": track["id"],
                "path": str(dst),
                "durationSec": round(dur_sec, 3),
                "sizeBytes": size_bytes,
            }
        )

    if bgm_total_bytes > max_bgm_total_bytes:
        raise ValueError(
            f"Combined BGM tracks size {bgm_total_bytes} bytes exceeds {max_bgm_total_bytes} bytes"
        )

    bgm_manifest_path = Path(plan["bgmManifestPath"])
    bgm_manifest_path.parent.mkdir(parents=True, exist_ok=True)
    bgm_manifest = {
        "version": 1,
        "defaultTrackId": bgm_tracks_manifest[0]["id"] if bgm_tracks_manifest else "tea_lounge",
        "tracks": bgm_tracks_manifest,
    }
    bgm_manifest_path.write_text(json.dumps(bgm_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    outputs.append({"kind": "bgm-manifest", "path": str(bgm_manifest_path)})

    sfx_slots_manifest: dict[str, list[dict]] = {}
    clip_gap_sec = float(plan["sfxClipGapSec"])
    max_sprite_sec = float(plan["maxSfxSpriteDurationSec"])
    projected_sprite_sec = 0.0

    for slot_spec in plan["sfxSlots"]:
        slot_id = slot_spec["id"]
        sfx_slots_manifest[slot_id] = []
        for clip in slot_spec["clips"]:
            src = Path(clip["sourcePath"])
            dst = Path(clip["outputPath"])
            pcm = decode_audio(src, channels=1, sample_rate=SAMPLE_RATE)
            pcm = remove_dc(pcm)
            # Enforce crisp 1.5ms/8ms zero-crossing safety fades if boundaries are non-zero
            if abs(float(pcm[0, 0])) > 1e-4 or abs(float(pcm[-1, 0])) > 1e-4:
                pcm = apply_fades(pcm, SAMPLE_RATE, fade_in_ms=1.5, fade_out_ms=8.0)
            peak = float(np.max(np.abs(pcm)))
            if peak > db_to_lin(-0.5):
                pcm = pcm * (db_to_lin(-1.0) / peak)
            write_pcm_wav(dst, pcm, SAMPLE_RATE)

            metrics = measure_audio_metrics(pcm, SAMPLE_RATE)
            projected_sprite_sec += metrics["durationSec"] + clip_gap_sec

            sfx_slots_manifest[slot_id].append(
                {
                    "file": dst.name,
                    **metrics,
                    "license": clip.get("license", "Gemini offline generation"),
                }
            )
            outputs.append(
                {
                    "kind": "sfx-wav",
                    "slot": slot_id,
                    "path": str(dst),
                    "durationSec": metrics["durationSec"],
                    "sizeBytes": dst.stat().st_size,
                }
            )

    if projected_sprite_sec >= max_sprite_sec:
        raise ValueError(
            f"Projected AudioSprite duration {projected_sprite_sec:.2f}s >= {max_sprite_sec:.2f}s ADR-0018 ceiling"
        )

    sfx_manifest_path = Path(plan["sfxManifestPath"])
    sfx_manifest_path.parent.mkdir(parents=True, exist_ok=True)
    sfx_manifest = {
        "version": 1,
        "sampleRate": SAMPLE_RATE,
        "channels": 1,
        "bitDepth": 16,
        "clipGapSec": clip_gap_sec,
        "projectedSpriteDurationSec": round(projected_sprite_sec, 4),
        "slotCount": len(sfx_slots_manifest),
        "clipCount": sum(len(v) for v in sfx_slots_manifest.values()),
        "slots": sfx_slots_manifest,
    }
    sfx_manifest_path.write_text(json.dumps(sfx_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    outputs.append({"kind": "sfx-manifest", "path": str(sfx_manifest_path)})

    return {
        "bgmTotalBytes": bgm_total_bytes,
        "projectedSpriteDurationSec": round(projected_sprite_sec, 4),
        "outputs": outputs,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline audio mastering helpers")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_bgm = sub.add_parser("master-bgm")
    p_bgm.add_argument("--in", dest="src", required=True)
    p_bgm.add_argument("--out", dest="out", required=True)
    p_bgm.add_argument("--wav-preview", dest="wav_preview", default=None)
    p_bgm.add_argument("--min-sec", type=float, default=60.0)
    p_bgm.add_argument("--max-sec", type=float, default=92.0)
    p_bgm.add_argument("--xfade-sec", type=float, default=2.5)
    p_bgm.add_argument("--bitrate", type=int, default=160000)
    p_bgm.add_argument("--target-rms-db", type=float, default=-16.5)

    p_st = sub.add_parser("slice-stinger")
    p_st.add_argument("--in", dest="src", required=True)
    p_st.add_argument("--out", dest="out", required=True)
    p_st.add_argument("--duration", type=float, required=True)
    p_st.add_argument("--start", default="auto")
    p_st.add_argument("--fade-in-ms", type=float, default=3.0)
    p_st.add_argument("--fade-out-ratio", type=float, default=0.28)
    p_st.add_argument("--target-rms-db", type=float, default=-13.5)

    p_fl = sub.add_parser("extract-foley")
    p_fl.add_argument("--in", dest="src", required=True)
    p_fl.add_argument("--out-dir", dest="out_dir", required=True)
    p_fl.add_argument("--prefix", required=True)
    p_fl.add_argument("--max-hits", type=int, default=8)
    p_fl.add_argument("--min-gap", type=float, default=0.22)
    p_fl.add_argument("--max-dur", type=float, default=0.42)
    p_fl.add_argument("--min-dur", type=float, default=0.055)
    p_fl.add_argument("--highpass-hz", type=float, default=75.0)
    p_fl.add_argument("--target-rms-db", type=float, default=-15.0)

    p_mix = sub.add_parser("mix-hybrid")
    p_mix.add_argument("--impact", required=True)
    p_mix.add_argument("--tail", required=True)
    p_mix.add_argument("--out", required=True)
    p_mix.add_argument("--tail-delay-ms", type=float, default=18.0)
    p_mix.add_argument("--impact-db", type=float, default=0.0)
    p_mix.add_argument("--tail-db", type=float, default=-1.5)
    p_mix.add_argument("--max-dur", type=float, default=None)
    p_mix.add_argument("--target-rms-db", type=float, default=-13.5)

    p_pol = sub.add_parser("polish-wav")
    p_pol.add_argument("--in", dest="src", required=True)
    p_pol.add_argument("--out", dest="out", required=True)
    p_pol.add_argument("--max-dur", type=float, default=None)
    p_pol.add_argument("--highpass-hz", type=float, default=65.0)
    p_pol.add_argument("--target-rms-db", type=float, default=-15.0)
    p_pol.add_argument("--fade-in-ms", type=float, default=1.5)
    p_pol.add_argument("--fade-out-ms", type=float, default=18.0)

    p_fin = sub.add_parser("finalize")
    p_fin.add_argument("--plan", required=True)

    args = parser.parse_args(argv)
    if args.cmd == "master-bgm":
        res = master_bgm_loop(
            Path(args.src),
            Path(args.out),
            min_sec=args.min_sec,
            max_sec=args.max_sec,
            xfade_sec=args.xfade_sec,
            bitrate=args.bitrate,
            target_rms_db=args.target_rms_db,
            wav_preview_out=Path(args.wav_preview) if args.wav_preview else None,
        )
    elif args.cmd == "slice-stinger":
        start_val = None if str(args.start).lower() == "auto" else float(args.start)
        res = slice_stinger(
            Path(args.src),
            Path(args.out),
            duration_sec=args.duration,
            start_sec=start_val,
            fade_in_ms=args.fade_in_ms,
            fade_out_ratio=args.fade_out_ratio,
            target_rms_db=args.target_rms_db,
        )
    elif args.cmd == "extract-foley":
        res = extract_foley_hits(
            Path(args.src),
            Path(args.out_dir),
            args.prefix,
            max_hits=args.max_hits,
            min_gap_sec=args.min_gap,
            max_dur_sec=args.max_dur,
            min_dur_sec=args.min_dur,
            highpass_hz=args.highpass_hz,
            target_rms_db=args.target_rms_db,
        )
    elif args.cmd == "mix-hybrid":
        res = mix_hybrid_sfx(
            Path(args.impact),
            Path(args.tail),
            Path(args.out),
            tail_delay_ms=args.tail_delay_ms,
            impact_db=args.impact_db,
            tail_db=args.tail_db,
            max_dur_sec=args.max_dur,
            target_rms_db=args.target_rms_db,
        )
    elif args.cmd == "polish-wav":
        res = polish_single_wav(
            Path(args.src),
            Path(args.out),
            max_dur_sec=args.max_dur,
            highpass_hz=args.highpass_hz,
            target_rms_db=args.target_rms_db,
            fade_in_ms=args.fade_in_ms,
            fade_out_ms=args.fade_out_ms,
        )
    elif args.cmd == "finalize":
        res = run_finalize_plan(Path(args.plan))
    else:
        raise ValueError(f"Unknown command: {args.cmd}")

    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
