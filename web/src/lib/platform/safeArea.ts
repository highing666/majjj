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

export interface SafeAreaProbeHandle {
  read(): SafeAreaInsets;
  dispose(): void;
}

/**
 * Mounts an offscreen probe element wired to CSS `env(safe-area-inset-*)` and reads
 * live rounded pixel insets on demand.
 */
export function createBrowserSafeAreaProbe(): SafeAreaProbeHandle {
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
