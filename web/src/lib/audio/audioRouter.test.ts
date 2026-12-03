import { describe, expect, it, vi } from "vitest";
import { defaultDevicePreferences } from "../preferences/devicePreferences";
import {
  mapLocalUiActionToSemanticEvent,
  mapPlayerEventToSemanticEvent,
  type SemanticMappingContext,
} from "../presentation/semanticEvents";
import type { PlayerEvent } from "../protocol/generated/PlayerEvent";
import type { RevealedHand } from "../protocol/generated/RevealedHand";
import type { SeatInfo } from "../protocol/generated/SeatInfo";
import { ALL_SEATS } from "../protocol/seats";
import { createAudioEventRouter } from "./audioRouter";
import { BGM_FADE_IN_SEC, BGM_FADE_OUT_SEC } from "./bgmPlayer";
import type {
  ActiveBanterVoiceState,
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioContextStateLike,
  AudioNodeLike,
  AudioParamLike,
  AudioSessionLike,
  AudioStatus,
  BiquadFilterNodeLike,
  DynamicsCompressorNodeLike,
  FetchLike,
  GainNodeLike,
  OscillatorNodeLike,
  SfxPlaybackReceipt,
  SfxSlotId,
  StereoPannerNodeLike,
  VoicePackManifest,
  VoiceSlotId,
  VoiceSpriteSlice,
} from "./audioTypes";
import { ALL_VOICE_SLOTS } from "./voicePackSchema";

function makeFakeParam(initial = 0): AudioParamLike {
  const param: AudioParamLike = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    cancelScheduledValues: vi.fn(),
  };
  return param;
}

class FakeEventTarget {
  private listeners = new Map<string, Set<(event?: unknown) => void>>();

  addEventListener(type: string, fn: (event?: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (event?: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ type });
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function createFakeAudioEnv(initialState: AudioContextStateLike = "suspended") {
  let state: AudioContextStateLike = initialState;
  const now = 5.0;
  const stateListeners = new Set<() => void>();
  const destination: AudioNodeLike = { connect: vi.fn() };
  const gainNodes: Array<{ node: GainNodeLike; connectedTo: AudioNodeLike[] }> =
    [];
  const compressors: Array<{
    node: DynamicsCompressorNodeLike;
    connectedTo: AudioNodeLike[];
  }> = [];
  const bufferSources: Array<{
    node: AudioBufferSourceNodeLike;
    connectedTo: AudioNodeLike[];
    createdBufferLength: number | null;
    startArgs: Array<[number?, number?, number?]>;
  }> = [];
  const panners: StereoPannerNodeLike[] = [];

  const ctx: AudioContextLike = {
    get state() {
      return state;
    },
    currentTime: now,
    sampleRate: 44100,
    destination,
    resume: vi.fn(async () => {
      if (state === "suspended") {
        state = "running";
        for (const fn of stateListeners) fn();
      }
    }),
    close: vi.fn(async () => {
      state = "closed";
    }),
    createGain: (): GainNodeLike => {
      const connectedTo: AudioNodeLike[] = [];
      const node: GainNodeLike = {
        gain: makeFakeParam(1),
        connect: vi.fn((dest: AudioNodeLike) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
      };
      gainNodes.push({ node, connectedTo });
      return node;
    },
    createDynamicsCompressor: (): DynamicsCompressorNodeLike => {
      const connectedTo: AudioNodeLike[] = [];
      const node: DynamicsCompressorNodeLike = {
        threshold: makeFakeParam(-10),
        knee: makeFakeParam(18),
        ratio: makeFakeParam(6),
        attack: makeFakeParam(0.002),
        release: makeFakeParam(0.12),
        connect: vi.fn((dest: AudioNodeLike) => {
          connectedTo.push(dest);
          return dest;
        }),
      };
      compressors.push({ node, connectedTo });
      return node;
    },
    createStereoPanner: (): StereoPannerNodeLike => {
      const node: StereoPannerNodeLike = {
        pan: makeFakeParam(0),
        connect: vi.fn((dest: AudioNodeLike) => dest),
      };
      panners.push(node);
      return node;
    },
    createBuffer: (_ch, length, sampleRate): AudioBufferLike => ({
      sampleRate,
      length,
      duration: length / sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: (): AudioBufferSourceNodeLike => {
      const connectedTo: AudioNodeLike[] = [];
      const startArgs: Array<[number?, number?, number?]> = [];
      const record = {
        node: null as unknown as AudioBufferSourceNodeLike,
        connectedTo,
        createdBufferLength: null as number | null,
        startArgs,
      };
      const node: AudioBufferSourceNodeLike = {
        get buffer() {
          return internalBuffer;
        },
        set buffer(b: AudioBufferLike | null) {
          internalBuffer = b;
          record.createdBufferLength = b ? b.length : null;
        },
        playbackRate: makeFakeParam(1),
        loop: false,
        onended: null,
        connect: vi.fn((dest: AudioNodeLike) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
        start: vi.fn((when?: number, offset?: number, duration?: number) => {
          startArgs.push([when, offset, duration]);
        }),
        stop: vi.fn(),
      };
      let internalBuffer: AudioBufferLike | null = null;
      record.node = node;
      bufferSources.push(record);
      return node;
    },
    createOscillator: (): OscillatorNodeLike => ({
      type: "sine",
      frequency: makeFakeParam(440),
      onended: null,
      connect: vi.fn((dest: AudioNodeLike) => dest),
      start: vi.fn(),
      stop: vi.fn(),
    }),
    createBiquadFilter: (): BiquadFilterNodeLike => ({
      type: "bandpass",
      frequency: makeFakeParam(1000),
      Q: makeFakeParam(1),
      connect: vi.fn((dest: AudioNodeLike) => dest),
    }),
    decodeAudioData: vi.fn(async () => ({
      sampleRate: 44100,
      length: 44100,
      duration: 1,
      getChannelData: () => new Float32Array(44100),
    })),
    addEventListener: (_type, listener) => {
      stateListeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      stateListeners.delete(listener);
    },
  };

  const audioSession: AudioSessionLike = { type: "ambient" };
  const docTarget = new FakeEventTarget();
  let visibilityState: DocumentVisibilityState = "visible";

  return {
    ctx,
    destination,
    audioSession,
    docTarget,
    gainNodes,
    compressors,
    bufferSources,
    panners,
    setState(next: AudioContextStateLike) {
      state = next;
      for (const fn of stateListeners) fn();
    },
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      docTarget.dispatch("visibilitychange");
    },
    getVisibilityState: () => visibilityState,
  };
}

function findBgmPlaybacks(
  env: ReturnType<typeof createFakeAudioEnv>,
  bgmGainNode: GainNodeLike,
) {
  return env.bufferSources
    .map((source) => {
      const fadeRecord = env.gainNodes.find(
        (g) =>
          source.connectedTo.includes(g.node) &&
          g.connectedTo.includes(bgmGainNode),
      );
      return fadeRecord ? { source, fadeGain: fadeRecord.node } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

function makeSeats(voicePackSeatEast: string | null = null): [SeatInfo, SeatInfo, SeatInfo, SeatInfo] {
  return ALL_SEATS.map((seat, idx) => ({
    seat,
    kind: idx === 0 ? "Human" : "Ai",
    nickname: `玩家 ${idx + 1}`,
    connected: true,
    ai_assisted: false,
    ai_difficulty: idx === 0 ? null : "Strong",
    ai_style: idx === 0 ? null : "Balanced",
    persona_id: null,
    mood: null,
    voice_pack_id: idx === 0 ? voicePackSeatEast : null,
  })) as [SeatInfo, SeatInfo, SeatInfo, SeatInfo];
}

function emptyRevealedHands(): [RevealedHand, RevealedHand, RevealedHand, RevealedHand] {
  return [
    { seat: "East", closed_tiles: [], drawn_tile: null, melds: [] },
    { seat: "South", closed_tiles: [], drawn_tile: null, melds: [] },
    { seat: "West", closed_tiles: [], drawn_tile: null, melds: [] },
    { seat: "North", closed_tiles: [], drawn_tile: null, melds: [] },
  ];
}

function makeHandSettledEvent(
  seq: number,
  outcome:
    | "DrawGame"
    | {
        Win: {
          winners: Array<{
            seat: "East" | "South" | "West" | "North";
            win_kind: "Tsumo" | "Ron" | "RobKongHu";
            total_fan: number;
          }>;
          discarder: "East" | "South" | "West" | "North" | null;
          winning_tile: number;
        };
      },
): PlayerEvent {
  return {
    seq,
    kind: {
      HandSettled: {
        settlement: {
          wind_round: "East",
          hand_number: 1,
          dealer_streak: 0,
          dealer: "East",
          outcome:
            outcome === "DrawGame"
              ? "DrawGame"
              : {
                  Win: {
                    winners: outcome.Win.winners.map((w) => ({
                      seat: w.seat,
                      win_kind: w.win_kind,
                      items: [],
                      total_fan: w.total_fan,
                      base_points: 1,
                    })),
                    discarder: outcome.Win.discarder,
                    winning_tile: outcome.Win.winning_tile,
                  },
                },
          kong_transfers: [],
          score_deltas: [0, 0, 0, 0],
          new_scores: [0, 0, 0, 0],
          revealed_hands: emptyRevealedHands(),
        },
      },
    },
  };
}

function makeContext(
  wallRemaining = 40,
  voicePackSeatEast: string | null = null,
): SemanticMappingContext {
  return {
    viewer: "East",
    seats: makeSeats(voicePackSeatEast),
    wallRemaining,
  };
}

describe("AudioEventRouter", () => {
  it("builds sfxGain + voGain + bgmGain -> masterGain -> DynamicsCompressorNode -> destination graph and syncs volume/mute", () => {
    const env = createFakeAudioEnv("running");
    const prefs = defaultDevicePreferences(false);
    const router = createAudioEventRouter({
      initialPreferences: { ...prefs, master_volume: 0.7, sfx_volume: 0.5 },
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });

    router.unlockFromGesture();

    // Gain nodes created in order: masterGain, sfxGain, voGain, bgmGain
    expect(env.compressors).toHaveLength(1);
    expect(env.compressors[0]!.connectedTo).toContain(env.destination);
    expect(env.gainNodes).toHaveLength(4);

    const masterRecord = env.gainNodes.find((g) =>
      g.connectedTo.includes(env.compressors[0]!.node),
    );
    expect(masterRecord).toBeDefined();
    expect(masterRecord!.node.gain.value).toBeCloseTo(0.7, 5);

    const subGainRecords = env.gainNodes.filter((g) =>
      g.connectedTo.includes(masterRecord!.node),
    );
    expect(subGainRecords).toHaveLength(3);
    expect(env.gainNodes[1]!.node.gain.value).toBeCloseTo(0.5, 5);
    expect(env.gainNodes[2]!.node.gain.value).toBeCloseTo(1, 5);
    expect(env.gainNodes[3]!.node.gain.value).toBeCloseTo(0, 5);

    // Mute sets masterGain to 0; unmute restores 0.7
    router.applyPreferences({ ...prefs, master_volume: 0.7, sfx_volume: 0.5, muted: true });
    expect(masterRecord!.node.gain.value).toBe(0);
    router.applyPreferences({ ...prefs, master_volume: 0.7, sfx_volume: 0.5, muted: false });
    expect(masterRecord!.node.gain.value).toBeCloseTo(0.7, 5);

    router.dispose();
  });

  it("layers SFX by public info (tsumogiri vs hand-cut/endgame wall<=24, 3 win tiers), relative panning (-0.35/0/+0.35), and local-only UiActionPrompted", () => {
    const env = createFakeAudioEnv("running");
    const played: SfxPlaybackReceipt[] = [];
    const fakeBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn(
        (
          _ctx: AudioContextLike,
          _dest: AudioNodeLike,
          slot: SfxSlotId,
          opts?: { pan?: number },
        ): SfxPlaybackReceipt => {
          const receipt: SfxPlaybackReceipt = {
            backend: "sprite",
            slot,
            variantIndex: 0,
            playbackRate: 1,
            pan: opts?.pan ?? 0,
          };
          played.push(receipt);
          return receipt;
        },
      ),
      dispose: vi.fn(),
    };

    const router = createAudioEventRouter({
      initialPreferences: defaultDevicePreferences(false),
      createAudioContext: () => env.ctx,
      sfxBackend: fakeBackend,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });

    router.unlockFromGesture();

    // 1. Tsumogiri in mid-game (wall=40) -> discard_light; South (下家) -> +0.35
    const tsumogiriEvent: PlayerEvent = {
      seq: 1,
      kind: { TileDiscarded: { seat: "South", tile: 0, is_tsumogiri: true, is_baoting: false } },
    };
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(tsumogiriEvent, makeContext(40)),
    );
    expect(played.at(-1)).toMatchObject({ slot: "discard_light", pan: 0.35 });

    // 2. Hand-cut (is_tsumogiri=false) in mid-game -> discard_heavy; North (上家) -> -0.35
    const handCutEvent: PlayerEvent = {
      seq: 2,
      kind: { TileDiscarded: { seat: "North", tile: 1, is_tsumogiri: false, is_baoting: false } },
    };
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(handCutEvent, makeContext(40)),
    );
    expect(played.at(-1)).toMatchObject({ slot: "discard_heavy", pan: -0.35 });

    // 3. Tsumogiri in endgame (wall <= 24) -> discard_heavy; West (对门) -> 0
    const endgameDiscard: PlayerEvent = {
      seq: 3,
      kind: { TileDiscarded: { seat: "West", tile: 2, is_tsumogiri: true, is_baoting: false } },
    };
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(endgameDiscard, makeContext(24)),
    );
    expect(played.at(-1)).toMatchObject({ slot: "discard_heavy", pan: 0 });

    // 4. AddedKongAttempted -> added_kong_suspense; MeldDeclared(Pon) -> meld_pon; MeldDeclared(AddedKong) -> meld_kong
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 4, kind: { AddedKongAttempted: { seat: "South", tile: 5 } } },
        makeContext(24),
      ),
    );
    expect(played.at(-1)).toMatchObject({
      slot: "added_kong_suspense",
      pan: 0.35,
    });

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 5,
          kind: {
            MeldDeclared: {
              seat: "North",
              meld: { Pon: { tile: 5, from_seat: "East", seq: 4 } },
              kong_score_deltas: [0, 0, 0, 0],
            },
          },
        },
        makeContext(24),
      ),
    );
    expect(played.at(-1)).toMatchObject({ slot: "meld_pon", pan: -0.35 });

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 6,
          kind: {
            MeldDeclared: {
              seat: "East",
              meld: { ConcealedKong: { tile: 9, seq: 6 } },
              kong_score_deltas: [6, -2, -2, -2],
            },
          },
        },
        makeContext(24),
      ),
    );
    expect(played.at(-1)).toMatchObject({ slot: "meld_kong", pan: 0 });

    // 5. Win 3 tiers (0-1 / 2-3 / 4 fan) + DrawGame
    const makeWin = (totalFan: number, seat: "East" | "South" = "East"): PlayerEvent =>
      makeHandSettledEvent(7, {
        Win: {
          winners: [{ seat, win_kind: "Tsumo", total_fan: totalFan }],
          discarder: null,
          winning_tile: 0,
        },
      });

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(makeWin(1), makeContext(20)),
    );
    expect(played.at(-1)?.slot).toBe("win_tier_1");

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(makeWin(3, "South"), makeContext(20)),
    );
    expect(played.at(-1)).toMatchObject({ slot: "win_tier_2", pan: 0.35 });

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(makeWin(4), makeContext(20)),
    );
    expect(played.at(-1)?.slot).toBe("win_tier_3");

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        makeHandSettledEvent(8, "DrawGame"),
        makeContext(0),
      ),
    );
    expect(played.at(-1)?.slot).toBe("draw_game");

    // 6. TileDrawn panning & local UI events (hover/select/pass/confirm)
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 9, kind: { TileDrawn: { seat: "North", tile: null, is_replacement: false, wall_remaining: 39 } } },
        makeContext(39),
      ),
    );
    expect(played.at(-1)).toMatchObject({ slot: "draw", pan: -0.35 });

    router.handleSemanticEvent(
      mapLocalUiActionToSemanticEvent({ type: "UiTileHover", tile: 0, fromDrawn: false }, makeContext(39)),
    );
    expect(played.at(-1)?.slot).toBe("hover");

    router.handleSemanticEvent(
      mapLocalUiActionToSemanticEvent({ type: "UiTileSelect", tile: 0, fromDrawn: true }, makeContext(39)),
    );
    expect(played.at(-1)?.slot).toBe("select");

    router.handleSemanticEvent(
      mapLocalUiActionToSemanticEvent({ type: "UiPassClicked" }, makeContext(39)),
    );
    expect(played.at(-1)?.slot).toBe("pass");

    router.handleSemanticEvent(
      mapLocalUiActionToSemanticEvent({ type: "UiConfirmNextHand" }, makeContext(39)),
    );
    expect(played.at(-1)?.slot).toBe("confirm");

    // 7. UiActionPrompted strictly local-only (must belong to viewer and have actions)
    const countBefore = played.length;
    const nonSelfPrompt = {
      ...mapLocalUiActionToSemanticEvent(
        { type: "UiActionPrompted", actions: [{ Pon: { tile: 5 } }] },
        makeContext(20),
      ),
      relativeRole: "下家" as const,
    };
    router.handleSemanticEvent(nonSelfPrompt);
    expect(played.length).toBe(countBefore);

    const selfPrompt = mapLocalUiActionToSemanticEvent(
      { type: "UiActionPrompted", actions: [{ Pon: { tile: 5 } }] },
      makeContext(20),
    );
    router.handleSemanticEvent(selfPrompt);
    expect(played.at(-1)?.slot).toBe("action_prompt");

    router.dispose();
  });

  it("routes all 46 VoicePack slots (34 tiles, 6 actions, 6 quick emotes) with single-decode slicing, relative panning, and 30ms ducking", async () => {
    const env = createFakeAudioEnv("running");
    const sprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
    ALL_VOICE_SLOTS.forEach((slot, idx) => {
      sprites[slot] = [idx * 0.75, 0.45];
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      const match = url.match(/^\/assets\/vo\/([^/]+)\/manifest\.json$/);
      if (match) {
        const manifest: VoicePackManifest = {
          pack_id: match[1]!,
          version: 1,
          audio: "sprite.m4a",
          sample_rate: 24000,
          duration: ALL_VOICE_SLOTS.length * 0.75,
          sprites,
        };
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith("/sprite.m4a")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(24),
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    });

    const fakeSfxBackend = {
      getMode: () => "procedural" as const,
      ensureLoaded: vi.fn(async () => "procedural" as const),
      play: vi.fn(() => ({
        backend: "procedural" as const,
        slot: "discard_light" as const,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const router = createAudioEventRouter({
      initialPreferences: { ...defaultDevicePreferences(false), sfx_volume: 1 },
      createAudioContext: () => env.ctx,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.preloadVoicePacks(["human_male", "quick_hothead"]);
    router.unlockFromGesture();

    // Wait for preloaded packs to finish decoding once each
    await vi.waitFor(() => {
      expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(2);
    });

    const seats = makeSeats("human_male");
    seats[1] = { ...seats[1], voice_pack_id: "quick_hothead" };
    seats[2] = { ...seats[2], voice_pack_id: "tea_sarcasm" };
    seats[3] = { ...seats[3], voice_pack_id: "stubborn_blamer" };
    const ctx: SemanticMappingContext = {
      viewer: "East",
      seats,
      wallRemaining: 30,
    };

    const finishLatestSource = () => {
      env.bufferSources.at(-1)?.node.onended?.();
    };

    // 1. All 34 discard tiles map to m1..z7 in order
    for (let tile = 0; tile < 34; tile += 1) {
      const countBefore = env.bufferSources.length;
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 100 + tile,
            kind: { TileDiscarded: { seat: "East", tile, is_tsumogiri: true, is_baoting: false } },
          },
          ctx,
        ),
      );
      await vi.waitFor(() => {
        expect(env.bufferSources.length).toBe(countBefore + 1);
      });
      const expectedSlot = ALL_VOICE_SLOTS[tile]!;
      expect(env.bufferSources.at(-1)!.startArgs[0]).toEqual([
        5.0,
        sprites[expectedSlot]![0],
        sprites[expectedSlot]![1],
      ]);
      finishLatestSource();
    }

    // 2. All 6 meld/win action calls + relative panning (South 下家 +0.35, North 上家 -0.35)
    const actionChecks: Array<{
      event: PlayerEvent;
      expectedSlot: VoiceSlotId;
      expectedPan: number;
    }> = [
      {
        event: {
          seq: 201,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { Pon: { tile: 0, from_seat: "East", seq: 201 } },
              kong_score_deltas: null,
            },
          },
        },
        expectedSlot: "pong",
        expectedPan: 0.35,
      },
      {
        event: {
          seq: 202,
          kind: {
            MeldDeclared: {
              seat: "North",
              meld: { ExposedKong: { tile: 1, from_seat: "East", seq: 202 } },
              kong_score_deltas: null,
            },
          },
        },
        expectedSlot: "kong",
        expectedPan: -0.35,
      },
      {
        event: {
          seq: 203,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { AddedKong: { tile: 2, from_seat: "East", seq: 203 } },
              kong_score_deltas: null,
            },
          },
        },
        expectedSlot: "kong",
        expectedPan: 0.35,
      },
      {
        event: {
          seq: 204,
          kind: {
            MeldDeclared: {
              seat: "East",
              meld: { ConcealedKong: { tile: 3, seq: 204 } },
              kong_score_deltas: null,
            },
          },
        },
        expectedSlot: "concealed_kong",
        expectedPan: 0,
      },
      {
        event: makeHandSettledEvent(205, {
          Win: {
            winners: [{ seat: "East", win_kind: "Tsumo", total_fan: 2 }],
            discarder: null,
            winning_tile: 0,
          },
        }),
        expectedSlot: "zimo",
        expectedPan: 0,
      },
      {
        event: makeHandSettledEvent(206, {
          Win: {
            winners: [{ seat: "South", win_kind: "Ron", total_fan: 1 }],
            discarder: "East",
            winning_tile: 0,
          },
        }),
        expectedSlot: "ron",
        expectedPan: 0.35,
      },
      {
        event: makeHandSettledEvent(207, {
          Win: {
            winners: [{ seat: "North", win_kind: "RobKongHu", total_fan: 2 }],
            discarder: "East",
            winning_tile: 0,
          },
        }),
        expectedSlot: "rob_kong",
        expectedPan: -0.35,
      },
    ];

    for (const check of actionChecks) {
      const countBefore = env.bufferSources.length;
      const pannersBefore = env.panners.length;
      router.handleSemanticEvent(mapPlayerEventToSemanticEvent(check.event, ctx));
      await vi.waitFor(() => {
        expect(env.bufferSources.length).toBe(countBefore + 1);
      });
      expect(env.bufferSources.at(-1)!.startArgs[0]).toEqual([
        5.0,
        sprites[check.expectedSlot]![0],
        sprites[check.expectedSlot]![1],
      ]);
      if (check.expectedPan !== 0) {
        expect(env.panners.length).toBe(pannersBefore + 1);
        expect(env.panners.at(-1)!.pan.value).toBeCloseTo(check.expectedPan, 5);
      }
      // Verify sfxGain ducked to 0.45 while active
      const sfxGainNode = env.gainNodes[1]!.node;
      expect(sfxGainNode.gain.value).toBeCloseTo(0.45, 5);
      finishLatestSource();
    }

    router.dispose();
  });

  it("degrades silently when VoicePack returns 404 while keeping SFX playback intact", async () => {
    const env = createFakeAudioEnv("running");
    const fetch404: FetchLike = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    const sfxPlay = vi.fn(() => ({
      backend: "procedural" as const,
      slot: "discard_heavy" as const,
      variantIndex: 0,
      playbackRate: 1,
      pan: 0,
    }));
    const router = createAudioEventRouter({
      initialPreferences: { ...defaultDevicePreferences(false), sfx_volume: 1 },
      createAudioContext: () => env.ctx,
      sfxBackend: {
        getMode: () => "procedural" as const,
        ensureLoaded: vi.fn(async () => "procedural" as const),
        play: sfxPlay,
        dispose: vi.fn(),
      },
      fetchFn: fetch404,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.unlockFromGesture();

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 1, kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: false, is_baoting: false } } },
        makeContext(30, "human_male"),
      ),
    );

    await vi.waitFor(() => {
      expect(fetch404).toHaveBeenCalledWith("/assets/vo/human_male/manifest.json");
    });
    expect(sfxPlay).toHaveBeenCalledTimes(1);
    expect(env.gainNodes[1]!.node.gain.value).toBe(1);
    router.dispose();
  });

  it("enforces Safari audioSession, W3C interrupted guard, 1-sample gesture unlock, visibilitychange resume, and needsResumeCapsule", () => {
    const env = createFakeAudioEnv("suspended");
    const gestureTarget = new FakeEventTarget();
    const statuses: AudioStatus[] = [];

    const router = createAudioEventRouter({
      initialPreferences: defaultDevicePreferences(false),
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });

    router.subscribe((s) => statuses.push(s));

    // Default before first gesture: uninitialized -> needsResumeCapsule is true
    expect(router.getStatus().state).toBe("uninitialized");
    expect(router.getStatus().needsResumeCapsule).toBe(true);

    // Register synchronous gesture unlock on pointerdown/touchend/click/keydown
    const unbind = router.bindGestureUnlock(gestureTarget);
    expect(gestureTarget.listenerCount("pointerdown")).toBe(1);
    expect(gestureTarget.listenerCount("touchend")).toBe(1);
    expect(gestureTarget.listenerCount("click")).toBe(1);
    expect(gestureTarget.listenerCount("keydown")).toBe(1);

    // Synchronous gesture while suspended -> sets audioSession='playback', calls resume(), plays 1-sample silent buffer
    gestureTarget.dispatch("pointerdown");
    expect(env.audioSession.type).toBe("playback");
    expect(env.ctx.resume).toHaveBeenCalledTimes(1);
    expect(
      env.bufferSources.some(
        (s) =>
          s.createdBufferLength === 1 &&
          s.connectedTo.includes(env.destination) &&
          s.startArgs[0]?.[0] === 0,
      ),
    ).toBe(true);
    expect(router.getStatus().state).toBe("running");
    expect(router.getStatus().needsResumeCapsule).toBe(false);

    // Toggle iOS audioSession to ambient
    router.applyPreferences({
      ...defaultDevicePreferences(false),
      ios_audio_session: "ambient",
    });
    expect(env.audioSession.type).toBe("ambient");

    // Transition to W3C 'interrupted' (e.g. Siri/phone call on iPhone)
    env.setState("interrupted");
    expect(router.getStatus().needsResumeCapsule).toBe(true);

    const resumeCallsBeforeInterrupted = (
      env.ctx.resume as ReturnType<typeof vi.fn>
    ).mock.calls.length;

    // MUST NEVER call resume() while state === "interrupted"
    router.unlockFromGesture();
    env.setVisibility("visible");
    router.handleSemanticEvent(
      mapLocalUiActionToSemanticEvent(
        { type: "UiConfirmNextHand" },
        makeContext(30),
      ),
    );
    expect((env.ctx.resume as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      resumeCallsBeforeInterrupted,
    );

    // Transition to 'suspended', then visibilitychange -> visible resumes
    env.setState("suspended");
    expect(router.getStatus().needsResumeCapsule).toBe(true);
    env.setVisibility("visible");
    expect((env.ctx.resume as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      resumeCallsBeforeInterrupted + 1,
    );
    expect(router.getStatus().needsResumeCapsule).toBe(false);

    // Muting hides the resume capsule even if suspended
    env.setState("suspended");
    expect(router.getStatus().needsResumeCapsule).toBe(true);
    router.applyPreferences({
      ...defaultDevicePreferences(false),
      muted: true,
    });
    expect(router.getStatus().needsResumeCapsule).toBe(false);

    unbind();
    expect(gestureTarget.listenerCount("pointerdown")).toBe(0);
    expect(gestureTarget.listenerCount("touchend")).toBe(0);
    expect(gestureTarget.listenerCount("click")).toBe(0);
    expect(gestureTarget.listenerCount("keydown")).toBe(0);

    router.dispose();
  });

  it("enforces unified dual-track arbitration: discard yields during BanterVoice, action calls fire immediately, and shared ducking holds until both tracks finish", async () => {
    const env = createFakeAudioEnv("running");
    const createAudioContext = vi.fn(() => env.ctx);
    const sprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
    ALL_VOICE_SLOTS.forEach((slot, idx) => {
      sprites[slot] = [idx * 0.75, 0.45];
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      const match = url.match(/^\/assets\/vo\/([^/]+)\/manifest\.json$/);
      if (match) {
        const manifest: VoicePackManifest = {
          pack_id: match[1]!,
          version: 1,
          audio: "sprite.m4a",
          sample_rate: 24000,
          duration: ALL_VOICE_SLOTS.length * 0.75,
          sprites,
        };
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith("/sprite.m4a")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(48),
        };
      }
      if (url.startsWith("/api/banter-audio/")) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
          },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(4800));
              controller.close();
            },
          }),
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    });
    const fakeSfxBackend = {
      getMode: () => "procedural" as const,
      ensureLoaded: vi.fn(async () => "procedural" as const),
      play: vi.fn(() => ({
        backend: "procedural" as const,
        slot: "discard_light" as const,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const router = createAudioEventRouter({
      initialPreferences: { ...defaultDevicePreferences(false), sfx_volume: 0.8 },
      createAudioContext,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.preloadVoicePacks(["human_male", "quick_hothead"]);
    router.unlockFromGesture();
    await vi.waitFor(() => {
      expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(2);
    });

    const seats = makeSeats("human_male");
    seats[1] = { ...seats[1], voice_pack_id: "quick_hothead" };
    const ctx: SemanticMappingContext = { viewer: "East", seats, wallRemaining: 30 };

    const speakingHistory: Array<ActiveBanterVoiceState | null> = [];
    router.onBanterVoiceStateChange((active) => speakingHistory.push(active));
    expect(speakingHistory).toEqual([null]);

    // 1. Start BanterVoice on South (下家 -> pan +0.35)
    router.enqueueBanterVoice({
      banterId: "b-1",
      seat: "South",
      audioUrl: "/api/banter-audio/b-1",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "下家",
    });
    await vi.waitFor(() => {
      expect(env.bufferSources).toHaveLength(1);
    });
    const banterSource = env.bufferSources[0]!.node;
    expect(createAudioContext).toHaveBeenCalledTimes(1);
    expect(env.panners.at(-1)!.pan.value).toBeCloseTo(0.35, 5);
    expect(router.getActiveBanterVoice()).toEqual({ seat: "South", banterId: "b-1" });
    expect(speakingHistory.at(-1)).toEqual({ seat: "South", banterId: "b-1" });
    const sfxGainNode = env.gainNodes[1]!.node;
    expect(sfxGainNode.gain.value).toBeCloseTo(0.8 * 0.45, 5);

    // 2. Discard tile call arrives during BanterVoice -> MUST silently yield (SFX still fires, no new VO source!)
    const sfxCallsBefore = fakeSfxBackend.play.mock.calls.length;
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 10, kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: true, is_baoting: false } } },
        ctx,
      ),
    );
    await Promise.resolve();
    expect(fakeSfxBackend.play.mock.calls.length).toBe(sfxCallsBefore + 1);
    expect(env.bufferSources).toHaveLength(1);
    expect(banterSource.stop).not.toHaveBeenCalled();

    // 3. Action call (Pon) arrives during BanterVoice -> fires IMMEDIATELY without waiting for BanterVoice!
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 11,
          kind: {
            MeldDeclared: {
              seat: "South",
              meld: { Pon: { tile: 0, from_seat: "East", seq: 10 } },
              kong_score_deltas: null,
            },
          },
        },
        ctx,
      ),
    );
    await vi.waitFor(() => {
      expect(env.bufferSources).toHaveLength(2);
    });
    const ponSource = env.bufferSources[1]!.node;
    expect(banterSource.stop).not.toHaveBeenCalled();

    // 4. Pon finishes while BanterVoice is STILL playing -> sfxGain stays ducked at 0.8 * 0.45!
    ponSource.onended?.();
    expect(sfxGainNode.gain.value).toBeCloseTo(0.8 * 0.45, 5);

    // 5. High-priority Kong arrives during BanterVoice -> fires IMMEDIATELY!
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 13,
          kind: {
            MeldDeclared: {
              seat: "East",
              meld: { ConcealedKong: { tile: 0, seq: 13 } },
              kong_score_deltas: null,
            },
          },
        },
        ctx,
      ),
    );
    await vi.waitFor(() => {
      expect(env.bufferSources).toHaveLength(3);
    });
    const kongSource = env.bufferSources[2]!.node;

    // 6. BanterVoice finishes while Kong VO is STILL playing -> sfxGain stays ducked until Kong VO ends!
    banterSource.onended?.();
    expect(router.getActiveBanterVoice()).toBeNull();
    expect(sfxGainNode.gain.value).toBeCloseTo(0.8 * 0.45, 5);

    // 7. Kong VO finishes -> BOTH tracks idle -> sfxGain restores cleanly to 0.8!
    kongSource.onended?.();
    expect(sfxGainNode.gain.value).toBeCloseTo(0.8, 5);

    router.dispose();
  });

  it("flushes BanterVoice and restores sfxGain on HandStarted semantic event and flushBanterVoices()", async () => {
    const env = createFakeAudioEnv("running");
    const fetchFn: FetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
      },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(4800));
          controller.close();
        },
      }),
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(32),
    }));
    const router = createAudioEventRouter({
      initialPreferences: { ...defaultDevicePreferences(false), sfx_volume: 1.0 },
      createAudioContext: () => env.ctx,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.unlockFromGesture();

    // Enqueue 2 banters (1 active + 1 queued)
    router.enqueueBanterVoice({
      banterId: "b-settle-1",
      seat: "South",
      audioUrl: "/api/banter-audio/b-settle-1",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "下家",
    });
    router.enqueueBanterVoice({
      banterId: "b-settle-2",
      seat: "North",
      audioUrl: "/api/banter-audio/b-settle-2",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "上家",
    });
    await vi.waitFor(() => expect(env.bufferSources).toHaveLength(1));
    const sfxGainNode = env.gainNodes[1]!.node;
    expect(sfxGainNode.gain.value).toBeCloseTo(0.45, 5);
    expect(router.getActiveBanterVoice()).toEqual({
      seat: "South",
      banterId: "b-settle-1",
    });

    // HandStarted semantic event stops active banter, clears queue, and restores sfxGain!
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 20,
          kind: {
            HandStarted: {
              wind_round: "East",
              hand_number: 2,
              dealer_streak: 0,
              dealer: "South",
              hand: { closed_tiles: [0, 1, 2], drawn_tile: null },
              wall_remaining: 70,
              scores: [0, 0, 0, 0],
            },
          },
        },
        makeContext(70),
      ),
    );
    expect(env.bufferSources[0]!.node.stop).toHaveBeenCalledTimes(1);
    expect(router.getActiveBanterVoice()).toBeNull();
    expect(sfxGainNode.gain.value).toBeCloseTo(1.0, 5);
    // Queued b-settle-2 must NOT have started
    await Promise.resolve();
    expect(env.bufferSources).toHaveLength(1);

    // Direct flushBanterVoices() also stops active banter & restores sfxGain
    router.enqueueBanterVoice({
      banterId: "b-lobby-1",
      seat: "West",
      audioUrl: "/api/banter-audio/b-lobby-1",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "对门",
    });
    await vi.waitFor(() => expect(env.bufferSources).toHaveLength(2));
    expect(sfxGainNode.gain.value).toBeCloseTo(0.45, 5);

    router.flushBanterVoices();
    expect(env.bufferSources[1]!.node.stop).toHaveBeenCalledTimes(1);
    expect(router.getActiveBanterVoice()).toBeNull();
    expect(sfxGainNode.gain.value).toBeCloseTo(1.0, 5);

    router.dispose();
  });

  it("syncs voice_volume, tile_call_voice_enabled, and banter_voice_enabled via applyPreferences without disturbing sfxGain or Safari interrupted state", async () => {
    const env = createFakeAudioEnv("running");
    const sprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
    ALL_VOICE_SLOTS.forEach((slot, idx) => {
      sprites[slot] = [idx * 0.75, 0.45];
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      if (url.endsWith("/manifest.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pack_id: "human_male",
            version: 1,
            audio: "sprite.m4a",
            sample_rate: 24000,
            duration: ALL_VOICE_SLOTS.length * 0.75,
            sprites,
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.startsWith("/api/banter-audio/")) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
          },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(4800));
              controller.close();
            },
          }),
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(32),
      };
    });

    const initialPrefs = {
      ...defaultDevicePreferences(false),
      sfx_volume: 0.85,
      voice_volume: 0.6,
      tile_call_voice_enabled: true,
      banter_voice_enabled: true,
    };
    const router = createAudioEventRouter({
      initialPreferences: initialPrefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: {
        getMode: () => "procedural" as const,
        ensureLoaded: vi.fn(async () => "procedural" as const),
        play: vi.fn(() => ({
          backend: "procedural" as const,
          slot: "discard_light" as const,
          variantIndex: 0,
          playbackRate: 1,
          pan: 0,
        })),
        dispose: vi.fn(),
      },
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.preloadVoicePacks(["human_male"]);
    router.unlockFromGesture();
    await vi.waitFor(() => expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(1));

    const sfxGainNode = env.gainNodes[1]!.node;
    const voGainNode = env.gainNodes[2]!.node;
    expect(voGainNode.gain.value).toBeCloseTo(0.6, 5);
    expect(sfxGainNode.gain.value).toBeCloseTo(0.85, 5);
    expect(router.getStatus()).toMatchObject({
      voiceVolume: 0.6,
      tileCallVoiceEnabled: true,
      banterVoiceEnabled: true,
    });

    // Adjusting voice_volume via applyPreferences smoothly updates voGain ONLY (sfxGain untouched!)
    const sfxSetTargetBefore = (
      sfxGainNode.gain.setTargetAtTime as ReturnType<typeof vi.fn>
    ).mock.calls.length;
    router.applyPreferences({ ...initialPrefs, voice_volume: 0.35 });
    expect(voGainNode.gain.value).toBeCloseTo(0.35, 5);
    expect(sfxGainNode.gain.value).toBeCloseTo(0.85, 5);
    expect(
      (sfxGainNode.gain.setTargetAtTime as ReturnType<typeof vi.fn>).mock.calls
        .length,
    ).toBe(sfxSetTargetBefore);
    expect(router.getStatus().voiceVolume).toBeCloseTo(0.35, 5);

    // Turning off tile_call_voice_enabled via applyPreferences skips discard calls while keeping action calls + BanterVoice
    router.applyPreferences({
      ...initialPrefs,
      voice_volume: 0.35,
      tile_call_voice_enabled: false,
    });
    const ctx = makeContext(30, "human_male");
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 1, kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: true, is_baoting: false } } },
        ctx,
      ),
    );
    await Promise.resolve();
    expect(env.bufferSources).toHaveLength(0);

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 2,
          kind: {
            MeldDeclared: {
              seat: "East",
              meld: { Pon: { tile: 0, from_seat: "South", seq: 1 } },
              kong_score_deltas: null,
            },
          },
        },
        ctx,
      ),
    );
    await vi.waitFor(() => expect(env.bufferSources).toHaveLength(1));
    env.bufferSources[0]!.node.onended?.();

    router.enqueueBanterVoice({
      banterId: "b-pref-1",
      seat: "South",
      audioUrl: "/api/banter-audio/b-pref-1",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "下家",
    });
    await vi.waitFor(() => expect(env.bufferSources).toHaveLength(2));
    expect(router.getActiveBanterVoice()).toEqual({
      seat: "South",
      banterId: "b-pref-1",
    });

    // Turning off banter_voice_enabled via applyPreferences immediately stops active BanterVoice, restores sfxGain, and skips new fetches
    router.applyPreferences({
      ...initialPrefs,
      voice_volume: 0.35,
      tile_call_voice_enabled: false,
      banter_voice_enabled: false,
    });
    expect(env.bufferSources[1]!.node.stop).toHaveBeenCalledTimes(1);
    expect(router.getActiveBanterVoice()).toBeNull();
    expect(sfxGainNode.gain.value).toBeCloseTo(0.85, 5);

    const fetchCountAfterBanterDisabled = (fetchFn as ReturnType<typeof vi.fn>)
      .mock.calls.length;
    router.enqueueBanterVoice({
      banterId: "b-pref-disabled",
      seat: "West",
      audioUrl: "/api/banter-audio/b-pref-disabled",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "对门",
    });
    await Promise.resolve();
    expect((fetchFn as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      fetchCountAfterBanterDisabled,
    );

    // Re-enable banter voice, enter Safari interrupted state, verify applyPreferences never calls resume()
    router.applyPreferences({
      ...initialPrefs,
      ios_audio_session: "ambient",
      banter_voice_enabled: true,
    });
    expect(env.audioSession.type).toBe("ambient");
    env.setState("interrupted");
    const resumeCountBefore = (env.ctx.resume as ReturnType<typeof vi.fn>).mock
      .calls.length;
    router.applyPreferences({
      ...initialPrefs,
      ios_audio_session: "playback",
      voice_volume: 0.9,
      banter_voice_enabled: true,
    });
    expect(env.audioSession.type).toBe("playback");
    expect((env.ctx.resume as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      resumeCountBefore,
    );
    expect(router.getStatus().needsResumeCapsule).toBe(true);

    // Enqueueing BanterVoice while interrupted does not fetch or play
    const fetchCountWhileInterrupted = (fetchFn as ReturnType<typeof vi.fn>)
      .mock.calls.length;
    router.enqueueBanterVoice({
      banterId: "b-pref-interrupted",
      seat: "West",
      audioUrl: "/api/banter-audio/b-pref-interrupted",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "对门",
    });
    await Promise.resolve();
    expect((fetchFn as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      fetchCountWhileInterrupted,
    );

    router.dispose();
  });

  it("forwards pre-first-chunk banter voice failures via onBanterVoicePreFirstChunkFailure while ignoring mid-stream errors and flushes", async () => {
    const env = createFakeAudioEnv("running");
    const failures: Array<{ banterId: string; seat: string }> = [];
    let midController!: ReadableStreamDefaultController<Uint8Array>;
    const midStream = new ReadableStream<Uint8Array>({
      start(controller) {
        midController = controller;
      },
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      if (url.endsWith("/b-fail-500")) {
        return {
          ok: false,
          status: 500,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith("/b-mid-cut")) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
          },
          body: midStream,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    });

    const router = createAudioEventRouter({
      initialPreferences: {
        ...defaultDevicePreferences(false),
        banter_voice_enabled: true,
      },
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    const unsub = router.onBanterVoicePreFirstChunkFailure((info) =>
      failures.push(info),
    );
    router.unlockFromGesture();

    router.enqueueBanterVoice({
      banterId: "b-fail-500",
      seat: "South",
      audioUrl: "/api/banter-audio/b-fail-500",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "下家",
    });
    router.enqueueBanterVoice({
      banterId: "b-empty-stream",
      seat: "West",
      audioUrl: "/api/banter-audio/b-empty-stream",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "对门",
    });
    await vi.waitFor(() => expect(failures).toHaveLength(2));
    expect(failures).toEqual([
      { banterId: "b-fail-500", seat: "South" },
      { banterId: "b-empty-stream", seat: "West" },
    ]);

    // Mid-stream reader error after chunk 1 started playing -> must NOT notify failure listeners!
    router.enqueueBanterVoice({
      banterId: "b-mid-cut",
      seat: "North",
      audioUrl: "/api/banter-audio/b-mid-cut",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "上家",
    });
    midController.enqueue(new Uint8Array(4800));
    await vi.waitFor(() =>
      expect(router.getActiveBanterVoice()).toEqual({
        seat: "North",
        banterId: "b-mid-cut",
      }),
    );
    midController.error(new Error("mid-stream abort"));
    await Promise.resolve();
    await Promise.resolve();
    router.flushBanterVoices();
    expect(failures).toHaveLength(2);

    unsub();
    router.dispose();
  });

  it("flushes active and queued banter voice playback immediately on AudioContext statechange away from running without firing pre-first-chunk failure", async () => {
    for (const nonRunningState of ["suspended", "interrupted"] as const) {
      const env = createFakeAudioEnv("running");
      const failures: Array<{ banterId: string; seat: string }> = [];
      let liveController!: ReadableStreamDefaultController<Uint8Array>;
      const liveStream = new ReadableStream<Uint8Array>({
        start(controller) {
          liveController = controller;
        },
      });
      const fetchFn: FetchLike = vi.fn(async (url: string) => {
        if (url.endsWith("/b-live")) {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string) =>
                name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
            },
            body: liveStream,
            json: async () => ({}),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        return {
          ok: true,
          status: 200,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(4800));
              controller.close();
            },
          }),
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      });

      const router = createAudioEventRouter({
        initialPreferences: {
          ...defaultDevicePreferences(false),
          banter_voice_enabled: true,
        },
        createAudioContext: () => env.ctx,
        getAudioSession: () => env.audioSession,
        fetchFn,
        documentTarget: env.docTarget,
        getVisibilityState: env.getVisibilityState,
      });
      const unsubFailure = router.onBanterVoicePreFirstChunkFailure((info) =>
        failures.push(info),
      );
      router.unlockFromGesture();

      router.enqueueBanterVoice({
        banterId: "b-live",
        seat: "South",
        audioUrl: "/api/banter-audio/b-live",
        sampleRate: 24000,
        priority: "normal",
        relativeRole: "下家",
      });
      router.enqueueBanterVoice({
        banterId: "b-queued",
        seat: "West",
        audioUrl: "/api/banter-audio/b-queued",
        sampleRate: 24000,
        priority: "highlight",
        relativeRole: "对门",
      });
      liveController.enqueue(new Uint8Array(4800));
      await vi.waitFor(() =>
        expect(router.getActiveBanterVoice()).toEqual({
          seat: "South",
          banterId: "b-live",
        }),
      );
      expect([...router.getPendingBanterVoiceIds()]).toEqual(["b-queued"]);

      // System suspends/interrupts AudioContext -> speaking pulse extinguishes immediately!
      env.setState(nonRunningState);
      expect(router.getActiveBanterVoice()).toBeNull();
      expect([...router.getPendingBanterVoiceIds()]).toEqual([]);
      expect(router.getStatus().state).toBe(nonRunningState);
      expect(failures).toEqual([]);

      unsubFailure();
      router.dispose();
    }
  });

  it("lazy-loads TableBgm only in active table after unlock, keeps lobby zero-prefetch, loops seamlessly, fades out on leave, and supports track switching", async () => {
    const env = createFakeAudioEnv("suspended");
    const fetchedUrls: string[] = [];
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(64),
      };
    });
    const fakeSfxBackend = {
      getMode: () => "procedural" as const,
      ensureLoaded: vi.fn(async () => "procedural" as const),
      play: vi.fn(() => ({
        backend: "procedural" as const,
        slot: "discard_light" as const,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const prefs = defaultDevicePreferences(false);
    const router = createAudioEventRouter({
      initialPreferences: prefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });

    // 1. Lobby stays silent with zero BGM prefetch even after unlock
    router.unlockFromGesture();
    await Promise.resolve();
    expect(fetchedUrls.filter((u) => u.startsWith("/assets/bgm/"))).toEqual([]);
    expect(router.getStatus()).toMatchObject({
      bgmEnabled: true,
      bgmVolume: 0.28,
      bgmTrackId: "tea_lounge",
      bgmPlaying: false,
    });

    const bgmGainNode = env.gainNodes[3]!.node;
    expect(bgmGainNode.gain.value).toBe(0);

    // 2. Entering table triggers lazy fetch of default track and fades in with loop=true
    router.setTableActive(true);
    await vi.waitFor(() => {
      expect(router.getStatus().bgmPlaying).toBe(true);
    });
    expect(fetchedUrls).toEqual(["/assets/bgm/tea_lounge.m4a"]);

    const bgmPlaybacks = findBgmPlaybacks(env, bgmGainNode);
    expect(bgmPlaybacks).toHaveLength(1);
    expect(bgmPlaybacks[0]!.source.node.loop).toBe(true);
    expect(bgmPlaybacks[0]!.fadeGain.gain.setValueAtTime).toHaveBeenCalledWith(
      0,
      5.0,
    );
    expect(
      bgmPlaybacks[0]!.fadeGain.gain.linearRampToValueAtTime,
    ).toHaveBeenCalledWith(1, 5.0 + BGM_FADE_IN_SEC);
    expect(bgmGainNode.gain.value).toBeCloseTo(0.28, 5);

    // 3. Switching track loads night_banquet, fades out old node, and loops new track
    router.applyPreferences({ ...prefs, bgm_track_id: "night_banquet" });
    await vi.waitFor(() => {
      expect(findBgmPlaybacks(env, bgmGainNode)).toHaveLength(2);
    });
    expect(fetchedUrls).toEqual([
      "/assets/bgm/tea_lounge.m4a",
      "/assets/bgm/night_banquet.m4a",
    ]);
    expect(bgmPlaybacks[0]!.source.node.stop).toHaveBeenCalledWith(
      5.0 + BGM_FADE_OUT_SEC,
    );
    bgmPlaybacks[0]!.source.node.onended?.();
    const secondBgm = findBgmPlaybacks(env, bgmGainNode).at(-1)!;
    expect(secondBgm.source.node.loop).toBe(true);
    expect(router.getStatus().bgmTrackId).toBe("night_banquet");

    // 4. Leaving table to lobby smoothly fades out per-source gain and zeroes bgmGain once faded out
    router.setTableActive(false);
    expect(router.getStatus().bgmPlaying).toBe(false);
    expect(secondBgm.fadeGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0,
      5.0 + BGM_FADE_OUT_SEC,
    );
    expect(secondBgm.source.node.stop).toHaveBeenCalledWith(
      5.0 + BGM_FADE_OUT_SEC,
    );
    secondBgm.source.node.onended?.();
    expect(bgmGainNode.gain.value).toBe(0);

    // 5. Re-entering table reuses decoded cache without refetching night_banquet
    router.setTableActive(true);
    await vi.waitFor(() => {
      expect(router.getStatus().bgmPlaying).toBe(true);
    });
    expect(fetchedUrls).toEqual([
      "/assets/bgm/tea_lounge.m4a",
      "/assets/bgm/night_banquet.m4a",
    ]);

    router.dispose();
  });

  it("handles TableBgm fetch/decode failure silently, keeps ios_audio_session strictly decoupled, never switches track in endgame, and recovers after interrupted", async () => {
    const env = createFakeAudioEnv("running");
    let shouldFailFetch = true;
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      if (url.startsWith("/assets/bgm/") && shouldFailFetch) {
        return {
          ok: false,
          status: 503,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(64),
      };
    });
    const fakeSfxBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn((_ctx, _dest, slot: SfxSlotId) => ({
        backend: "sprite" as const,
        slot,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const prefs = defaultDevicePreferences(false);
    const router = createAudioEventRouter({
      initialPreferences: prefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.unlockFromGesture();

    // 1. Failed fetch degrades silently without throwing or blocking SFX
    router.setTableActive(true);
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(router.getStatus().bgmPlaying).toBe(false);

    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 1, kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: true, is_baoting: false } } },
        makeContext(40),
      ),
    );
    expect(fakeSfxBackend.play).toHaveBeenCalledTimes(1);

    // 2. Subsequent retry when toggling track or re-entering succeeds cleanly
    shouldFailFetch = false;
    router.setTableActive(false);
    router.setTableActive(true);
    await vi.waitFor(() => expect(router.getStatus().bgmPlaying).toBe(true));

    const bgmGainNode = env.gainNodes[3]!.node;
    const activeBeforeSessionToggle = findBgmPlaybacks(env, bgmGainNode).at(-1)!
      .source;

    // 3. Switching ios_audio_session between ambient and playback NEVER modifies bgm_enabled or stops BGM
    router.applyPreferences({ ...prefs, ios_audio_session: "ambient" });
    expect(env.audioSession.type).toBe("ambient");
    expect(router.getStatus().bgmEnabled).toBe(true);
    expect(router.getStatus().bgmPlaying).toBe(true);
    expect(activeBeforeSessionToggle.node.stop).not.toHaveBeenCalled();

    router.applyPreferences({ ...prefs, ios_audio_session: "playback" });
    expect(env.audioSession.type).toBe("playback");
    expect(router.getStatus().bgmEnabled).toBe(true);
    expect(router.getStatus().bgmPlaying).toBe(true);
    expect(activeBeforeSessionToggle.node.stop).not.toHaveBeenCalled();

    // 4. Endgame discards (wall <= 10) NEVER switch BGM track
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        { seq: 2, kind: { TileDiscarded: { seat: "South", tile: 5, is_tsumogiri: false, is_baoting: false } } },
        makeContext(8),
      ),
    );
    expect(router.getStatus().bgmTrackId).toBe("tea_lounge");
    expect(activeBeforeSessionToggle.node.stop).not.toHaveBeenCalled();

    // 5. Safari interrupted state stops BGM cleanly, and returning to running resumes it
    env.setState("interrupted");
    expect(activeBeforeSessionToggle.node.stop).toHaveBeenCalled();
    expect(router.getStatus().bgmPlaying).toBe(false);

    env.setState("running");
    await vi.waitFor(() => expect(router.getStatus().bgmPlaying).toBe(true));

    router.dispose();
  });

  it("ducks TableBgm to ~0.35x on BanterVoice, non-discard VoicePack shouts, and Hu/meld SFX stingers while leaving discard tile calls unducked", async () => {
    vi.useFakeTimers();
    try {
      const env = createFakeAudioEnv("running");
      const sprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
      ALL_VOICE_SLOTS.forEach((slot, idx) => {
        sprites[slot] = [idx * 0.75, 0.45];
      });

      const fetchFn: FetchLike = vi.fn(async (url: string) => {
        if (url.endsWith("/manifest.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pack_id: "human_male",
              version: 1,
              audio: "sprite.m4a",
              sample_rate: 24000,
              duration: ALL_VOICE_SLOTS.length * 0.75,
              sprites,
            }),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        if (url.startsWith("/api/banter-audio/")) {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string) =>
                name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
            },
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(4800));
                controller.close();
              },
            }),
            json: async () => ({}),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(64),
        };
      });

      const fakeSfxBackend = {
        getMode: () => "sprite" as const,
        ensureLoaded: vi.fn(async () => "sprite" as const),
        play: vi.fn((_ctx, _dest, slot: SfxSlotId) => ({
          backend: "sprite" as const,
          slot,
          variantIndex: 0,
          playbackRate: 1,
          pan: 0,
        })),
        dispose: vi.fn(),
      };

      const prefs = {
        ...defaultDevicePreferences(false),
        bgm_enabled: true,
        bgm_volume: 0.4,
      };
      const router = createAudioEventRouter({
        initialPreferences: prefs,
        createAudioContext: () => env.ctx,
        getAudioSession: () => env.audioSession,
        sfxBackend: fakeSfxBackend,
        fetchFn,
        documentTarget: env.docTarget,
        getVisibilityState: env.getVisibilityState,
      });

      router.preloadVoicePacks(["human_male"]);
      router.unlockFromGesture();
      router.setTableActive(true);
      await vi.waitFor(() => {
        expect(router.getStatus().bgmPlaying).toBe(true);
        expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(2);
      });

      const bgmGainNode = env.gainNodes[3]!.node;
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      const gameCtx = makeContext(30, "human_male");

      // 1. Discard tile-call VO MUST NOT duck TableBgm
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          { seq: 1, kind: { TileDiscarded: { seat: "East", tile: 0, is_tsumogiri: true, is_baoting: false } } },
          gameCtx,
        ),
      );
      await Promise.resolve();
      const discardVoSource = env.bufferSources.at(-1)!;
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);
      discardVoSource.node.onended?.();

      // 2. Non-discard high-priority VoicePack shout (Pon) ducks BGM to 0.35 * 0.4 = 0.14 and recovers on end
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 2,
            kind: {
              MeldDeclared: {
                seat: "East",
                meld: { Pon: { tile: 0, from_seat: "South", seq: 2 } },
                kong_score_deltas: null,
              },
            },
          },
          gameCtx,
        ),
      );
      await Promise.resolve();
      const ponVoSource = env.bufferSources.at(-1)!;
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);
      ponVoSource.node.onended?.();
      vi.advanceTimersByTime(700);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // 3. BanterVoice ducks BGM to 0.35 * 0.4 = 0.14 and recovers when BanterVoice ends
      router.enqueueBanterVoice({
        banterId: "b-duck-1",
        seat: "South",
        audioUrl: "/api/banter-audio/b-duck-1",
        sampleRate: 24000,
        priority: "normal",
        relativeRole: "下家",
      });
      await vi.waitFor(() => expect(router.getActiveBanterVoice()).not.toBeNull());
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      const banterSource = env.bufferSources.at(-1)!;
      banterSource.node.onended?.();
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // 4. Hu / meld SFX stingers duck BGM to 0.35 * 0.4 and recover smoothly after stinger window
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          makeHandSettledEvent(10, {
            Win: {
              winners: [{ seat: "South", win_kind: "Ron", total_fan: 4 }],
              discarder: "East",
              winning_tile: 0,
            },
          }),
          makeContext(20, null),
        ),
      );
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      vi.advanceTimersByTime(2200);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // 5. Meld Pon SFX stinger also ducks BGM and recovers
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 11,
            kind: {
              MeldDeclared: {
                seat: "South",
                meld: { Pon: { tile: 2, from_seat: "East", seq: 11 } },
                kong_score_deltas: null,
              },
            },
          },
          makeContext(20, null),
        ),
      );
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      vi.advanceTimersByTime(700);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // 6. BaotingDeclared triggers baoting action SFX (with seat pan) and ducks BGM:
      // 6a. Seat without a voice pack skips offline VO while SFX stinger ducks BGM
      fakeSfxBackend.play.mockClear();
      const bufferSourcesBeforeBaoting = env.bufferSources.length;
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 12,
            kind: {
              TileDiscarded: {
                seat: "South",
                tile: 4,
                is_tsumogiri: false,
                is_baoting: true,
              },
            },
          },
          makeContext(20, "human_male"),
        ),
      );
      expect(fakeSfxBackend.play).toHaveBeenCalledTimes(1);
      expect(fakeSfxBackend.play).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        "baoting",
        { pan: 0.35 },
      );
      expect(env.bufferSources).toHaveLength(bufferSourcesBeforeBaoting);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      vi.advanceTimersByTime(700);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // 6b. Human seat with human_male pack plays baoting VO, holds BGM ducked until both stinger and VO end
      fakeSfxBackend.play.mockClear();
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 13,
            kind: {
              TileDiscarded: {
                seat: "East",
                tile: 4,
                is_tsumogiri: false,
                is_baoting: true,
              },
            },
          },
          makeContext(20, "human_male"),
        ),
      );
      await Promise.resolve();
      expect(fakeSfxBackend.play).toHaveBeenCalledTimes(1);
      expect(env.bufferSources).toHaveLength(bufferSourcesBeforeBaoting + 1);
      const baotingVoSource = env.bufferSources.at(-1)!;
      const baotingIdx = ALL_VOICE_SLOTS.indexOf("baoting");
      expect(baotingVoSource.startArgs[0]).toEqual([5.0, baotingIdx * 0.75, 0.45]);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      // Even after the 620ms stinger window expires, BGM stays ducked while baoting VO is still active
      vi.advanceTimersByTime(700);
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);

      baotingVoSource.node.onended?.();
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      router.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers TableBgm fetch until audio unlocks, updates bgm_volume smoothly (respecting active ducking), toggles bgm_enabled with cache reuse, and survives decodeAudioData failure", async () => {
    const env = createFakeAudioEnv("suspended");
    let fetchCount = 0;
    const fetchFn: FetchLike = vi.fn(async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(64),
      };
    });
    const fakeSfxBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn((_ctx, _dest, slot: SfxSlotId) => ({
        backend: "sprite" as const,
        slot,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const prefs = defaultDevicePreferences(false);
    const router = createAudioEventRouter({
      initialPreferences: prefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });

    // 1. Entering table before gesture unlock must NOT fetch BGM yet
    router.setTableActive(true);
    await Promise.resolve();
    expect(fetchCount).toBe(0);
    expect(router.getStatus().bgmPlaying).toBe(false);

    // 2. Gesture unlock transitions suspended -> running and lazy-loads BGM once
    router.unlockFromGesture();
    await vi.waitFor(() => expect(router.getStatus().bgmPlaying).toBe(true));
    expect(fetchCount).toBe(1);

    const bgmGainNode = env.gainNodes[3]!.node;
    expect(bgmGainNode.gain.value).toBeCloseTo(0.28, 5);

    // 3. Adjusting bgm_volume while playing smoothly updates bgmGain
    router.applyPreferences({ ...prefs, bgm_volume: 0.5 });
    expect(bgmGainNode.gain.value).toBeCloseTo(0.5, 5);

    // 4. Disabling bgm_enabled fades out & stops; re-enabling resumes from cache without refetch
    const activeBeforeDisable = findBgmPlaybacks(env, bgmGainNode).at(-1)!;
    router.applyPreferences({ ...prefs, bgm_volume: 0.5, bgm_enabled: false });
    expect(router.getStatus().bgmPlaying).toBe(false);
    expect(
      activeBeforeDisable.fadeGain.gain.linearRampToValueAtTime,
    ).toHaveBeenCalledWith(0, 5.0 + BGM_FADE_OUT_SEC);
    activeBeforeDisable.source.node.onended?.();
    expect(bgmGainNode.gain.value).toBe(0);

    router.applyPreferences({ ...prefs, bgm_volume: 0.5, bgm_enabled: true });
    expect(router.getStatus().bgmPlaying).toBe(true);
    expect(bgmGainNode.gain.value).toBeCloseTo(0.5, 5);
    expect(fetchCount).toBe(1);

    // 5. DecodeAudioData failure on track switch degrades silently without throwing
    (env.ctx.decodeAudioData as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("corrupt aac"),
    );
    router.applyPreferences({
      ...prefs,
      bgm_volume: 0.5,
      bgm_enabled: true,
      bgm_track_id: "night_banquet",
    });
    await vi.waitFor(() => expect(fetchCount).toBe(2));
    await Promise.resolve();
    expect(router.getStatus().bgmPlaying).toBe(false);

    router.dispose();
  });

  it("stops active VoicePack VO on AudioContext suspend/interrupt so TableBgm and sfxGain are never stuck ducked after resume", async () => {
    for (const nonRunningState of ["suspended", "interrupted"] as const) {
      const env = createFakeAudioEnv("running");
      const sprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
      ALL_VOICE_SLOTS.forEach((slot, idx) => {
        sprites[slot] = [idx * 0.75, 0.45];
      });

      const fetchFn: FetchLike = vi.fn(async (url: string) => {
        if (url.endsWith("/manifest.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pack_id: "human_male",
              version: 1,
              audio: "sprite.m4a",
              sample_rate: 24000,
              duration: ALL_VOICE_SLOTS.length * 0.75,
              sprites,
            }),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(64),
        };
      });

      const fakeSfxBackend = {
        getMode: () => "sprite" as const,
        ensureLoaded: vi.fn(async () => "sprite" as const),
        play: vi.fn((_ctx, _dest, slot: SfxSlotId) => ({
          backend: "sprite" as const,
          slot,
          variantIndex: 0,
          playbackRate: 1,
          pan: 0,
        })),
        dispose: vi.fn(),
      };

      const prefs = {
        ...defaultDevicePreferences(false),
        sfx_volume: 0.8,
        bgm_enabled: true,
        bgm_volume: 0.4,
      };
      const router = createAudioEventRouter({
        initialPreferences: prefs,
        createAudioContext: () => env.ctx,
        getAudioSession: () => env.audioSession,
        sfxBackend: fakeSfxBackend,
        fetchFn,
        documentTarget: env.docTarget,
        getVisibilityState: env.getVisibilityState,
      });

      router.preloadVoicePacks(["human_male"]);
      router.unlockFromGesture();
      router.setTableActive(true);
      await vi.waitFor(() => {
        expect(router.getStatus().bgmPlaying).toBe(true);
        expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(2);
      });

      const sfxGainNode = env.gainNodes[1]!.node;
      const bgmGainNode = env.gainNodes[3]!.node;
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      // Trigger high-priority Pon VO (ducks BGM to 0.35x and SFX to 0.45x)
      const gameCtx = makeContext(30, "human_male");
      router.handleSemanticEvent(
        mapPlayerEventToSemanticEvent(
          {
            seq: 1,
            kind: {
              MeldDeclared: {
                seat: "East",
                meld: { Pon: { tile: 0, from_seat: "South", seq: 1 } },
                kong_score_deltas: null,
              },
            },
          },
          gameCtx,
        ),
      );
      await Promise.resolve();
      const ponVoSource = env.bufferSources.at(-1)!;

      expect(bgmGainNode.gain.value).toBeCloseTo(0.4 * 0.35, 5);
      expect(sfxGainNode.gain.value).toBeCloseTo(0.8 * 0.45, 5);

      // Simulate iOS Safari suspend/interrupt mid-VO (source.onended does NOT fire!)
      env.setState(nonRunningState);
      expect(ponVoSource.node.stop).toHaveBeenCalled();
      expect(sfxGainNode.gain.value).toBeCloseTo(0.8, 5);

      // Resume AudioContext -> TableBgm restarts at full bgm_volume (0.4), NOT stuck ducked at 0.14!
      env.setState("running");
      await vi.waitFor(() => expect(router.getStatus().bgmPlaying).toBe(true));
      expect(bgmGainNode.gain.value).toBeCloseTo(0.4, 5);

      router.dispose();
    }
  });

  it("promotes 1-fan RobKongHu and 1-fan MultiRon to win_tier_3 SFX matching ImpactCutIn Tier 3", () => {
    const env = createFakeAudioEnv("running");
    const played: SfxPlaybackReceipt[] = [];
    const fakeBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn(
        (
          _ctx: AudioContextLike,
          _dest: AudioNodeLike,
          slot: SfxSlotId,
          opts?: { pan?: number },
        ): SfxPlaybackReceipt => {
          const receipt: SfxPlaybackReceipt = {
            backend: "sprite",
            slot,
            variantIndex: 0,
            playbackRate: 1,
            pan: opts?.pan ?? 0,
          };
          played.push(receipt);
          return receipt;
        },
      ),
      dispose: vi.fn(),
    };

    const router = createAudioEventRouter({
      initialPreferences: defaultDevicePreferences(false),
      createAudioContext: () => env.ctx,
      sfxBackend: fakeBackend,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.unlockFromGesture();

    // 1-fan RobKongHu -> win_tier_3 (panned to winner North = -0.35)
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        makeHandSettledEvent(1, {
          Win: {
            winners: [{ seat: "North", win_kind: "RobKongHu", total_fan: 1 }],
            discarder: "South",
            winning_tile: 12,
          },
        }),
        makeContext(20),
      ),
    );
    expect(played.at(-1)).toMatchObject({ slot: "win_tier_3", pan: -0.35 });

    // 1-fan MultiRon -> win_tier_3 (centered pan = 0)
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        makeHandSettledEvent(2, {
          Win: {
            winners: [
              { seat: "South", win_kind: "Ron", total_fan: 1 },
              { seat: "West", win_kind: "Ron", total_fan: 1 },
            ],
            discarder: "East",
            winning_tile: 5,
          },
        }),
        makeContext(20),
      ),
    );
    expect(played.at(-1)).toMatchObject({ slot: "win_tier_3", pan: 0 });

    router.dispose();
  });

  it("crossfades cached TableBgm track switches via per-source fade GainNodes without hard-stopping the outgoing source or snapping bgmGain to 0", async () => {
    const env = createFakeAudioEnv("running");
    const fetchFn: FetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(64),
    }));
    const fakeSfxBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn((_ctx, _dest, slot: SfxSlotId) => ({
        backend: "sprite" as const,
        slot,
        variantIndex: 0,
        playbackRate: 1,
        pan: 0,
      })),
      dispose: vi.fn(),
    };

    const prefs = defaultDevicePreferences(false);
    const router = createAudioEventRouter({
      initialPreferences: prefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.unlockFromGesture();

    // Before BGM playback starts, constructor gainNodes[0..3] indices stay untouched
    expect(env.gainNodes).toHaveLength(4);
    const bgmGainNode = env.gainNodes[3]!.node;

    // 1. Load and cache both tracks (tea_lounge -> night_banquet)
    router.setTableActive(true);
    await vi.waitFor(() =>
      expect(findBgmPlaybacks(env, bgmGainNode)).toHaveLength(1),
    );

    router.applyPreferences({ ...prefs, bgm_track_id: "night_banquet" });
    await vi.waitFor(() =>
      expect(findBgmPlaybacks(env, bgmGainNode)).toHaveLength(2),
    );
    // Finish the first track's fade-out cleanly
    findBgmPlaybacks(env, bgmGainNode)[0]!.source.node.onended?.();

    const outgoing = findBgmPlaybacks(env, bgmGainNode)[1]!;
    (bgmGainNode.gain.setValueAtTime as ReturnType<typeof vi.fn>).mockClear();
    (outgoing.source.node.stop as ReturnType<typeof vi.fn>).mockClear();

    // 2. Switch back to cached tea_lounge -> outgoing ramps smoothly to 0 and schedules stop(now + BGM_FADE_OUT_SEC), never synchronous stop()
    router.applyPreferences({ ...prefs, bgm_track_id: "tea_lounge" });
    const playbacks = findBgmPlaybacks(env, bgmGainNode);
    expect(playbacks).toHaveLength(3);
    const incoming = playbacks[2]!;

    expect(incoming.fadeGain).not.toBe(outgoing.fadeGain);
    expect(outgoing.fadeGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0,
      5.0 + BGM_FADE_OUT_SEC,
    );
    expect(outgoing.source.node.stop).toHaveBeenCalledTimes(1);
    expect(outgoing.source.node.stop).toHaveBeenCalledWith(
      5.0 + BGM_FADE_OUT_SEC,
    );

    expect(incoming.fadeGain.gain.setValueAtTime).toHaveBeenCalledWith(0, 5.0);
    expect(incoming.fadeGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      1,
      5.0 + BGM_FADE_IN_SEC,
    );

    // Shared bgmGain stays dedicated to bus volume + ducking (never snapped to 0!)
    expect(bgmGainNode.gain.setValueAtTime).not.toHaveBeenCalledWith(
      0,
      expect.any(Number),
    );
    expect(bgmGainNode.gain.value).toBeCloseTo(0.28, 5);

    // Completing outgoing fade-out disconnects its source & fadeGain without zeroing bgmGain
    outgoing.source.node.onended?.();
    expect(outgoing.source.node.disconnect).toHaveBeenCalled();
    expect(outgoing.fadeGain.disconnect).toHaveBeenCalled();
    expect(bgmGainNode.gain.value).toBeCloseTo(0.28, 5);

    // 3. Switching again and immediately suspending hard-stops BOTH fading-out and active sources
    router.applyPreferences({ ...prefs, bgm_track_id: "night_banquet" });
    const fadingDuringSuspend = findBgmPlaybacks(env, bgmGainNode)[2]!;
    const activeDuringSuspend = findBgmPlaybacks(env, bgmGainNode)[3]!;
    (fadingDuringSuspend.source.node.stop as ReturnType<typeof vi.fn>).mockClear();
    (activeDuringSuspend.source.node.stop as ReturnType<typeof vi.fn>).mockClear();

    env.setState("suspended");
    expect(fadingDuringSuspend.source.node.stop).toHaveBeenCalledWith();
    expect(activeDuringSuspend.source.node.stop).toHaveBeenCalledWith();
    expect(bgmGainNode.gain.value).toBe(0);

    router.dispose();
  });

  it("routes TableChatBroadcast to light table_chat SFX with seat pan and zero offline VO or online BanterVoice playback", () => {
    const env = createFakeAudioEnv("running");
    const fetchFn = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    const fakeSfxBackend = {
      getMode: () => "procedural" as const,
      ensureLoaded: vi.fn(async () => "procedural" as const),
      play: vi.fn((_ctx, _dest, slot, opts) => ({
        backend: "procedural" as const,
        slot,
        variantIndex: 0,
        playbackRate: 1,
        pan: opts?.pan ?? 0,
      })),
      dispose: vi.fn(),
    };
    const router = createAudioEventRouter({
      createAudioContext: () => env.ctx,
      fetchFn,
      sfxBackend: fakeSfxBackend,
    });
    router.applyPreferences(defaultDevicePreferences(false));
    router.unlockFromGesture();

    router.handleSemanticEvent({
      type: "TableChatBroadcast",
      seq: null,
      seat: "South",
      relativeRole: "下家",
      actor: {
        displayName: "下家 · 小李",
        seatKind: "Human",
        aiAssisted: false,
        personaId: null,
        mood: null,
      },
      voicePackId: "human_male",
      wallRemaining: 40,
      isTsumogiri: false,
      totalFan: null,
      winKind: null,
      winners: [],
      meldKind: null,
      tile: null,
      isReplacement: false,
      isDrawGame: false,
      isMultiRon: false,
      discarder: null,
      kongScoreDeltas: null,
      fromDrawn: null,
      actions: [],
    });

    expect(fakeSfxBackend.play).toHaveBeenCalledTimes(1);
    expect(fakeSfxBackend.play).toHaveBeenCalledWith(
      env.ctx,
      expect.anything(),
      "table_chat",
      { pan: 0.35 },
    );
    expect(fetchFn).not.toHaveBeenCalled();

    router.dispose();
  });

  it("routes human (incl. AI-assisted) BaotingDeclared to offline baoting VO without discard tile call, bypasses tile_call_voice_enabled, and respects mute and voice_volume === 0", async () => {
    const env = createFakeAudioEnv("running");
    const fullSprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
    ALL_VOICE_SLOTS.forEach((slot, idx) => {
      fullSprites[slot] = [idx * 0.75, 0.4];
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      const match = url.match(/^\/assets\/vo\/([^/]+)\/manifest\.json$/);
      if (match) {
        const packId = match[1]!;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pack_id: packId,
            version: 1,
            audio: "sprite.m4a",
            sample_rate: 24000,
            duration: ALL_VOICE_SLOTS.length * 0.75,
            sprites: fullSprites,
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(64),
      };
    });
    const playedSfx: Array<{ slot: SfxSlotId; pan: number }> = [];
    const fakeSfxBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn((_ctx, _dest, slot: SfxSlotId, opts?: { pan?: number }) => {
        const pan = opts?.pan ?? 0;
        playedSfx.push({ slot, pan });
        return {
          backend: "sprite" as const,
          slot,
          variantIndex: 0,
          playbackRate: 1,
          pan,
        };
      }),
      dispose: vi.fn(),
    };

    const basePrefs = {
      ...defaultDevicePreferences(false),
      sfx_volume: 0.8,
      voice_volume: 0.9,
      tile_call_voice_enabled: false,
      bgm_enabled: false,
    };
    const router = createAudioEventRouter({
      initialPreferences: basePrefs,
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.preloadVoicePacks(["human_male", "human_female"]);
    router.unlockFromGesture();
    await vi.waitFor(() =>
      expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(2),
    );

    const sfxGainNode = env.gainNodes[1]!.node;
    const baotingIdx = ALL_VOICE_SLOTS.indexOf("baoting");
    const seatsWithAiAssistedHuman: [SeatInfo, SeatInfo, SeatInfo, SeatInfo] = [
      {
        seat: "East",
        kind: "Human",
        nickname: "自家",
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: "human_male",
      },
      {
        seat: "South",
        kind: "Human",
        nickname: "托管玩家",
        connected: true,
        ai_assisted: true,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: "human_female",
      },
      {
        seat: "West",
        kind: "Ai",
        nickname: "大川",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "AggressiveFast",
        persona_id: "QuickHothead",
        mood: "Deadpan",
        voice_pack_id: "quick_hothead",
      },
      {
        seat: "North",
        kind: "Ai",
        nickname: "小晚",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "Balanced",
        persona_id: "TeaSarcasm",
        mood: "Deadpan",
        voice_pack_id: "tea_sarcasm",
      },
    ];
    const tableCtx: SemanticMappingContext = {
      viewer: "East",
      seats: seatsWithAiAssistedHuman,
      wallRemaining: 30,
    };

    // 1. With tile_call_voice_enabled=false, normal discard (is_baoting=false) skips VO
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 1,
          kind: {
            TileDiscarded: {
              seat: "South",
              tile: 4,
              is_tsumogiri: false,
              is_baoting: false,
            },
          },
        },
        tableCtx,
      ),
    );
    await Promise.resolve();
    expect(env.bufferSources).toHaveLength(0);
    expect(playedSfx.at(-1)).toEqual({ slot: "discard_heavy", pan: 0.35 });

    // 2. AI-assisted human BaotingDeclared still plays offline baoting slice (with +0.35 pan),
    // skips discard tile VO, plays baoting SFX, and ducks sfxGain over 30ms
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 2,
          kind: {
            TileDiscarded: {
              seat: "South",
              tile: 4,
              is_tsumogiri: false,
              is_baoting: true,
            },
          },
        },
        tableCtx,
      ),
    );
    await Promise.resolve();
    expect(playedSfx.at(-1)).toEqual({ slot: "baoting", pan: 0.35 });
    expect(env.bufferSources).toHaveLength(1);
    expect(env.bufferSources[0]!.startArgs[0]).toEqual([
      5.0,
      baotingIdx * 0.75,
      0.4,
    ]);
    expect(env.panners.at(-1)!.pan.value).toBeCloseTo(0.35, 5);
    expect(sfxGainNode.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      0.8 * 0.45,
      5.0 + 0.03,
    );
    env.bufferSources[0]!.node.onended?.();
    expect(sfxGainNode.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
      0.8,
      5.0 + 0.03,
    );

    // 3. voice_volume === 0 stays silent for VO and skips VO SFX ducking (while SFX still plays)
    router.applyPreferences({ ...basePrefs, voice_volume: 0 });
    (sfxGainNode.gain.linearRampToValueAtTime as ReturnType<typeof vi.fn>).mockClear();
    const sourcesBeforeZeroVol = env.bufferSources.length;
    const sfxBeforeZeroVol = playedSfx.length;
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 3,
          kind: {
            TileDiscarded: {
              seat: "East",
              tile: 10,
              is_tsumogiri: false,
              is_baoting: true,
            },
          },
        },
        tableCtx,
      ),
    );
    await Promise.resolve();
    expect(playedSfx).toHaveLength(sfxBeforeZeroVol + 1);
    expect(playedSfx.at(-1)).toEqual({ slot: "baoting", pan: 0 });
    expect(env.bufferSources).toHaveLength(sourcesBeforeZeroVol);
    expect(sfxGainNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    // 4. muted === true stays completely silent (zero SFX, zero VO)
    router.applyPreferences({ ...basePrefs, voice_volume: 0.9, muted: true });
    const sfxBeforeMute = playedSfx.length;
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 4,
          kind: {
            TileDiscarded: {
              seat: "East",
              tile: 11,
              is_tsumogiri: false,
              is_baoting: true,
            },
          },
        },
        tableCtx,
      ),
    );
    await Promise.resolve();
    expect(playedSfx).toHaveLength(sfxBeforeMute);
    expect(env.bufferSources).toHaveLength(sourcesBeforeZeroVol);

    router.dispose();
  });

  it("silently no-ops offline VO for AI BaotingDeclared without baoting slot and queues AI baoting BanterVoice behind ongoing normal banter", async () => {
    const env = createFakeAudioEnv("running");
    const aiSprites: Partial<Record<VoiceSlotId, VoiceSpriteSlice>> = {};
    ALL_VOICE_SLOTS.filter((slot) => slot !== "baoting").forEach((slot, idx) => {
      aiSprites[slot] = [idx * 0.75, 0.4];
    });
    const fetchFn: FetchLike = vi.fn(async (url: string) => {
      if (url.endsWith("/manifest.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pack_id: "quick_hothead",
            version: 1,
            audio: "sprite.m4a",
            sample_rate: 24000,
            duration: 46 * 0.75,
            sprites: aiSprites,
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.startsWith("/api/banter-audio/")) {
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === "x-audio-sample-rate" ? "24000" : null,
          },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(4800));
              controller.close();
            },
          }),
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(64),
      };
    });
    const fakeSfxBackend = {
      getMode: () => "sprite" as const,
      ensureLoaded: vi.fn(async () => "sprite" as const),
      play: vi.fn((_ctx, _dest, slot: SfxSlotId, opts?: { pan?: number }) => ({
        backend: "sprite" as const,
        slot,
        variantIndex: 0,
        playbackRate: 1,
        pan: opts?.pan ?? 0,
      })),
      dispose: vi.fn(),
    };
    const failures: unknown[] = [];
    const router = createAudioEventRouter({
      initialPreferences: {
        ...defaultDevicePreferences(false),
        bgm_enabled: false,
        banter_voice_enabled: true,
      },
      createAudioContext: () => env.ctx,
      getAudioSession: () => env.audioSession,
      sfxBackend: fakeSfxBackend,
      fetchFn,
      documentTarget: env.docTarget,
      getVisibilityState: env.getVisibilityState,
    });
    router.onBanterVoicePreFirstChunkFailure((failure) => failures.push(failure));
    router.preloadVoicePacks(["quick_hothead"]);
    router.unlockFromGesture();
    await vi.waitFor(() =>
      expect(env.ctx.decodeAudioData).toHaveBeenCalledTimes(1),
    );

    const seats: [SeatInfo, SeatInfo, SeatInfo, SeatInfo] = [
      {
        seat: "East",
        kind: "Human",
        nickname: "自家",
        connected: true,
        ai_assisted: false,
        ai_difficulty: null,
        ai_style: null,
        persona_id: null,
        mood: null,
        voice_pack_id: "human_male",
      },
      {
        seat: "South",
        kind: "Ai",
        nickname: "大川",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "AggressiveFast",
        persona_id: "QuickHothead",
        mood: "Deadpan",
        voice_pack_id: "quick_hothead",
      },
      {
        seat: "West",
        kind: "Ai",
        nickname: "小晚",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "Balanced",
        persona_id: "TeaSarcasm",
        mood: "Deadpan",
        voice_pack_id: "tea_sarcasm",
      },
      {
        seat: "North",
        kind: "Ai",
        nickname: "大鹏",
        connected: true,
        ai_assisted: false,
        ai_difficulty: "Strong",
        ai_style: "Balanced",
        persona_id: "StubbornBlamer",
        mood: "Deadpan",
        voice_pack_id: "stubborn_blamer",
      },
    ];

    // 1. AI BaotingDeclared plays baoting SFX and silently no-ops offline VO (pack lacks baoting slot)
    router.handleSemanticEvent(
      mapPlayerEventToSemanticEvent(
        {
          seq: 10,
          kind: {
            TileDiscarded: {
              seat: "South",
              tile: 6,
              is_tsumogiri: false,
              is_baoting: true,
            },
          },
        },
        { viewer: "East", seats, wallRemaining: 28 },
      ),
    );
    await Promise.resolve();
    expect(fakeSfxBackend.play).toHaveBeenLastCalledWith(
      env.ctx,
      expect.anything(),
      "baoting",
      { pan: 0.35 },
    );
    expect(env.bufferSources).toHaveLength(0);
    expect(failures).toHaveLength(0);

    // 2. Ongoing normal banter from West is NOT interrupted when South's highlight baoting BanterVoice arrives
    router.enqueueBanterVoice({
      banterId: "b-normal-west",
      seat: "West",
      audioUrl: "/api/banter-audio/b-normal-west",
      sampleRate: 24000,
      priority: "normal",
      relativeRole: "对门",
    });
    await vi.waitFor(() =>
      expect(router.getActiveBanterVoice()).toEqual({
        seat: "West",
        banterId: "b-normal-west",
      }),
    );

    const westSource = env.bufferSources.at(-1)!;
    router.enqueueBanterVoice({
      banterId: "b-baoting-south",
      seat: "South",
      audioUrl: "/api/banter-audio/b-baoting-south",
      sampleRate: 24000,
      priority: "highlight",
      relativeRole: "下家",
    });
    expect(westSource.node.stop).not.toHaveBeenCalled();
    expect(router.getActiveBanterVoice()).toEqual({
      seat: "West",
      banterId: "b-normal-west",
    });

    // Once West finishes, queued South baoting BanterVoice plays automatically
    westSource.node.onended?.();
    await vi.waitFor(() =>
      expect(router.getActiveBanterVoice()).toEqual({
        seat: "South",
        banterId: "b-baoting-south",
      }),
    );
    expect(failures).toHaveLength(0);

    router.dispose();
  });
});
