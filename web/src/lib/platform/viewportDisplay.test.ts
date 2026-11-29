import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage, type StorageLike } from "../session/storage";
import {
  createViewportDisplayController,
  LOBBY_PWA_HINT_DISMISSED_KEY,
  resolveFullscreenControl,
  ZERO_SAFE_AREA_INSETS,
  type FullscreenDocumentLike,
  type NavigatorLike,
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
  mediaMatches?: Record<string, boolean>;
  navigatorTarget?: NavigatorLike | null;
  storage?: StorageLike | null;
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
  let nextRafId = 1;
  const pendingRafs = new Map<number, () => void>();
  const requestAnimationFrame = vi.fn((callback: () => void) => {
    const id = nextRafId++;
    pendingRafs.set(id, callback);
    return id;
  });
  const cancelAnimationFrame = vi.fn((handle: number) => {
    pendingRafs.delete(handle);
  });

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

  const mediaMatches = options.mediaMatches ?? {};
  const matchMedia = (query: string) => ({
    matches: Boolean(mediaMatches[query]),
  });
  const navigatorTarget = options.navigatorTarget ?? null;
  const storage =
    options.storage === undefined ? createMemoryStorage() : options.storage;

  return {
    documentTarget,
    windowTarget,
    matchMedia,
    navigatorTarget,
    storage,
    requestCalls,
    webkitRequestCalls,
    exitCalls,
    webkitExitCalls,
    now: () => nowMs,
    requestAnimationFrame,
    cancelAnimationFrame,
    flushAnimationFrames() {
      const callbacks = Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for (const [, cb] of callbacks) {
        cb();
      }
    },
    pendingAnimationFrameCount() {
      return pendingRafs.size;
    },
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

  it("schedules deferred requestAnimationFrame safe-area re-sample on orientationchange and fullscreenchange, coalesces re-triggers, and cancels on dispose", async () => {
    const host = createFakeHost({
      width: 874,
      height: 402,
      supportMode: "standard",
      safeArea: { top: 0, right: 0, bottom: 21, left: 59 },
    });
    const controller = createViewportDisplayController({
      documentTarget: host.documentTarget,
      windowTarget: host.windowTarget,
      readSafeAreaInsets: host.readSafeAreaInsets,
      requestAnimationFrame: host.requestAnimationFrame,
      cancelAnimationFrame: host.cancelAnimationFrame,
    });

    const updates: SafeAreaInsets[] = [];
    const unsubscribe = controller.subscribe((next) => {
      updates.push(next.safeArea);
    });

    // Simulate iOS Safari 180-degree flip: orientationchange fires BEFORE WebKit updates env(safe-area-inset-*)
    host.emitOrientationChange(874, 402);
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 0,
      bottom: 21,
      left: 59,
    });
    expect(host.pendingAnimationFrameCount()).toBe(1);

    // Re-triggering before rAF settles cancels the previous pending frame instead of stacking
    host.emitOrientationChange(874, 402);
    expect(host.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(host.pendingAnimationFrameCount()).toBe(1);

    // WebKit commits the flipped Dynamic Island insets asynchronously before next animation frame
    host.setSafeArea({ top: 0, right: 59, bottom: 21, left: 0 });
    host.flushAnimationFrames();
    expect(host.pendingAnimationFrameCount()).toBe(0);
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 59,
      bottom: 21,
      left: 0,
    });
    expect(updates).toEqual([{ top: 0, right: 59, bottom: 21, left: 0 }]);

    // fullscreenchange also schedules a deferred rAF re-sample for delayed safe-area updates
    await controller.toggleFullscreen();
    expect(host.pendingAnimationFrameCount()).toBe(1);
    host.setSafeArea({ top: 0, right: 47, bottom: 0, left: 47 });
    host.flushAnimationFrames();
    expect(controller.getState().safeArea).toEqual({
      top: 0,
      right: 47,
      bottom: 0,
      left: 47,
    });

    // dispose() cancels any in-flight deferred rAF so no stale callback runs after teardown
    host.emitOrientationChange(844, 390);
    expect(host.pendingAnimationFrameCount()).toBe(1);
    const cancelCallsBeforeDispose = host.cancelAnimationFrame.mock.calls.length;
    unsubscribe();
    controller.dispose();
    expect(host.cancelAnimationFrame).toHaveBeenCalledTimes(
      cancelCallsBeforeDispose + 1,
    );
    expect(host.pendingAnimationFrameCount()).toBe(0);
  });

  it("classifies the four fullscreen entry modes across Mac desktop, Android touch native, iPhone browser, and iPhone PWA standalone", async () => {
    // 1. Mac desktop (fine pointer + native fullscreen)
    const macHost = createFakeHost({
      width: 1512,
      height: 982,
      supportMode: "standard",
      mediaMatches: { "(hover: hover) and (pointer: fine)": true },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15",
        maxTouchPoints: 0,
      },
    });
    const macCtrl = createViewportDisplayController({
      documentTarget: macHost.documentTarget,
      windowTarget: macHost.windowTarget,
      matchMedia: macHost.matchMedia,
      navigatorTarget: macHost.navigatorTarget,
      storage: macHost.storage,
    });
    expect(macCtrl.getState().fullscreenEntryMode).toBe("desktop_native");
    expect(macCtrl.getState().isStandalone).toBe(false);
    expect(macCtrl.getState().isIosPhone).toBe(false);
    expect(resolveFullscreenControl(macCtrl.getState())).toEqual({
      visible: true,
      kind: "toggle_fullscreen",
      label: "全屏 F",
    });
    await macCtrl.toggleFullscreen();
    expect(resolveFullscreenControl(macCtrl.getState())).toEqual({
      visible: true,
      kind: "toggle_fullscreen",
      label: "退出全屏",
    });
    macCtrl.dispose();

    // 2. Android Chrome touch (coarse pointer + native fullscreen)
    const androidHost = createFakeHost({
      width: 915,
      height: 412,
      supportMode: "standard",
      mediaMatches: { "(pointer: coarse)": true, "(hover: none)": true },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
        maxTouchPoints: 5,
      },
    });
    const androidCtrl = createViewportDisplayController({
      documentTarget: androidHost.documentTarget,
      windowTarget: androidHost.windowTarget,
      matchMedia: androidHost.matchMedia,
      navigatorTarget: androidHost.navigatorTarget,
      storage: androidHost.storage,
    });
    expect(androidCtrl.getState().fullscreenEntryMode).toBe("touch_native");
    expect(resolveFullscreenControl(androidCtrl.getState())).toEqual({
      visible: true,
      kind: "toggle_fullscreen",
      label: "全屏",
    });
    await androidCtrl.toggleFullscreen();
    expect(androidHost.requestCalls).toHaveBeenCalledTimes(1);
    expect(androidCtrl.getState().nativeFullscreen).toBe(true);
    expect(resolveFullscreenControl(androidCtrl.getState())).toEqual({
      visible: true,
      kind: "toggle_fullscreen",
      label: "退出全屏",
    });
    androidCtrl.dispose();

    // 3. iPhone regular Safari (coarse pointer, no native fullscreen, non-standalone)
    const iphoneHost = createFakeHost({
      width: 844,
      height: 325,
      supportMode: "unsupported",
      mediaMatches: { "(pointer: coarse)": true, "(hover: none)": true },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
        maxTouchPoints: 5,
        standalone: false,
      },
    });
    const iphoneCtrl = createViewportDisplayController({
      documentTarget: iphoneHost.documentTarget,
      windowTarget: iphoneHost.windowTarget,
      matchMedia: iphoneHost.matchMedia,
      navigatorTarget: iphoneHost.navigatorTarget,
      storage: iphoneHost.storage,
    });
    expect(iphoneCtrl.getState().fullscreenEntryMode).toBe("ios_guide");
    expect(iphoneCtrl.getState().isIosPhone).toBe(true);
    expect(iphoneCtrl.getState().isStandalone).toBe(false);
    expect(resolveFullscreenControl(iphoneCtrl.getState())).toEqual({
      visible: true,
      kind: "open_guide",
      label: "全屏指引",
    });
    iphoneCtrl.dispose();

    // 4a. iPhone PWA standalone detected via display-mode: standalone media query
    const pwaMediaHost = createFakeHost({
      width: 844,
      height: 390,
      supportMode: "unsupported",
      mediaMatches: {
        "(pointer: coarse)": true,
        "(display-mode: standalone)": true,
      },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        maxTouchPoints: 5,
      },
    });
    const pwaMediaCtrl = createViewportDisplayController({
      documentTarget: pwaMediaHost.documentTarget,
      windowTarget: pwaMediaHost.windowTarget,
      matchMedia: pwaMediaHost.matchMedia,
      navigatorTarget: pwaMediaHost.navigatorTarget,
      storage: pwaMediaHost.storage,
    });
    expect(pwaMediaCtrl.getState().isStandalone).toBe(true);
    expect(pwaMediaCtrl.getState().fullscreenEntryMode).toBe("hidden");
    expect(resolveFullscreenControl(pwaMediaCtrl.getState())).toEqual({
      visible: false,
    });
    await pwaMediaCtrl.toggleFullscreen();
    expect(pwaMediaCtrl.getState().isFullscreen).toBe(false);
    expect(pwaMediaCtrl.getState().viewportImmersive).toBe(false);
    expect(pwaMediaCtrl.getState().fullscreenGuideOpen).toBe(false);
    pwaMediaCtrl.dispose();

    // 4b. iPhone PWA standalone detected via legacy navigator.standalone === true
    const pwaNavHost = createFakeHost({
      width: 874,
      height: 402,
      supportMode: "unsupported",
      mediaMatches: { "(pointer: coarse)": true },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        maxTouchPoints: 5,
        standalone: true,
      },
    });
    const pwaNavCtrl = createViewportDisplayController({
      documentTarget: pwaNavHost.documentTarget,
      windowTarget: pwaNavHost.windowTarget,
      matchMedia: pwaNavHost.matchMedia,
      navigatorTarget: pwaNavHost.navigatorTarget,
      storage: pwaNavHost.storage,
    });
    expect(pwaNavCtrl.getState().isStandalone).toBe(true);
    expect(pwaNavCtrl.getState().fullscreenEntryMode).toBe("hidden");
    expect(resolveFullscreenControl(pwaNavCtrl.getState())).toEqual({
      visible: false,
    });
    pwaNavCtrl.dispose();
  });

  it("toggles the fullscreen guide modal on iPhone regular browser instead of fake viewportImmersive and blocks table shortcuts while open", async () => {
    const iphoneHost = createFakeHost({
      width: 844,
      height: 325,
      supportMode: "unsupported",
      mediaMatches: { "(pointer: coarse)": true, "(hover: none)": true },
      navigatorTarget: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
        maxTouchPoints: 5,
        standalone: false,
      },
    });
    const controller = createViewportDisplayController({
      documentTarget: iphoneHost.documentTarget,
      windowTarget: iphoneHost.windowTarget,
      matchMedia: iphoneHost.matchMedia,
      navigatorTarget: iphoneHost.navigatorTarget,
      storage: iphoneHost.storage,
    });
    controller.syncPhase("InMatch", true);

    const guideHistory: boolean[] = [];
    const unsubscribe = controller.subscribe((state) => {
      guideHistory.push(state.fullscreenGuideOpen);
    });

    // Clicking the top-right 全屏指引 button toggles the guide modal, NOT viewportImmersive
    await controller.toggleFullscreen();
    expect(controller.getState().fullscreenGuideOpen).toBe(true);
    expect(controller.getState().viewportImmersive).toBe(false);
    expect(controller.getState().isFullscreen).toBe(false);
    expect(controller.shouldSuppressActionBarEscape()).toBe(true);

    // Pressing F while in ios_guide or while guide is open is ignored
    const fPrevent = vi.fn();
    expect(controller.handleKeyDown({ key: "f", preventDefault: fPrevent })).toBe(
      false,
    );
    expect(fPrevent).not.toHaveBeenCalled();

    // Second toggle closes the guide modal cleanly
    await controller.toggleFullscreen();
    expect(controller.getState().fullscreenGuideOpen).toBe(false);
    expect(controller.shouldSuppressActionBarEscape()).toBe(false);

    // Pressing F in ios_guide when closed still does not fake-toggle immersive or open guide
    expect(controller.handleKeyDown({ key: "F", preventDefault: fPrevent })).toBe(
      false,
    );
    expect(fPrevent).not.toHaveBeenCalled();
    expect(controller.getState().fullscreenGuideOpen).toBe(false);
    expect(controller.getState().viewportImmersive).toBe(false);

    // Explicit open / close helpers work cleanly alongside toggleFullscreen in ios_guide mode
    controller.openFullscreenGuide();
    expect(controller.getState().fullscreenGuideOpen).toBe(true);
    controller.closeFullscreenGuide();
    expect(controller.getState().fullscreenGuideOpen).toBe(false);

    expect(guideHistory).toEqual([true, false, true, false]);
    unsubscribe();
    controller.dispose();

    // Desktop host: opening guide modal blocks F shortcut and suppresses ActionBar Esc until closed
    const macHost = createFakeHost({
      width: 1440,
      height: 900,
      supportMode: "standard",
      mediaMatches: { "(hover: hover) and (pointer: fine)": true },
    });
    const macCtrl = createViewportDisplayController({
      documentTarget: macHost.documentTarget,
      windowTarget: macHost.windowTarget,
      matchMedia: macHost.matchMedia,
      navigatorTarget: macHost.navigatorTarget,
      storage: macHost.storage,
    });
    macCtrl.syncPhase("InMatch", true);
    macCtrl.openFullscreenGuide();
    const macPrevent = vi.fn();
    expect(macCtrl.handleKeyDown({ key: "f", preventDefault: macPrevent })).toBe(
      false,
    );
    expect(macPrevent).not.toHaveBeenCalled();
    expect(macHost.requestCalls).not.toHaveBeenCalled();
    expect(macCtrl.shouldSuppressActionBarEscape()).toBe(true);
    macCtrl.closeFullscreenGuide();
    expect(macCtrl.shouldSuppressActionBarEscape()).toBe(false);
    expect(macCtrl.handleKeyDown({ key: "f", preventDefault: macPrevent })).toBe(
      true,
    );
    await flushMicrotasks();
    expect(macHost.requestCalls).toHaveBeenCalledTimes(1);
    macCtrl.dispose();

    // Standalone PWA host: F shortcut is also ignored
    const pwaHost = createFakeHost({
      width: 844,
      height: 390,
      supportMode: "unsupported",
      mediaMatches: { "(display-mode: standalone)": true },
      navigatorTarget: { userAgent: "iPhone", standalone: true },
    });
    const pwaCtrl = createViewportDisplayController({
      documentTarget: pwaHost.documentTarget,
      windowTarget: pwaHost.windowTarget,
      matchMedia: pwaHost.matchMedia,
      navigatorTarget: pwaHost.navigatorTarget,
      storage: pwaHost.storage,
    });
    pwaCtrl.syncPhase("InMatch", true);
    const pwaPrevent = vi.fn();
    expect(pwaCtrl.handleKeyDown({ key: "f", preventDefault: pwaPrevent })).toBe(
      false,
    );
    expect(pwaPrevent).not.toHaveBeenCalled();
    pwaCtrl.dispose();
  });

  it("shows the lobby PWA hint only for non-standalone iPhone browser in Lobby, persists dismissal across reloads, and falls back to memory when storage fails", () => {
    const sharedStorage = createMemoryStorage();
    const iphoneNavigator: NavigatorLike = {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
      standalone: false,
    };

    // 1. iPhone regular browser lifecycle across phases
    const iphoneHost = createFakeHost({
      width: 390,
      height: 844,
      supportMode: "unsupported",
      mediaMatches: { "(pointer: coarse)": true, "(hover: none)": true },
      navigatorTarget: iphoneNavigator,
      storage: sharedStorage,
    });
    const controller = createViewportDisplayController({
      documentTarget: iphoneHost.documentTarget,
      windowTarget: iphoneHost.windowTarget,
      matchMedia: iphoneHost.matchMedia,
      navigatorTarget: iphoneHost.navigatorTarget,
      storage: sharedStorage,
    });

    // Before phase sync -> hidden
    expect(controller.getState().showLobbyPwaHint).toBe(false);

    // Lobby (both before seating and after seating) -> visible
    controller.syncPhase("Lobby", false);
    expect(controller.getState().showLobbyPwaHint).toBe(true);
    controller.syncPhase("Lobby", true);
    expect(controller.getState().showLobbyPwaHint).toBe(true);

    // InMatch (including narrow portrait RotateOverlay) -> NEVER shown
    controller.syncPhase("InMatch", true);
    expect(controller.getState().showRotateOverlay).toBe(true);
    expect(controller.getState().showLobbyPwaHint).toBe(false);

    // InMatch landscape -> NEVER shown
    iphoneHost.resize(844, 325);
    expect(controller.getState().showRotateOverlay).toBe(false);
    expect(controller.getState().showLobbyPwaHint).toBe(false);

    // Finished summary -> NEVER shown
    controller.syncPhase("Finished", true);
    expect(controller.getState().showLobbyPwaHint).toBe(false);

    // Back to Lobby -> visible again until dismissed
    controller.syncPhase("Lobby", true);
    expect(controller.getState().showLobbyPwaHint).toBe(true);

    // Dismissing persists to storage and immediately hides the banner
    controller.dismissLobbyPwaHint();
    expect(controller.getState().pwaHintDismissed).toBe(true);
    expect(controller.getState().showLobbyPwaHint).toBe(false);
    expect(sharedStorage.getItem(LOBBY_PWA_HINT_DISMISSED_KEY)).toBe("1");
    controller.dispose();

    // Recreating controller with the same storage remembers dismissal
    const reloadedCtrl = createViewportDisplayController({
      documentTarget: iphoneHost.documentTarget,
      windowTarget: iphoneHost.windowTarget,
      matchMedia: iphoneHost.matchMedia,
      navigatorTarget: iphoneHost.navigatorTarget,
      storage: sharedStorage,
    });
    reloadedCtrl.syncPhase("Lobby", false);
    expect(reloadedCtrl.getState().pwaHintDismissed).toBe(true);
    expect(reloadedCtrl.getState().showLobbyPwaHint).toBe(false);
    reloadedCtrl.dispose();

    // 2. Throwing storage gracefully degrades to in-memory dismissal without throwing
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError: storage blocked");
      },
      setItem: () => {
        throw new Error("QuotaExceededError: storage blocked");
      },
      removeItem: () => {
        throw new Error("SecurityError: storage blocked");
      },
    };
    const throwingCtrl = createViewportDisplayController({
      documentTarget: iphoneHost.documentTarget,
      windowTarget: iphoneHost.windowTarget,
      matchMedia: iphoneHost.matchMedia,
      navigatorTarget: iphoneHost.navigatorTarget,
      storage: throwingStorage,
    });
    throwingCtrl.syncPhase("Lobby", false);
    expect(throwingCtrl.getState().showLobbyPwaHint).toBe(true);
    expect(() => throwingCtrl.dismissLobbyPwaHint()).not.toThrow();
    expect(throwingCtrl.getState().pwaHintDismissed).toBe(true);
    expect(throwingCtrl.getState().showLobbyPwaHint).toBe(false);
    throwingCtrl.dispose();

    // 3. Never shown in Lobby for iPhone PWA standalone, Mac desktop, or Android Chrome
    const silentHosts = [
      createFakeHost({
        width: 390,
        height: 844,
        supportMode: "unsupported",
        mediaMatches: {
          "(pointer: coarse)": true,
          "(display-mode: standalone)": true,
        },
        navigatorTarget: { ...iphoneNavigator, standalone: true },
      }),
      createFakeHost({
        width: 1440,
        height: 900,
        supportMode: "standard",
        mediaMatches: { "(hover: hover) and (pointer: fine)": true },
        navigatorTarget: { userAgent: "Macintosh", maxTouchPoints: 0 },
      }),
      createFakeHost({
        width: 915,
        height: 412,
        supportMode: "standard",
        mediaMatches: { "(pointer: coarse)": true },
        navigatorTarget: { userAgent: "Android Mobile", maxTouchPoints: 5 },
      }),
    ];
    for (const host of silentHosts) {
      const ctrl = createViewportDisplayController({
        documentTarget: host.documentTarget,
        windowTarget: host.windowTarget,
        matchMedia: host.matchMedia,
        navigatorTarget: host.navigatorTarget,
        storage: host.storage,
      });
      ctrl.syncPhase("Lobby", false);
      expect(ctrl.getState().showLobbyPwaHint).toBe(false);
      ctrl.dispose();
    }
  });
});
