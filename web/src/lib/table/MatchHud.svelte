<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ActiveBanterVoiceState } from "../audio/audioTypes";
  import { matchModeLabel } from "../lobby/lobbyConfig";
  import {
    resolveFullscreenControl,
    type ViewportDisplayState,
  } from "../platform/viewportDisplay";
  import type { ActiveBanterMap } from "../presentation/presentationQueue";
  import type { PlayerAction } from "../protocol/generated/PlayerAction";
  import type { PlayerView } from "../protocol/generated/PlayerView";
  import type { QuickEmote } from "../protocol/generated/QuickEmote";
  import type { Seat } from "../protocol/generated/Seat";
  import type { TablePace } from "../protocol/generated/TablePace";
  import type { TableSnapshot } from "../protocol/generated/TableSnapshot";
  import ActionBar from "./ActionBar.svelte";
  import BanterBubbles from "./BanterBubbles.svelte";
  import BaotingWaitStrip from "./BaotingWaitStrip.svelte";
  import type { BaotingWaitBannerModel } from "./baotingWaits";
  import type { TableLayout } from "./layout";
  import QuickEmoteBar from "./QuickEmoteBar.svelte";
  import SeatControlBar from "./SeatControlBar.svelte";
  import TableSeatCards from "./TableSeatCards.svelte";
  import { formatRoundTitle } from "./tiles";
  import type { TurnCueState } from "./viewModel";

  interface Props {
    seatSnapshot: TableSnapshot;
    presentedSnapshot: TableSnapshot;
    playerView: PlayerView;
    tableLayout: TableLayout | null;
    activeBubbles: ActiveBanterMap;
    activeBanterVoice?: ActiveBanterVoiceState | null;
    hideAiBanterText?: boolean;
    reducedEffects: boolean;
    turnCue: TurnCueState;
    viewportState: ViewportDisplayState;
    currentPace: TablePace;
    actionsDisabled: boolean;
    inputLocked: boolean;
    hasModalOpen: boolean;
    canTogglePace: boolean;
    canDisband: boolean;
    canSendQuickEmote: boolean;
    shouldSuppressEscape: () => boolean;
    onToggleFullscreen: () => void;
    onTogglePace: () => void;
    onOpenSettings: () => void;
    onDisband: () => void;
    showRemoteAccess?: boolean;
    remoteAccessEnabled?: boolean;
    remoteToolbarLabel?: string;
    onOpenRemoteAccess?: () => void;
    onToggleAiAssist: (seat: Seat, enabled: boolean) => void;
    baotingSelecting?: boolean;
    baotingWaitBanner?: BaotingWaitBannerModel | null;
    onEnterBaotingSelect?: () => void;
    onCancelBaotingSelect?: () => void;
    onAction: (action: PlayerAction) => void;
    onSendQuickEmote: (emote: QuickEmote) => boolean;
    floatingBanners?: Snippet;
  }

  let {
    seatSnapshot,
    presentedSnapshot,
    playerView,
    tableLayout,
    activeBubbles,
    activeBanterVoice = null,
    hideAiBanterText = false,
    reducedEffects,
    turnCue,
    viewportState,
    currentPace,
    actionsDisabled,
    inputLocked,
    hasModalOpen,
    canTogglePace,
    canDisband,
    canSendQuickEmote,
    shouldSuppressEscape,
    onToggleFullscreen,
    onTogglePace,
    onOpenSettings,
    onDisband,
    showRemoteAccess = false,
    remoteAccessEnabled = false,
    remoteToolbarLabel = "远程联机",
    onOpenRemoteAccess,
    onToggleAiAssist,
    baotingSelecting = false,
    baotingWaitBanner = null,
    onEnterBaotingSelect,
    onCancelBaotingSelect,
    onAction,
    onSendQuickEmote,
    floatingBanners,
  }: Props = $props();

  const fullscreenControl = $derived(resolveFullscreenControl(viewportState));

  const turnBarStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    const { turnBarRect, width, height } = tableLayout;
    const centerX = turnBarRect.x + turnBarRect.width / 2;
    const bottomPx = height - (turnBarRect.y + turnBarRect.height);
    const leftPct = (centerX / width) * 100;
    const bottomPct = (bottomPx / height) * 100;
    return `left: ${leftPct.toFixed(3)}%; bottom: ${bottomPct.toFixed(3)}%; max-width: min(calc(100% - 16px), ${turnBarRect.width}px);`;
  });

  const topLeftStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    return `left: ${tableLayout.topLeftSafeRect.x}px; top: ${tableLayout.topLeftSafeRect.y}px;`;
  });

  const topRightStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    const rightOffset = Math.max(
      0,
      tableLayout.width -
        (tableLayout.topRightSafeRect.x + tableLayout.topRightSafeRect.width),
    );
    return `right: ${rightOffset}px; top: ${tableLayout.topRightSafeRect.y}px;`;
  });

  const floatingTopStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    const { top, centerX, maxWidth } = tableLayout.floatingTopBanner;
    const leftPct = (centerX / tableLayout.width) * 100;
    return `top: ${top}px; left: ${leftPct.toFixed(3)}%; max-width: ${maxWidth}px;`;
  });
</script>

<TableSeatCards
  snapshot={presentedSnapshot}
  {playerView}
  {tableLayout}
  {activeBanterVoice}
  {reducedEffects}
/>

<BanterBubbles
  snapshot={presentedSnapshot}
  {playerView}
  {tableLayout}
  {activeBubbles}
  {activeBanterVoice}
  {hideAiBanterText}
  {reducedEffects}
/>

<div class="glass-top-left" style={topLeftStyle}>
  <span class="glass-pill">
    {matchModeLabel(presentedSnapshot.config.mode)}
    {#if !viewportState.isShortLandscape}
      · {formatRoundTitle(playerView.turn)} · 牌墙余 {playerView.wall_remaining} 张
    {/if}
  </span>
</div>

<div class="glass-top-right" style={topRightStyle}>
  {#if showRemoteAccess && onOpenRemoteAccess}
    <button
      class="glass-btn"
      class:glass-btn-remote-on={remoteAccessEnabled}
      type="button"
      aria-label="打开远程联机管理面板"
      onclick={onOpenRemoteAccess}
    >
      {#if remoteAccessEnabled}
        <span class="remote-dot" aria-hidden="true"></span>
      {/if}
      {remoteToolbarLabel}
    </button>
  {/if}
  {#if fullscreenControl.visible}
    {#if fullscreenControl.kind === "open_guide"}
      <button
        class="glass-btn"
        class:glass-btn-active={viewportState.fullscreenGuideOpen}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={viewportState.fullscreenGuideOpen}
        onclick={onToggleFullscreen}
      >
        {fullscreenControl.label}
      </button>
    {:else}
      <button
        class="glass-btn"
        type="button"
        aria-pressed={viewportState.isFullscreen}
        onclick={onToggleFullscreen}
      >
        {fullscreenControl.label}
      </button>
    {/if}
  {/if}
  <button
    class="glass-btn"
    class:glass-btn-active={currentPace === "Fast"}
    type="button"
    aria-label={currentPace === "Fast"
      ? "牌桌节奏：快速，点击切换为标准"
      : "牌桌节奏：标准，点击切换为快速"}
    disabled={!canTogglePace}
    onclick={onTogglePace}
  >
    {currentPace === "Fast" ? "快速" : "标准"}
  </button>
  <button
    class="glass-btn"
    type="button"
    onclick={onOpenSettings}
  >
    设置
  </button>
  <button
    class="glass-btn"
    type="button"
    disabled={!canDisband}
    onclick={onDisband}
  >
    解散
  </button>
</div>

<div class="match-floating-top" style={floatingTopStyle}>
  {@render floatingBanners?.()}
  <SeatControlBar
    snapshot={seatSnapshot}
    disabled={actionsDisabled}
    floating={true}
    {onToggleAiAssist}
  />
</div>

{#if playerView.phase === "Playing"}
  {@const isShortDock = tableLayout?.isShortLandscape ?? false}
  <div
    class="action-bar-slot"
    class:turn-dock-short={isShortDock}
    style={turnBarStyle}
  >
    {#if baotingWaitBanner !== null}
      <BaotingWaitStrip model={baotingWaitBanner} compact={isShortDock} />
    {/if}
    {#if turnCue.mode === "action_prompt"}
      <ActionBar
        {playerView}
        disabled={inputLocked}
        {hasModalOpen}
        {shouldSuppressEscape}
        {baotingSelecting}
        {onEnterBaotingSelect}
        {onCancelBaotingSelect}
        {onAction}
      />
    {:else if turnCue.turnPillText !== null}
      <div
        class="turn-cue-pill"
        class:turn-cue-pill-static={!turnCue.animateBreath}
        role="status"
        aria-live="polite"
      >
        <span class="turn-cue-star" aria-hidden="true">✦</span>
        <span>{turnCue.turnPillText}</span>
      </div>
    {:else if turnCue.waitHintText !== null}
      <div class="turn-wait-hint" role="status">
        {turnCue.waitHintText}
      </div>
    {/if}
  </div>

  <QuickEmoteBar
    {tableLayout}
    disabled={!canSendQuickEmote}
    {onSendQuickEmote}
  />
{/if}

<style>
  .glass-top-left {
    position: absolute;
    left: max(12px, env(safe-area-inset-left), env(safe-area-inset-right));
    top: calc(env(safe-area-inset-top) + 7px);
    z-index: 18;
    pointer-events: none;
  }

  .glass-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    background: rgba(9, 20, 24, 0.72);
    border: 1px solid rgba(212, 168, 87, 0.42);
    color: #f5be58;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    white-space: nowrap;
  }

  .glass-top-right {
    position: absolute;
    right: max(12px, env(safe-area-inset-left), env(safe-area-inset-right));
    top: calc(env(safe-area-inset-top) + 7px);
    z-index: 18;
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .glass-btn {
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: rgba(9, 20, 24, 0.72);
    color: #f5eedf;
    font-size: 11px;
    font-weight: 600;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    white-space: nowrap;
  }

  .glass-btn:hover:not(:disabled) {
    border-color: #f5be58;
    color: #f5be58;
  }

  .glass-btn-active {
    background: rgba(212, 168, 87, 0.24);
    border-color: rgba(245, 190, 88, 0.78);
    color: #f5be58;
  }

  .glass-btn-remote-on {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: rgba(30, 107, 82, 0.42);
    border-color: rgba(110, 231, 183, 0.78);
    color: #d1fae5;
  }

  .remote-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #34d399;
    box-shadow: 0 0 6px rgba(52, 211, 153, 0.85);
    flex: 0 0 auto;
  }

  .match-floating-top {
    position: absolute;
    top: calc(env(safe-area-inset-top) + 7px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 24;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    max-width: min(
      520px,
      calc(
        100% - max(12px, env(safe-area-inset-left), env(safe-area-inset-right)) *
          2 - 400px
      )
    );
    pointer-events: none;
  }

  .match-floating-top > :global(*) {
    pointer-events: auto;
  }

  .action-bar-slot {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: clamp(68px, 14dvh, 114px);
    z-index: 20;
    max-width: calc(100% - 16px);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    pointer-events: none;
  }

  .action-bar-slot > :global(*) {
    pointer-events: auto;
  }

  .turn-cue-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 16px;
    border-radius: 999px;
    background: linear-gradient(180deg, #ffe08a 0%, #eca535 100%);
    border: 1.5px solid #181a20;
    color: #181a20;
    font-weight: 800;
    font-size: 13px;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow:
      0 2px 0 #181a20,
      0 0 16px rgba(245, 190, 88, 0.5);
    animation: turnCuePulse 1.7s ease-in-out infinite;
  }

  .turn-cue-pill-static {
    animation: none;
    box-shadow:
      0 2px 0 #181a20,
      0 0 0 1.5px #f5be58,
      0 0 14px rgba(245, 190, 88, 0.45);
  }

  .turn-cue-star {
    font-size: 12px;
    line-height: 1;
  }

  .turn-wait-hint {
    display: inline-flex;
    align-items: center;
    padding: 2px 12px;
    border-radius: 999px;
    background: rgba(9, 20, 24, 0.64);
    border: 1px solid rgba(212, 168, 87, 0.22);
    color: #94a3b8;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
  }

  .turn-dock-short .turn-cue-pill {
    padding: 2px 12px;
    font-size: 11px;
    gap: 4px;
  }

  .turn-dock-short .turn-wait-hint {
    padding: 1px 10px;
    font-size: 10.5px;
  }

  .turn-dock-short :global(.action-bar) {
    padding: 4px 8px;
    gap: 5px;
    border-radius: 10px;
  }

  .turn-dock-short :global(.action-btn) {
    padding: 3px 8px;
    font-size: 12px;
    gap: 4px;
  }

  @keyframes turnCuePulse {
    0%,
    100% {
      box-shadow:
        0 2px 0 #181a20,
        0 0 12px rgba(245, 190, 88, 0.42);
    }
    50% {
      box-shadow:
        0 2px 0 #181a20,
        0 0 22px rgba(245, 190, 88, 0.85);
    }
  }

  @media (max-width: 720px) {
    .match-floating-top {
      top: calc(env(safe-area-inset-top) + 39px);
      max-width: calc(
        100% - max(12px, env(safe-area-inset-left), env(safe-area-inset-right)) *
          2
      );
    }
  }

  @media (max-height: 460px) {
    .glass-top-left {
      left: max(6px, env(safe-area-inset-left), env(safe-area-inset-right));
      top: calc(env(safe-area-inset-top) + 5px);
    }

    .glass-top-right {
      right: max(6px, env(safe-area-inset-left), env(safe-area-inset-right));
      top: calc(env(safe-area-inset-top) + 5px);
    }

    .glass-pill,
    .glass-btn {
      padding: 3px 8px;
      font-size: 11px;
    }

    .action-bar-slot {
      bottom: clamp(54px, 18dvh, 74px);
    }
  }
</style>
