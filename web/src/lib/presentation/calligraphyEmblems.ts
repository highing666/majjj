import addedKongUrl from "../../assets/calligraphy/added_kong.webp";
import concealedKongUrl from "../../assets/calligraphy/concealed_kong.webp";
import drawGameUrl from "../../assets/calligraphy/draw_game.webp";
import exposedKongUrl from "../../assets/calligraphy/exposed_kong.webp";
import huRonUrl from "../../assets/calligraphy/hu_ron.webp";
import huZimoUrl from "../../assets/calligraphy/hu_zimo.webp";
import calligraphyManifest from "../../assets/calligraphy/manifest.json";
import multiRonUrl from "../../assets/calligraphy/multi_ron.webp";
import ponUrl from "../../assets/calligraphy/pon.webp";
import robKongUrl from "../../assets/calligraphy/rob_kong.webp";

export const CALLIGRAPHY_EMBLEM_KEYS = [
  "pon",
  "exposed_kong",
  "added_kong",
  "concealed_kong",
  "hu_zimo",
  "hu_ron",
  "rob_kong",
  "multi_ron",
  "draw_game",
] as const;

export type CalligraphyEmblemKey = (typeof CALLIGRAPHY_EMBLEM_KEYS)[number];

export interface CalligraphyEmblemMeta {
  readonly id: CalligraphyEmblemKey;
  readonly label: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
}

interface ManifestEmblemEntry {
  readonly id: string;
  readonly label: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

interface CalligraphyManifestShape {
  readonly version: number;
  readonly format: string;
  readonly emblems: Record<CalligraphyEmblemKey, ManifestEmblemEntry>;
}

const EMBLEM_URLS: Record<CalligraphyEmblemKey, string> = {
  pon: ponUrl,
  exposed_kong: exposedKongUrl,
  added_kong: addedKongUrl,
  concealed_kong: concealedKongUrl,
  hu_zimo: huZimoUrl,
  hu_ron: huRonUrl,
  rob_kong: robKongUrl,
  multi_ron: multiRonUrl,
  draw_game: drawGameUrl,
};

const manifest = calligraphyManifest as unknown as CalligraphyManifestShape;

const CALLIGRAPHY_EMBLEM_REGISTRY: Record<
  CalligraphyEmblemKey,
  CalligraphyEmblemMeta
> = Object.fromEntries(
  CALLIGRAPHY_EMBLEM_KEYS.map((key) => {
    const entry = manifest.emblems[key];
    return [
      key,
      {
        id: key,
        label: entry.label,
        url: EMBLEM_URLS[key],
        width: entry.width,
        height: entry.height,
        aspectRatio: entry.width / entry.height,
      },
    ];
  }),
) as Record<CalligraphyEmblemKey, CalligraphyEmblemMeta>;

/**
 * Resolves the bundled transparent WebP calligraphy emblem URL and manifest
 * dimensions for an `ImpactCutIn` (`高光特写`) key.
 */
export function getCalligraphyEmblem(
  key: CalligraphyEmblemKey,
): CalligraphyEmblemMeta {
  return CALLIGRAPHY_EMBLEM_REGISTRY[key];
}
