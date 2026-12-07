#!/usr/bin/env python3
"""Deterministic icon and DMG backdrop generator for mxr612 Desktop Studio."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

SCRIPT_DIR = Path(__file__).resolve().parent
STUDIO_ROOT = SCRIPT_DIR.parent
REPO_ROOT = STUDIO_ROOT.parent
FAVICON_PATH = REPO_ROOT / "public" / "favicon.ico"

BUILD_DIR = STUDIO_ROOT / "build"
LINUX_ICONS_DIR = BUILD_DIR / "icons"
ELECTRON_ASSETS_DIR = STUDIO_ROOT / "electron" / "assets"

CANVAS_SIZE = 1024
SUPERSAMPLE = 4


def extract_emblem(favicon_path: Path) -> Image.Image:
    """Extract the honey-gold artwork from favicon.ico with clean alpha."""
    raw = Image.open(favicon_path).convert("RGBA")
    # Ensure we get the largest resolution (256x256)
    if raw.size != (256, 256):
        raw = raw.resize((256, 256), Image.Resampling.LANCZOS)

    arr = np.asarray(raw, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

    # Compute alpha from white-background deficit against honey-gold ink (205, 160, 95)
    alpha = np.clip(
        np.maximum.reduce(
            [
                (255.0 - r) / (255.0 - 205.0),
                (255.0 - g) / (255.0 - 160.0),
                (255.0 - b) / (255.0 - 95.0),
            ]
        ),
        0.0,
        1.0,
    )
    alpha[alpha < 0.015] = 0.0

    # Recover un-premultiplied foreground RGB so edges blend cleanly without white halo
    denom = np.maximum(alpha, 1e-4)[..., None]
    rgb_src = arr[:, :, :3]
    fg_rgb = np.clip(255.0 - (255.0 - rgb_src) / denom, 0.0, 255.0)
    fg_rgb[alpha == 0.0] = 0.0

    # Crop tightly to non-empty artwork bounding box
    ys, xs = np.where(alpha > 0.02)
    if len(xs) == 0 or len(ys) == 0:
        raise RuntimeError(f"No foreground pixels extracted from {favicon_path}")
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1

    cropped = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
    cropped[:, :, :3] = np.round(fg_rgb[y0:y1, x0:x1]).astype(np.uint8)
    cropped[:, :, 3] = np.round(alpha[y0:y1, x0:x1] * 255.0).astype(np.uint8)
    return Image.fromarray(cropped)


def resize_premultiplied_rgba(
    img: Image.Image, target_size: tuple[int, int]
) -> Image.Image:
    """Resize RGBA image in float32 premultiplied space without ringing artifacts."""
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32)
    src_h, src_w = arr.shape[:2]
    dst_w, dst_h = target_size
    is_downscale = dst_w < src_w or dst_h < src_h
    # HAMMING has zero negative lobes (no halo/alpha dip on downscale);
    # BICUBIC gives smooth painterly edges when upscaling the emblem.
    resample = Image.Resampling.HAMMING if is_downscale else Image.Resampling.BICUBIC

    alpha = arr[:, :, 3] / 255.0
    channels = [arr[:, :, c] * alpha for c in range(3)] + [arr[:, :, 3]]
    resized_channels = [
        np.asarray(Image.fromarray(ch).resize(target_size, resample), dtype=np.float32)
        for ch in channels
    ]

    out_a_255 = np.clip(resized_channels[3], 0.0, 255.0)
    out_a = out_a_255 / 255.0
    rgb = np.zeros((dst_h, dst_w, 3), dtype=np.float32)
    mask = out_a > 1e-4
    for c in range(3):
        ch_out = np.clip(resized_channels[c], 0.0, 255.0)
        rgb[mask, c] = np.clip(ch_out[mask] / out_a[mask], 0.0, 255.0)

    final_arr = np.dstack([np.round(rgb).astype(np.uint8), np.round(out_a_255).astype(np.uint8)])
    return Image.fromarray(final_arr)


def squircle_masks(
    tile_size: int, power: float = 5.0, rim_px: float = 2.0
) -> tuple[Image.Image, np.ndarray]:
    """Create 4x-supersampled squircle alpha mask and smooth SDF inner rim."""
    ss = tile_size * SUPERSAMPLE
    # Leave ~2px transparent margin inside tile_size so flat edges anti-alias cleanly
    half_extent = 1.0 + (4.0 / tile_size)
    coords = np.linspace(-half_extent, half_extent, ss, dtype=np.float32)
    xx, yy = np.meshgrid(coords, coords)
    ax = np.abs(xx)
    ay = np.abs(yy)
    f = ax**power + ay**power
    grad_mag = power * np.sqrt(ax ** (2.0 * (power - 1.0)) + ay ** (2.0 * (power - 1.0)) + 1e-8)
    # Approximate signed distance in normalized units -> convert to ss pixels
    px_per_unit = ss / (2.0 * half_extent)
    sdf_px = ((1.0 - f) / grad_mag) * px_per_unit

    # Positive sdf_px = inside squircle; ramp from -0.75 to +0.75 ss px for smooth AA
    outer_ss = np.clip((sdf_px + 0.75) / 1.5, 0.0, 1.0)
    rim_ss_px = rim_px * SUPERSAMPLE
    # Rim sits smoothly just inside outer edge (0 <= sdf_px <= rim_ss_px)
    rim_ss = outer_ss * np.clip(1.0 - (sdf_px - rim_ss_px) / 1.5, 0.0, 1.0)

    mask_img = Image.fromarray(np.round(outer_ss * 255.0).astype(np.uint8)).resize(
        (tile_size, tile_size), Image.Resampling.BOX
    )
    rim_img = Image.fromarray(np.round(rim_ss * 255.0).astype(np.uint8)).resize(
        (tile_size, tile_size), Image.Resampling.BOX
    )
    return mask_img, np.asarray(rim_img, dtype=np.float32) / 255.0


def make_stationery_tile(tile_size: int, emblem: Image.Image) -> Image.Image:
    """Render the ivory stationery squircle tile with honey-gold artwork."""
    # Vertical ivory paper gradient: #FFFDF9 -> #FBF7F0 -> #F2EAD9
    y_norm = np.linspace(0.0, 1.0, tile_size, dtype=np.float32)[:, None]
    c_top = np.array([255.0, 253.0, 249.0], dtype=np.float32)
    c_mid = np.array([251.0, 247.0, 240.0], dtype=np.float32)
    c_bot = np.array([242.0, 234.0, 217.0], dtype=np.float32)

    grad = np.where(
        y_norm[..., None] < 0.5,
        c_top + (c_mid - c_top) * (y_norm[..., None] / 0.5),
        c_mid + (c_bot - c_mid) * ((y_norm[..., None] - 0.5) / 0.5),
    )
    grad = np.broadcast_to(grad, (tile_size, tile_size, 3)).copy()

    # Subtle warm highlight behind emblem center (gentle so ivory tone stays cohesive)
    xs = np.linspace(-1.0, 1.0, tile_size, dtype=np.float32)[None, :]
    ys = np.linspace(-1.0, 1.0, tile_size, dtype=np.float32)[:, None]
    radial = np.exp(-((xs / 0.72) ** 2 + ((ys + 0.04) / 0.72) ** 2))
    grad = grad + (255.0 - grad) * (0.18 * radial[..., None])

    # Keep surface opaque during internal compositing, then apply outer squircle mask once
    surface = Image.fromarray(
        np.clip(np.round(grad), 0, 255).astype(np.uint8)
    ).convert("RGBA")

    rim_px = max(1.8, tile_size * (2.0 / 824.0))
    mask, rim_ring = squircle_masks(tile_size, power=5.0, rim_px=rim_px)

    # Top highlight band + full-perimeter subtle warm gold hairline
    y_fade = np.clip(
        1.0 - (np.arange(tile_size, dtype=np.float32)[:, None] / (0.35 * tile_size)),
        0.0,
        1.0,
    )
    gold_rim = np.zeros((tile_size, tile_size, 4), dtype=np.uint8)
    gold_rim[:, :, 0] = 182
    gold_rim[:, :, 1] = 140
    gold_rim[:, :, 2] = 82
    gold_rim[:, :, 3] = np.round(rim_ring * 0.20 * 255.0).astype(np.uint8)

    top_rim = np.zeros((tile_size, tile_size, 4), dtype=np.uint8)
    top_rim[:, :, :3] = 255
    top_rim[:, :, 3] = np.round(rim_ring * y_fade * 0.75 * 255.0).astype(np.uint8)

    surface = Image.alpha_composite(surface, Image.fromarray(gold_rim))
    surface = Image.alpha_composite(surface, Image.fromarray(top_rim))

    # Scale emblem to ~74% of tile height, preserving aspect ratio
    target_h = round(tile_size * 0.74)
    target_w = round(emblem.width * (target_h / emblem.height))
    emblem_scaled = resize_premultiplied_rgba(emblem, (target_w, target_h))

    # Optical balance nudge: +10px at 1024px scale
    nudge_x = round(tile_size * (10.0 / 1024.0))
    pos_x = (tile_size - target_w) // 2 + nudge_x
    pos_y = (tile_size - target_h) // 2

    # Warm contact drop shadow beneath the strokes
    shadow_dy = max(1, round(tile_size * (6.0 / 1024.0)))
    shadow_blur = max(1.0, tile_size * (10.0 / 1024.0))
    emblem_alpha = np.asarray(emblem_scaled.split()[3], dtype=np.float32) / 255.0
    shadow_layer = np.zeros((tile_size, tile_size, 4), dtype=np.uint8)
    shadow_layer[:, :, 0] = 145
    shadow_layer[:, :, 1] = 102
    shadow_layer[:, :, 2] = 48
    sh_y0 = max(0, pos_y + shadow_dy)
    sh_y1 = min(tile_size, pos_y + shadow_dy + target_h)
    sh_x0 = max(0, pos_x)
    sh_x1 = min(tile_size, pos_x + target_w)
    src_y0 = sh_y0 - (pos_y + shadow_dy)
    src_x0 = sh_x0 - pos_x
    shadow_layer[sh_y0:sh_y1, sh_x0:sh_x1, 3] = np.round(
        emblem_alpha[src_y0 : src_y0 + (sh_y1 - sh_y0), src_x0 : src_x0 + (sh_x1 - sh_x0)]
        * 0.14
        * 255.0
    ).astype(np.uint8)
    shadow_img = Image.fromarray(shadow_layer).filter(
        ImageFilter.GaussianBlur(radius=shadow_blur)
    )
    surface = Image.alpha_composite(surface, shadow_img)

    # Composite emblem onto tile, then apply clean squircle alpha mask
    emblem_layer = Image.new("RGBA", (tile_size, tile_size), (0, 0, 0, 0))
    emblem_layer.paste(emblem_scaled, (pos_x, pos_y), emblem_scaled)
    surface = Image.alpha_composite(surface, emblem_layer)
    surface.putalpha(mask)
    return surface


def compose_canvas_with_shadows(
    tile: Image.Image,
    shadows: list[tuple[int, float, tuple[int, int, int, float]]],
) -> Image.Image:
    """Center a tile on a 1024x1024 transparent canvas with drop shadows."""
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    offset = (CANVAS_SIZE - tile.width) // 2
    tile_alpha = np.asarray(tile.split()[3], dtype=np.float32) / 255.0

    for dy, blur_radius, (sr, sg, sb, sa) in shadows:
        sh = np.zeros((CANVAS_SIZE, CANVAS_SIZE, 4), dtype=np.uint8)
        sh[:, :, 0] = sr
        sh[:, :, 1] = sg
        sh[:, :, 2] = sb
        y0 = max(0, offset + dy)
        y1 = min(CANVAS_SIZE, offset + dy + tile.height)
        x0 = max(0, offset)
        x1 = min(CANVAS_SIZE, offset + tile.width)
        sy0 = y0 - (offset + dy)
        sx0 = x0 - offset
        sh[y0:y1, x0:x1, 3] = np.round(
            tile_alpha[sy0 : sy0 + (y1 - y0), sx0 : sx0 + (x1 - x0)] * sa * 255.0
        ).astype(np.uint8)
        sh_img = Image.fromarray(sh).filter(
            ImageFilter.GaussianBlur(radius=blur_radius)
        )
        canvas = Image.alpha_composite(canvas, sh_img)

    tile_layer = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    tile_layer.paste(tile, (offset, offset), tile)
    return Image.alpha_composite(canvas, tile_layer)


def resize_for_icon(img: Image.Image, size: int, sharpen_small: bool = False) -> Image.Image:
    """Downscale icon cleanly with premultiplied Lanczos and subtle small-size contrast."""
    out = resize_premultiplied_rgba(img, (size, size))
    if sharpen_small and size <= 32:
        r, g, b, a = out.split()
        rgb = ImageEnhance.Contrast(Image.merge("RGB", (r, g, b))).enhance(1.06)
        r2, g2, b2 = rgb.split()
        out = Image.merge("RGBA", (r2, g2, b2, a))
    return out


def generate_icns(mac_master: Image.Image, output_path: Path) -> bool:
    """Create icon.icns via macOS iconutil if available."""
    iconutil_bin = shutil.which("iconutil")
    if not iconutil_bin:
        print("iconutil not found; skipping icon.icns generation")
        return False

    iconset_specs = [
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
        ("icon_512x512@2x.png", 1024),
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        iconset_dir = Path(tmpdir) / "mxr612.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)
        for filename, px in iconset_specs:
            resized = resize_for_icon(mac_master, px, sharpen_small=(px <= 32))
            resized.save(iconset_dir / filename, format="PNG")
        subprocess.run(
            [iconutil_bin, "-c", "icns", str(iconset_dir), "-o", str(output_path)],
            check=True,
        )
    return True


def generate_dmg_backdrop(width: int, height: int, output_path: Path) -> None:
    """Render minimal warm ivory DMG backdrop with centered honey-gold arrow."""
    scale = width / 540.0
    ss = 2  # Supersample arrow for crisp anti-aliasing

    # Subtle vertical ivory gradient #FAF8F3 -> #F3EDE1
    y_norm = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    c_top = np.array([250.0, 248.0, 243.0], dtype=np.float32)
    c_bot = np.array([243.0, 237.0, 225.0], dtype=np.float32)
    bg_arr = c_top + (c_bot - c_top) * y_norm[..., None]
    bg_arr = np.broadcast_to(bg_arr, (height, width, 3)).copy()
    bg = Image.fromarray(np.round(bg_arr).astype(np.uint8)).convert("RGBA")

    # Supersampled honey-gold (#C69859) right arrow centered at (width/2, 175 * scale)
    overlay = Image.new("RGBA", (width * ss, height * ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    cx = (width * ss) / 2.0
    cy = 175.0 * scale * ss
    arrow_color = (198, 152, 89, 225)
    stroke_w = max(2, round(3.0 * scale * ss))

    shaft_half = 32.0 * scale * ss
    head_len = 11.0 * scale * ss
    head_half_h = 10.0 * scale * ss

    x_left = cx - shaft_half
    x_right = cx + shaft_half

    # Shaft + rounded end caps
    draw.line([(x_left, cy), (x_right - stroke_w * 0.35, cy)], fill=arrow_color, width=stroke_w)
    r_cap = stroke_w / 2.0
    draw.ellipse(
        [x_left - r_cap, cy - r_cap, x_left + r_cap, cy + r_cap],
        fill=arrow_color,
    )
    # Chevron head
    draw.line(
        [(x_right - head_len, cy - head_half_h), (x_right, cy), (x_right - head_len, cy + head_half_h)],
        fill=arrow_color,
        width=stroke_w,
        joint="curve",
    )
    for px_end, py_end in [
        (x_right - head_len, cy - head_half_h),
        (x_right, cy),
        (x_right - head_len, cy + head_half_h),
    ]:
        draw.ellipse(
            [px_end - r_cap, py_end - r_cap, px_end + r_cap, py_end + r_cap],
            fill=arrow_color,
        )

    overlay_down = overlay.resize((width, height), Image.Resampling.LANCZOS)
    final_bg = Image.alpha_composite(bg, overlay_down).convert("RGB")
    final_bg.save(output_path, format="PNG")


def main() -> None:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    LINUX_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    ELECTRON_ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    emblem = extract_emblem(FAVICON_PATH)

    # Variant A: macOS HIG 824x824 squircle on 1024x1024 canvas
    mac_tile = make_stationery_tile(824, emblem)
    mac_master = compose_canvas_with_shadows(
        mac_tile,
        [
            (14, 24.0, (35, 26, 14, 0.20)),
            (4, 8.0, (35, 26, 14, 0.10)),
        ],
    )

    # Variant B: Windows/Linux fuller 936x936 superellipse on 1024x1024 canvas
    win_linux_tile = make_stationery_tile(936, emblem)
    win_linux_master = compose_canvas_with_shadows(
        win_linux_tile,
        [(5, 10.0, (35, 26, 14, 0.14))],
    )

    # 1. macOS .icns
    generate_icns(mac_master, BUILD_DIR / "icon.icns")

    # 2. Windows multi-size .ico
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    ico_images = [
        resize_for_icon(win_linux_master, s, sharpen_small=(s <= 32))
        for s in ico_sizes
    ]
    # Pillow writes all sizes from append_images when saving ICO
    ico_images[-1].save(
        BUILD_DIR / "icon.ico",
        format="ICO",
        sizes=[(s, s) for s in ico_sizes],
    )

    # 3. Root Linux/fallback icon.png (512x512)
    resize_for_icon(win_linux_master, 512).save(BUILD_DIR / "icon.png", format="PNG")

    # 4. Linux freedesktop icon directory
    for s in [16, 32, 48, 64, 128, 256, 512]:
        resize_for_icon(win_linux_master, s, sharpen_small=(s <= 32)).save(
            LINUX_ICONS_DIR / f"{s}x{s}.png",
            format="PNG",
        )

    # 5. Runtime Electron icons
    resize_for_icon(mac_master, 512).save(ELECTRON_ASSETS_DIR / "icon.png", format="PNG")
    resize_for_icon(win_linux_master, 256).save(
        ELECTRON_ASSETS_DIR / "window-icon.png",
        format="PNG",
    )

    # 6. DMG backdrops
    generate_dmg_backdrop(540, 360, BUILD_DIR / "dmg-background.png")
    generate_dmg_backdrop(1080, 720, BUILD_DIR / "dmg-background@2x.png")

    print("Generated Electron icons and DMG backdrops in studio/build/ and studio/electron/assets/")


if __name__ == "__main__":
    main()
