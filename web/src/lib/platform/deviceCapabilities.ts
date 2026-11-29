export type MatchMediaQuery = (query: string) => { matches: boolean };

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

/**
 * Detects whether the active host uses a coarse/touch primary pointer rather than a fine hover pointer.
 * Shared across `viewportDisplay` and `devicePreferences` (`detectDefaultConfirmDiscard`).
 */
export function detectCoarseTouch(
  matchMedia: MatchMediaQuery | null,
  navigatorTarget?: NavigatorLike | null,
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

export function detectStandalone(
  matchMedia: MatchMediaQuery | null,
  navigatorTarget: NavigatorLike | null,
): boolean {
  if (navigatorTarget?.standalone === true) {
    return true;
  }
  return Boolean(matchMedia?.("(display-mode: standalone)")?.matches);
}

export function detectIosPhone(navigatorTarget: NavigatorLike | null): boolean {
  const ua = navigatorTarget?.userAgent ?? "";
  const platform = navigatorTarget?.platform ?? "";
  return /iPhone|iPod/i.test(ua) || /iPhone|iPod/i.test(platform);
}

export function resolveFullscreenEntryMode(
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
 * Maps the four-state fullscreen entry mode and active fullscreen flag
 * into the top-right HUD button presentation.
 */
export function resolveFullscreenControl(state: {
  readonly fullscreenEntryMode: FullscreenEntryMode;
  readonly isFullscreen: boolean;
}): FullscreenControlPresentation {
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
