import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  countTableChatChars,
  createTableChatController,
  formatTableChatCooldownSeconds,
  isTableChatFocusBlockedTarget,
  sanitizeTableChatText,
  shouldFocusTableChatOnKey,
  TABLE_CHAT_COOLDOWN_MS,
  TABLE_CHAT_MAX_CHARS,
  type InteractiveKeyTargetLike,
} from "./tableChatController";

describe("tableChatController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("normalizes single-line text and counts Unicode scalar characters accurately", () => {
    expect(sanitizeTableChatText("  今天手气\n\t太好了\u0007  哈哈  ")).toBe(
      "今天手气 太好了 哈哈",
    );
    expect(sanitizeTableChatText("   \r\n\t\u{0000}  ")).toBe("");
    expect(countTableChatChars("稳".repeat(40))).toBe(40);
    // Emoji counts as 1 Unicode scalar value (matching Rust `str::chars().count()`).
    expect(countTableChatChars("胡了🀄")).toBe(3);
  });

  it("enforces 40-char limit, non-empty validation, 4s cooldown, and mobile drawer auto-collapse", () => {
    const sent: string[] = [];
    let allowSend = true;
    const ctrl = createTableChatController({
      onSend: (text) => {
        if (!allowSend) {
          return false;
        }
        sent.push(text);
        return true;
      },
    });

    // Empty / control-only rejected without starting cooldown
    ctrl.setDraft("   \n\t ");
    expect(ctrl.submit()).toBe(false);
    expect(sent).toEqual([]);
    expect(ctrl.getState().onCooldown).toBe(false);

    // >40 chars rejected without starting cooldown
    ctrl.setDraft("牌".repeat(TABLE_CHAT_MAX_CHARS + 1));
    expect(ctrl.submit()).toBe(false);
    expect(ctrl.getState().validationError).toContain("40");
    expect(ctrl.getState().onCooldown).toBe(false);

    // Failed transport preserves draft & drawer, skips cooldown
    ctrl.openDrawer();
    expect(ctrl.getState().drawerOpen).toBe(true);
    allowSend = false;
    ctrl.setDraft("今晚谁请宵夜？");
    expect(ctrl.submit()).toBe(false);
    expect(ctrl.getState().draft).toBe("今晚谁请宵夜？");
    expect(ctrl.getState().drawerOpen).toBe(true);
    expect(ctrl.getState().onCooldown).toBe(false);

    // Successful send normalizes, clears draft, auto-closes drawer, starts 4s cooldown
    allowSend = true;
    ctrl.setDraft("  今晚谁请\n吃宵夜？ ");
    expect(ctrl.submit()).toBe(true);
    expect(sent).toEqual(["今晚谁请 吃宵夜？"]);
    expect(ctrl.getState().draft).toBe("");
    expect(ctrl.getState().drawerOpen).toBe(false);
    expect(ctrl.getState().onCooldown).toBe(true);
    expect(formatTableChatCooldownSeconds(ctrl.getState().remainingMs)).toBe("4s");

    // Rapid repeat blocked during cooldown
    ctrl.setDraft("再来一句");
    expect(ctrl.submit()).toBe(false);
    expect(sent).toHaveLength(1);

    // Mid-cooldown countdown updates cleanly
    vi.advanceTimersByTime(1500);
    expect(ctrl.getState().onCooldown).toBe(true);
    expect(formatTableChatCooldownSeconds(ctrl.getState().remainingMs)).toBe("3s");

    // Full 4s unlocks cleanly
    vi.advanceTimersByTime(TABLE_CHAT_COOLDOWN_MS - 1500);
    expect(ctrl.getState().onCooldown).toBe(false);
    expect(ctrl.getState().remainingMs).toBe(0);
    expect(formatTableChatCooldownSeconds(ctrl.getState().remainingMs)).toBe("");

    expect(ctrl.submit()).toBe(true);
    expect(sent).toEqual(["今晚谁请 吃宵夜？", "再来一句"]);

    ctrl.dispose();
  });

  it("focuses desktop TableChat input on bare Enter only when table is idle, wide, and no modal/input is active", () => {
    const baseCtx = {
      disabled: false,
      hasModalOpen: false,
      isInputFocused: false,
      isCompact: false,
      isComposing: false,
      hasModifier: false,
    };

    expect(shouldFocusTableChatOnKey("Enter", baseCtx)).toBe(true);
    expect(shouldFocusTableChatOnKey(" ", baseCtx)).toBe(false);
    expect(shouldFocusTableChatOnKey("h", baseCtx)).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, disabled: true })).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, hasModalOpen: true })).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, isInputFocused: true })).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, isCompact: true })).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, isComposing: true })).toBe(false);
    expect(shouldFocusTableChatOnKey("Enter", { ...baseCtx, hasModifier: true })).toBe(false);
  });

  it("does not hijack bare Enter when a button, link, summary, ARIA interactive element, or input is focused", () => {
    const baseCtx = {
      disabled: false,
      hasModalOpen: false,
      isInputFocused: false,
      isCompact: false,
      isComposing: false,
      hasModifier: false,
    };

    const blockedTargets: Array<[string, InteractiveKeyTargetLike]> = [
      ["button", { tagName: "BUTTON" }],
      ["anchor", { tagName: "A" }],
      ["summary", { tagName: "SUMMARY" }],
      ["input", { tagName: "INPUT" }],
      ["select", { tagName: "SELECT" }],
      ["textarea", { tagName: "TEXTAREA" }],
      ["contentEditable", { tagName: "DIV", isContentEditable: true }],
      [
        'role="button"',
        {
          tagName: "DIV",
          getAttribute: (name) => (name === "role" ? "button" : null),
        },
      ],
      [
        'role="link"',
        {
          tagName: "SPAN",
          getAttribute: (name) => (name === "role" ? "link" : null),
        },
      ],
      [
        "child inside button via closest()",
        {
          tagName: "SPAN",
          closest: (selector) => (selector.includes("button") ? {} : null),
        },
      ],
    ];

    for (const [label, target] of blockedTargets) {
      expect(isTableChatFocusBlockedTarget(target), `${label} blocked`).toBe(true);
      expect(
        shouldFocusTableChatOnKey("Enter", { ...baseCtx, target }),
        `target=${label} must not be hijacked by bare Enter`,
      ).toBe(false);
      expect(
        shouldFocusTableChatOnKey("Enter", {
          ...baseCtx,
          target: { tagName: "BODY" },
          activeElement: target,
        }),
        `activeElement=${label} must not be hijacked by bare Enter`,
      ).toBe(false);
    }

    expect(isTableChatFocusBlockedTarget({ tagName: "BODY" })).toBe(false);
    expect(isTableChatFocusBlockedTarget({ tagName: "CANVAS" })).toBe(false);
    expect(
      shouldFocusTableChatOnKey("Enter", {
        ...baseCtx,
        target: { tagName: "CANVAS" },
        activeElement: { tagName: "BODY" },
      }),
    ).toBe(true);
  });
});
