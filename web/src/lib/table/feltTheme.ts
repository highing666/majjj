export type BuiltinTableFeltThemeId = "jade_velvet";

/**
 * Extensible table felt theme identifier slot (桌布主题标识).
 * Future table themes can be registered in `TABLE_FELT_THEMES` without changing renderer callers.
 */
export type TableFeltThemeId = BuiltinTableFeltThemeId | (string & {});

export const DEFAULT_TABLE_FELT_THEME_ID: BuiltinTableFeltThemeId =
  "jade_velvet";

export interface TableFeltThemeSpec {
  readonly id: BuiltinTableFeltThemeId;
  readonly label: string;
  readonly fallbackColor: number;
  readonly vignetteColor: number;
  readonly vignetteAlpha: number;
}

export const TABLE_FELT_THEMES: Readonly<
  Record<BuiltinTableFeltThemeId, TableFeltThemeSpec>
> = {
  jade_velvet: {
    id: "jade_velvet",
    label: "深青丝绒·暖珀聚光",
    fallbackColor: 0x14282e,
    vignetteColor: 0x080c1a,
    vignetteAlpha: 1,
  },
};

export function resolveTableFeltTheme(
  themeId?: TableFeltThemeId,
): TableFeltThemeSpec {
  if (themeId && Object.prototype.hasOwnProperty.call(TABLE_FELT_THEMES, themeId)) {
    return TABLE_FELT_THEMES[themeId as BuiltinTableFeltThemeId];
  }
  return TABLE_FELT_THEMES[DEFAULT_TABLE_FELT_THEME_ID];
}

export interface CoverPlacement {
  readonly centerX: number;
  readonly centerY: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/**
 * Computes centered CSS `object-fit: cover` geometry so a stage texture fills the full
 * viewport with zero gaps and zero aspect distortion across desktop and mobile ratios.
 */
export function computeCoverPlacement(
  viewportWidth: number,
  viewportHeight: number,
  textureWidth: number,
  textureHeight: number,
): CoverPlacement | null {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(textureWidth) ||
    !Number.isFinite(textureHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    textureWidth <= 0 ||
    textureHeight <= 0
  ) {
    return null;
  }
  const scale = Math.max(
    viewportWidth / textureWidth,
    viewportHeight / textureHeight,
  );
  return {
    centerX: viewportWidth / 2,
    centerY: viewportHeight / 2,
    width: textureWidth * scale,
    height: textureHeight * scale,
    scale,
  };
}
