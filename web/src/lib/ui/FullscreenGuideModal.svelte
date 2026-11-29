<script lang="ts">
  interface Props {
    open: boolean;
    isRemote?: boolean;
    inMatch?: boolean;
    onClose: () => void;
  }

  let { open, isRemote = false, inMatch = false, onClose }: Props = $props();

  function handleKeyDown(event: KeyboardEvent): void {
    if (!open) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    }
  }

  function handleBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleKeyDown} />

{#if open}
  <div
    class="guide-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="card guide-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fullscreen-guide-title"
      aria-describedby="fullscreen-guide-desc"
    >
      <header class="guide-header">
        <div>
          <h2 id="fullscreen-guide-title">iPhone 全屏指引</h2>
          <p id="fullscreen-guide-desc" class="guide-subtitle">
            iOS Safari 不支持网页按钮直接隐藏地址栏，可按需选择以下任一方式获得更大视野：
          </p>
        </div>
        <button
          class="btn btn-subtle close-btn"
          type="button"
          aria-label="关闭全屏指引"
          onclick={onClose}
        >
          关闭
        </button>
      </header>

      <div class="guide-steps">
        <section class="guide-step" class:guide-step-recommended={inMatch}>
          <div class="step-head">
            <span class="step-badge">方式 ①</span>
            <h3>临时去栏 · 隐藏工具栏</h3>
            {#if inMatch}
              <span class="tag tag-online">局内推荐</span>
            {/if}
          </div>
          <p class="step-path">
            轻点 Safari 地址栏菜单图标 → 选择<strong>「隐藏工具栏」</strong>
          </p>
          <p class="step-desc">
            当前页面立即收起地址栏，对局连接不会中断，随时可点按顶部恢复。
          </p>
        </section>

        <section class="guide-step" class:guide-step-recommended={!inMatch}>
          <div class="step-head">
            <span class="step-badge">方式 ②</span>
            <h3>永久全屏 · 添加到主屏幕</h3>
            {#if !inMatch}
              <span class="tag tag-online">体验最佳</span>
            {/if}
          </div>
          <p class="step-path">
            轻点 Safari 底部分享按钮 → 选择<strong>「添加到主屏幕」</strong>
          </p>
          <p class="step-desc">
            从主屏幕 Majjj 图标启动即无地址栏真全屏，横屏出牌视野最完整。
          </p>
        </section>
      </div>

      <aside
        class="remote-cookie-notice"
        class:remote-cookie-notice-strong={isRemote}
        aria-label="远程联机口令提示"
      >
        <strong class="notice-title">
          {isRemote ? "远程联机特别提示" : "远程联机提示"}
        </strong>
        <p class="notice-body">
          {#if isRemote}
            你当前处于远程联机牌桌。由于 iOS 主屏幕应用使用独立 Cookie 沙箱，首次从桌面图标打开需重新输入一次 8 位<strong>入桌口令</strong>；建议在开桌大厅提前添加，对局中请优先使用方式 ①「隐藏工具栏」。
          {:else}
            如通过远程联机受邀入桌，由于 iOS 主屏幕应用使用独立 Cookie 沙箱，首次从桌面图标打开需重输一次 8 位<strong>入桌口令</strong>；建议开局前添加到主屏幕，对局中可先用方式 ①「隐藏工具栏」。
          {/if}
        </p>
      </aside>

      <footer class="guide-footer">
        <button class="btn btn-primary" type="button" onclick={onClose}>
          我知道了
        </button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .guide-backdrop {
    position: fixed;
    inset: 0;
    z-index: 75;
    background: rgba(12, 22, 26, 0.74);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: max(12px, env(safe-area-inset-top))
      max(12px, env(safe-area-inset-right))
      max(12px, env(safe-area-inset-bottom))
      max(12px, env(safe-area-inset-left));
    overflow-y: auto;
  }

  .guide-modal {
    width: min(560px, 100%);
    max-height: calc(
      100dvh - max(12px, env(safe-area-inset-top)) -
        max(12px, env(safe-area-inset-bottom))
    );
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .guide-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }

  h2,
  h3 {
    margin: 0;
  }

  h2 {
    font-size: 18px;
    line-height: 1.25;
  }

  h3 {
    font-size: 14px;
    line-height: 1.3;
    color: var(--ink);
  }

  .guide-subtitle {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--ink-muted);
    line-height: 1.45;
  }

  .close-btn {
    flex: 0 0 auto;
    padding: 6px 10px;
    font-size: 13px;
  }

  .guide-steps {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .guide-step {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border-radius: 12px;
    background: var(--bg-muted);
    border: 1px solid var(--border);
  }

  .guide-step-recommended {
    border-color: rgba(30, 107, 82, 0.5);
    background: linear-gradient(180deg, #f3faf7 0%, var(--bg-muted) 100%);
  }

  .step-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .step-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    background: var(--accent-soft);
    color: var(--accent);
  }

  .step-path {
    margin: 0;
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink);
  }

  .step-desc {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--ink-muted);
  }

  .remote-cookie-notice {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid #efd0a5;
    background: var(--warn-soft);
    color: var(--warn);
  }

  .remote-cookie-notice-strong {
    border-color: #d9822b;
    box-shadow: inset 0 0 0 1px rgba(166, 84, 20, 0.14);
  }

  .notice-title {
    font-size: 12px;
    line-height: 1.3;
  }

  .notice-body {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
  }

  .guide-footer {
    display: flex;
    justify-content: flex-end;
  }

  @media (max-width: 520px) {
    .guide-steps {
      grid-template-columns: 1fr;
    }
  }

  @media (max-height: 460px) {
    .guide-modal {
      padding: 12px 14px;
      gap: 8px;
    }

    h2 {
      font-size: 16px;
    }

    .guide-step {
      padding: 9px 10px;
      gap: 4px;
    }

    .remote-cookie-notice {
      padding: 8px 10px;
    }
  }
</style>
