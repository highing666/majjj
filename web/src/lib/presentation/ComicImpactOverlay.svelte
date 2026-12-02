<script lang="ts">
  import PersonaAvatar from "../personas/PersonaAvatar.svelte";
  import { projectPersonaAvatar } from "../personas/personaAtlas";
  import type { Seat } from "../protocol/generated/Seat";
  import { getPersonaMoodMeta } from "../protocol/personas";
  import { seatRelativeSlot, type RelativeSlot } from "../protocol/seats";
  import { getCalligraphyEmblem } from "./calligraphyEmblems";
  import type {
    ImpactMultiRonWinner,
    ImpactTier,
    PiltoverImpactFrame,
  } from "./effectsBus";

  interface Props {
    impact: PiltoverImpactFrame | null;
    viewerSeat?: Seat | null;
    onSkip?: () => void;
  }

  let { impact, viewerSeat = null, onSkip }: Props = $props();

  interface SpeedlineRay {
    x2: string;
    y2: string;
    width: number;
  }

  interface ImpactParticle {
    id: number;
    kind: "spark" | "petal" | "streak";
    angleDeg: number;
    distancePx: number;
    sizePx: number;
    delayMs: number;
    spinDeg: number;
    color: string;
  }

  interface MultiRonSeatBadge {
    winner: ImpactMultiRonWinner;
    slot: RelativeSlot;
  }

  const SPEEDLINE_RAYS: SpeedlineRay[] = Array.from({ length: 28 }, (_, i) => {
    const angleRad = ((i * 360) / 28) * (Math.PI / 180);
    const len = i % 2 === 0 ? 46 : 32;
    const radius = 122 + len;
    return {
      x2: (200 + Math.cos(angleRad) * radius).toFixed(1),
      y2: (200 + Math.sin(angleRad) * radius).toFixed(1),
      width: i % 3 === 0 ? 4.2 : 2.1,
    };
  });

  function buildParticles(tier: ImpactTier): readonly ImpactParticle[] {
    const count = tier === 3 ? 18 : tier === 2 ? 14 : 10;
    const palette =
      tier === 3
        ? ["#FFE7A3", "#F5B841", "#FF7B54", "#FFF5D6"]
        : tier === 2
          ? ["#FFE49E", "#F3A93B", "#58D1C9"]
          : ["#FFDF8E", "#F3A93B", "#FFF1C9"];

    return Array.from({ length: count }, (_, idx) => {
      const step = 360 / count;
      const angleDeg = Math.round(idx * step + (idx % 2 === 0 ? 7 : -5));
      const baseDist = tier === 3 ? 132 : tier === 2 ? 112 : 92;
      const distancePx = baseDist + ((idx * 23) % 48);
      const kind: ImpactParticle["kind"] =
        tier === 3 && idx % 3 === 0
          ? "streak"
          : tier >= 2 && idx % 2 === 0
            ? "petal"
            : "spark";
      return {
        id: idx,
        kind,
        angleDeg,
        distancePx,
        sizePx: kind === "streak" ? 18 : kind === "petal" ? 11 : 7 + (idx % 4),
        delayMs: (idx % 5) * 28,
        spinDeg: (idx % 2 === 0 ? 1 : -1) * (45 + (idx % 4) * 30),
        color: palette[idx % palette.length],
      };
    });
  }

  const PARTICLES_BY_TIER: Record<ImpactTier, readonly ImpactParticle[]> = {
    1: buildParticles(1),
    2: buildParticles(2),
    3: buildParticles(3),
  };

  const CUTIN_PORTRAIT_SIZE = 184;

  const activeEmblem = $derived(
    impact && impact.emblemKey !== null
      ? getCalligraphyEmblem(impact.emblemKey)
      : null,
  );

  const aiPortraitProjection = $derived.by(() => {
    if (!impact || impact.actorCutIn.mode !== "ai_portrait") {
      return null;
    }
    return projectPersonaAvatar(
      impact.actorCutIn.personaId,
      impact.actorCutIn.mood,
      CUTIN_PORTRAIT_SIZE,
    );
  });

  const aiMoodShortLabel = $derived.by(() => {
    if (!impact || impact.actorCutIn.mode !== "ai_portrait") {
      return null;
    }
    return getPersonaMoodMeta(impact.actorCutIn.mood).shortLabel;
  });

  const multiRonBadges = $derived.by<MultiRonSeatBadge[]>(() => {
    if (!impact || impact.actorCutIn.mode !== "multi_ron") {
      return [];
    }
    const baseSeat = viewerSeat ?? "East";
    return impact.actorCutIn.winners.map((winner) => ({
      winner,
      slot: seatRelativeSlot(baseSeat, winner.seat),
    }));
  });

  const activeParticles = $derived.by<readonly ImpactParticle[]>(() => {
    if (!impact || !impact.particles || impact.reducedEffects) {
      return [];
    }
    return PARTICLES_BY_TIER[impact.tier];
  });

  function handleKeyDown(event: KeyboardEvent): void {
    if (!impact?.skippable) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSkip?.();
    }
  }
</script>

{#snippet impactContent(active: PiltoverImpactFrame)}
  {#if active.darkBackdrop && !active.reducedEffects}
    <div class="impact-spotlight-backdrop" aria-hidden="true"></div>
  {/if}

  {#if active.warmFlash && !active.reducedEffects}
    <div class="impact-flash-warm" aria-hidden="true"></div>
  {/if}

  {#if active.kind === "draw_game" && !active.reducedEffects}
    <div class="impact-ink-wash" aria-hidden="true"></div>
  {/if}

  {#if active.actorCutIn.mode === "multi_ron"}
    {#each multiRonBadges as badge (badge.winner.seat)}
      <div
        class="multi-ron-seat-badge slot-{badge.slot}"
        class:is-reduced={active.reducedEffects}
        style:--winner-accent={badge.winner.accentColor ?? "#F3A93B"}
      >
        {#if badge.winner.personaId !== null}
          <span class="multi-ron-avatar-ring">
            <PersonaAvatar
              personaId={badge.winner.personaId}
              mood={badge.winner.mood}
              size={34}
              rounded="full"
            />
          </span>
        {:else}
          <span class="multi-ron-human-dot" aria-hidden="true"></span>
        {/if}
        <span class="multi-ron-seat-name">{badge.winner.displayName}</span>
        {#if badge.winner.aiAssisted}
          <span class="cutin-assist-pill">AI 托管</span>
        {/if}
      </div>
    {/each}
  {/if}

  {#if active.actorCutIn.mode === "ai_portrait" && aiPortraitProjection}
    <div
      class="ai-cutin-strip"
      class:is-reduced={active.reducedEffects}
      style:--actor-accent={active.actorCutIn.accentColor}
    >
      <div class="ai-cutin-sheen" aria-hidden="true"></div>
      <div class="ai-cutin-portrait-slot">
        <span
          class="ai-cutin-portrait"
          role="img"
          aria-label={aiPortraitProjection.ariaLabel}
          style="
            width: {aiPortraitProjection.size}px;
            height: {aiPortraitProjection.size}px;
            background-image: url('{aiPortraitProjection.imageUrl}');
            background-size: {aiPortraitProjection.backgroundSize};
            background-position: {aiPortraitProjection.backgroundPosition};
          "
        ></span>
      </div>
      <div class="ai-cutin-meta">
        <span class="ai-cutin-name">{active.actorCutIn.displayName}</span>
        {#if aiMoodShortLabel}
          <span class="ai-cutin-mood">{aiMoodShortLabel}</span>
        {/if}
      </div>
    </div>
  {/if}

  <div class="impact-focal-stage">
    {#if active.speedlines && !active.reducedEffects}
      <svg
        class="impact-speedlines"
        viewBox="0 0 400 400"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        {#each SPEEDLINE_RAYS as ray, idx (idx)}
          <line
            x1="200"
            y1="200"
            x2={ray.x2}
            y2={ray.y2}
            stroke={active.accentColor}
            stroke-width={ray.width}
            stroke-dasharray="48 160"
            stroke-dashoffset="-48"
            stroke-linecap="round"
          />
        {/each}
      </svg>
    {/if}

    {#if !active.reducedEffects && active.kind !== "draw_game"}
      <div class="impact-aura-halo" aria-hidden="true"></div>
      {#if active.tier >= 2}
        <div
          class="impact-halo-ring impact-halo-ring-inner"
          aria-hidden="true"
        ></div>
        <div
          class="impact-halo-ring impact-halo-ring-outer"
          aria-hidden="true"
        ></div>
      {/if}
    {/if}

    {#if activeParticles.length > 0}
      <div class="impact-particles" aria-hidden="true">
        {#each activeParticles as particle (particle.id)}
          <span
            class="impact-particle particle-{particle.kind}"
            style:--p-angle={`${particle.angleDeg}deg`}
            style:--p-dist={`${particle.distancePx}px`}
            style:--p-size={`${particle.sizePx}px`}
            style:--p-delay={`${particle.delayMs}ms`}
            style:--p-spin={`${particle.spinDeg}deg`}
            style:--p-color={particle.color}
          ></span>
        {/each}
      </div>
    {/if}

    {#if active.actorCutIn.mode === "human_banner"}
      <div
        class="human-nameplate-banner"
        class:is-self={active.actorCutIn.isSelf}
        class:is-reduced={active.reducedEffects}
      >
        <span class="human-banner-seal" aria-hidden="true"></span>
        <span class="human-banner-name">{active.actorCutIn.displayName}</span>
        {#if active.actorCutIn.aiAssisted}
          <span class="cutin-assist-pill">AI 托管</span>
        {/if}
      </div>
    {/if}

    {#if activeEmblem}
      <div class="impact-emblem-wrap">
        <img
          class="impact-emblem-img"
          src={activeEmblem.url}
          alt={active.label}
          width={activeEmblem.width}
          height={activeEmblem.height}
          decoding="async"
        />
      </div>
    {:else}
      <div class="impact-emblem-wrap impact-typo-wrap" aria-label={active.label}>
        <span class="impact-typo-emblem">{active.label}</span>
      </div>
    {/if}

    {#if active.sublabel}
      <div class="impact-sublabel-ribbon">
        <span class="impact-sublabel-text">{active.sublabel}</span>
      </div>
    {/if}
  </div>
{/snippet}

{#if impact}
  {#key impact.id}
    {#if impact.skippable}
      <div
        class="comic-impact-layer is-skippable impact-kind-{impact.kind} impact-tier-{impact.tier}"
        class:is-reduced={impact.reducedEffects}
        class:is-draw={impact.kind === "draw_game"}
        class:has-ai-cutin={impact.actorCutIn.mode === "ai_portrait"}
        style:--impact-accent={impact.accentColor}
        style:--impact-skew={`${impact.skewDeg}deg`}
        role="button"
        tabindex="0"
        aria-label="点按跳过高光特写查看结算"
        onclick={() => onSkip?.()}
        onkeydown={handleKeyDown}
      >
        {@render impactContent(impact)}
        <div class="skip-hint">点按画面立即查看结算</div>
      </div>
    {:else}
      <div
        class="comic-impact-layer impact-kind-{impact.kind} impact-tier-{impact.tier}"
        class:is-reduced={impact.reducedEffects}
        class:is-draw={impact.kind === "draw_game"}
        class:has-ai-cutin={impact.actorCutIn.mode === "ai_portrait"}
        style:--impact-accent={impact.accentColor}
        style:--impact-skew={`${impact.skewDeg}deg`}
        aria-live="polite"
      >
        {@render impactContent(impact)}
      </div>
    {/if}
  {/key}
{/if}

<style>
  .comic-impact-layer {
    position: absolute;
    inset: 0;
    z-index: 30;
    pointer-events: none;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 16px;
    --cutin-portrait-scale: 0.78;
  }

  .comic-impact-layer.is-skippable {
    pointer-events: auto;
    cursor: pointer;
  }

  .comic-impact-layer.is-reduced {
    animation: impactReducedFade 150ms ease-out forwards;
  }

  .impact-spotlight-backdrop {
    position: absolute;
    inset: 0;
    background: radial-gradient(
      circle at 50% 48%,
      rgba(26, 18, 9, 0.28) 0%,
      rgba(8, 10, 14, 0.78) 72%
    );
    animation: impactSpotlightIn 260ms ease-out forwards;
    pointer-events: none;
  }

  .impact-flash-warm {
    position: absolute;
    inset: 0;
    background: radial-gradient(
      circle at 50% 50%,
      rgba(255, 240, 189, 0.56) 0%,
      rgba(255, 212, 128, 0.24) 55%,
      transparent 100%
    );
    animation: impactWarmFlash 160ms ease-out forwards;
    pointer-events: none;
  }

  .impact-tier-3 .impact-flash-warm {
    background: radial-gradient(
      circle at 50% 50%,
      rgba(255, 248, 214, 0.72) 0%,
      rgba(243, 169, 59, 0.34) 58%,
      transparent 100%
    );
  }

  .impact-ink-wash {
    position: absolute;
    inset: 0;
    background: radial-gradient(
      ellipse at 50% 50%,
      rgba(16, 22, 26, 0.58) 0%,
      rgba(12, 16, 20, 0.24) 56%,
      transparent 82%
    );
    animation: impactInkSpread 480ms ease-out forwards;
    pointer-events: none;
  }

  /* AI Persona slanted anime Cut-in strip */
  .ai-cutin-strip {
    position: absolute;
    left: max(10px, env(safe-area-inset-left));
    right: max(10px, env(safe-area-inset-right));
    top: 50%;
    transform: translateY(-50%) skewX(-8deg);
    height: clamp(86px, 28vh, 148px);
    max-width: min(640px, 90vw);
    margin-inline: auto;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 12px;
    padding: 0 24px 0 18px;
    background: linear-gradient(
      102deg,
      color-mix(in srgb, var(--actor-accent, #f3a93b) 28%, #10161d) 0%,
      rgba(15, 21, 29, 0.92) 48%,
      rgba(12, 17, 24, 0.55) 100%
    );
    border-top: 3px solid var(--actor-accent, #f3a93b);
    border-bottom: 3px solid var(--actor-accent, #f3a93b);
    box-shadow:
      0 10px 30px rgba(0, 0, 0, 0.56),
      inset 0 0 24px color-mix(in srgb, var(--actor-accent, #f3a93b) 30%, transparent);
    clip-path: polygon(3% 0%, 100% 0%, 97% 100%, 0% 100%);
    overflow: hidden;
    animation: impactCutInSweep 260ms cubic-bezier(0.18, 0.92, 0.3, 1.05) forwards;
  }

  .impact-tier-2 .ai-cutin-strip,
  .impact-tier-3 .ai-cutin-strip {
    height: clamp(98px, 31vh, 162px);
    box-shadow:
      0 12px 36px rgba(0, 0, 0, 0.68),
      0 0 28px color-mix(in srgb, var(--actor-accent, #f3a93b) 44%, transparent),
      inset 0 0 32px color-mix(in srgb, var(--actor-accent, #f3a93b) 36%, transparent);
  }

  .ai-cutin-strip.is-reduced {
    animation: none;
  }

  .ai-cutin-sheen {
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(
      -26deg,
      rgba(255, 255, 255, 0.05) 0 10px,
      transparent 10px 26px
    );
    pointer-events: none;
  }

  .ai-cutin-portrait-slot {
    position: relative;
    flex: 0 0 auto;
    width: calc(184px * var(--cutin-portrait-scale));
    height: calc(184px * var(--cutin-portrait-scale));
    display: flex;
    align-items: center;
    justify-content: center;
    transform: skewX(8deg);
    margin-left: 4px;
    border-radius: 12px;
    overflow: hidden;
    border: 2px solid color-mix(in srgb, var(--actor-accent, #f3a93b) 82%, #fff);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
    background: #141a22;
  }

  .ai-cutin-portrait {
    display: block;
    flex: 0 0 auto;
    background-repeat: no-repeat;
    transform: scale(var(--cutin-portrait-scale));
    transform-origin: center center;
  }

  .ai-cutin-meta {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    transform: skewX(8deg);
    max-width: 34%;
  }

  .ai-cutin-name {
    font-size: clamp(13px, 2.2vw, 17px);
    font-weight: 900;
    color: #fff3d6;
    letter-spacing: 0.03em;
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.85);
    white-space: nowrap;
  }

  .ai-cutin-mood {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 800;
    color: #10161d;
    background: var(--actor-accent, #f3a93b);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
  }

  /* Center focal stage holding emblem, halo, particles, human banner & sublabel */
  .impact-focal-stage {
    position: relative;
    z-index: 4;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: clamp(4px, 1.2vh, 10px);
    max-width: min(520px, 86vw);
    padding: 4px 12px;
  }

  .has-ai-cutin .impact-focal-stage {
    transform: translateX(clamp(28px, 8vw, 74px));
  }

  .impact-speedlines {
    position: absolute;
    width: min(360px, 82vw, 82vh);
    height: min(360px, 82vw, 82vh);
    pointer-events: none;
    animation: impactSpeedSpin 680ms steps(8, end) forwards;
    opacity: 0.72;
  }

  .impact-tier-3 .impact-speedlines {
    width: min(440px, 92vw, 94vh);
    height: min(440px, 92vw, 94vh);
    opacity: 0.92;
  }

  .impact-aura-halo {
    position: absolute;
    width: clamp(160px, 42vh, 270px);
    height: clamp(120px, 32vh, 210px);
    border-radius: 999px;
    background: radial-gradient(
      circle,
      color-mix(in srgb, var(--impact-accent, #f3a93b) 44%, transparent) 0%,
      color-mix(in srgb, var(--impact-accent, #f3a93b) 14%, transparent) 52%,
      transparent 76%
    );
    filter: blur(8px);
    animation: impactHaloPulse 420ms ease-out forwards;
    pointer-events: none;
  }

  .impact-tier-2 .impact-aura-halo {
    width: clamp(200px, 50vh, 320px);
    height: clamp(148px, 38vh, 250px);
    box-shadow: 0 0 36px rgba(243, 169, 59, 0.32);
  }

  .impact-tier-3 .impact-aura-halo {
    width: clamp(240px, 58vh, 380px);
    height: clamp(176px, 44vh, 290px);
    background: radial-gradient(
      circle,
      rgba(255, 224, 130, 0.62) 0%,
      rgba(243, 146, 55, 0.3) 48%,
      transparent 78%
    );
    box-shadow: 0 0 56px rgba(243, 169, 59, 0.45);
  }

  /* Distinct concentric double-ring halo for Tier 2 (2-3 番) and Tier 3 Hu */
  .impact-halo-ring {
    position: absolute;
    border-radius: 999px;
    pointer-events: none;
  }

  .impact-halo-ring-inner {
    width: clamp(188px, 46vh, 300px);
    height: clamp(134px, 34vh, 224px);
    border: 2px solid rgba(255, 228, 158, 0.8);
    box-shadow:
      0 0 18px rgba(243, 169, 59, 0.48),
      inset 0 0 14px rgba(255, 232, 166, 0.28);
    animation: impactHaloRingInner 460ms cubic-bezier(0.18, 0.88, 0.32, 1)
      forwards;
  }

  .impact-halo-ring-outer {
    width: clamp(232px, 56vh, 368px);
    height: clamp(168px, 42vh, 276px);
    border: 1.5px solid rgba(243, 169, 59, 0.58);
    box-shadow:
      0 0 26px rgba(243, 169, 59, 0.32),
      inset 0 0 10px rgba(88, 209, 201, 0.22);
    animation: impactHaloRingOuter 540ms cubic-bezier(0.16, 0.84, 0.3, 1) 40ms
      forwards;
  }

  .impact-tier-3 .impact-halo-ring-inner {
    width: clamp(216px, 52vh, 346px);
    height: clamp(154px, 38vh, 256px);
    border-width: 2.5px;
    border-color: rgba(255, 240, 190, 0.9);
    box-shadow:
      0 0 26px rgba(255, 196, 82, 0.65),
      inset 0 0 18px rgba(255, 238, 182, 0.36);
  }

  .impact-tier-3 .impact-halo-ring-outer {
    width: clamp(268px, 64vh, 420px);
    height: clamp(194px, 48vh, 314px);
    border-width: 2px;
    border-color: rgba(243, 169, 59, 0.72);
    box-shadow:
      0 0 36px rgba(243, 169, 59, 0.48),
      inset 0 0 14px rgba(255, 214, 128, 0.26);
  }

  /* Pure CSS/DOM lightweight burst particles */
  .impact-particles {
    position: absolute;
    inset: 0;
    pointer-events: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .impact-particle {
    position: absolute;
    width: var(--p-size, 8px);
    height: var(--p-size, 8px);
    background: var(--p-color, #ffe49e);
    border-radius: 50%;
    box-shadow: 0 0 8px var(--p-color, #f3a93b);
    opacity: 0;
    animation: impactParticleBurst 560ms cubic-bezier(0.16, 0.84, 0.34, 1)
      var(--p-delay, 0ms) forwards;
  }

  .impact-particle.particle-petal {
    width: calc(var(--p-size, 10px) * 1.15);
    height: calc(var(--p-size, 10px) * 0.62);
    border-radius: 65% 35% 70% 30%;
  }

  .impact-particle.particle-streak {
    width: calc(var(--p-size, 16px) * 1.4);
    height: 3px;
    border-radius: 999px;
    box-shadow: 0 0 12px #ffe49e;
  }

  /* Human nameplate banner (jade & gilded, zero AI portrait) */
  .human-nameplate-banner {
    position: relative;
    z-index: 5;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 16px;
    border-radius: 999px;
    background: linear-gradient(
      90deg,
      rgba(28, 30, 38, 0.94) 0%,
      rgba(56, 44, 24, 0.96) 50%,
      rgba(28, 30, 38, 0.94) 100%
    );
    border: 1.5px solid #e7bc63;
    box-shadow:
      0 4px 14px rgba(0, 0, 0, 0.52),
      0 0 16px rgba(231, 188, 99, 0.34);
    animation: impactBannerDrop 220ms cubic-bezier(0.22, 1.25, 0.36, 1) forwards;
  }

  .human-nameplate-banner.is-self {
    background: linear-gradient(
      90deg,
      rgba(13, 44, 38, 0.96) 0%,
      rgba(26, 82, 68, 0.96) 50%,
      rgba(13, 44, 38, 0.96) 100%
    );
    border-color: #f2cb72;
    box-shadow:
      0 4px 16px rgba(0, 0, 0, 0.54),
      0 0 18px rgba(88, 209, 201, 0.32);
  }

  .human-nameplate-banner.is-reduced {
    animation: none;
  }

  .human-banner-seal {
    width: 9px;
    height: 9px;
    border-radius: 2px;
    transform: rotate(45deg);
    background: linear-gradient(135deg, #fff0be 0%, #d89b32 100%);
    box-shadow: 0 0 8px rgba(243, 169, 59, 0.72);
  }

  .human-banner-name {
    font-size: clamp(13px, 2vw, 15px);
    font-weight: 900;
    color: #fff4d6;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }

  .cutin-assist-pill {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 800;
    color: #0e241e;
    background: #8ee5cf;
    border: 1px solid rgba(255, 245, 214, 0.6);
    white-space: nowrap;
  }

  /* Hand-painted transparent WebP calligraphy emblem */
  .impact-emblem-wrap {
    position: relative;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: center;
    animation: impactEmblemSlam 260ms cubic-bezier(0.22, 1.35, 0.36, 1) forwards;
  }

  .is-draw .impact-emblem-wrap {
    animation: impactInkFade 320ms ease-out forwards;
  }

  .is-reduced .impact-emblem-wrap {
    animation: none;
  }

  .impact-emblem-img {
    display: block;
    width: auto;
    height: auto;
    max-width: min(290px, 64vw);
    max-height: clamp(92px, 31vh, 176px);
    object-fit: contain;
    filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.72))
      drop-shadow(0 0 14px color-mix(in srgb, var(--impact-accent, #f3a93b) 42%, transparent));
    user-select: none;
    pointer-events: none;
  }

  .impact-tier-2 .impact-emblem-img {
    max-width: min(330px, 70vw);
    max-height: clamp(104px, 36vh, 200px);
    filter: drop-shadow(0 8px 16px rgba(0, 0, 0, 0.78))
      drop-shadow(0 0 22px rgba(243, 169, 59, 0.56));
  }

  .impact-tier-3 .impact-emblem-img {
    max-width: min(380px, 76vw);
    max-height: clamp(114px, 40vh, 224px);
    filter: drop-shadow(0 10px 20px rgba(0, 0, 0, 0.86))
      drop-shadow(0 0 28px rgba(255, 198, 86, 0.74));
  }

  .is-draw .impact-emblem-img {
    max-height: clamp(86px, 28vh, 154px);
    filter: drop-shadow(0 5px 14px rgba(0, 0, 0, 0.62));
  }

  .is-reduced .impact-emblem-img {
    filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.68));
  }

  /* Typographic calligraphy-style emblem (used by lightweight 报听！ cut-in) */
  .impact-typo-wrap {
    padding: 4px 18px;
  }

  .impact-typo-emblem {
    display: inline-block;
    font-family: "STKaiti", "Kaiti SC", "KaiTi", "Songti SC", "STSong",
      "Noto Serif CJK SC", "PingFang SC", serif;
    font-size: clamp(46px, 14vh, 88px);
    font-weight: 900;
    line-height: 1.05;
    letter-spacing: 0.06em;
    white-space: nowrap;
    background: linear-gradient(180deg, #fff9e3 0%, #ffd978 46%, #e79928 100%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    -webkit-text-stroke: 2.5px #24130a;
    transform: skewX(var(--impact-skew, -7deg));
    filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.82))
      drop-shadow(0 0 18px color-mix(in srgb, var(--impact-accent, #f5be58) 65%, transparent));
    user-select: none;
    pointer-events: none;
  }

  .is-reduced .impact-typo-emblem {
    transform: none;
    filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.72));
  }

  /* Sublabel info ribbon */
  .impact-sublabel-ribbon {
    position: relative;
    z-index: 6;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 4px 16px;
    border-radius: 999px;
    background: rgba(14, 20, 26, 0.92);
    border: 1.5px solid
      color-mix(in srgb, var(--impact-accent, #f3a93b) 78%, #fff);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.52);
  }

  .is-draw .impact-sublabel-ribbon {
    background: rgba(18, 26, 30, 0.88);
    border-color: rgba(159, 178, 182, 0.62);
  }

  .impact-sublabel-text {
    font-size: clamp(12px, 1.9vw, 15px);
    font-weight: 800;
    color: #fff2d6;
    letter-spacing: 0.03em;
    white-space: nowrap;
  }

  /* Multi-Ron pulsing winner seat badges (no stacked slanted strips) */
  .multi-ron-seat-badge {
    position: absolute;
    z-index: 6;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 13px 5px 7px;
    border-radius: 999px;
    background: rgba(16, 22, 29, 0.94);
    border: 2px solid var(--winner-accent, #f3a93b);
    box-shadow:
      0 0 22px color-mix(in srgb, var(--winner-accent, #f3a93b) 62%, transparent),
      0 4px 10px rgba(0, 0, 0, 0.58);
    color: #fff2d6;
    font-size: 13px;
    font-weight: 800;
    animation: impactMultiRonPulse 520ms ease-out forwards;
  }

  .multi-ron-seat-badge.is-reduced {
    animation: none;
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45);
  }

  .multi-ron-avatar-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    border-radius: 999px;
    background: radial-gradient(
      circle,
      rgba(255, 232, 166, 0.9) 0%,
      var(--winner-accent, #f3a93b) 100%
    );
    box-shadow: 0 0 12px color-mix(in srgb, var(--winner-accent, #f3a93b) 72%, transparent);
  }

  .multi-ron-human-dot {
    width: 12px;
    height: 12px;
    margin-left: 5px;
    border-radius: 50%;
    background: radial-gradient(circle, #fff3c4 0%, #f3a93b 70%);
    box-shadow: 0 0 10px rgba(243, 169, 59, 0.85);
  }

  .multi-ron-seat-name {
    white-space: nowrap;
  }

  .slot-top {
    top: max(12px, env(safe-area-inset-top));
    left: 50%;
    transform: translateX(-50%);
  }

  .slot-right {
    top: 50%;
    right: max(14px, env(safe-area-inset-right));
    transform: translateY(-50%);
  }

  .slot-left {
    top: 50%;
    left: max(14px, env(safe-area-inset-left));
    transform: translateY(-50%);
  }

  .slot-bottom {
    bottom: max(48px, calc(env(safe-area-inset-bottom) + 42px));
    left: 50%;
    transform: translateX(-50%);
  }

  .skip-hint {
    position: absolute;
    z-index: 8;
    bottom: max(10px, calc(env(safe-area-inset-bottom) + 8px));
    left: 50%;
    transform: translateX(-50%);
    padding: 4px 12px;
    border-radius: 999px;
    background: rgba(16, 32, 38, 0.9);
    border: 1px solid rgba(243, 169, 59, 0.58);
    color: #f5eedf;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }

  /* Compact mobile landscape adaptation (844x390, 874x402, 844x325 Safari bar) */
  @media (max-height: 440px) {
    .comic-impact-layer {
      --cutin-portrait-scale: 0.56;
    }

    .ai-cutin-strip {
      height: clamp(74px, 28vh, 108px);
      padding: 0 14px 0 10px;
      gap: 8px;
    }

    .impact-tier-2 .ai-cutin-strip,
    .impact-tier-3 .ai-cutin-strip {
      height: clamp(82px, 31vh, 118px);
    }

    .has-ai-cutin .impact-focal-stage {
      transform: translateX(clamp(32px, 9vw, 66px));
    }

    .impact-emblem-img {
      max-height: clamp(72px, 30vh, 120px);
    }

    .impact-tier-2 .impact-emblem-img {
      max-height: clamp(82px, 34vh, 136px);
    }

    .impact-tier-3 .impact-emblem-img {
      max-height: clamp(88px, 37vh, 148px);
    }

    .slot-bottom {
      bottom: max(38px, calc(env(safe-area-inset-bottom) + 34px));
    }
  }

  @keyframes impactReducedFade {
    0% {
      opacity: 0;
    }
    100% {
      opacity: 1;
    }
  }

  @keyframes impactSpotlightIn {
    0% {
      opacity: 0;
    }
    100% {
      opacity: 1;
    }
  }

  @keyframes impactWarmFlash {
    0% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }

  @keyframes impactInkSpread {
    0% {
      opacity: 0;
      transform: scale(0.86);
    }
    100% {
      opacity: 1;
      transform: scale(1.04);
    }
  }

  @keyframes impactSpeedSpin {
    0% {
      transform: scale(0.55) rotate(0deg);
      opacity: 0.95;
    }
    100% {
      transform: scale(1.22) rotate(18deg);
      opacity: 0.2;
    }
  }

  @keyframes impactHaloPulse {
    0% {
      transform: scale(0.55);
      opacity: 0;
    }
    45% {
      transform: scale(1.12);
      opacity: 1;
    }
    100% {
      transform: scale(1);
      opacity: 0.88;
    }
  }

  @keyframes impactHaloRingInner {
    0% {
      transform: scale(0.58);
      opacity: 0;
    }
    50% {
      transform: scale(1.06);
      opacity: 0.95;
    }
    100% {
      transform: scale(1);
      opacity: 0.82;
    }
  }

  @keyframes impactHaloRingOuter {
    0% {
      transform: scale(0.48);
      opacity: 0;
    }
    55% {
      transform: scale(1.08);
      opacity: 0.85;
    }
    100% {
      transform: scale(1.02);
      opacity: 0.68;
    }
  }

  @keyframes impactCutInSweep {
    0% {
      transform: translate(-18%, -50%) skewX(-12deg) scaleY(0.75);
      opacity: 0;
    }
    100% {
      transform: translate(0, -50%) skewX(-8deg) scaleY(1);
      opacity: 1;
    }
  }

  @keyframes impactBannerDrop {
    0% {
      transform: translateY(-14px) scale(0.88);
      opacity: 0;
    }
    100% {
      transform: translateY(0) scale(1);
      opacity: 1;
    }
  }

  @keyframes impactEmblemSlam {
    0% {
      transform: scale(1.72) rotate(var(--impact-skew, -7deg));
      opacity: 0;
    }
    70% {
      transform: scale(0.94) rotate(0deg);
      opacity: 1;
    }
    100% {
      transform: scale(1) rotate(0deg);
      opacity: 1;
    }
  }

  @keyframes impactInkFade {
    0% {
      transform: scale(1.08);
      opacity: 0;
    }
    100% {
      transform: scale(1);
      opacity: 1;
    }
  }

  @keyframes impactParticleBurst {
    0% {
      transform: rotate(var(--p-angle, 0deg)) translateX(10px)
        rotate(0deg) scale(0.45);
      opacity: 0;
    }
    20% {
      opacity: 1;
    }
    100% {
      transform: rotate(var(--p-angle, 0deg))
        translateX(var(--p-dist, 100px))
        rotate(var(--p-spin, 90deg))
        scale(0.2);
      opacity: 0;
    }
  }

  @keyframes impactMultiRonPulse {
    0% {
      opacity: 0;
      filter: brightness(1.4);
    }
    60% {
      opacity: 1;
      filter: brightness(1.18);
    }
    100% {
      opacity: 1;
      filter: brightness(1);
    }
  }
</style>
