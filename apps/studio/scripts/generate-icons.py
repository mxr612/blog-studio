#!/usr/bin/env python3
"""Deterministic icon and DMG backdrop generator for Blog Studio Desktop.

Icons are rasterized from the vector logo in design/logo/ (see build_logo.py there).
Each size is rendered straight from the SVG rather than downscaled from a master,
so small sizes stay crisp. Requires macOS (`sips` for SVG rasterization, `iconutil`
for .icns) plus Pillow and NumPy.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SCRIPT_DIR = Path(__file__).resolve().parent
STUDIO_ROOT = SCRIPT_DIR.parent
REPO_ROOT = STUDIO_ROOT.parent.parent
LOGO_DIR = REPO_ROOT / "design" / "logo"
MAC_SVG = LOGO_DIR / "logo-light.svg"        # 824px plate on a 1024 grid (macOS HIG)
FULL_SVG = LOGO_DIR / "logo-light-full.svg"  # fuller 936px plate for Windows / Linux

BUILD_DIR = STUDIO_ROOT / "build"
LINUX_ICONS_DIR = BUILD_DIR / "icons"
ELECTRON_ASSETS_DIR = STUDIO_ROOT / "electron" / "assets"

SHADOW_RGB = (35, 26, 14)
MAC_SHADOWS = [(14, 24.0, 0.20), (4, 8.0, 0.10)]  # (dy, blur, opacity) at 1024px
FULL_SHADOWS = [(5, 10.0, 0.14)]


def rasterize(svg: Path, size: int) -> Image.Image:
    """Render an SVG to a size x size RGBA image with macOS sips."""
    sips = shutil.which("sips")
    if not sips:
        raise RuntimeError("sips not found: SVG rasterization requires macOS")
    with tempfile.TemporaryDirectory() as tmpdir:
        out = Path(tmpdir) / "out.png"
        subprocess.run(
            [sips, "-s", "format", "png", "-z", str(size), str(size), str(svg), "--out", str(out)],
            check=True,
            capture_output=True,
        )
        img = Image.open(out).convert("RGBA")
        img.load()
    return img


def with_shadows(img: Image.Image, shadows: list[tuple[int, float, float]]) -> Image.Image:
    """Composite soft drop shadows (specified at 1024px) under the icon plate."""
    k = img.width / 1024.0
    alpha = np.asarray(img.split()[3], dtype=np.float32) / 255.0
    canvas = Image.new("RGBA", img.size, (0, 0, 0, 0))
    for dy, blur, opacity in shadows:
        layer = np.zeros((img.height, img.width, 4), dtype=np.uint8)
        layer[:, :, :3] = SHADOW_RGB
        shift = max(1, round(dy * k))
        layer[shift:, :, 3] = np.round(alpha[:-shift, :] * opacity * 255.0).astype(np.uint8)
        shadow = Image.fromarray(layer).filter(ImageFilter.GaussianBlur(radius=max(0.5, blur * k)))
        canvas = Image.alpha_composite(canvas, shadow)
    return Image.alpha_composite(canvas, img)


def render(svg: Path, size: int, shadows: list[tuple[int, float, float]] | None = None) -> Image.Image:
    img = rasterize(svg, size)
    # Shadows only read as depth at larger sizes; below 64px they just muddy the edge.
    return with_shadows(img, shadows) if shadows and size >= 64 else img


def generate_icns(output_path: Path) -> bool:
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
        iconset_dir = Path(tmpdir) / "BlogStudio.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)
        for filename, px in iconset_specs:
            render(MAC_SVG, px, MAC_SHADOWS).save(iconset_dir / filename, format="PNG")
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
    for svg in (MAC_SVG, FULL_SVG):
        if not svg.is_file():
            raise FileNotFoundError(f"Logo source missing: {svg} (run design/logo/build_logo.py)")

    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    LINUX_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    ELECTRON_ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. macOS .icns
    generate_icns(BUILD_DIR / "icon.icns")

    # 2. Windows multi-size .ico (each frame rendered from vector)
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [render(FULL_SVG, s, FULL_SHADOWS) for s in ico_sizes]
    frames[-1].save(
        BUILD_DIR / "icon.ico",
        format="ICO",
        sizes=[(s, s) for s in ico_sizes],
        append_images=frames[:-1],
    )

    # 3. Root Linux/fallback icon.png (512x512)
    render(FULL_SVG, 512, FULL_SHADOWS).save(BUILD_DIR / "icon.png", format="PNG")

    # 4. Linux freedesktop icon directory
    for s in [16, 32, 48, 64, 128, 256, 512]:
        render(FULL_SVG, s, FULL_SHADOWS).save(LINUX_ICONS_DIR / f"{s}x{s}.png", format="PNG")

    # 5. Runtime Electron icons
    render(MAC_SVG, 512, MAC_SHADOWS).save(ELECTRON_ASSETS_DIR / "icon.png", format="PNG")
    render(FULL_SVG, 256, FULL_SHADOWS).save(ELECTRON_ASSETS_DIR / "window-icon.png", format="PNG")

    # 6. DMG backdrops
    generate_dmg_backdrop(540, 360, BUILD_DIR / "dmg-background.png")
    generate_dmg_backdrop(1080, 720, BUILD_DIR / "dmg-background@2x.png")

    print("Generated Electron icons and DMG backdrops in studio/build/ and studio/electron/assets/")


if __name__ == "__main__":
    main()
