/**
 * Canonical `牌桌配乐` (`TableBgm`) track identifiers matching `web/public/assets/bgm/manifest.json`.
 */
export const BGM_TRACK_IDS = ["tea_lounge", "night_banquet"] as const;

export type BgmTrackId = (typeof BGM_TRACK_IDS)[number];

export const DEFAULT_BGM_TRACK_ID: BgmTrackId = "tea_lounge";

export const DEFAULT_BGM_VOLUME = 0.28;

export interface BgmTrackMeta {
  readonly id: BgmTrackId;
  readonly title: string;
  readonly style: string;
  readonly file: string;
  readonly loop: boolean;
}

export const BGM_TRACK_CATALOG: Record<BgmTrackId, BgmTrackMeta> = {
  tea_lounge: {
    id: "tea_lounge",
    title: "雀室茶韵",
    style: "新中式 Lo-Fi 爵士",
    file: "tea_lounge.m4a",
    loop: true,
  },
  night_banquet: {
    id: "night_banquet",
    title: "夜宴微醺",
    style: "复古海派/港风爵士",
    file: "night_banquet.m4a",
    loop: true,
  },
};

export const BGM_TRACK_LIST: readonly BgmTrackMeta[] = BGM_TRACK_IDS.map(
  (id) => BGM_TRACK_CATALOG[id],
);

export interface BgmManifestTrack extends BgmTrackMeta {
  readonly durationSec: number;
  readonly sizeBytes: number;
}

export interface BgmManifest {
  readonly version: number;
  readonly defaultTrackId: BgmTrackId;
  readonly tracks: readonly BgmManifestTrack[];
}

const BGM_TRACK_ID_SET: ReadonlySet<string> = new Set(BGM_TRACK_IDS);

export function isBgmTrackId(value: unknown): value is BgmTrackId {
  return typeof value === "string" && BGM_TRACK_ID_SET.has(value);
}

export function normalizeBgmTrackId(
  value: unknown,
  fallback: BgmTrackId = DEFAULT_BGM_TRACK_ID,
): BgmTrackId {
  return isBgmTrackId(value) ? value : fallback;
}

export function bgmTrackAudioUrl(trackId: BgmTrackId): string {
  return `/assets/bgm/${BGM_TRACK_CATALOG[trackId].file}`;
}

export function bgmManifestUrl(): string {
  return "/assets/bgm/manifest.json";
}

export function parseBgmManifest(raw: unknown): BgmManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const version = obj.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return null;
  }
  if (!isBgmTrackId(obj.defaultTrackId)) {
    return null;
  }
  if (!Array.isArray(obj.tracks) || obj.tracks.length === 0) {
    return null;
  }

  const tracks: BgmManifestTrack[] = [];
  const seen = new Set<BgmTrackId>();
  for (const item of obj.tracks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const rec = item as Record<string, unknown>;
    if (!isBgmTrackId(rec.id) || seen.has(rec.id)) {
      return null;
    }
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const style = typeof rec.style === "string" ? rec.style.trim() : "";
    const file = typeof rec.file === "string" ? rec.file.trim() : "";
    const durationSec = rec.durationSec;
    const sizeBytes = rec.sizeBytes;
    const loop = rec.loop;
    if (
      title.length === 0 ||
      style.length === 0 ||
      file.length === 0 ||
      typeof durationSec !== "number" ||
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      typeof sizeBytes !== "number" ||
      !Number.isInteger(sizeBytes) ||
      sizeBytes <= 0 ||
      typeof loop !== "boolean"
    ) {
      return null;
    }
    seen.add(rec.id);
    tracks.push({
      id: rec.id,
      title,
      style,
      file,
      durationSec,
      sizeBytes,
      loop,
    });
  }

  if (!seen.has(obj.defaultTrackId)) {
    return null;
  }

  return {
    version,
    defaultTrackId: obj.defaultTrackId,
    tracks,
  };
}
