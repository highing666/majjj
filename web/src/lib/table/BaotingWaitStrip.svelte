<script lang="ts">
  import type { BaotingWaitBannerModel } from "./baotingWaits";
  import TileBadge from "./TileBadge.svelte";

  interface Props {
    model: BaotingWaitBannerModel;
    compact?: boolean;
  }

  let { model, compact = false }: Props = $props();

  const headerLabel = $derived(
    model.mode === "preview" ? "报听听口" : "已报听",
  );
  const ariaLabel = $derived(
    `${headerLabel}，共剩余 ${model.totalRemaining} 张`,
  );
</script>

<div
  class="baoting-wait-strip"
  class:baoting-wait-strip-compact={compact}
  class:baoting-wait-strip-preview={model.mode === "preview"}
  role="status"
  aria-live="polite"
  aria-label={ariaLabel}
>
  <span class="wait-tag" class:wait-tag-locked={model.mode === "locked"}>
    {headerLabel}
  </span>
  <div class="wait-items">
    {#each model.waits as entry (entry.tile)}
      <span class="wait-item" class:wait-item-empty={entry.remaining === 0}>
        <span class="wait-tile-frame">
          <TileBadge
            tile={entry.tile}
            size="xs"
            dimmed={entry.remaining === 0}
          />
        </span>
        <span
          class="wait-count"
          class:wait-count-zero={entry.remaining === 0}
        >
          余{entry.remaining}
        </span>
      </span>
    {/each}
  </div>
  <span class="wait-total">共{model.totalRemaining}张</span>
</div>

<style>
  .baoting-wait-strip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 3px 9px;
    border-radius: 10px;
    background: rgba(10, 21, 26, 0.9);
    border: 1.5px solid rgba(212, 168, 87, 0.68);
    box-shadow:
      0 2px 0 rgba(12, 16, 22, 0.85),
      0 6px 16px rgba(6, 10, 16, 0.45);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    color: #f5eedf;
    white-space: nowrap;
    overflow: hidden;
  }

  .baoting-wait-strip-preview {
    border-color: #f5be58;
    box-shadow:
      0 2px 0 rgba(12, 16, 22, 0.9),
      0 0 14px rgba(245, 190, 88, 0.32);
  }

  .wait-tag {
    flex: 0 0 auto;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(245, 190, 88, 0.18);
    border: 1px solid rgba(245, 190, 88, 0.52);
    color: #ffe39b;
    font-size: 11px;
    font-weight: 800;
    line-height: 1.3;
  }

  .wait-tag-locked {
    background: linear-gradient(180deg, #f5be58 0%, #c8871c 100%);
    border-color: #ffe7a8;
    color: #181a20;
  }

  .wait-items {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .wait-items::-webkit-scrollbar {
    display: none;
  }

  .wait-item {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }

  .wait-item-empty {
    opacity: 0.68;
  }

  .wait-tile-frame {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
  }

  .wait-count {
    font-size: 11px;
    font-weight: 700;
    color: #f5eedf;
    font-variant-numeric: tabular-nums;
  }

  .wait-count-zero {
    color: #94a3b8;
  }

  .wait-total {
    flex: 0 0 auto;
    padding-left: 4px;
    border-left: 1px solid rgba(212, 168, 87, 0.28);
    font-size: 11px;
    font-weight: 700;
    color: #f5be58;
    font-variant-numeric: tabular-nums;
  }

  .baoting-wait-strip-compact {
    gap: 4px;
    padding: 2px 7px;
    border-radius: 8px;
  }

  .baoting-wait-strip-compact .wait-tag {
    padding: 1px 5px;
    font-size: 10px;
  }

  .baoting-wait-strip-compact .wait-items {
    gap: 4px;
  }

  .baoting-wait-strip-compact .wait-tile-frame {
    width: 18px;
    height: 24px;
  }

  .baoting-wait-strip-compact .wait-tile-frame :global(.tile-badge) {
    transform: scale(0.78);
    transform-origin: center;
  }

  .baoting-wait-strip-compact .wait-count,
  .baoting-wait-strip-compact .wait-total {
    font-size: 10px;
  }
</style>
