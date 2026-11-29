import chaosInstigatorMetaJson from "../../assets/atlas/personas/ChaosInstigator.json";
import chaosInstigatorWebpUrl from "../../assets/atlas/personas/ChaosInstigator.webp";
import quickHotheadMetaJson from "../../assets/atlas/personas/QuickHothead.json";
import quickHotheadWebpUrl from "../../assets/atlas/personas/QuickHothead.webp";
import stubbornBlamerMetaJson from "../../assets/atlas/personas/StubbornBlamer.json";
import stubbornBlamerWebpUrl from "../../assets/atlas/personas/StubbornBlamer.webp";
import teaSarcasmMetaJson from "../../assets/atlas/personas/TeaSarcasm.json";
import teaSarcasmWebpUrl from "../../assets/atlas/personas/TeaSarcasm.webp";
import tiltedMasterMetaJson from "../../assets/atlas/personas/TiltedMaster.json";
import tiltedMasterWebpUrl from "../../assets/atlas/personas/TiltedMaster.webp";
import type { PersonaId } from "../protocol/generated/PersonaId";
import type { PersonaMood } from "../protocol/generated/PersonaMood";
import {
  getPersonaMeta,
  getPersonaMoodMeta,
  personaFrameKey,
} from "../protocol/personas";

export interface PersonaAtlasFrameRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PersonaAvatarProjection {
  readonly personaId: PersonaId;
  readonly mood: PersonaMood;
  readonly imageUrl: string;
  readonly frameKey: string;
  readonly ariaLabel: string;
  readonly size: number;
  readonly atlasWidth: number;
  readonly atlasHeight: number;
  readonly frame: PersonaAtlasFrameRect;
  readonly backgroundSize: string;
  readonly backgroundPosition: string;
}

interface PersonaAtlasMetaShape {
  readonly frames: Record<string, { readonly frame: PersonaAtlasFrameRect }>;
  readonly meta: {
    readonly image: string;
    readonly size: {
      readonly w: number;
      readonly h: number;
    };
  };
}

interface PersonaAtlasBundle {
  readonly imageUrl: string;
  readonly sheet: PersonaAtlasMetaShape;
}

const PERSONA_ATLASES: Record<PersonaId, PersonaAtlasBundle> = {
  QuickHothead: {
    imageUrl: quickHotheadWebpUrl,
    sheet: quickHotheadMetaJson as unknown as PersonaAtlasMetaShape,
  },
  TeaSarcasm: {
    imageUrl: teaSarcasmWebpUrl,
    sheet: teaSarcasmMetaJson as unknown as PersonaAtlasMetaShape,
  },
  StubbornBlamer: {
    imageUrl: stubbornBlamerWebpUrl,
    sheet: stubbornBlamerMetaJson as unknown as PersonaAtlasMetaShape,
  },
  ChaosInstigator: {
    imageUrl: chaosInstigatorWebpUrl,
    sheet: chaosInstigatorMetaJson as unknown as PersonaAtlasMetaShape,
  },
  TiltedMaster: {
    imageUrl: tiltedMasterWebpUrl,
    sheet: tiltedMasterMetaJson as unknown as PersonaAtlasMetaShape,
  },
};

function formatCssPx(value: number): string {
  const rounded = Number(value.toFixed(4));
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

/**
 * Projects a `(personaId, mood, sizePx)` tuple onto the persona's dedicated
 * 3x2 high-resolution WebP expression atlas (`512x512` per frame), returning
 * the Vite-resolved WebP URL and exact CSS background-crop metrics.
 */
export function projectPersonaAvatar(
  personaId: PersonaId,
  mood: PersonaMood | null,
  sizePx: number,
): PersonaAvatarProjection {
  const personaMeta = getPersonaMeta(personaId);
  const resolvedMood = mood ?? personaMeta.initialMood;
  const moodMeta = getPersonaMoodMeta(resolvedMood);
  const frameKey = personaFrameKey(personaId, resolvedMood);
  const fallbackKey = personaFrameKey(personaId, personaMeta.initialMood);

  const bundle = PERSONA_ATLASES[personaId];
  const atlasWidth = bundle.sheet.meta.size.w;
  const atlasHeight = bundle.sheet.meta.size.h;
  const entry = bundle.sheet.frames[frameKey] ?? bundle.sheet.frames[fallbackKey];
  const frame = entry.frame;

  const safeSize = Math.max(12, Math.round(sizePx));
  const scaleX = safeSize / frame.w;
  const scaleY = safeSize / frame.h;
  const backgroundWidth = atlasWidth * scaleX;
  const backgroundHeight = atlasHeight * scaleY;
  const offsetX = frame.x * scaleX;
  const offsetY = frame.y * scaleY;

  return {
    personaId,
    mood: resolvedMood,
    imageUrl: bundle.imageUrl,
    frameKey,
    ariaLabel: `${personaMeta.name} · ${moodMeta.label}`,
    size: safeSize,
    atlasWidth,
    atlasHeight,
    frame: { ...frame },
    backgroundSize: `${formatCssPx(backgroundWidth)} ${formatCssPx(backgroundHeight)}`,
    backgroundPosition: `${formatCssPx(-offsetX)} ${formatCssPx(-offsetY)}`,
  };
}
