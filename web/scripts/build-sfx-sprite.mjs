import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, "..");
const srcDir = path.join(webRoot, "assets-src/audio/sfx");
const srcManifestPath = path.join(srcDir, "manifest.json");
const outDir = path.join(webRoot, "src/assets/audio");
const outM4a = path.join(outDir, "sfx-sprite.m4a");
const outJson = path.join(outDir, "sfx-sprite.json");

const EXPECTED_SAMPLE_RATE = 44100;
const EXPECTED_CHANNELS = 1;
const EXPECTED_BIT_DEPTH = 16;
const DEFAULT_CLIP_GAP_SEC = 0.1;
const MAX_DURATION_SEC = 25.0; // ADR-0018 ceiling
const MAX_BYTES = 600 * 1024; // 600 KiB ADR-0018 ceiling
const AAC_BITRATE = "128000";

const CANONICAL_SLOTS = [
  "hover",
  "select",
  "action_prompt",
  "pass",
  "draw",
  "discard_light",
  "discard_heavy",
  "meld_pon",
  "meld_kong",
  "added_kong_suspense",
  "win_tier_1",
  "win_tier_2",
  "win_tier_3",
  "draw_game",
  "confirm",
];

function parseMonoPcm16Wav(filePath) {
  const buf = fs.readFileSync(filePath);
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error(`${path.basename(filePath)}: invalid RIFF/WAVE header`);
  }

  let fmt = null;
  let dataChunk = null;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", pos, pos + 4);
    const chunkSize = buf.readUInt32LE(pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = bodyStart + chunkSize;
    if (bodyEnd > buf.length) {
      throw new Error(`${path.basename(filePath)}: truncated chunk "${chunkId}"`);
    }
    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new Error(`${path.basename(filePath)}: invalid fmt chunk size ${chunkSize}`);
      }
      fmt = {
        audioFormat: buf.readUInt16LE(bodyStart),
        channels: buf.readUInt16LE(bodyStart + 2),
        sampleRate: buf.readUInt32LE(bodyStart + 4),
        bitsPerSample: buf.readUInt16LE(bodyStart + 14),
      };
    } else if (chunkId === "data") {
      dataChunk = buf.subarray(bodyStart, bodyEnd);
    }
    pos = bodyEnd + (chunkSize & 1);
  }

  if (!fmt) {
    throw new Error(`${path.basename(filePath)}: missing fmt chunk`);
  }
  if (!dataChunk || dataChunk.length === 0) {
    throw new Error(`${path.basename(filePath)}: missing or empty data chunk`);
  }
  if (fmt.audioFormat !== 1) {
    throw new Error(`${path.basename(filePath)}: expected PCM format 1, got ${fmt.audioFormat}`);
  }
  if (fmt.channels !== EXPECTED_CHANNELS) {
    throw new Error(`${path.basename(filePath)}: expected mono (${EXPECTED_CHANNELS} ch), got ${fmt.channels}`);
  }
  if (fmt.sampleRate !== EXPECTED_SAMPLE_RATE) {
    throw new Error(
      `${path.basename(filePath)}: expected ${EXPECTED_SAMPLE_RATE} Hz, got ${fmt.sampleRate} Hz`,
    );
  }
  if (fmt.bitsPerSample !== EXPECTED_BIT_DEPTH) {
    throw new Error(
      `${path.basename(filePath)}: expected ${EXPECTED_BIT_DEPTH}-bit PCM, got ${fmt.bitsPerSample}-bit`,
    );
  }
  if ((dataChunk.length & 1) !== 0) {
    throw new Error(`${path.basename(filePath)}: odd PCM16 data byte length ${dataChunk.length}`);
  }

  const sampleCount = dataChunk.length >> 1;
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = dataChunk.readInt16LE(i * 2);
  }

  // Ensure click-free boundary tail if the final sample is non-zero.
  const fadeSamples = Math.min(samples.length, Math.floor(0.002 * EXPECTED_SAMPLE_RATE));
  if (fadeSamples > 1 && Math.abs(samples[samples.length - 1]) > 16) {
    for (let i = 0; i < fadeSamples; i += 1) {
      const idx = samples.length - 1 - i;
      samples[idx] = Math.round(samples[idx] * (i / fadeSamples));
    }
  }

  return samples;
}

function encodeMonoPcm16Wav(samples, sampleRate) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i += 1) {
    buf.writeInt16LE(samples[i], 44 + i * 2);
  }
  return buf;
}

function roundSec(val) {
  return Math.round(val * 10000) / 10000;
}

function encodeAacM4a(inputWavPath, outputM4aPath) {
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/afconvert")) {
    execFileSync("/usr/bin/afconvert", [
      "-f",
      "m4af",
      "-d",
      "aac",
      "-b",
      AAC_BITRATE,
      inputWavPath,
      outputM4aPath,
    ]);
    return;
  }
  execFileSync("ffmpeg", [
    "-y",
    "-i",
    inputWavPath,
    "-c:a",
    "aac",
    "-b:a",
    AAC_BITRATE,
    "-movflags",
    "+faststart",
    outputM4aPath,
  ]);
}

function main() {
  if (!fs.existsSync(srcManifestPath)) {
    throw new Error(`Missing SFX source manifest: ${srcManifestPath}`);
  }
  const srcManifest = JSON.parse(fs.readFileSync(srcManifestPath, "utf8"));
  const clipGapSec =
    typeof srcManifest.clipGapSec === "number" && srcManifest.clipGapSec >= 0.05
      ? srcManifest.clipGapSec
      : DEFAULT_CLIP_GAP_SEC;
  const gapSamples = Math.round(clipGapSec * EXPECTED_SAMPLE_RATE);
  const gapChunk = new Int16Array(gapSamples);

  const rawSlots = srcManifest.slots;
  if (!rawSlots || typeof rawSlots !== "object" || Array.isArray(rawSlots)) {
    throw new Error(`Invalid slots map in ${srcManifestPath}`);
  }

  fs.mkdirSync(outDir, { recursive: true });

  let cursorSamples = 0;
  const slotsManifest = {};
  const chunks = [];
  let clipCount = 0;

  for (const slot of CANONICAL_SLOTS) {
    const entries = rawSlots[slot];
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error(`Missing source clips for canonical slot "${slot}"`);
    }
    slotsManifest[slot] = [];
    for (const entry of entries) {
      if (!entry || typeof entry.file !== "string" || entry.file.trim().length === 0) {
        throw new Error(`Invalid clip entry in slot "${slot}"`);
      }
      const wavPath = path.join(srcDir, entry.file);
      if (!fs.existsSync(wavPath)) {
        throw new Error(`Missing source WAV for slot "${slot}": ${wavPath}`);
      }
      const clipSamples = parseMonoPcm16Wav(wavPath);
      const startSec = roundSec(cursorSamples / EXPECTED_SAMPLE_RATE);
      const durSec = roundSec(clipSamples.length / EXPECTED_SAMPLE_RATE);
      slotsManifest[slot].push([startSec, durSec]);
      chunks.push(clipSamples, gapChunk);
      cursorSamples += clipSamples.length + gapSamples;
      clipCount += 1;
    }
  }

  const master = new Int16Array(cursorSamples);
  let writeOffset = 0;
  for (const chunk of chunks) {
    master.set(chunk, writeOffset);
    writeOffset += chunk.length;
  }

  const durationSec = roundSec(cursorSamples / EXPECTED_SAMPLE_RATE);
  if (durationSec > MAX_DURATION_SEC) {
    throw new Error(
      `AudioSprite duration ${durationSec}s exceeds ADR-0018 ${MAX_DURATION_SEC}s limit`,
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "majjj-sfx-"));
  const tempWav = path.join(tempDir, "sfx-sprite.wav");
  try {
    fs.writeFileSync(tempWav, encodeMonoPcm16Wav(master, EXPECTED_SAMPLE_RATE));
    encodeAacM4a(tempWav, outM4a);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const stat = fs.statSync(outM4a);
  if (stat.size > MAX_BYTES) {
    throw new Error(
      `AudioSprite size ${stat.size} bytes exceeds ADR-0018 ${MAX_BYTES} bytes limit`,
    );
  }

  let encodedDuration = durationSec;
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/afinfo")) {
    const afinfoOut = execFileSync("/usr/bin/afinfo", [outM4a], { encoding: "utf8" });
    const match = afinfoOut.match(/estimated duration:\s*([0-9.]+)\s*sec/);
    if (match) {
      encodedDuration = Number(match[1]);
    }
  }
  if (!(encodedDuration > 0 && encodedDuration <= MAX_DURATION_SEC)) {
    throw new Error(
      `Encoded AudioSprite duration ${encodedDuration}s invalid or > ${MAX_DURATION_SEC}s`,
    );
  }

  const manifest = {
    version: 1,
    sampleRate: EXPECTED_SAMPLE_RATE,
    duration: durationSec,
    slots: slotsManifest,
  };
  fs.writeFileSync(outJson, JSON.stringify(manifest, null, 2) + "\n");

  console.log(
    `Built sfx-sprite.m4a from ${clipCount} source WAVs (${stat.size} bytes, ${encodedDuration.toFixed(3)}s, ${CANONICAL_SLOTS.length} slots)`,
  );
}

main();
