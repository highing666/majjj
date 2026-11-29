import type { MatchMediaQuery } from "../preferences/devicePreferences";
import type { TablePhase } from "../protocol/generated/TablePhase";
import { createMemoryStorage, type StorageLike } from "../session/storage";

export const SHORT_LANDSCAPE_MAX_HEIGHT = 460;
export const NARROW_PORTRAIT_MAX_WIDTH = 600;
export const LOBBY_PWA_HINT_DISMISSED_KEY = "majjj.ios_pwa_hint_dismissed";
const FULLSCREEN_ESCAPE_GRACE_MS = 400;

export type FullscreenEntryMode =
  | "desktop_native"
  | "touch_native"
  | "ios_guide"
  | "hidden";

export type FullscreenControlPresentation =
  | { readonly visible: false }
  | {
      readonly visible: true;
      readonly kind: "toggle_fullscreen" | "open_guide";
      readonly label: string;
    };

export interface NavigatorLike {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly standalone?: boolean;
}

export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const ZERO_SAFE_AREA_INSETS: SafeAreaInsets = Object.freeze({
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
});

function normalizeInset(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.round(value);
}

/**
 * Normalizes partial or raw CSS safe-area insets into non-negative rounded pixel values.
 */
export function normalizeSafeAreaInsets(
  insets?: Partial<SafeAreaInsets> | null,
): SafeAreaInsets {
  if (!insets) {
    return { ...ZERO_SAFE_AREA_INSETS };
  }
  return {
    top: normalizeInset(insets.top),
    right: normalizeInset(insets.right),
    bottom: normalizeInset(insets.bottom),
    left: normalizeInset(insets.left),
  };
}

export function safeAreasEqual(a: SafeAreaInsets, b: SafeAreaInsets): boolean {
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left
  );
}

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
  toggleFullscreenGuide(): void;
  dismissLobbyPwaHint(): void;
  bypassPortrait(): void;
  handleKeyDown(event: ViewportKeyEventLike): boolean;
  shouldSuppressActionBarEscape(): boolean;
  dispose(): void;
}

/**
 * Maps the four-state fullscreen entry mode and active fullscreen flag
 * into the top-right HUD button presentation.
 */
export function resolveFullscreenControl(
  state: Pick<ViewportDisplayState, "fullscreenEntryMode" | "isFullscreen">,
): FullscreenControlPresentation {
  switch (state.fullscreenEntryMode) {
    case "hidden":
      return { visible: false };
    case "ios_guide":
      return { visible: true, kind: "open_guide", label: "全屏指引" };
    case "touch_native":
      return {
        visible: true,
        kind: "toggle_fullscreen",
        label: state.isFullscreen ? "退出全屏" : "全屏",
      };
    case "desktop_native":
      return {
        visible: true,
        kind: "toggle_fullscreen",
        label: state.isFullscreen ? "退出全屏" : "全屏 F",
      };
  }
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

interface SafeAreaProbeHandle {
  read(): SafeAreaInsets;
  dispose(): void;
}

function createBrowserSafeAreaProbe(): SafeAreaProbeHandle {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function" ||
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return {
      read: () => ({ ...ZERO_SAFE_AREA_INSETS }),
      dispose: () => {},
    };
  }

  let probeEl: HTMLDivElement | null = null;

  function ensureProbe(): HTMLDivElement | null {
    if (probeEl && probeEl.isConnected) {
      return probeEl;
    }
    const mount = document.body ?? document.documentElement;
    if (!mount || typeof mount.appendChild !== "function") {
      return null;
    }
    if (!probeEl) {
      probeEl = document.createElement("div");
      probeEl.setAttribute("aria-hidden", "true");
      probeEl.style.cssText = [
        "position:fixed",
        "top:0",
        "left:0",
        "width:0",
        "height:0",
        "visibility:hidden",
        "pointer-events:none",
        "padding-top:env(safe-area-inset-top, 0px)",
        "padding-right:env(safe-area-inset-right, 0px)",
        "padding-bottom:env(safe-area-inset-bottom, 0px)",
        "padding-left:env(safe-area-inset-left, 0px)",
      ].join(";");
    }
    mount.appendChild(probeEl);
    return probeEl;
  }

  return {
    read(): SafeAreaInsets {
      const el = ensureProbe();
      if (!el) {
        return { ...ZERO_SAFE_AREA_INSETS };
      }
      const computed = window.getComputedStyle(el);
      return normalizeSafeAreaInsets({
        top: Number.parseFloat(computed.paddingTop),
        right: Number.parseFloat(computed.paddingRight),
        bottom: Number.parseFloat(computed.paddingBottom),
        left: Number.parseFloat(computed.paddingLeft),
      });
    },
    dispose(): void {
      if (probeEl?.parentNode) {
        probeEl.parentNode.removeChild(probeEl);
      }
      probeEl = null;
    },
  };
}

function isEditableElement(target: KeyEventTargetLike | null | undefined): boolean {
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

function detectStandalone(
  matchMedia: MatchMediaQuery | null,
  navigatorTarget: NavigatorLike | null,
): boolean {
  if (navigatorTarget?.standalone === true) {
    return true;
  }
  return Boolean(matchMedia?.("(display-mode: standalone)")?.matches);
}

function detectIosPhone(navigatorTarget: NavigatorLike | null): boolean {
  const ua = navigatorTarget?.userAgent ?? "";
  const platform = navigatorTarget?.platform ?? "";
  return /iPhone|iPod/i.test(ua) || /iPhone|iPod/i.test(platform);
}

function detectCoarseTouch(
  matchMedia: MatchMediaQuery | null,
  navigatorTarget: NavigatorLike | null,
): boolean {
  if (matchMedia) {
    if (matchMedia("(hover: hover) and (pointer: fine)")?.matches) {
      return false;
    }
    if (
      matchMedia("(pointer: coarse)")?.matches ||
      matchMedia("(hover: none)")?.matches
    ) {
      return true;
    }
  }
  return (navigatorTarget?.maxTouchPoints ?? 0) > 0;
}

function resolveFullscreenEntryMode(
  isStandalone: boolean,
  isIosPhone: boolean,
  isCoarseTouch: boolean,
  nativeFullscreenSupported: boolean,
): FullscreenEntryMode {
  if (isStandalone) {
    return "hidden";
  }
  if (isIosPhone && !nativeFullscreenSupported) {
    return "ios_guide";
  }
  if (nativeFullscreenSupported && isCoarseTouch) {
    return "touch_native";
  }
  return "desktop_native";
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
    if (!hasNative && !viewportImmersive) {
      // Ensure state stays synced when native fullscreen is exited externally.
      syncAndNotify();
      return;
    }
    if (hasNative) {
      viewportImmersive = false;
    }
    syncAndNotify();
  };

  const onWindowResize = () => {
    if (disposed || !windowTarget) {
      return;
    }
    applyViewportSize(windowTarget.innerWidth, windowTarget.innerHeight);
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
  windowTarget?.addEventListener("orientationchange", onWindowResize);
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

    toggleFullscreenGuide(): void {
      if (disposed) {
        return;
      }
      fullscreenGuideOpen = !fullscreenGuideOpen;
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
      documentTarget?.removeEventListener(
        "fullscreenchange",
        onFullscreenChange,
      );
      documentTarget?.removeEventListener(
        "webkitfullscreenchange",
        onFullscreenChange,
      );
      windowTarget?.removeEventListener("resize", onWindowResize);
      windowTarget?.removeEventListener("orientationchange", onWindowResize);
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
