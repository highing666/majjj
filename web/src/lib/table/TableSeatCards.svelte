<script lang="ts">
  import { onDestroy } from "svelte";
  import type { ActiveBanterVoiceState } from "../audio/audioTypes";
  import PersonaAvatar from "../personas/PersonaAvatar.svelte";
  import type { PlayerView } from "../protocol/generated/PlayerView";
  import type { Seat } from "../protocol/generated/Seat";
  import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
  import { createAiThinkingIndicatorController } from "./aiThinkingIndicator";
  import { rectToPercentStyle } from "./banterLayout";
  import { isSeatActivelySpeaking } from "./banterVisibility";
  import {
    computeSeatCardAvatarSize,
    type Rect,
    type TableLayout,
  } from "./layout";
  import {
    buildTableSeatCardModels,
    type TableSeatCardModel,
  } from "./viewModel";

  interface Props {
    snapshot: TableSnapshot;
    playerView: PlayerView;
    tableLayout: TableLayout | null;
    activeBanterVoice?: ActiveBanterVoiceState | null;
    reducedEffects?: boolean;
  }

  let {
    snapshot,
    playerView,
    tableLayout,
    activeBanterVoice = null,
    reducedEffects = false,
  }: Props = $props();

  let thinkingSeat = $state<Seat | null>(null);
  const thinkingController = createAiThinkingIndicatorController();
  const unsubscribeThinking = thinkingController.subscribe((seat) => {
    thinkingSeat = seat;
  });

  $effect(() => {
    const activeSeat = playerView.turn.active_seat;
    const activeSeatIsAi =
      activeSeat !== null &&
      snapshot.seats.some(
        (entry) => entry.seat === activeSeat && entry.kind === "Ai",
      );
    thinkingController.observe({
      phase: snapshot.phase,
      publicPhase: playerView.phase,
      activeSeat,
      activeSeatIsAi,
      turnSeq: playerView.seq,
    });
  });

  onDestroy(() => {
    unsubscribeThinking();
    thinkingController.dispose();
  });

  const seatCardModels = $derived(
    buildTableSeatCardModels(snapshot, playerView),
  );

  function rectStyle(layout: TableLayout, rect: Rect): string {
    return rectToPercentStyle(layout, rect, true);
  }

  function seatCardItems(
    layout: TableLayout,
  ): Array<{ model: TableSeatCardModel; rect: Rect }> {
    return (["top", "left", "right"] as const).map((slot) => ({
      model: seatCardModels[slot],
      rect: layout.seatCards[slot],
    }));
  }
</script>

{#if tableLayout}
  <div class="seat-cards-layer" aria-label="对局角色卡区">
    {#each seatCardItems(tableLayout) as item (item.model.slot)}
      {@const avatarPx = computeSeatCardAvatarSize(item.rect)}
      {@const isCompact = item.rect.height < 60 || item.rect.width < 136}
      {@const isUltraCompact = item.rect.height < 42}
      {@const isSpeaking = isSeatActivelySpeaking(
        item.model.seat,
        activeBanterVoice,
      )}
      {@const isThinking =
        item.model.kind === "Ai" &&
        thinkingSeat === item.model.seat &&
        !isSpeaking}
      {@const displayName = item.model.statusSuffix
        ? `${item.model.name}·${item.model.statusSuffix}`
        : item.model.name}
      <div
        class="seat-card seat-card-{item.model.slot}"
        class:seat-card-compact={isCompact}
        class:seat-card-ultra-compact={isUltraCompact}
        class:seat-card-active={item.model.isActive}
        class:seat-card-speaking={isSpeaking}
        class:seat-card-speaking-static={isSpeaking && reducedEffects}
        class:seat-card-thinking={isThinking}
        class:seat-card-human={item.model.kind === "Human"}
        style="{rectStyle(tableLayout, item.rect)} --card-accent: {item.model.accentHex};"
        data-seat={item.model.seat}
        data-kind={item.model.kind}
        data-persona={item.model.personaId ?? undefined}
        data-mood={item.model.mood ?? undefined}
        data-baoting={item.model.isBaoting ? "true" : undefined}
        data-speaking={isSpeaking ? "true" : undefined}
        data-thinking={isThinking ? "true" : undefined}
      >
        <div class="seat-card-avatar-wrap">
          {#if item.model.personaId !== null}
            <PersonaAvatar
              personaId={item.model.personaId}
              mood={item.model.mood}
              size={avatarPx}
              rounded="md"
            />
          {:else}
            <span
              class="human-avatar-badge"
              role="img"
              aria-label="{item.model.role} {item.model.name}"
              style="width: {avatarPx}px; height: {avatarPx}px; font-size: {Math.max(14, Math.round(avatarPx * 0.44))}px;"
            >
              <span class="human-avatar-initial">{item.model.avatarInitial}</span>
              {#if !isSpeaking && !isThinking}
                <span class="human-avatar-tag" aria-hidden="true">人</span>
              {/if}
            </span>
          {/if}

          {#if isSpeaking}
            <span
              class="speaking-pulse-dot"
              class:speaking-pulse-dot-static={reducedEffects}
              aria-hidden="true"
            ></span>
          {:else if isThinking}
            <span
              class="thinking-dots-pill"
              class:thinking-dots-static={reducedEffects}
              role="status"
              aria-label="思考中"
            >
              <span class="thinking-dot"></span>
              <span class="thinking-dot"></span>
              <span class="thinking-dot"></span>
            </span>
          {/if}
        </div>

        <div class="seat-card-body">
          <div class="seat-card-badges">
            <span
              class="seat-role-pill"
              class:seat-role-pill-active={item.model.isActive}
            >
              {item.model.role}
            </span>
            {#if item.model.isDealer}
              <span class="seat-dealer-pill" aria-label="庄家">庄</span>
            {/if}
            <span class="seat-status-slot">
              {#if item.model.isBaoting}
                <span class="seat-baoting-pill" aria-label="已报听">听</span>
              {/if}
            </span>
            {#if isUltraCompact}
              <span
                class="seat-card-name seat-card-name-inline"
                class:seat-card-name-warn={item.model.isOffline || item.model.isAiAssisted}
              >
                {displayName}
              </span>
            {/if}
          </div>

          {#if !isUltraCompact}
            <div
              class="seat-card-name"
              class:seat-card-name-warn={item.model.isOffline || item.model.isAiAssisted}
              title={displayName}
            >
              {displayName}
            </div>
          {/if}

          <div class="seat-card-meta">
            <span
              class="seat-score"
              class:seat-score-active={item.model.isActive}
            >
              {item.model.scoreText}
            </span>
            {#if item.model.moodShortLabel !== null && item.model.badgeBg !== null && item.model.badgeFg !== null}
              <span
                class="seat-mood-pill"
                style="background: {item.model.badgeBg}; color: {item.model.badgeFg};"
              >
                {item.model.moodShortLabel}
              </span>
            {/if}
          </div>
        </div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .seat-cards-layer {
    position: absolute;
    inset: 0;
    z-index: 12;
    pointer-events: none;
    overflow: hidden;
  }

  .seat-card {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 6px 2px 3px;
    border-radius: 12px;
    background: rgba(11, 24, 29, 0.86);
    border: 1px solid rgba(212, 168, 87, 0.42);
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.34);
    overflow: hidden;
    box-sizing: border-box;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui,
      sans-serif;
  }

  .seat-card-compact {
    gap: 4px;
    padding: 2px 4px 2px 2px;
    border-radius: 10px;
  }

  .seat-card-active {
    background: rgba(24, 53, 62, 0.92);
    border-color: var(--card-accent, #f5be58);
    box-shadow:
      0 0 0 1px var(--card-accent, #f5be58),
      0 0 12px rgba(245, 190, 88, 0.42);
  }

  .seat-card-speaking {
    border-color: var(--card-accent, #f5be58);
    box-shadow:
      0 0 0 1.5px var(--card-accent, #f5be58),
      0 0 16px rgba(245, 190, 88, 0.58);
    animation: seatCardVoicePulse 1.15s ease-in-out infinite;
  }

  .seat-card-speaking-static {
    animation: none;
    box-shadow:
      0 0 0 2px var(--card-accent, #f5be58),
      0 0 10px rgba(245, 190, 88, 0.44);
  }

  .seat-card-avatar-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
  }

  .seat-card-avatar-wrap :global(.persona-avatar) {
    box-sizing: border-box;
  }

  .human-avatar-badge {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    border-radius: 10px;
    border: 1.5px solid var(--card-accent, #d4a857);
    background: linear-gradient(145deg, #214a54 0%, #10272d 100%);
    color: #f6eedc;
    font-weight: 800;
    line-height: 1;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
    box-sizing: border-box;
    overflow: hidden;
  }

  .seat-card-compact .human-avatar-badge {
    border-radius: 8px;
  }

  .human-avatar-initial {
    transform: translateY(-1px);
  }

  .human-avatar-tag {
    position: absolute;
    right: 2px;
    bottom: 2px;
    padding: 0 3px;
    border-radius: 4px;
    background: rgba(11, 24, 29, 0.85);
    border: 1px solid rgba(212, 168, 87, 0.55);
    color: #f5be58;
    font-size: 8px;
    font-weight: 800;
    line-height: 1.3;
  }

  .speaking-pulse-dot {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: var(--card-accent, #f5be58);
    border: 1.5px solid #0b181d;
    box-shadow: 0 0 6px var(--card-accent, #f5be58);
    animation: voiceDotPulse 0.9s ease-in-out infinite;
  }

  .speaking-pulse-dot-static {
    animation: none;
  }

  .thinking-dots-pill {
    position: absolute;
    right: -2px;
    bottom: -2px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px 4px;
    border-radius: 999px;
    background: rgba(11, 24, 29, 0.94);
    border: 1px solid rgba(245, 190, 88, 0.78);
    pointer-events: none;
  }

  .thinking-dot {
    width: 3.5px;
    height: 3.5px;
    border-radius: 999px;
    background: #f5be58;
    animation: thinkingDotBreath 1.2s ease-in-out infinite;
  }

  .thinking-dot:nth-child(2) {
    animation-delay: 0.2s;
  }

  .thinking-dot:nth-child(3) {
    animation-delay: 0.4s;
  }

  .thinking-dots-static .thinking-dot {
    animation: none;
    opacity: 0.9;
  }

  .seat-card-body {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
  }

  .seat-card-compact .seat-card-body {
    gap: 1px;
  }

  .seat-card-badges {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    overflow: hidden;
  }

  .seat-card-compact .seat-card-badges {
    gap: 2px;
  }

  .seat-role-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    padding: 1px 5px;
    border-radius: 5px;
    background: #264852;
    color: #f5eedf;
    font-size: 10px;
    font-weight: 800;
    line-height: 1.2;
    white-space: nowrap;
  }

  .seat-role-pill-active {
    background: #265663;
  }

  .seat-card-compact .seat-role-pill {
    padding: 0 3px;
    border-radius: 4px;
    font-size: 8.5px;
    line-height: 1.3;
  }

  .seat-dealer-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    padding: 1px 4px;
    border-radius: 5px;
    background: #d9483b;
    color: #f5eedf;
    font-size: 10px;
    font-weight: 800;
    line-height: 1.2;
    white-space: nowrap;
  }

  .seat-card-compact .seat-dealer-pill {
    padding: 0 3px;
    border-radius: 4px;
    font-size: 8.5px;
    line-height: 1.3;
  }

  .seat-status-slot {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }

  .seat-baoting-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 1px 4px;
    border-radius: 5px;
    background: linear-gradient(180deg, #ffe08a 0%, #eca535 100%);
    color: #181a20;
    font-size: 10px;
    font-weight: 900;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow: 0 0 6px rgba(245, 190, 88, 0.55);
  }

  .seat-card-compact .seat-baoting-pill {
    padding: 0 3px;
    border-radius: 4px;
    font-size: 8.5px;
    line-height: 1.3;
  }

  .seat-card-name {
    color: #f5eedf;
    font-size: 12.5px;
    font-weight: 700;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .seat-card-compact .seat-card-name {
    font-size: 10px;
    line-height: 1.15;
  }

  .seat-card-name-inline {
    flex: 1 1 auto;
    min-width: 0;
  }

  .seat-card-name-warn {
    color: #fbbf24;
  }

  .seat-card-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }

  .seat-card-compact .seat-card-meta {
    gap: 2px;
  }

  .seat-score {
    color: #d4a857;
    font-size: 12px;
    font-weight: 800;
    line-height: 1.15;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .seat-score-active {
    color: #f5be58;
  }

  .seat-card-compact .seat-score {
    font-size: 9.5px;
  }

  .seat-mood-pill {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 800;
    line-height: 1.2;
    white-space: nowrap;
  }

  .seat-card-compact .seat-mood-pill {
    padding: 0 4px;
    font-size: 8.5px;
    line-height: 1.25;
  }

  @keyframes thinkingDotBreath {
    0%,
    100% {
      opacity: 0.35;
      transform: scale(0.85);
    }
    50% {
      opacity: 1;
      transform: scale(1.15);
    }
  }

  @keyframes seatCardVoicePulse {
    0%,
    100% {
      box-shadow:
        0 0 0 1.5px var(--card-accent, #f5be58),
        0 0 9px rgba(245, 190, 88, 0.38);
    }
    50% {
      box-shadow:
        0 0 0 2.5px var(--card-accent, #f5be58),
        0 0 18px rgba(245, 190, 88, 0.72);
    }
  }

  @keyframes voiceDotPulse {
    0%,
    100% {
      transform: scale(0.92);
      opacity: 0.85;
    }
    50% {
      transform: scale(1.22);
      opacity: 1;
    }
  }
</style>
