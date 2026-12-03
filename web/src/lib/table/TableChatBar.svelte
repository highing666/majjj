<script lang="ts">
  import { tick } from "svelte";
  import {
    computeTableChatDockRect,
    computeTableChatDrawerRect,
    isCompactTableChatDock,
    rectToPercentStyle,
  } from "./banterLayout";
  import type { TableLayout } from "./layout";
  import {
    createTableChatController,
    formatTableChatCooldownSeconds,
    sanitizeTableChatText,
    shouldFocusTableChatOnKey,
    TABLE_CHAT_MAX_CHARS,
    type TableChatControllerState,
  } from "./tableChatController";

  interface Props {
    tableLayout: TableLayout | null;
    disabled: boolean;
    hasModalOpen?: boolean;
    onSendTableChat: (text: string) => boolean;
  }

  let {
    tableLayout,
    disabled,
    hasModalOpen = false,
    onSendTableChat,
  }: Props = $props();

  const controller = createTableChatController({
    onSend: (text) => onSendTableChat(text),
  });

  let chatState = $state<TableChatControllerState>(controller.getState());
  let chatInputEl = $state<HTMLInputElement | null>(null);

  $effect(() => {
    const unsubscribe = controller.subscribe((next) => {
      chatState = next;
    });
    return () => {
      unsubscribe();
      controller.dispose();
    };
  });

  $effect(() => {
    if (disabled && chatState.drawerOpen) {
      controller.closeDrawer();
    }
  });

  const isCompact = $derived(
    tableLayout === null || isCompactTableChatDock(tableLayout),
  );

  const dockStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    return rectToPercentStyle(
      tableLayout,
      computeTableChatDockRect(tableLayout),
      true,
    );
  });

  const drawerStyle = $derived.by(() => {
    if (!tableLayout) {
      return "";
    }
    return rectToPercentStyle(
      tableLayout,
      computeTableChatDrawerRect(tableLayout),
      true,
    );
  });

  const cooldownLabel = $derived(
    formatTableChatCooldownSeconds(chatState.remainingMs),
  );
  const hasSendableDraft = $derived(
    sanitizeTableChatText(chatState.draft).length > 0,
  );
  const sendDisabled = $derived(
    disabled || chatState.onCooldown || !hasSendableDraft,
  );

  function handleWindowKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const activeElement =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    const shouldFocus = shouldFocusTableChatOnKey(event.key, {
      disabled,
      hasModalOpen,
      target,
      activeElement,
      isCompact,
      isComposing: event.isComposing,
      hasModifier:
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
    });
    if (!shouldFocus) {
      return;
    }
    event.preventDefault();
    chatInputEl?.focus();
  }

  function handleInputChange(event: Event): void {
    const target = event.currentTarget as HTMLInputElement;
    controller.setDraft(target.value);
  }

  function handleSubmit(): void {
    if (disabled || chatState.onCooldown) {
      return;
    }
    const ok = controller.submit();
    if (ok) {
      chatInputEl?.blur();
    }
  }

  function handleInputKeyDown(
    event: KeyboardEvent,
    mode: "desktop" | "mobile",
  ): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (mode === "mobile") {
        controller.closeDrawer();
      }
      chatInputEl?.blur();
      return;
    }
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      handleSubmit();
    }
  }

  async function handleOpenDrawer(): Promise<void> {
    if (disabled) {
      return;
    }
    controller.openDrawer();
    await tick();
    chatInputEl?.focus();
  }

  function handleCloseDrawer(): void {
    controller.closeDrawer();
    chatInputEl?.blur();
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#snippet chatForm(mode: "desktop" | "mobile")}
  <form
    class="table-chat-bar"
    class:table-chat-drawer-bar={mode === "mobile"}
    onsubmit={(event) => {
      event.preventDefault();
      handleSubmit();
    }}
  >
    <input
      bind:this={chatInputEl}
      class="table-chat-input"
      type="text"
      maxlength={TABLE_CHAT_MAX_CHARS}
      enterkeyhint="send"
      autocomplete="off"
      spellcheck="false"
      value={chatState.draft}
      {disabled}
      placeholder={chatState.onCooldown
        ? `冷却 ${cooldownLabel}`
        : mode === "desktop"
          ? "插话… (Enter)"
          : "说一句牌桌插话…"}
      aria-label="输入牌桌插话"
      oninput={handleInputChange}
      onkeydown={(event) => handleInputKeyDown(event, mode)}
    />
    <button
      class="table-chat-send-btn"
      type="submit"
      disabled={sendDisabled}
      aria-label={chatState.onCooldown
        ? `牌桌插话冷却 ${cooldownLabel}`
        : "发送牌桌插话"}
    >
      {chatState.onCooldown ? cooldownLabel : "发送"}
    </button>
    {#if mode === "mobile"}
      <button
        class="table-chat-close-btn"
        type="button"
        aria-label="收起牌桌插话"
        onclick={handleCloseDrawer}
      >
        ×
      </button>
    {/if}
  </form>
  {#if chatState.validationError}
    <div class="table-chat-error" role="status" aria-live="polite">
      {chatState.validationError}
    </div>
  {/if}
{/snippet}

{#if tableLayout}
  {#if !isCompact}
    <div
      class="table-chat-dock"
      class:table-chat-cooling={chatState.onCooldown}
      style={dockStyle}
      role="group"
      aria-label="牌桌插话"
    >
      {@render chatForm("desktop")}
    </div>
  {:else}
    <div
      class="table-chat-compact-dock"
      style={dockStyle}
      role="group"
      aria-label="牌桌插话入口"
    >
      <button
        class="table-chat-trigger-btn"
        class:table-chat-trigger-cooling={chatState.onCooldown}
        type="button"
        disabled={disabled || (chatState.onCooldown && !chatState.drawerOpen)}
        aria-expanded={chatState.drawerOpen}
        aria-label={chatState.onCooldown
          ? `牌桌插话冷却 ${cooldownLabel}`
          : "打开牌桌插话输入"}
        onclick={() => void handleOpenDrawer()}
      >
        {chatState.onCooldown ? `插话 ${cooldownLabel}` : "插话"}
      </button>
    </div>

    {#if chatState.drawerOpen}
      <div
        class="table-chat-drawer"
        style={drawerStyle}
        role="region"
        aria-label="牌桌插话输入"
      >
        {@render chatForm("mobile")}
      </div>
    {/if}
  {/if}
{/if}

<style>
  .table-chat-dock {
    position: absolute;
    z-index: 19;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    pointer-events: auto;
  }

  .table-chat-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    height: 100%;
    min-height: 36px;
    padding: 4px 5px;
    border-radius: 10px;
    background: rgba(9, 20, 24, 0.76);
    border: 1px solid rgba(212, 168, 87, 0.42);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
    box-sizing: border-box;
  }

  .table-chat-bar:focus-within {
    border-color: rgba(245, 190, 88, 0.88);
    background: rgba(9, 20, 24, 0.9);
  }

  .table-chat-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    padding: 0 6px;
    border: none;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.08);
    color: #fff8ea;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    outline: none;
  }

  .table-chat-input::placeholder {
    color: rgba(246, 239, 226, 0.56);
    font-weight: 500;
  }

  .table-chat-input:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .table-chat-send-btn {
    flex: 0 0 auto;
    height: 100%;
    min-width: 38px;
    padding: 0 8px;
    border: 1px solid rgba(245, 190, 88, 0.58);
    border-radius: 7px;
    background: rgba(212, 168, 87, 0.24);
    color: #fff5df;
    font-size: 11px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease,
      opacity 0.12s ease;
  }

  .table-chat-send-btn:hover:not(:disabled) {
    background: rgba(245, 190, 88, 0.38);
    border-color: #f5be58;
  }

  .table-chat-send-btn:disabled {
    opacity: 0.48;
    cursor: not-allowed;
  }

  .table-chat-error {
    position: absolute;
    right: 4px;
    bottom: calc(100% + 4px);
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(9, 20, 24, 0.92);
    border: 1px solid rgba(232, 93, 63, 0.75);
    color: #ff9c85;
    font-size: 10px;
    font-weight: 700;
    pointer-events: none;
    white-space: nowrap;
  }

  .table-chat-compact-dock {
    position: absolute;
    z-index: 19;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    pointer-events: auto;
  }

  .table-chat-trigger-btn {
    width: 100%;
    height: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid rgba(245, 190, 88, 0.62);
    background: rgba(9, 20, 24, 0.82);
    color: #fff5df;
    font-size: 11px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    box-shadow: 0 4px 10px rgba(0, 0, 0, 0.3);
    cursor: pointer;
    touch-action: manipulation;
  }

  .table-chat-trigger-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .table-chat-trigger-cooling {
    border-color: rgba(245, 190, 88, 0.45);
    color: #f5be58;
  }

  .table-chat-drawer {
    position: absolute;
    z-index: 26;
    display: flex;
    align-items: center;
    pointer-events: auto;
  }

  .table-chat-drawer-bar {
    background: rgba(9, 20, 24, 0.94);
    border-color: rgba(245, 190, 88, 0.78);
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.48);
  }

  .table-chat-close-btn {
    flex: 0 0 auto;
    width: 28px;
    height: 100%;
    border: 1px solid rgba(255, 255, 255, 0.22);
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.08);
    color: #f6efe2;
    font-size: 14px;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
    touch-action: manipulation;
  }
</style>
