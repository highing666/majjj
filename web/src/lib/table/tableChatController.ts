import {
  isEditableElement,
  type KeyEventTargetLike,
} from "../platform/viewportDisplay";
import type { PresentationScheduler } from "../presentation/presentationQueue";

export const TABLE_CHAT_MAX_CHARS = 40;
export const TABLE_CHAT_COOLDOWN_MS = 4000;

export interface TableChatControllerState {
  readonly draft: string;
  readonly drawerOpen: boolean;
  readonly onCooldown: boolean;
  readonly remainingMs: number;
  readonly validationError: string | null;
}

export interface TableChatControllerOptions {
  cooldownMs?: number;
  tickMs?: number;
  now?: () => number;
  scheduler?: PresentationScheduler;
  onSend: (text: string) => boolean;
}

export type TableChatControllerListener = (
  state: TableChatControllerState,
) => void;

export interface TableChatController {
  getState(): TableChatControllerState;
  subscribe(listener: TableChatControllerListener): () => void;
  setDraft(raw: string): void;
  openDrawer(): void;
  closeDrawer(): void;
  submit(): boolean;
  reset(): void;
  dispose(): void;
}

export interface InteractiveKeyTargetLike extends KeyEventTargetLike {
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
}

export interface TableChatFocusKeyContext {
  readonly disabled: boolean;
  readonly hasModalOpen: boolean;
  readonly isInputFocused?: boolean;
  readonly target?: InteractiveKeyTargetLike | null;
  readonly activeElement?: InteractiveKeyTargetLike | null;
  readonly isCompact: boolean;
  readonly isComposing: boolean;
  readonly hasModifier: boolean;
}

const INTERACTIVE_FOCUS_TAGS = new Set([
  "BUTTON",
  "A",
  "SUMMARY",
  "OPTION",
]);

const INTERACTIVE_FOCUS_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
  "switch",
  "checkbox",
  "radio",
  "combobox",
  "textbox",
  "searchbox",
  "spinbutton",
  "slider",
]);

const INTERACTIVE_ANCESTOR_SELECTOR =
  'button, a, summary, input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="textbox"], [role="searchbox"], [role="spinbutton"], [role="slider"]';

/**
 * Returns `true` when `target` is a text input or interactive control (or inside one)
 * whose native/ARIA `Enter` activation must not be hijacked by the desktop TableChat shortcut.
 */
export function isTableChatFocusBlockedTarget(
  target: InteractiveKeyTargetLike | null | undefined,
): boolean {
  if (!target) {
    return false;
  }
  if (isEditableElement(target)) {
    return true;
  }
  const tag = target.tagName?.toUpperCase();
  if (tag && INTERACTIVE_FOCUS_TAGS.has(tag)) {
    return true;
  }
  const role = target.getAttribute?.("role")?.trim().toLowerCase();
  if (role && INTERACTIVE_FOCUS_ROLES.has(role)) {
    return true;
  }
  if (typeof target.closest === "function") {
    return Boolean(target.closest(INTERACTIVE_ANCESTOR_SELECTOR));
  }
  return false;
}

const DEFAULT_TICK_MS = 200;

const defaultScheduler: PresentationScheduler = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Single-line normalizer mirroring the server's `sanitize_table_chat_text`:
 * collapses ASCII/C1 control characters and whitespace into single ASCII spaces and trims ends.
 */
export function sanitizeTableChatText(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, " ").trim();
}

/**
 * Counts Unicode scalar values (code points), matching Rust `str::chars().count()`.
 */
export function countTableChatChars(text: string): number {
  return Array.from(text).length;
}

/**
 * Desktop wide keyboard shortcut: bare `Enter` focuses the persistent TableChat input
 * only when the table is active, no modal is open, no text input or interactive element
 * (`target` or `activeElement`) is focused, and no IME/modifiers are active.
 */
export function shouldFocusTableChatOnKey(
  key: string,
  ctx: TableChatFocusKeyContext,
): boolean {
  if (
    ctx.disabled ||
    ctx.hasModalOpen ||
    ctx.isInputFocused ||
    isTableChatFocusBlockedTarget(ctx.target) ||
    isTableChatFocusBlockedTarget(ctx.activeElement) ||
    ctx.isCompact ||
    ctx.isComposing ||
    ctx.hasModifier
  ) {
    return false;
  }
  return key === "Enter";
}

export function formatTableChatCooldownSeconds(remainingMs: number): string {
  if (remainingMs <= 0) {
    return "";
  }
  return `${Math.ceil(remainingMs / 1000)}s`;
}

/**
 * Pure client-side controller for `牌桌插话` (`TableChat`): handles single-line sanitization,
 * 40-char limit validation, 4-second per-seat cooldown countdown, and compact mobile drawer auto-collapse.
 */
export function createTableChatController(
  options: TableChatControllerOptions,
): TableChatController {
  const cooldownMs = Math.max(1, options.cooldownMs ?? TABLE_CHAT_COOLDOWN_MS);
  const tickMs = Math.max(25, options.tickMs ?? DEFAULT_TICK_MS);
  const now = options.now ?? (() => Date.now());
  const scheduler = options.scheduler ?? defaultScheduler;
  const onSend = options.onSend;

  let draft = "";
  let drawerOpen = false;
  let validationError: string | null = null;
  let expiresAtMs: number | null = null;
  let timerHandle: unknown | null = null;
  let disposed = false;

  const listeners = new Set<TableChatControllerListener>();

  function computeState(): TableChatControllerState {
    const remaining =
      expiresAtMs === null ? 0 : Math.max(0, expiresAtMs - now());
    const onCooldown = remaining > 0;
    return {
      draft,
      drawerOpen,
      onCooldown,
      remainingMs: onCooldown ? remaining : 0,
      validationError,
    };
  }

  function emit(): void {
    const snapshot = computeState();
    for (const listener of listeners) {
      listener(snapshot);
    }
  }

  function clearTimer(): void {
    if (timerHandle !== null) {
      scheduler.clearTimeout(timerHandle);
      timerHandle = null;
    }
  }

  function scheduleNextTick(): void {
    clearTimer();
    if (disposed || expiresAtMs === null) {
      return;
    }
    const remaining = expiresAtMs - now();
    if (remaining <= 0) {
      expiresAtMs = null;
      emit();
      return;
    }
    const delay = Math.min(tickMs, remaining);
    timerHandle = scheduler.setTimeout(() => {
      timerHandle = null;
      if (disposed) {
        return;
      }
      if (expiresAtMs !== null && expiresAtMs - now() <= 0) {
        expiresAtMs = null;
        emit();
        return;
      }
      emit();
      scheduleNextTick();
    }, delay);
  }

  return {
    getState: computeState,

    subscribe(listener: TableChatControllerListener): () => void {
      listeners.add(listener);
      listener(computeState());
      return () => {
        listeners.delete(listener);
      };
    },

    setDraft(raw: string): void {
      if (disposed) {
        return;
      }
      draft = raw;
      validationError = null;
      emit();
    },

    openDrawer(): void {
      if (disposed) {
        return;
      }
      drawerOpen = true;
      validationError = null;
      emit();
    },

    closeDrawer(): void {
      if (disposed) {
        return;
      }
      if (!drawerOpen && validationError === null) {
        return;
      }
      drawerOpen = false;
      validationError = null;
      emit();
    },

    submit(): boolean {
      if (disposed) {
        return false;
      }
      if (expiresAtMs !== null && expiresAtMs - now() > 0) {
        return false;
      }
      const cleaned = sanitizeTableChatText(draft);
      if (cleaned.length === 0) {
        return false;
      }
      if (countTableChatChars(cleaned) > TABLE_CHAT_MAX_CHARS) {
        validationError = `最多 ${TABLE_CHAT_MAX_CHARS} 字`;
        emit();
        return false;
      }
      const sent = onSend(cleaned);
      if (!sent) {
        return false;
      }
      draft = "";
      drawerOpen = false;
      validationError = null;
      expiresAtMs = now() + cooldownMs;
      emit();
      scheduleNextTick();
      return true;
    },

    reset(): void {
      clearTimer();
      draft = "";
      drawerOpen = false;
      validationError = null;
      expiresAtMs = null;
      emit();
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      clearTimer();
      listeners.clear();
    },
  };
}
