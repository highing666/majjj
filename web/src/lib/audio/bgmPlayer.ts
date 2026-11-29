import type {
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike,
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
}

/**
 * Manages lazy-loaded, seamless-loop `牌桌配乐` (`TableBgm`) playback on the
 * dedicated `bgmGain` bus with smooth fade-in/fade-out, track switching,
 * independent ~0.35x ducking, and silent failure degradation.
 */
export function createBgmPlayer(options: BgmPlayerOptions = {}): BgmPlayer {
  const fetchFn = options.fetchFn ?? defaultFetch();
  const onStateChange = options.onStateChange;

  const bufferCache = new Map<BgmTrackId, AudioBufferLike>();
  const inflightLoads = new Map<BgmTrackId, Promise<AudioBufferLike | null>>();
  const fadingOutSources = new Set<AudioBufferSourceNodeLike>();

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

  function computeTargetGain(): number {
    if (!desiredShouldPlay) {
      return 0;
    }
    return ducked ? currentBaseVolume * BGM_DUCK_FACTOR : currentBaseVolume;
  }

  function flushFadingOutSources(): void {
    for (const source of fadingOutSources) {
      stopSourceQuietly(source);
    }
    fadingOutSources.clear();
  }

  function stopActivePlayback(
    ctx: AudioContextLike | null,
    bgmGain: GainNodeLike | null,
    fadeOut: boolean,
  ): void {
    const prev = active;
    active = null;
    if (prev === null) {
      if (bgmGain && !desiredShouldPlay) {
        if (ctx && ctx.state === "running") {
          const now = ctx.currentTime;
          bgmGain.gain.cancelScheduledValues?.(now);
          bgmGain.gain.setValueAtTime(0, now);
        } else {
          bgmGain.gain.value = 0;
        }
      }
      return;
    }

    if (fadeOut && ctx && ctx.state === "running" && bgmGain) {
      const now = ctx.currentTime;
      bgmGain.gain.cancelScheduledValues?.(now);
      bgmGain.gain.setValueAtTime(bgmGain.gain.value, now);
      bgmGain.gain.linearRampToValueAtTime(0, now + BGM_FADE_OUT_SEC);

      const source = prev.source;
      fadingOutSources.add(source);
      source.onended = () => {
        fadingOutSources.delete(source);
        try {
          source.disconnect?.();
        } catch {
          // Ignore disconnect errors on already-released nodes.
        }
      };
      try {
        source.stop(now + BGM_FADE_OUT_SEC);
      } catch {
        fadingOutSources.delete(source);
        stopSourceQuietly(source);
      }
    } else {
      stopSourceQuietly(prev.source);
      if (bgmGain) {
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
    flushFadingOutSources();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(bgmGain);

    const now = ctx.currentTime;
    const target = computeTargetGain();
    bgmGain.gain.cancelScheduledValues?.(now);
    bgmGain.gain.setValueAtTime(0, now);
    bgmGain.gain.linearRampToValueAtTime(target, now + BGM_FADE_IN_SEC);

    try {
      source.start(now);
    } catch {
      stopSourceQuietly(source);
      bgmGain.gain.value = 0;
      return;
    }

    active = { trackId, source };
    onStateChange?.();
  }

  async function loadTrack(
    ctx: AudioContextLike,
    trackId: BgmTrackId,
  ): Promise<AudioBufferLike | null> {
    if (cacheForCtx !== ctx) {
      bufferCache.clear();
      inflightLoads.clear();
      cacheForCtx = ctx;
    }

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

      if (cacheForCtx !== ctx) {
        bufferCache.clear();
        inflightLoads.clear();
        cacheForCtx = ctx;
      }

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
      if (active === null || !ctx || ctx.state !== "running" || !bgmGain) {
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
      stopActivePlayback(null, currentBgmGain, false);
      flushFadingOutSources();
      bufferCache.clear();
      inflightLoads.clear();
      cacheForCtx = null;
      currentCtx = null;
      currentBgmGain = null;
    },
  };
}
