import type {
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioNodeLike,
  FetchLike,
  GainNodeLike,
} from "./audioTypes";
import { bgmTrackAudioUrl, type BgmTrackId } from "./bgmSchema";
import { defaultFetch, stopSourceQuietly } from "./voAudioUtils";

export const BGM_DUCK_FACTOR = 0.35;
export const BGM_FADE_IN_SEC = 0.45;
export const BGM_FADE_OUT_SEC = 0.28;
export const BGM_DUCK_TIME_CONSTANT_SEC = 0.04;
export const BGM_RECOVER_TIME_CONSTANT_SEC = 0.22;
export const BGM_VOLUME_TIME_CONSTANT_SEC = 0.03;

export interface BgmPlayerOptions {
  readonly fetchFn?: FetchLike;
  readonly onStateChange?: () => void;
}

export interface BgmSyncParams {
  readonly ctx: AudioContextLike | null;
  readonly bgmGain: GainNodeLike | null;
  readonly tableActive: boolean;
  readonly enabled: boolean;
  readonly muted: boolean;
  readonly baseVolume: number;
  readonly trackId: BgmTrackId;
}

export interface BgmPlayer {
  isPlaying(): boolean;
  sync(params: BgmSyncParams): void;
  setDucked(
    ducked: boolean,
    ctx: AudioContextLike | null,
    bgmGain: GainNodeLike | null,
  ): void;
  dispose(): void;
}

interface ActiveBgmPlayback {
  readonly trackId: BgmTrackId;
  readonly source: AudioBufferSourceNodeLike;
  readonly fadeGain: GainNodeLike;
}

interface FadingOutBgmPlayback {
  readonly source: AudioBufferSourceNodeLike;
  readonly fadeGain: GainNodeLike;
}

function disconnectQuietly(node: AudioNodeLike): void {
  try {
    node.disconnect?.();
  } catch {
    // Ignore disconnect errors on already-released nodes.
  }
}

/**
 * Manages lazy-loaded, seamless-loop `牌桌配乐` (`TableBgm`) playback routed
 * through per-source fade `GainNode`s into the dedicated `bgmGain` bus (volume
 * + ~0.35x ducking), supporting smooth crossfade track switches and silent
 * failure degradation.
 */
export function createBgmPlayer(options: BgmPlayerOptions = {}): BgmPlayer {
  const fetchFn = options.fetchFn ?? defaultFetch();
  const onStateChange = options.onStateChange;

  const bufferCache = new Map<BgmTrackId, AudioBufferLike>();
  const inflightLoads = new Map<BgmTrackId, Promise<AudioBufferLike | null>>();
  const fadingOutEntries = new Set<FadingOutBgmPlayback>();

  let cacheForCtx: AudioContextLike | null = null;
  let active: ActiveBgmPlayback | null = null;
  let currentCtx: AudioContextLike | null = null;
  let currentBgmGain: GainNodeLike | null = null;
  let desiredShouldPlay = false;
  let desiredTrackId: BgmTrackId | null = null;
  let currentBaseVolume = 0;
  let ducked = false;
  let syncGeneration = 0;
  let disposed = false;

  function ensureCacheForContext(ctx: AudioContextLike): void {
    if (cacheForCtx !== ctx) {
      bufferCache.clear();
      inflightLoads.clear();
      cacheForCtx = ctx;
    }
  }

  function computeTargetGain(): number {
    return ducked ? currentBaseVolume * BGM_DUCK_FACTOR : currentBaseVolume;
  }

  function resetBgmGainIfIdle(
    ctx: AudioContextLike | null,
    bgmGain: GainNodeLike | null,
  ): void {
    if (
      active !== null ||
      fadingOutEntries.size > 0 ||
      desiredShouldPlay ||
      !bgmGain
    ) {
      return;
    }
    if (ctx && ctx.state === "running") {
      const now = ctx.currentTime;
      bgmGain.gain.cancelScheduledValues?.(now);
      bgmGain.gain.setValueAtTime(0, now);
    } else {
      bgmGain.gain.value = 0;
    }
  }

  function flushFadingOutSources(): void {
    for (const entry of fadingOutEntries) {
      stopSourceQuietly(entry.source);
      disconnectQuietly(entry.fadeGain);
    }
    fadingOutEntries.clear();
  }

  function stopActivePlayback(
    ctx: AudioContextLike | null,
    bgmGain: GainNodeLike | null,
    fadeOut: boolean,
  ): void {
    const prev = active;
    active = null;
    if (prev === null) {
      resetBgmGainIfIdle(ctx, bgmGain);
      return;
    }

    if (fadeOut && ctx && ctx.state === "running" && bgmGain) {
      const now = ctx.currentTime;
      const entry: FadingOutBgmPlayback = {
        source: prev.source,
        fadeGain: prev.fadeGain,
      };
      prev.fadeGain.gain.cancelScheduledValues?.(now);
      prev.fadeGain.gain.setValueAtTime(prev.fadeGain.gain.value, now);
      prev.fadeGain.gain.linearRampToValueAtTime(0, now + BGM_FADE_OUT_SEC);

      fadingOutEntries.add(entry);
      prev.source.onended = () => {
        fadingOutEntries.delete(entry);
        disconnectQuietly(entry.source);
        disconnectQuietly(entry.fadeGain);
        resetBgmGainIfIdle(currentCtx, currentBgmGain);
      };
      try {
        prev.source.stop(now + BGM_FADE_OUT_SEC);
      } catch {
        fadingOutEntries.delete(entry);
        stopSourceQuietly(entry.source);
        disconnectQuietly(entry.fadeGain);
        resetBgmGainIfIdle(ctx, bgmGain);
      }
    } else {
      stopSourceQuietly(prev.source);
      disconnectQuietly(prev.fadeGain);
      if (bgmGain && fadingOutEntries.size === 0) {
        bgmGain.gain.value = 0;
      }
    }

    onStateChange?.();
  }

  function startPlayback(
    ctx: AudioContextLike,
    bgmGain: GainNodeLike,
    trackId: BgmTrackId,
    buffer: AudioBufferLike,
  ): void {
    const fadeGain = ctx.createGain();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(fadeGain);
    fadeGain.connect(bgmGain);

    const now = ctx.currentTime;
    fadeGain.gain.cancelScheduledValues?.(now);
    fadeGain.gain.setValueAtTime(0, now);
    fadeGain.gain.linearRampToValueAtTime(1, now + BGM_FADE_IN_SEC);

    const target = computeTargetGain();
    if (fadingOutEntries.size === 0) {
      bgmGain.gain.cancelScheduledValues?.(now);
      bgmGain.gain.setValueAtTime(target, now);
    } else if (bgmGain.gain.value !== target) {
      bgmGain.gain.cancelScheduledValues?.(now);
      bgmGain.gain.setTargetAtTime(target, now, BGM_VOLUME_TIME_CONSTANT_SEC);
    }

    try {
      source.start(now);
    } catch {
      stopSourceQuietly(source);
      disconnectQuietly(fadeGain);
      resetBgmGainIfIdle(ctx, bgmGain);
      return;
    }

    active = { trackId, source, fadeGain };
    onStateChange?.();
  }

  async function loadTrack(
    ctx: AudioContextLike,
    trackId: BgmTrackId,
  ): Promise<AudioBufferLike | null> {
    ensureCacheForContext(ctx);

    const cached = bufferCache.get(trackId);
    if (cached) {
      return cached;
    }

    const inflight = inflightLoads.get(trackId);
    if (inflight) {
      return inflight;
    }

    if (!fetchFn || disposed) {
      return null;
    }

    const promise = (async (): Promise<AudioBufferLike | null> => {
      try {
        const response = await fetchFn(bgmTrackAudioUrl(trackId));
        if (!response.ok || disposed) {
          return null;
        }
        const bytes = await response.arrayBuffer();
        if (disposed) {
          return null;
        }
        const decoded = await ctx.decodeAudioData(bytes);
        if (disposed || cacheForCtx !== ctx) {
          return null;
        }
        bufferCache.set(trackId, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        inflightLoads.delete(trackId);
      }
    })();

    inflightLoads.set(trackId, promise);
    return promise;
  }

  return {
    isPlaying(): boolean {
      return active !== null;
    },

    sync(params: BgmSyncParams): void {
      if (disposed) {
        return;
      }
      const prevBaseVolume = currentBaseVolume;
      currentCtx = params.ctx;
      currentBgmGain = params.bgmGain;
      currentBaseVolume = params.baseVolume;
      desiredTrackId = params.trackId;

      const canPlay =
        params.tableActive &&
        params.enabled &&
        !params.muted &&
        params.ctx !== null &&
        params.bgmGain !== null &&
        params.ctx.state === "running";

      desiredShouldPlay = canPlay;

      if (!canPlay) {
        syncGeneration += 1;
        const shouldFadeOut =
          params.ctx !== null && params.ctx.state === "running";
        stopActivePlayback(params.ctx, params.bgmGain, shouldFadeOut);
        if (!shouldFadeOut) {
          flushFadingOutSources();
          if (params.bgmGain) {
            params.bgmGain.gain.value = 0;
          }
        }
        return;
      }

      const ctx = params.ctx!;
      const bgmGain = params.bgmGain!;

      if (active !== null && active.trackId === params.trackId) {
        if (prevBaseVolume !== currentBaseVolume) {
          const now = ctx.currentTime;
          bgmGain.gain.cancelScheduledValues?.(now);
          bgmGain.gain.setTargetAtTime(
            computeTargetGain(),
            now,
            BGM_VOLUME_TIME_CONSTANT_SEC,
          );
        }
        return;
      }

      if (active !== null) {
        stopActivePlayback(ctx, bgmGain, true);
      }

      ensureCacheForContext(ctx);

      const cached = bufferCache.get(params.trackId);
      if (cached) {
        syncGeneration += 1;
        startPlayback(ctx, bgmGain, params.trackId, cached);
        return;
      }

      const gen = ++syncGeneration;
      void loadTrack(ctx, params.trackId).then((buffer) => {
        if (
          disposed ||
          buffer === null ||
          gen !== syncGeneration ||
          !desiredShouldPlay ||
          desiredTrackId !== params.trackId ||
          currentCtx !== ctx ||
          currentBgmGain !== bgmGain ||
          ctx.state !== "running"
        ) {
          return;
        }
        startPlayback(ctx, bgmGain, params.trackId, buffer);
      });
    },

    setDucked(
      nextDucked: boolean,
      ctx: AudioContextLike | null,
      bgmGain: GainNodeLike | null,
    ): void {
      if (disposed || nextDucked === ducked) {
        return;
      }
      ducked = nextDucked;
      if (
        (active === null && fadingOutEntries.size === 0) ||
        !ctx ||
        ctx.state !== "running" ||
        !bgmGain
      ) {
        return;
      }
      const now = ctx.currentTime;
      const target = computeTargetGain();
      const timeConstant = ducked
        ? BGM_DUCK_TIME_CONSTANT_SEC
        : BGM_RECOVER_TIME_CONSTANT_SEC;
      bgmGain.gain.cancelScheduledValues?.(now);
      bgmGain.gain.setTargetAtTime(target, now, timeConstant);
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      syncGeneration += 1;
      desiredShouldPlay = false;
      flushFadingOutSources();
      stopActivePlayback(null, currentBgmGain, false);
      if (currentBgmGain) {
        currentBgmGain.gain.value = 0;
      }
      bufferCache.clear();
      inflightLoads.clear();
      cacheForCtx = null;
      currentCtx = null;
      currentBgmGain = null;
    },
  };
}
