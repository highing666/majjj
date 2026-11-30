#!/usr/bin/env python3
"""Offline visual asset post-processing helpers for scripts/gemini-assets/.

Subcommands:
  key-calligraphy --in-dir <raw> --out-dir <keyed>
  finalize        --plan <plan.json>
"""

from __future__ import annotations

import argparse
from collections import deque
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def estimate_chroma_bg(rgb: np.ndarray) -> np.ndarray:
    """Estimate uniform chroma-green screen RGB from the outer image border."""
    h, w, _ = rgb.shape
    m = max(4, min(16, h // 40, w // 40))
    border = np.concatenate(
        [
            rgb[:m, :, :].reshape(-1, 3),
            rgb[-m:, :, :].reshape(-1, 3),
            rgb[m:-m, :m, :].reshape(-1, 3),
            rgb[m:-m, -m:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    excess = border[:, 1] - np.maximum(border[:, 0], border[:, 2])
    green_mask = excess > 0.25
    sample = border[green_mask] if np.any(green_mask) else border
    return np.median(sample, axis=0)


def chroma_key_rgba(img: Image.Image) -> Image.Image:
    """Analytical Vlahos-style green-screen matte keying with jade-safe despill."""
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32) / 255.0
    bg = estimate_chroma_bg(rgb)

    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    bg_excess = float(bg[1] - max(bg[0], 1.05 * bg[2]))
    if bg_excess < 0.20:
        return img.convert("RGBA")

    max_rb = np.maximum(r, 1.05 * b)
    excess = g - max_rb
    bg_ratio = excess / bg_excess

    lo = 0.08
    hi = 0.88
    alpha = np.clip(1.0 - (bg_ratio - lo) / (hi - lo), 0.0, 1.0)

    screen_dist = np.sqrt(
        (r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2
    )
    alpha = np.where((screen_dist < 0.14) & (bg_ratio > 0.72), 0.0, alpha)

    safe_alpha = np.maximum(alpha, 1e-3)[..., None]
    fg = np.clip((rgb - (1.0 - alpha[..., None]) * bg[None, None, :]) / safe_alpha, 0.0, 1.0)

    fg_r, fg_g, fg_b = fg[:, :, 0], fg[:, :, 1], fg[:, :, 2]
    spill_cap = np.maximum(fg_r, 1.06 * fg_b)
    edge_weight = np.clip((0.98 - alpha) / 0.45, 0.0, 1.0)
    despilled_g = np.minimum(fg_g, spill_cap)
    pure_green_spill = (fg_g - spill_cap) > 0.12
    fg_g_clean = np.where(
        edge_weight > 0.0,
        fg_g * (1.0 - edge_weight) + despilled_g * edge_weight,
        np.where(pure_green_spill, spill_cap + 0.12, fg_g),
    )

    out_rgb = np.stack([fg_r, fg_g_clean, fg_b], axis=-1)
    transparent = alpha < 0.015
    alpha = np.where(transparent, 0.0, alpha)
    out_rgb = np.where(transparent[..., None], 0.0, out_rgb)

    rgba = np.concatenate([out_rgb, alpha[..., None]], axis=-1)
    rgba_u8 = np.clip(np.round(rgba * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(rgba_u8, mode="RGBA")


def resize_fit_max(img: Image.Image, max_dim: int) -> Image.Image:
    if max(img.width, img.height) <= max_dim:
        return img
    scale = max_dim / float(max(img.width, img.height))
    new_w = max(1, int(round(img.width * scale)))
    new_h = max(1, int(round(img.height * scale)))
    return img.resize((new_w, new_h), Image.Resampling.LANCZOS)


def trim_rgba_with_padding(img: Image.Image, pad_px: int, max_dim: int) -> Image.Image:
    """Trim transparent margins while keeping generous padding, then cap long edge <= max_dim."""
    rgba = img.convert("RGBA")
    alpha = np.asarray(rgba)[:, :, 3]
    ys, xs = np.where(alpha > 8)
    if len(xs) > 0 and len(ys) > 0:
        x0 = max(0, int(xs.min()) - pad_px)
        y0 = max(0, int(ys.min()) - pad_px)
        x1 = min(rgba.width, int(xs.max()) + 1 + pad_px)
        y1 = min(rgba.height, int(ys.max()) + 1 + pad_px)
        rgba = rgba.crop((x0, y0, x1, y1))
    return resize_fit_max(rgba, max_dim)


def fill_white_squircle_corners(img: Image.Image, fill_rgb: tuple[int, int, int] = (11, 46, 43)) -> Image.Image:
    """Replace bright white pre-baked outer corners (if any) with deep emerald backdrop."""
    rgb = np.asarray(img.convert("RGB"), dtype=np.uint8).copy()
    h, w, _ = rgb.shape
    corners = [rgb[2, 2], rgb[2, w - 3], rgb[h - 3, 2], rgb[h - 3, w - 3]]
    if not all(int(c[0]) > 235 and int(c[1]) > 235 and int(c[2]) > 235 for c in corners):
        return img.convert("RGB")

    visited = np.zeros((h, w), dtype=bool)
    mask = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque([(0, 0), (0, w - 1), (h - 1, 0), (h - 1, w - 1)])
    for sy, sx in q:
        visited[sy, sx] = True

    corner_r = int(min(h, w) * 0.28)
    while q:
        y, x = q.popleft()
        in_corner = (x < corner_r or x >= w - corner_r) and (y < corner_r or y >= h - corner_r)
        if not in_corner:
            continue
        r, g, b = int(rgb[y, x, 0]), int(rgb[y, x, 1]), int(rgb[y, x, 2])
        if r > 210 and g > 210 and b > 210 and max(r, g, b) - min(r, g, b) < 28:
            mask[y, x] = True
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))

    if np.any(mask):
        rgb[mask] = np.array(fill_rgb, dtype=np.uint8)
        ring = np.zeros((h, w), dtype=bool)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            ring |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
        ring &= ~mask
        lum = rgb.astype(np.float32).mean(axis=-1)
        sat = rgb.max(axis=-1).astype(np.float32) - rgb.min(axis=-1).astype(np.float32)
        rgb[ring & (lum > 140) & (sat < 45)] = np.array(fill_rgb, dtype=np.uint8)

    return Image.fromarray(rgb, mode="RGB")


def resize_square_cover(img: Image.Image, size: int) -> Image.Image:
    w, h = img.size
    if w != h:
        side = min(w, h)
        left = (w - side) // 2
        top = (h - side) // 2
        img = img.crop((left, top, left + side, top + side))
    if img.size != (size, size):
        img = img.resize((size, size), Image.Resampling.LANCZOS)
    return img


def paste_with_edge_extrusion(sheet: np.ndarray, tile: Image.Image, x: int, y: int, pad: int) -> None:
    """Paste an RGBA tile into sheet and extrude border pixels into the pad-px anti-bleed gutter."""
    arr = np.asarray(tile.convert("RGBA"), dtype=np.uint8)
    padded = np.pad(arr, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    y0 = y - pad
    x0 = x - pad
    sheet[y0 : y0 + padded.shape[0], x0 : x0 + padded.shape[1]] = padded


def cmd_key_calligraphy(args: argparse.Namespace) -> None:
    in_dir = Path(args.in_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    count = 0
    for src in sorted(in_dir.iterdir()):
        if not src.is_file() or src.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
            continue
        with Image.open(src) as im:
            keyed = chroma_key_rgba(im)
        dest = out_dir / f"{src.stem}.png"
        keyed.save(dest, format="PNG", optimize=True)
        count += 1
        print(f"[KEYED] {src.name} -> {dest} ({keyed.width}x{keyed.height})")
    print(f"Keyed {count} calligraphy candidates.")


def cmd_finalize(args: argparse.Namespace) -> None:
    plan = json.loads(Path(args.plan).read_text(encoding="utf-8"))
    summary: dict[str, object] = {"outputs": []}

    # 1. App Icon master PNG
    app_icon = plan["appIcon"]
    Path(app_icon["outputPath"]).parent.mkdir(parents=True, exist_ok=True)
    with Image.open(app_icon["sourcePath"]) as im:
        clean = fill_white_squircle_corners(im) if app_icon["fixWhiteCorners"] else im.convert("RGB")
        master = resize_square_cover(clean, int(app_icon["size"]))
        master.save(app_icon["outputPath"], format="PNG", optimize=True)
    summary["outputs"].append(
        {
            "kind": "app-icon",
            "path": app_icon["outputPath"],
            "width": master.width,
            "height": master.height,
            "bytes": os.path.getsize(app_icon["outputPath"]),
        }
    )

    # 2. Full-bleed WebP stage textures (table-felt & lobby-bg)
    for tex in plan["textures"]:
        Path(tex["outputPath"]).parent.mkdir(parents=True, exist_ok=True)
        with Image.open(tex["sourcePath"]) as im:
            rgb = resize_fit_max(im.convert("RGB"), int(tex["maxDim"]))
            rgb.save(tex["outputPath"], format="WEBP", quality=int(tex["quality"]), method=6)
        summary["outputs"].append(
            {
                "kind": tex["kind"],
                "path": tex["outputPath"],
                "width": rgb.width,
                "height": rgb.height,
                "bytes": os.path.getsize(tex["outputPath"]),
            }
        )

    # 3. Per-persona 3x2 512x512 WebP atlases (edge-extruded anti-bleed padding) + JSON manifests
    for atlas in plan["personaAtlases"]:
        Path(atlas["imageOutputPath"]).parent.mkdir(parents=True, exist_ok=True)
        sheet_w = int(atlas["sheetWidth"])
        sheet_h = int(atlas["sheetHeight"])
        frame_size = int(atlas["frameSize"])
        pad = int(atlas["pad"])
        sheet_arr = np.zeros((sheet_h, sheet_w, 4), dtype=np.uint8)
        for cell in atlas["cells"]:
            with Image.open(cell["sourcePath"]) as im:
                tile = resize_square_cover(im.convert("RGBA"), frame_size)
                paste_with_edge_extrusion(sheet_arr, tile, int(cell["x"]), int(cell["y"]), pad)
        sheet = Image.fromarray(sheet_arr, mode="RGBA")
        sheet.save(atlas["imageOutputPath"], format="WEBP", quality=int(atlas["quality"]), method=6)
        Path(atlas["manifestOutputPath"]).write_text(
            json.dumps(atlas["manifest"], indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        summary["outputs"].append(
            {
                "kind": "persona-atlas",
                "personaId": atlas["personaId"],
                "path": atlas["imageOutputPath"],
                "manifestPath": atlas["manifestOutputPath"],
                "width": sheet.width,
                "height": sheet.height,
                "bytes": os.path.getsize(atlas["imageOutputPath"]),
            }
        )

    # 4. Alpha-keyed calligraphy emblems WebP + manifest.json
    cal_manifest = {
        "version": 1,
        "format": "webp",
        "emblems": {},
    }
    for emblem in plan["calligraphy"]:
        Path(emblem["outputPath"]).parent.mkdir(parents=True, exist_ok=True)
        with Image.open(emblem["sourcePath"]) as im:
            rgba = im.convert("RGBA") if im.mode == "RGBA" else chroma_key_rgba(im)
            trimmed = trim_rgba_with_padding(
                rgba,
                pad_px=int(emblem["padPx"]),
                max_dim=int(emblem["maxDim"]),
            )
            trimmed.save(
                emblem["outputPath"],
                format="WEBP",
                quality=int(emblem["quality"]),
                alpha_quality=100,
                method=6,
            )
        emblem_bytes = os.path.getsize(emblem["outputPath"])
        cal_manifest["emblems"][emblem["id"]] = {
            "id": emblem["id"],
            "label": emblem["label"],
            "file": Path(emblem["outputPath"]).name,
            "width": trimmed.width,
            "height": trimmed.height,
            "bytes": emblem_bytes,
        }
        summary["outputs"].append(
            {
                "kind": "calligraphy",
                "id": emblem["id"],
                "path": emblem["outputPath"],
                "width": trimmed.width,
                "height": trimmed.height,
                "bytes": emblem_bytes,
            }
        )

    cal_manifest_path = Path(plan["calligraphyManifestPath"])
    cal_manifest_path.parent.mkdir(parents=True, exist_ok=True)
    cal_manifest_path.write_text(
        json.dumps(cal_manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    print(json.dumps(summary, indent=2, ensure_ascii=False))


def main() -> int:
    parser = argparse.ArgumentParser(description="Majjj offline visual asset post-processor")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_key = sub.add_parser("key-calligraphy", help="Chroma-key green-screen calligraphy images")
    p_key.add_argument("--in-dir", required=True)
    p_key.add_argument("--out-dir", required=True)

    p_fin = sub.add_parser("finalize", help="Finalize visual picks from JSON plan into repo WebP/PNG")
    p_fin.add_argument("--plan", required=True)

    args = parser.parse_args()
    if args.cmd == "key-calligraphy":
        cmd_key_calligraphy(args)
    elif args.cmd == "finalize":
        cmd_finalize(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
