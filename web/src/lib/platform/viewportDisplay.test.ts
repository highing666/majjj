import { describe, expect, it, vi } from "vitest";
import {
  createViewportDisplayController,
  ZERO_SAFE_AREA_INSETS,
  type FullscreenDocumentLike,
  type SafeAreaInsets,
  type ViewportKeyEventLike,
  type ViewportWindowLike,
} from "./viewportDisplay";

interface FakeHostOptions {
  width?: number;
  height?: number;
  supportMode?: "standard" | "webkit" | "unsupported" | "rejecting" | "throwing";
  safeArea?: Partial<SafeAreaInsets>;
  withVisualViewport?: boolean;
}

function createFakeHost(options: FakeHostOptions = {}) {
  let width = options.width ?? 1280;
  let height = options.height ?? 720;
  const supportMode = options.supportMode ?? "standard";
  let safeArea: Partial<SafeAreaInsets> = options.safeArea ?? {
    ...ZERO_SAFE_AREA_INSETS,
  };

  const docListeners = new Map<string, Set<(event?: unknown) => void>>();
  const winListeners = new Map<string, Set<(event?: unknown) => void>>();
  const vvListeners = new Map<string, Set<(event?: unknown) => void>>();

  let nativeEl: unknown = null;
  let nowMs = 1000;

  const docEl: {
    requestFullscreen?: () => Promise<void>;
    webkitRequestFullscreen?: () => Promise<void>;
  } = {};

  const requestCalls = vi.fn(async () => {
    if (supportMode === "rejecting") {
      throw new Error("Fullscreen rejected");
    }
    nativeEl = docEl;
    emitDoc("fullscreenchange");
  });

  const webkitRequestCalls = vi.fn(async () => {
    nativeEl = docEl;
    emitDoc("webkitfullscreenchange");
  });

  if (supportMode === "standard" || supportMode === "rejecting") {
    docEl.requestFullscreen = requestCalls;
  } else if (supportMode === "throwing") {
    docEl.requestFullscreen = () => {
      throw new Error("Sync fullscreen error");
    };
  } else if (supportMode === "webkit") {
    docEl.webkitRequestFullscreen = webkitRequestCalls;
  }

  const exitCalls = vi.fn(async () => {
    nativeEl = null;
    emitDoc("fullscreenchange");
  });

  const webkitExitCalls = vi.fn(async () => {
    nativeEl = null;
    emitDoc("webkitfullscreenchange");
  });

  function emitDoc(type: string, event?: unknown) {
    for (const fn of docListeners.get(type) ?? []) {
      fn(event);
    }
  }

  function emitWin(type: string, event?: unknown) {
    for (const fn of winListeners.get(type) ?? []) {
      fn(event);
    }
  }

  function emitVisualViewport(type: string, event?: unknown) {
    for (const fn of vvListeners.get(type) ?? []) {
      fn(event);
    }
  }

  const visualViewport =
    options.withVisualViewport === false
      ? null
      : {
          addEventListener(type: string, listener: (event?: unknown) => void) {
            let set = vvListeners.get(type);
            if (!set) {
              set = new Set();
              vvListeners.set(type, set);
            }
            set.add(listener);
          },
          removeEventListener(
            type: string,
            listener: (event?: unknown) => void,
          ) {
            vvListeners.get(type)?.delete(listener);
          },
        };

  const documentTarget: FullscreenDocumentLike = {
    get fullscreenElement() {
      return supportMode === "webkit" ? undefined : nativeEl;
    },
    get webkitFullscreenElement() {
      return supportMode === "webkit" ? nativeEl : undefined;
    },
    documentElement: docEl,
    exitFullscreen:
      supportMode === "standard" || supportMode === "rejecting"
        ? exitCalls
        : undefined,
    webkitExitFullscreen:
      supportMode === "webkit" ? webkitExitCalls : undefined,
    addEventListener(type: string, listener: (event?: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event?: unknown) => void) {
      docListeners.get(type)?.delete(listener);
    },
  };

  const windowTarget: ViewportWindowLike = {
    get innerWidth() {
      return width;
    },
    get innerHeight() {
      return height;
    },
    visualViewport,
    addEventListener(type: string, listener: (event?: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event?: unknown) => void) {
      winListeners.get(type)?.delete(listener);
    },
  };

  return {
    documentTarget,
    windowTarget,
    requestCalls,
    webkitRequestCalls,
    exitCalls,
    webkitExitCalls,
    now: () => nowMs,
    readSafeAreaInsets: () => safeArea,
    setSafeArea(next: Partial<SafeAreaInsets>) {
      safeArea = next;
    },
    advanceMs(delta: number) {
      nowMs += delta;
    },
    resize(nextW: number, nextH: number) {
      width = nextW;
      height = nextH;
      emitWin("resize");
    },
    emitOrientationChange(nextW?: number, nextH?: number) {
      if (nextW !== undefined) width = nextW;
      if (nextH !== undefined) height = nextH;
      emitWin("orientationchange");
    },
    emitVisualViewportResize(nextW?: number, nextH?: number) {
      if (nextW !== undefined) width = nextW;
      if (nextH !== undefined) height = nextH;
      emitVisualViewport("resize");
    },
    emitVisualViewportScroll() {
      emitVisualViewport("scroll");
    },
    pressKey(event: ViewportKeyEventLike) {
      emitWin("keydown", event);
    },
    simulateNativeEscapeExit() {
      nativeEl = null;
      emitDoc(supportMode === "webkit" ? "webkitfullscreenchange" : "fullscreenchange");
    },
    listenerCounts() {
      let docCount = 0;
      for (const set of docListeners.values()) docCount += set.size;
      let winCount = 0;
      for (const set of winListeners.values()) winCount += set.size;
      let visualViewportCount = 0;
      for (const set of vvListeners.values()) visualViewportCount += set.size;
      return { docCount, winCount, visualViewportCount };
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("ViewportDisplayController", () => {
  it("toggles native fullscreen and syncs on external fullscreenchange (Esc exit) without triggering ActionBar Pass", async () => {
    const host = createFakeHost({ width: 1280, height: 720, supportMode: "standard" });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
      now: host.now,
    });
    controller.syncPhase("InMatch", true);

    expect(controller.getState().nativeFullscreenSupported).toBe(true);
    expect(controller.getState().isFullscreen).toBe(false);
    expect(controller.shouldSuppressActionBarEscape()).toBe(false);

    await controller.toggleFullscreen();
    expect(host.requestCalls).toHaveBeenCalledTimes(1);
    expect(controller.getState().nativeFullscreen).toBe(true);
    expect(controller.getState().isFullscreen).toBe(true);
    // While native fullscreen is active, Escape must be suppressed from ActionBar Pass
    expect(controller.shouldSuppressActionBarEscape()).toBe(true);

    // Simulate browser Esc exit via fullscreenchange
    host.simulateNativeEscapeExit();
    expect(controller.getState().nativeFullscreen).toBe(false);
    expect(controller.getState().isFullscreen).toBe(false);
    // Immediately after Esc exits native fullscreen, ActionBar Pass remains suppressed briefly
    expect(controller.shouldSuppressActionBarEscape()).toBe(true);

    // After grace period expires, normal ActionBar Esc Pass works again
    host.advanceMs(500);
    expect(controller.shouldSuppressActionBarEscape()).toBe(false);

    // Button toggle exits cleanly too
    await controller.toggleFullscreen();
    expect(controller.getState().isFullscreen).toBe(true);
    await controller.toggleFullscreen();
    expect(host.exitCalls).toHaveBeenCalledTimes(1);
    expect(controller.getState().isFullscreen).toBe(false);

    controller.dispose();
    expect(host.listenerCounts()).toEqual({
      docCount: 0,
      winCount: 0,
      visualViewportCount: 0,
    });
  });

  it("supports webkitRequestFullscreen and falls back to 100dvh viewport immersive when unsupported or throwing", async () => {
    // 1. WebKit fullscreen host
    const webkitHost = createFakeHost({ supportMode: "webkit" });
    const webkitCtrl = createViewportDisplayController({
      documentTarget: webkitHost.documentTarget,
      windowTarget: webkitHost.windowTarget,
    });
    webkitCtrl.syncPhase("InMatch", true);
    await webkitCtrl.toggleFullscreen();
    expect(webkitHost.webkitRequestCalls).toHaveBeenCalledTimes(1);
    expect(webkitCtrl.getState().nativeFullscreen).toBe(true);
    await webkitCtrl.toggleFullscreen();
    expect(webkitHost.webkitExitCalls).toHaveBeenCalledTimes(1);
    expect(webkitCtrl.getState().isFullscreen).toBe(false);
    webkitCtrl.dispose();

    // 2. Unsupported (e.g., iPhone Safari) -> smooth viewport immersive toggle
    const iosHost = createFakeHost({ width: 844, height: 390, supportMode: "unsupported" });
    const iosCtrl = createViewportDisplayController({
      documentTarget: iosHost.documentTarget,
      windowTarget: iosHost.windowTarget,
    });
    iosCtrl.syncPhase("InMatch", true);
    expect(iosCtrl.getState().nativeFullscreenSupported).toBe(false);
    await expect(iosCtrl.toggleFullscreen()).resolves.toBeUndefined();
    expect(iosCtrl.getState().viewportImmersive).toBe(true);
    expect(iosCtrl.getState().isFullscreen).toBe(true);
    await iosCtrl.toggleFullscreen();
    expect(iosCtrl.getState().viewportImmersive).toBe(false);
    expect(iosCtrl.getState().isFullscreen).toBe(false);
    iosCtrl.dispose();

    // 3. Rejecting or sync-throwing requestFullscreen -> smooth fallback without throwing
    for (const mode of ["rejecting", "throwing"] as const) {
      const errHost = createFakeHost({ supportMode: mode });
      const errCtrl = createViewportDisplayController({
        documentTarget: errHost.documentTarget,
        windowTarget: errHost.windowTarget,
      });
      errCtrl.syncPhase("InMatch", true);
      await expect(errCtrl.toggleFullscreen()).resolves.toBeUndefined();
      expect(errCtrl.getState().nativeFullscreen).toBe(false);
      expect(errCtrl.getState().viewportImmersive).toBe(true);
      expect(errCtrl.getState().isFullscreen).toBe(true);
      errCtrl.dispose();
    }
  });

  it("exits viewportImmersive on Escape without triggering ActionBar Pass, and leaves non-immersive Escape untouched", async () => {
    const host = createFakeHost({
      width: 844,
      height: 390,
      supportMode: "unsupported",
    });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
      now: host.now,
    });
    controller.syncPhase("InMatch", true);

    // When NOT in viewportImmersive or native fullscreen, Escape is ignored
    const nonImmersivePrevent = vi.fn();
    expect(
      controller.handleKeyDown({ key: "Escape", preventDefault: nonImmersivePrevent }),
    ).toBe(false);
    expect(nonImmersivePrevent).not.toHaveBeenCalled();
    expect(controller.shouldSuppressActionBarEscape()).toBe(false);

    // Enter emulated 100dvh fullscreen
    await controller.toggleFullscreen();
    expect(controller.getState().viewportImmersive).toBe(true);
    expect(controller.getState().isFullscreen).toBe(true);

    // Guards: modal open, input focused, or modifier key must not exit viewportImmersive
    const guardedPrevent = vi.fn();
    controller.setModalOpen(true);
    host.pressKey({ key: "Escape", preventDefault: guardedPrevent });
    expect(controller.getState().viewportImmersive).toBe(true);
    controller.setModalOpen(false);

    host.pressKey({
      key: "Escape",
      target: { tagName: "INPUT" },
      preventDefault: guardedPrevent,
    });
    expect(controller.getState().viewportImmersive).toBe(true);

    host.pressKey({
      key: "Escape",
      ctrlKey: true,
      preventDefault: guardedPrevent,
    });
    expect(controller.getState().viewportImmersive).toBe(true);
    expect(guardedPrevent).not.toHaveBeenCalled();

    // Valid Escape exits viewportImmersive, calls preventDefault(), and triggers grace suppression
    const escPrevent = vi.fn();
    host.pressKey({ key: "Escape", preventDefault: escPrevent });
    expect(escPrevent).toHaveBeenCalledTimes(1);
    expect(controller.getState().viewportImmersive).toBe(false);
    expect(controller.getState().isFullscreen).toBe(false);
    expect(controller.shouldSuppressActionBarEscape()).toBe(true);

    // Grace period expires -> ActionBar Escape works normally again
    host.advanceMs(500);
    expect(controller.shouldSuppressActionBarEscape()).toBe(false);

    controller.dispose();
  });

  it("routes F shortcut ONLY in InMatch without modals, input focus, or modifier keys", async () => {
    const host = createFakeHost({ width: 1280, height: 720, supportMode: "standard" });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
    });

    const preventDefault = vi.fn();

    // Lobby: ignored
    controller.syncPhase("Lobby", true);
    host.pressKey({ key: "f", preventDefault });
    await flushMicrotasks();
    expect(host.requestCalls).not.toHaveBeenCalled();

    // Finished: ignored
    controller.syncPhase("Finished", true);
    host.pressKey({ key: "F", preventDefault });
    await flushMicrotasks();
    expect(host.requestCalls).not.toHaveBeenCalled();

    // InMatch but unseated observer: ignored
    controller.syncPhase("InMatch", false);
    host.pressKey({ key: "f", preventDefault });
    await flushMicrotasks();
    expect(host.requestCalls).not.toHaveBeenCalled();

    // InMatch seated, modal open: ignored
    controller.syncPhase("InMatch", true);
    controller.setModalOpen(true);
    host.pressKey({ key: "f", preventDefault });
    await flushMicrotasks();
    expect(host.requestCalls).not.toHaveBeenCalled();
    controller.setModalOpen(false);

    // Input focused (INPUT / TEXTAREA / SELECT / contentEditable): ignored
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      host.pressKey({ key: "f", target, preventDefault });
      await flushMicrotasks();
    }
    expect(host.requestCalls).not.toHaveBeenCalled();

    // Modifier keys (ctrl / meta / alt): ignored
    for (const mods of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
    ]) {
      host.pressKey({ key: "f", ...mods, preventDefault });
      await flushMicrotasks();
    }
    expect(host.requestCalls).not.toHaveBeenCalled();

    // ActionBar keys H/G/P/Escape: ignored by viewportDisplay
    for (const key of ["h", "g", "p", "Escape"]) {
      host.pressKey({ key, preventDefault });
      await flushMicrotasks();
    }
    expect(host.requestCalls).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();

    // Valid F press in InMatch -> toggles fullscreen
    host.pressKey({ key: "f", preventDefault });
    await flushMicrotasks();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(host.requestCalls).toHaveBeenCalledTimes(1);
    expect(controller.getState().isFullscreen).toBe(true);

    // Second F press -> exits fullscreen
    host.pressKey({ key: "F", preventDefault });
    await flushMicrotasks();
    expect(host.exitCalls).toHaveBeenCalledTimes(1);
    expect(controller.getState().isFullscreen).toBe(false);

    controller.dispose();
  });

  it("computes isShortLandscape and isNarrowPortrait, shows RotateOverlay only in seated InMatch, and resets bypass on landscape rotation", () => {
    const host = createFakeHost({ width: 390, height: 844, supportMode: "unsupported" });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
    });

    // Narrow portrait in Lobby & Finished -> never shows rotate overlay
    expect(controller.getState().isNarrowPortrait).toBe(true);
    expect(controller.getState().isShortLandscape).toBe(false);
    controller.syncPhase("Lobby", true);
    expect(controller.getState().showRotateOverlay).toBe(false);

    controller.syncPhase("Finished", true);
    expect(controller.getState().showRotateOverlay).toBe(false);

    // Unseated InMatch -> no rotate overlay
    controller.syncPhase("InMatch", false);
    expect(controller.getState().showRotateOverlay).toBe(false);

    // Seated InMatch in narrow portrait -> shows rotate overlay
    controller.syncPhase("InMatch", true);
    expect(controller.getState().showRotateOverlay).toBe(true);

    // Bypass portrait -> hides rotate overlay for current session
    controller.bypassPortrait();
    expect(controller.getState().portraitBypassed).toBe(true);
    expect(controller.getState().showRotateOverlay).toBe(false);

    // Rotate to iPhone landscape (844x390) -> isShortLandscape=true, auto-resets portraitBypassed
    host.resize(844, 390);
    expect(controller.getState().isShortLandscape).toBe(true);
    expect(controller.getState().isNarrowPortrait).toBe(false);
    expect(controller.getState().portraitBypassed).toBe(false);
    expect(controller.getState().showRotateOverlay).toBe(false);

    // Rotate back to narrow portrait -> rotate overlay appears again
    host.resize(390, 844);
    expect(controller.getState().isShortLandscape).toBe(false);
    expect(controller.getState().isNarrowPortrait).toBe(true);
    expect(controller.getState().showRotateOverlay).toBe(true);

    // Wide portrait (>= 600px, e.g. iPad 768x1024) is NOT narrow portrait
    host.resize(768, 1024);
    expect(controller.getState().isNarrowPortrait).toBe(false);
    expect(controller.getState().showRotateOverlay).toBe(false);

    controller.dispose();
  });

  it("samples and broadcasts real-time safeArea across resize, orientationchange, and visualViewport events and cleans up listeners on dispose", () => {
    const host = createFakeHost({
      width: 390,
      height: 844,
      supportMode: "unsupported",
      safeArea: { top: 59.4, right: -4, bottom: 34.2, left: Number.NaN },
    });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
      readSafeAreaInsets: host.readSafeAreaInsets,
    });

    // Initial sampling normalizes fractional / negative / NaN values into non-negative rounded px
    expect(controller.getState().safeArea).toEqual({
      top: 59,
      right: 0,
      bottom: 34,
      left: 0,
    });

    const updates: SafeAreaInsets[] = [];
    const unsubscribe = controller.subscribe((next) => {
      updates.push(next.safeArea);
    });

    // Rotate to iPhone 17 landscape (Dynamic Island on left) via orientationchange
    host.setSafeArea({ top: 0, right: 0, bottom: 21, left: 59 });
    host.emitOrientationChange(874, 402);
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 0,
      bottom: 21,
      left: 59,
    });
    expect(updates).toHaveLength(1);

    // 180-degree landscape flip (same width x height, Dynamic Island swaps to right)
    host.setSafeArea({ top: 0, right: 59, bottom: 21, left: 0 });
    host.emitOrientationChange(874, 402);
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 59,
      bottom: 21,
      left: 0,
    });
    expect(updates).toHaveLength(2);

    // Identical safe area + size emits no duplicate notification
    host.emitVisualViewportResize(874, 402);
    expect(updates).toHaveLength(2);

    // visualViewport resize / scroll (e.g. Safari toolbar collapse) updates safe area & dimensions
    host.setSafeArea({ top: 0, right: 59, bottom: 21, left: 59 });
    host.emitVisualViewportResize(874, 335);
    expect(controller.getState().height).toBe(335);
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 59,
      bottom: 21,
      left: 59,
    });
    expect(updates).toHaveLength(3);

    host.setSafeArea({ top: 0, right: 47, bottom: 21, left: 47 });
    host.emitVisualViewportScroll();
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 47,
      bottom: 21,
      left: 47,
    });
    expect(updates).toHaveLength(4);

    // Window resize re-samples safe area as well
    host.setSafeArea({ top: 0, right: 0, bottom: 0, left: 0 });
    host.resize(1440, 900);
    expect(controller.getState().safeArea).toEqual(ZERO_SAFE_AREA_INSETS);
    expect(updates).toHaveLength(5);

    unsubscribe();
    controller.dispose();
    expect(host.listenerCounts()).toEqual({
      docCount: 0,
      winCount: 0,
      visualViewportCount: 0,
    });

    // Post-dispose events must not mutate state or throw
    host.setSafeArea({ top: 10, right: 10, bottom: 10, left: 10 });
    host.emitOrientationChange(844, 390);
    host.emitVisualViewportScroll();
    expect(controller.getState().safeArea).toEqual(ZERO_SAFE_AREA_INSETS);
  });
});
