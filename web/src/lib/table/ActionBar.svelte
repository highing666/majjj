<script lang="ts">
  import type { PlayerAction } from "../protocol/generated/PlayerAction";
  import type { PlayerView } from "../protocol/generated/PlayerView";
  import TileBadge from "./TileBadge.svelte";
  import {
    buildActionBarItems,
    hasLegalBaotingAction,
    resolveActionBarShortcut,
  } from "./viewModel";

  interface Props {
    playerView: PlayerView;
    disabled?: boolean;
    hasModalOpen?: boolean;
    shouldSuppressEscape?: () => boolean;
    baotingSelecting?: boolean;
    onEnterBaotingSelect?: () => void;
    onCancelBaotingSelect?: () => void;
    onAction: (action: PlayerAction) => void;
  }

  let {
    playerView,
    disabled = false,
    hasModalOpen = false,
    shouldSuppressEscape,
    baotingSelecting = false,
    onEnterBaotingSelect,
    onCancelBaotingSelect,
    onAction,
  }: Props = $props();

  const items = $derived(buildActionBarItems(playerView));
  const canBaoting = $derived(
    playerView.phase === "Playing" &&
      hasLegalBaotingAction(playerView.legal_actions),
  );

  function handleKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const isInputFocused = Boolean(
      target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable),
    );
    if (disabled || hasModalOpen || isInputFocused) {
      return;
    }
    const lowerKey = event.key.toLowerCase();
    if (baotingSelecting && canBaoting) {
      if (lowerKey === "escape" && !(shouldSuppressEscape?.() ?? false)) {
        event.preventDefault();
        onCancelBaotingSelect?.();
      }
      return;
    }
    if (canBaoting && lowerKey === "t" && onEnterBaotingSelect) {
      event.preventDefault();
      onEnterBaotingSelect();
      return;
    }
    const matched = resolveActionBarShortcut(items, event.key, {
      disabled,
      hasModalOpen,
      isInputFocused,
      suppressEscape: shouldSuppressEscape?.() ?? false,
    });
    if (matched !== null) {
      event.preventDefault();
      onAction(matched);
    }
  }
</script>

<svelte:window onkeydown={handleKeyDown} />

{#if baotingSelecting && canBaoting}
  <div class="action-bar" role="toolbar" aria-label="报听选牌操作">
    <span class="baoting-select-hint">请选择报听弃牌</span>
    <button
      class="action-btn tone-pass"
      type="button"
      {disabled}
      onclick={() => onCancelBaotingSelect?.()}
    >
      <span class="action-label">取消</span>
      <kbd class="action-kbd">Esc</kbd>
    </button>
  </div>
{:else if items.length > 0 || canBaoting}
  <div class="action-bar" role="toolbar" aria-label="可执行操作">
    {#if canBaoting && onEnterBaotingSelect}
      <button
        class="action-btn tone-baoting"
        type="button"
        {disabled}
        onclick={() => onEnterBaotingSelect()}
      >
        <span class="action-label">报听</span>
        <kbd class="action-kbd">T</kbd>
      </button>
    {/if}
    {#each items as item (item.key)}
      <button
        class="action-btn tone-{item.tone}"
        type="button"
        {disabled}
        onclick={() => onAction(item.action)}
      >
        {#if item.tile !== null}
          <TileBadge tile={item.tile} size="xs" />
        {/if}
        <span class="action-label">{item.label}</span>
        {#if item.tileLabel}
          <span class="action-tile-name">{item.tileLabel}</span>
        {/if}
        <kbd class="action-kbd">{item.shortcut}</kbd>
      </button>
    {/each}
  </div>
{/if}

<style>
  .action-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 14px;
    background: rgba(13, 24, 29, 0.94);
    border: 2px solid #d4a857;
    box-shadow:
      0 4px 0 #181a20,
      0 12px 28px rgba(8, 12, 20, 0.55);
  }

  .action-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 13px;
    border-radius: 9px;
    border: 2px solid #181a20;
    font-weight: 800;
    font-size: 15px;
    color: #fffaf0;
    box-shadow: 0 3px 0 #181a20;
    transition:
      transform 0.08s ease,
      filter 0.12s ease;
  }

  .action-btn:hover:not(:disabled) {
    filter: brightness(1.08);
    transform: translateY(-2px);
  }

  .action-btn:active:not(:disabled) {
    transform: translateY(1px);
  }

  .tone-hu {
    background: linear-gradient(180deg, #d83d2e 0%, #9f2518 100%);
    border-color: #f5be58;
  }

  .tone-baoting {
    background: linear-gradient(180deg, #e7a936 0%, #b46c13 100%);
    border-color: #ffe39b;
    color: #181a20;
  }

  .baoting-select-hint {
    font-size: 13px;
    font-weight: 700;
    color: #ffe39b;
    padding: 0 4px;
    white-space: nowrap;
  }

  .tone-kong {
    background: linear-gradient(180deg, #21857d 0%, #155753 100%);
    border-color: #93d0cb;
  }

  .tone-pon {
    background: linear-gradient(180deg, #d48924 0%, #995d12 100%);
    border-color: #f3cc7b;
  }

  .tone-pass {
    background: #2c3e45;
    border-color: #5b747d;
    color: #e4ecef;
  }

  .action-tile-name {
    font-size: 12px;
    opacity: 0.92;
  }

  .action-kbd {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.34);
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: rgba(255, 250, 240, 0.9);
  }

  @media (max-width: 640px) {
    .action-kbd {
      display: none;
    }

    .action-bar {
      padding: 6px 10px;
      gap: 6px;
    }

    .action-btn {
      padding: 6px 10px;
      font-size: 14px;
    }
  }
</style>
