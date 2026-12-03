import type { TablePhase } from "../protocol/generated/TablePhase";
import { createMemoryStorage, type StorageLike } from "../session/storage";
import {
  detectCoarseTouch,
  detectIosPhone,
  detectStandalone,
  resolveFullscreenControl,
  resolveFullscreenEntryMode,
  type FullscreenControlPresentation,
  type FullscreenEntryMode,
  type MatchMediaQuery,
  type NavigatorLike,
} from "./deviceCapabilities";
import {
  createBrowserSafeAreaProbe,
  normalizeSafeAreaInsets,
  safeAreasEqual,
  ZERO_SAFE_AREA_INSETS,
  type SafeAreaInsets,
  type SafeAreaProbeHandle,
} from "./safeArea";

export {
  createBrowserSafeAreaProbe,
  detectCoarseTouch,
  detectIosPhone,
  detectStandalone,
  normalizeSafeAreaInsets,
  resolveFullscreenControl,
  resolveFullscreenEntryMode,
  safeAreasEqual,
  ZERO_SAFE_AREA_INSETS,
  type FullscreenControlPresentation,
  type FullscreenEntryMode,
  type MatchMediaQuery,
  type NavigatorLike,
  type SafeAreaInsets,
  type SafeAreaProbeHandle,
};

export const SHORT_LANDSCAPE_MAX_HEIGHT = 460;
export const NARROW_PORTRAIT_MAX_WIDTH = 600;
export const LOBBY_PWA_HINT_DISMISSED_KEY = "majjj.ios_pwa_hint_dismissed";
const FULLSCREEN_ESCAPE_GRACE_MS = 400;

export interface KeyEventTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
}

export interface FullscreenElementLike {
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenDocumentLike {
  readonly fullscreenElement?: unknown;
  readonly webkitFullscreenElement?: unknown;
  readonly documentElement?: FullscreenElementLike | null;
  readonly activeElement?: KeyEventTargetLike | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  removeEventListener(type: string, listener: (event?: unknown) => void): void;
}

export interface VisualViewportLike {
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  removeEventListener(type: string, listener: (event?: unknown) => void): void;
}

export interface ViewportWindowLike {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly visualViewport?: VisualViewportLike | null;
  readonly matchMedia?: MatchMediaQuery;
  readonly requestAnimationFrame?: (callback: () => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  removeEventListener(type: string, listener: (event?: unknown) => void): void;
}

export interface ViewportKeyEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly repeat?: boolean;
  readonly target?: KeyEventTargetLike | null;
  preventDefault?: () => void;
}

export interface ViewportDisplayState {
  width: number;
  height: number;
  safeArea: SafeAreaInsets;
  isShortLandscape: boolean;
  isNarrowPortrait: boolean;
  phase: TablePhase | null;
  isSeated: boolean;
  hasModalOpen: boolean;
  isStandalone: boolean;
  isIosPhone: boolean;
  fullscreenEntryMode: FullscreenEntryMode;
  fullscreenGuideOpen: boolean;
  pwaHintDismissed: boolean;
  showLobbyPwaHint: boolean;
  nativeFullscreenSupported: boolean;
  nativeFullscreen: boolean;
  viewportImmersive: boolean;
  isFullscreen: boolean;
  portraitBypassed: boolean;
  showRotateOverlay: boolean;
}

export interface ViewportDisplayControllerOptions {
  readonly documentTarget?: FullscreenDocumentLike | null;
  readonly windowTarget?: ViewportWindowLike | null;
  readonly navigatorTarget?: NavigatorLike | null;
  readonly matchMedia?: MatchMediaQuery | null;
  readonly storage?: StorageLike | null;
  readonly readSafeAreaInsets?: () => Partial<SafeAreaInsets> | null;
  readonly now?: () => number;
  readonly requestAnimationFrame?: ((callback: () => void) => number) | null;
  readonly cancelAnimationFrame?: ((handle: number) => void) | null;
}

export interface ViewportDisplayController {
  getState(): ViewportDisplayState;
  subscribe(listener: (state: ViewportDisplayState) => void): () => void;
  syncPhase(phase: TablePhase | null, isSeated?: boolean): void;
  setModalOpen(open: boolean): void;
  setViewportSize(width: number, height: number): void;
  toggleFullscreen(): Promise<void>;
  exitFullscreen(): Promise<void>;
  openFullscreenGuide(): void;
  closeFullscreenGuide(): void;
  dismissLobbyPwaHint(): void;
  bypassPortrait(): void;
  handleKeyDown(event: ViewportKeyEventLike): boolean;
  shouldSuppressActionBarEscape(): boolean;
  dispose(): void;
}

function defaultDocumentTarget(): FullscreenDocumentLike | null {
  return typeof document !== "undefined"
    ? (document as unknown as FullscreenDocumentLike)
    : null;
}

function defaultWindowTarget(): ViewportWindowLike | null {
  return typeof window !== "undefined"
    ? (window as unknown as ViewportWindowLike)
    : null;
}

function defaultNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function isEditableElement(
  target: KeyEventTargetLike | null | undefined,
): boolean {
  if (!target) {
    return false;
  }
  const tag = target.tagName?.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean(target.isContentEditable)
  );
}

function normalizeDim(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.round(value);
}

function readNativeFullscreenElement(
  doc: FullscreenDocumentLike | null,
): unknown {
  if (!doc) {
    return null;
  }
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function hasNativeFullscreenSupport(
  doc: FullscreenDocumentLike | null,
): boolean {
  const el = doc?.documentElement;
  if (!el) {
    return false;
  }
  return (
    typeof el.requestFullscreen === "function" ||
    typeof el.webkitRequestFullscreen === "function"
  );
}

function resolveMatchMedia(
  options: ViewportDisplayControllerOptions,
  windowTarget: ViewportWindowLike | null,
): MatchMediaQuery | null {
  if (options.matchMedia !== undefined) {
    return options.matchMedia;
  }
  if (options.windowTarget !== undefined) {
    return typeof windowTarget?.matchMedia === "function"
      ? (q) => windowTarget.matchMedia!(q)
      : null;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return (q) => window.matchMedia(q);
  }
  return null;
}

function resolveNavigatorTarget(
  options: ViewportDisplayControllerOptions,
): NavigatorLike | null {
  if (options.navigatorTarget !== undefined) {
    return options.navigatorTarget;
  }
  if (options.windowTarget !== undefined || options.documentTarget !== undefined) {
    return null;
  }
  return typeof navigator !== "undefined"
    ? (navigator as unknown as NavigatorLike)
    : null;
}

function resolveAnimationFrameScheduler(
  options: ViewportDisplayControllerOptions,
  windowTarget: ViewportWindowLike | null,
): {
  requestFrame: ((callback: () => void) => number) | null;
  cancelFrame: ((handle: number) => void) | null;
} {
  let requestFrame: ((callback: () => void) => number) | null = null;
  if (options.requestAnimationFrame !== undefined) {
    requestFrame = options.requestAnimationFrame;
  } else if (options.windowTarget !== undefined || options.documentTarget !== undefined) {
    requestFrame =
      typeof windowTarget?.requestAnimationFrame === "function"
        ? (cb) => windowTarget.requestAnimationFrame!(cb)
        : null;
  } else if (
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function"
  ) {
    requestFrame = (cb) => window.requestAnimationFrame(cb);
  }

  let cancelFrame: ((handle: number) => void) | null = null;
  if (options.cancelAnimationFrame !== undefined) {
    cancelFrame = options.cancelAnimationFrame;
  } else if (options.windowTarget !== undefined || options.documentTarget !== undefined) {
    cancelFrame =
      typeof windowTarget?.cancelAnimationFrame === "function"
        ? (handle) => windowTarget.cancelAnimationFrame!(handle)
        : null;
  } else if (
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
  ) {
    cancelFrame = (handle) => window.cancelAnimationFrame(handle);
  }

  return { requestFrame, cancelFrame };
}

function resolveStorage(options: ViewportDisplayControllerOptions): StorageLike {
  if (options.storage !== undefined) {
    return options.storage ?? createMemoryStorage();
  }
  if (options.windowTarget !== undefined || options.documentTarget !== undefined) {
    return createMemoryStorage();
  }
  if (typeof window !== "undefined") {
    try {
      const storage = window.localStorage;
      if (storage) {
        return storage;
      }
    } catch {
      // Fall back to in-memory storage when localStorage is blocked.
    }
  }
  return createMemoryStorage();
}

function safeReadStorage(storage: StorageLike, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(
  storage: StorageLike,
  key: string,
  value: string,
): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Keep in-memory dismissal state authoritative when storage writes fail.
  }
}

/**
 * Coordinates fullscreen toggling (native Fullscreen API with `100dvh` viewport fallback),
 * four-state host fullscreen entry classification, iOS fullscreen guide modal & lobby PWA hint,
 * `F` shortcut routing, short-landscape detection, and the portrait rotate overlay state machine.
 */
export function createViewportDisplayController(
  options: ViewportDisplayControllerOptions = {},
): ViewportDisplayController {
  const documentTarget =
    options.documentTarget === undefined
      ? defaultDocumentTarget()
      : options.documentTarget;
  const windowTarget =
    options.windowTarget === undefined
      ? defaultWindowTarget()
      : options.windowTarget;
  const matchMedia = resolveMatchMedia(options, windowTarget);
  const navigatorTarget = resolveNavigatorTarget(options);
  const { requestFrame, cancelFrame } = resolveAnimationFrameScheduler(
    options,
    windowTarget,
  );
  const storage = resolveStorage(options);
  const visualViewportTarget = windowTarget?.visualViewport ?? null;
  const nowFn = options.now ?? defaultNow;
  const useBrowserProbe =
    options.readSafeAreaInsets === undefined &&
    options.documentTarget === undefined &&
    options.windowTarget === undefined;
  const browserProbe = useBrowserProbe ? createBrowserSafeAreaProbe() : null;
  const sampleSafeArea = (): SafeAreaInsets => {
    if (options.readSafeAreaInsets) {
      return normalizeSafeAreaInsets(options.readSafeAreaInsets());
    }
    if (browserProbe) {
      return browserProbe.read();
    }
    return { ...ZERO_SAFE_AREA_INSETS };
  };

  let width = normalizeDim(windowTarget?.innerWidth, 1280);
  let height = normalizeDim(windowTarget?.innerHeight, 720);
  let safeArea = sampleSafeArea();
  let phase: TablePhase | null = null;
  let isSeated = false;
  let hasModalOpen = false;
  let fullscreenGuideOpen = false;
  let pwaHintDismissed =
    safeReadStorage(storage, LOBBY_PWA_HINT_DISMISSED_KEY) === "1";
  let nativeFullscreen = Boolean(readNativeFullscreenElement(documentTarget));
  let viewportImmersive = false;
  let portraitBypassed = false;
  let lastEscapeExitAtMs: number | null = null;
  let programmaticNativeExit = false;
  let pendingSafeAreaRaf: number | null = null;
  let disposed = false;

  const listeners = new Set<(state: ViewportDisplayState) => void>();

  function buildState(): ViewportDisplayState {
    const isShortLandscape = height <= SHORT_LANDSCAPE_MAX_HEIGHT;
    const isNarrowPortrait = width < height && width < NARROW_PORTRAIT_MAX_WIDTH;
    const nativeFullscreenSupported = hasNativeFullscreenSupport(documentTarget);
    const isStandalone = detectStandalone(matchMedia, navigatorTarget);
    const isIosPhone = detectIosPhone(navigatorTarget);
    const isCoarseTouch = detectCoarseTouch(matchMedia, navigatorTarget);
    const fullscreenEntryMode = resolveFullscreenEntryMode(
      isStandalone,
      isIosPhone,
      isCoarseTouch,
      nativeFullscreenSupported,
    );
    const showLobbyPwaHint =
      fullscreenEntryMode === "ios_guide" &&
      phase === "Lobby" &&
      !pwaHintDismissed;
    const isFullscreen = nativeFullscreen || viewportImmersive;
    const showRotateOverlay =
      phase === "InMatch" && isSeated && isNarrowPortrait && !portraitBypassed;
    return {
      width,
      height,
      safeArea: { ...safeArea },
      isShortLandscape,
      isNarrowPortrait,
      phase,
      isSeated,
      hasModalOpen,
      isStandalone,
      isIosPhone,
      fullscreenEntryMode,
      fullscreenGuideOpen,
      pwaHintDismissed,
      showLobbyPwaHint,
      nativeFullscreenSupported,
      nativeFullscreen,
      viewportImmersive,
      isFullscreen,
      portraitBypassed,
      showRotateOverlay,
    };
  }

  let current = buildState();

  function cloneState(state: ViewportDisplayState): ViewportDisplayState {
    return {
      ...state,
      safeArea: { ...state.safeArea },
    };
  }

  function statesEqual(a: ViewportDisplayState, b: ViewportDisplayState): boolean {
    return (
      a.width === b.width &&
      a.height === b.height &&
      safeAreasEqual(a.safeArea, b.safeArea) &&
      a.isShortLandscape === b.isShortLandscape &&
      a.isNarrowPortrait === b.isNarrowPortrait &&
      a.phase === b.phase &&
      a.isSeated === b.isSeated &&
      a.hasModalOpen === b.hasModalOpen &&
      a.isStandalone === b.isStandalone &&
      a.isIosPhone === b.isIosPhone &&
      a.fullscreenEntryMode === b.fullscreenEntryMode &&
      a.fullscreenGuideOpen === b.fullscreenGuideOpen &&
      a.pwaHintDismissed === b.pwaHintDismissed &&
      a.showLobbyPwaHint === b.showLobbyPwaHint &&
      a.nativeFullscreenSupported === b.nativeFullscreenSupported &&
      a.nativeFullscreen === b.nativeFullscreen &&
      a.viewportImmersive === b.viewportImmersive &&
      a.isFullscreen === b.isFullscreen &&
      a.portraitBypassed === b.portraitBypassed &&
      a.showRotateOverlay === b.showRotateOverlay
    );
  }

  function syncAndNotify(): void {
    const next = buildState();
    if (statesEqual(current, next)) {
      return;
    }
    current = next;
    for (const listener of listeners) {
      listener(cloneState(current));
    }
  }

  function applyViewportSize(nextWidth: number, nextHeight: number): void {
    width = normalizeDim(nextWidth, width);
    height = normalizeDim(nextHeight, height);
    safeArea = sampleSafeArea();
    const isNarrowPortrait = width < height && width < NARROW_PORTRAIT_MAX_WIDTH;
    if (!isNarrowPortrait && portraitBypassed) {
      portraitBypassed = false;
    }
    syncAndNotify();
  }

  function cancelDeferredSafeAreaSample(): void {
    if (pendingSafeAreaRaf !== null) {
      cancelFrame?.(pendingSafeAreaRaf);
      pendingSafeAreaRaf = null;
    }
  }

  function scheduleDeferredSafeAreaSample(): void {
    cancelDeferredSafeAreaSample();
    if (disposed || !requestFrame) {
      return;
    }
    pendingSafeAreaRaf = requestFrame(() => {
      pendingSafeAreaRaf = null;
      if (disposed) {
        return;
      }
      if (windowTarget) {
        applyViewportSize(windowTarget.innerWidth, windowTarget.innerHeight);
      } else {
        safeArea = sampleSafeArea();
        syncAndNotify();
      }
    });
  }

  async function exitNativeFullscreen(): Promise<void> {
    if (!documentTarget) {
      nativeFullscreen = false;
      return;
    }
    programmaticNativeExit = true;
    try {
      if (typeof documentTarget.exitFullscreen === "function") {
        await documentTarget.exitFullscreen();
      } else if (typeof documentTarget.webkitExitFullscreen === "function") {
        await documentTarget.webkitExitFullscreen();
      }
    } catch {
      // Silently ignore host exit rejections.
    } finally {
      programmaticNativeExit = false;
    }
    nativeFullscreen = Boolean(readNativeFullscreenElement(documentTarget));
  }

  async function enterFullscreen(): Promise<void> {
    const docEl = documentTarget?.documentElement;
    const requestFn =
      typeof docEl?.requestFullscreen === "function"
        ? () => docEl.requestFullscreen!()
        : typeof docEl?.webkitRequestFullscreen === "function"
          ? () => docEl.webkitRequestFullscreen!()
          : null;

    if (!requestFn) {
      viewportImmersive = true;
      syncAndNotify();
      return;
    }

    try {
      await requestFn();
      const hasNative = Boolean(readNativeFullscreenElement(documentTarget));
      if (hasNative) {
        nativeFullscreen = true;
        viewportImmersive = false;
      } else {
        // Host resolved without entering native fullscreen -> use 100dvh fallback.
        nativeFullscreen = false;
        viewportImmersive = true;
      }
    } catch {
      nativeFullscreen = Boolean(readNativeFullscreenElement(documentTarget));
      if (!nativeFullscreen) {
        viewportImmersive = true;
      }
    }
    syncAndNotify();
  }

  async function exitFullscreen(): Promise<void> {
    if (disposed) {
      return;
    }
    if (nativeFullscreen || readNativeFullscreenElement(documentTarget)) {
      await exitNativeFullscreen();
    }
    viewportImmersive = false;
    syncAndNotify();
  }

  async function toggleFullscreen(): Promise<void> {
    if (disposed) {
      return;
    }
    const mode = buildState().fullscreenEntryMode;
    if (mode === "hidden") {
      return;
    }
    if (mode === "ios_guide") {
      fullscreenGuideOpen = !fullscreenGuideOpen;
      syncAndNotify();
      return;
    }
    if (
      nativeFullscreen ||
      viewportImmersive ||
      Boolean(readNativeFullscreenElement(documentTarget))
    ) {
      await exitFullscreen();
    } else {
      await enterFullscreen();
    }
  }

  function handleKeyDown(event: ViewportKeyEventLike): boolean {
    if (disposed) {
      return false;
    }
    if (
      phase !== "InMatch" ||
      !isSeated ||
      hasModalOpen ||
      fullscreenGuideOpen ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return false;
    }
    if (
      isEditableElement(event.target) ||
      isEditableElement(documentTarget?.activeElement)
    ) {
      return false;
    }
    if (event.key === "f" || event.key === "F") {
      const mode = buildState().fullscreenEntryMode;
      if (mode === "hidden" || mode === "ios_guide") {
        return false;
      }
      event.preventDefault?.();
      void toggleFullscreen();
      return true;
    }
    if (event.key === "Escape" && viewportImmersive && !nativeFullscreen) {
      event.preventDefault?.();
      lastEscapeExitAtMs = nowFn();
      viewportImmersive = false;
      syncAndNotify();
      return true;
    }
    return false;
  }

  const onFullscreenChange = () => {
    if (disposed) {
      return;
    }
    const wasNative = nativeFullscreen;
    const hasNative = Boolean(readNativeFullscreenElement(documentTarget));
    nativeFullscreen = hasNative;
    safeArea = sampleSafeArea();
    if (wasNative && !hasNative && !programmaticNativeExit) {
      lastEscapeExitAtMs = nowFn();
    }
    if (hasNative) {
      viewportImmersive = false;
    }
    syncAndNotify();
    scheduleDeferredSafeAreaSample();
  };

  const onWindowResize = () => {
    if (disposed || !windowTarget) {
      return;
    }
    applyViewportSize(windowTarget.innerWidth, windowTarget.innerHeight);
  };

  const onOrientationChange = () => {
    if (disposed) {
      return;
    }
    if (windowTarget) {
      applyViewportSize(windowTarget.innerWidth, windowTarget.innerHeight);
    } else {
      safeArea = sampleSafeArea();
      syncAndNotify();
    }
    scheduleDeferredSafeAreaSample();
  };

  const onVisualViewportChange = () => {
    if (disposed) {
      return;
    }
    if (windowTarget) {
      applyViewportSize(windowTarget.innerWidth, windowTarget.innerHeight);
    } else {
      safeArea = sampleSafeArea();
      syncAndNotify();
    }
  };

  const onWindowKeyDown = (rawEvent?: unknown) => {
    if (!rawEvent || typeof rawEvent !== "object") {
      return;
    }
    handleKeyDown(rawEvent as ViewportKeyEventLike);
  };

  documentTarget?.addEventListener("fullscreenchange", onFullscreenChange);
  documentTarget?.addEventListener("webkitfullscreenchange", onFullscreenChange);
  windowTarget?.addEventListener("resize", onWindowResize);
  windowTarget?.addEventListener("orientationchange", onOrientationChange);
  windowTarget?.addEventListener("keydown", onWindowKeyDown);
  visualViewportTarget?.addEventListener("resize", onVisualViewportChange);
  visualViewportTarget?.addEventListener("scroll", onVisualViewportChange);

  return {
    getState(): ViewportDisplayState {
      return cloneState(current);
    },

    subscribe(listener: (state: ViewportDisplayState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    syncPhase(nextPhase: TablePhase | null, nextSeated = true): void {
      if (disposed) {
        return;
      }
      phase = nextPhase;
      isSeated = nextSeated;
      if (phase !== "InMatch" || !isSeated) {
        viewportImmersive = false;
      }
      syncAndNotify();
    },

    setModalOpen(open: boolean): void {
      if (disposed) {
        return;
      }
      hasModalOpen = open;
      syncAndNotify();
    },

    setViewportSize(nextWidth: number, nextHeight: number): void {
      if (disposed) {
        return;
      }
      applyViewportSize(nextWidth, nextHeight);
    },

    toggleFullscreen,
    exitFullscreen,

    openFullscreenGuide(): void {
      if (disposed) {
        return;
      }
      fullscreenGuideOpen = true;
      syncAndNotify();
    },

    closeFullscreenGuide(): void {
      if (disposed) {
        return;
      }
      fullscreenGuideOpen = false;
      syncAndNotify();
    },

    dismissLobbyPwaHint(): void {
      if (disposed) {
        return;
      }
      pwaHintDismissed = true;
      safeWriteStorage(storage, LOBBY_PWA_HINT_DISMISSED_KEY, "1");
      syncAndNotify();
    },

    bypassPortrait(): void {
      if (disposed) {
        return;
      }
      portraitBypassed = true;
      syncAndNotify();
    },

    handleKeyDown,

    shouldSuppressActionBarEscape(): boolean {
      if (
        fullscreenGuideOpen ||
        nativeFullscreen ||
        Boolean(readNativeFullscreenElement(documentTarget))
      ) {
        return true;
      }
      if (lastEscapeExitAtMs !== null) {
        return nowFn() - lastEscapeExitAtMs <= FULLSCREEN_ESCAPE_GRACE_MS;
      }
      return false;
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      cancelDeferredSafeAreaSample();
      documentTarget?.removeEventListener(
        "fullscreenchange",
        onFullscreenChange,
      );
      documentTarget?.removeEventListener(
        "webkitfullscreenchange",
        onFullscreenChange,
      );
      windowTarget?.removeEventListener("resize", onWindowResize);
      windowTarget?.removeEventListener("orientationchange", onOrientationChange);
      windowTarget?.removeEventListener("keydown", onWindowKeyDown);
      visualViewportTarget?.removeEventListener(
        "resize",
        onVisualViewportChange,
      );
      visualViewportTarget?.removeEventListener(
        "scroll",
        onVisualViewportChange,
      );
      browserProbe?.dispose();
      listeners.clear();
    },
  };
}
