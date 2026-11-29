import { Container, Graphics, Sprite, Text, TilingSprite } from "pixi.js";
import {
  computeCoverPlacement,
  DEFAULT_TABLE_FELT_THEME_ID,
  resolveTableFeltTheme,
  TABLE_FELT_THEMES,
  type CoverPlacement,
  type TableFeltThemeId,
  type TableFeltThemeSpec,
} from "./feltTheme";
import type { TableLayout } from "./layout";
import type { TileAtlas } from "./tileAtlas";

export {
  computeCoverPlacement,
  DEFAULT_TABLE_FELT_THEME_ID,
  resolveTableFeltTheme,
  TABLE_FELT_THEMES,
  type CoverPlacement,
  type TableFeltThemeId,
  type TableFeltThemeSpec,
};

export const FELT_BG = 0x14282e;
export const SPOTLIGHT_AMBER = 0xffce80;
export const VIGNETTE_INDIGO = 0x080c1a;
export const BRASS = 0xd4a857;

export interface FeltBackdropOptions {
  readonly themeId?: TableFeltThemeId;
}

/**
 * Safely destroys all display-object children of a Pixi container while preserving shared atlas textures.
 */
export function disposeContainerChildren(container: Container): void {
  const children = container.removeChildren();
  for (const child of children) {
    if (child instanceof Container && child.children.length > 0) {
      disposeContainerChildren(child);
    }
    if (child instanceof Sprite || child instanceof TilingSprite) {
      child.destroy({ texture: false });
    } else if (child instanceof Text) {
      child.destroy();
    } else {
      child.destroy({ children: false });
    }
  }
}

/**
 * Renders the 2K pre-baked stage felt texture using centered `cover` scaling plus a lightweight
 * edge safety vignette into `feltLayer`. Falls back smoothly to solid deep-teal `FELT_BG`
 * whenever the stage texture is unavailable or unready.
 */
export function renderFeltBackdrop(
  feltLayer: Container,
  layout: TableLayout,
  atlas: TileAtlas,
  options?: FeltBackdropOptions,
): void {
  disposeContainerChildren(feltLayer);

  const requestedThemeId = options?.themeId ?? atlas.feltThemeId;
  const theme = resolveTableFeltTheme(requestedThemeId);

  const baseBg = new Graphics();
  baseBg.label = "table-felt-fallback";
  baseBg.rect(0, 0, layout.width, layout.height).fill({
    color: theme.fallbackColor,
  });
  feltLayer.addChild(baseBg);

  const stageTexture = atlas.getFeltTexture(requestedThemeId);
  if (stageTexture && !stageTexture.destroyed) {
    const placement = computeCoverPlacement(
      layout.width,
      layout.height,
      stageTexture.width,
      stageTexture.height,
    );
    if (placement !== null) {
      const stageSprite = new Sprite(stageTexture);
      stageSprite.label = "table-felt-stage";
      stageSprite.anchor.set(0.5);
      stageSprite.position.set(placement.centerX, placement.centerY);
      stageSprite.width = placement.width;
      stageSprite.height = placement.height;
      feltLayer.addChild(stageSprite);
    }
  }

  const vignette = new Graphics();
  vignette.label = "table-felt-vignette";
  const vigSteps = [
    { inset: 0, width: 20, alpha: 0.3 * theme.vignetteAlpha },
    { inset: 10, width: 26, alpha: 0.18 * theme.vignetteAlpha },
    { inset: 24, width: 32, alpha: 0.08 * theme.vignetteAlpha },
  ];
  for (const step of vigSteps) {
    vignette
      .rect(
        step.inset,
        step.inset,
        Math.max(1, layout.width - step.inset * 2),
        Math.max(1, layout.height - step.inset * 2),
      )
      .stroke({
        width: step.width,
        color: theme.vignetteColor,
        alpha: step.alpha,
      });
  }
  feltLayer.addChild(vignette);
}
