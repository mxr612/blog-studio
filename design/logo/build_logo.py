#!/usr/bin/env python3
"""Build the Blog Studio logo as font-independent SVG.

Concept: 推敲 / 博文 — a printed 「博」 on black paper, and the movable-type sort
「文」 (mirrored, as real type is) set slightly askew beside it, drawn as a line
prism. Together they read 「博文」.

Glyph outlines come from Noto Serif SC Black (SIL OFL 1.1), baked into <path>s:

    python3 -m venv .venv && .venv/bin/pip install fonttools
    .venv/bin/python build_logo.py /path/to/NotoSerifSC-Black.otf
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

from fontTools.misc.transform import Transform
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

OUT = Path(__file__).resolve().parent
S = 1024

# ---- geometry (final: round-17 D) ------------------------------------------
W = 250                 # sort face / printed glyph box
PAPER_MARGIN = 18       # paper extends this far beyond W
PAPER_ROT = -14         # degrees
SORT_ROT = 4
DX, DY = 155, 75        # sort centre relative to paper centre
EXT = (30, 60)          # extrusion of the sort body (screen space)
GAP = 16                # knock-out between sort and paper
LW = 14                 # line weight
BO_SIZE, WEN_SIZE = 0.78, 0.74   # glyph em size as a fraction of W
GLYPH_STROKE = 5                 # same-colour outline to thicken hairlines (0 = font as drawn)
ICON_RECT = (100, 824, 185)      # x/y, size, corner radius of the app-icon plate (macOS grid)
FULL_RECT = (44, 936, 210)       # fuller plate for Windows / Linux icons

THEMES = {
    #           plate      paper      bo-glyph   sort face  line/wen
    "light": ("#f3efe6", "#1a1a18", "#ffffff", "#ffffff", "#1a1a18"),
    "gold":  ("#e2b56c", "#1a1a18", "#ffffff", "#ffffff", "#1a1a18"),
    "dark":  ("#1a1a18", "#ffffff", "#1a1a18", "#1a1a18", "#ffffff"),
}


def fmt(v: float) -> str:
    s = f"{v:.1f}"
    return s[:-2] if s.endswith(".0") else s


def rotate(pts, deg, cx, cy):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return [(cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c) for x, y in pts]


def square(cx, cy, w, deg):
    h = w / 2
    return rotate([(cx - h, cy - h), (cx + h, cy - h), (cx + h, cy + h), (cx - h, cy + h)], deg, cx, cy)


def hull(points):
    pts = sorted(set(points))
    def cross(o, a, b): return (a[0]-o[0]) * (b[1]-o[1]) - (a[1]-o[1]) * (b[0]-o[0])
    lo, up = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0: lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(up) >= 2 and cross(up[-2], up[-1], p) <= 0: up.pop()
        up.append(p)
    return lo[:-1] + up[:-1]


def poly(pts):
    return " ".join(f"{fmt(x)},{fmt(y)}" for x, y in pts)


class Glyphs:
    def __init__(self, font_path: str):
        self.font = TTFont(font_path, fontNumber=0)
        self.gs = self.font.getGlyphSet()
        self.cmap = self.font.getBestCmap()
        self.upm = self.font["head"].unitsPerEm

    def path(self, ch: str, cx: float, cy: float, size: float, deg: float, mirror: bool) -> str:
        """Glyph centred (by ink bounds) on (cx, cy), `size` px em, rotated `deg`."""
        g = self.gs[self.cmap[ord(ch)]]
        bp = BoundsPen(self.gs); g.draw(bp)
        x0, y0, x1, y1 = bp.bounds
        k = size / self.upm
        t = (Transform()
             .translate(cx, cy).rotate(math.radians(deg))
             .scale(-k if mirror else k, -k)                 # font y-up → svg y-down
             .translate(-(x0 + x1) / 2, -(y0 + y1) / 2))
        pen = SVGPathPen(self.gs, ntos=fmt)
        g.draw(TransformPen(pen, t))
        return pen.getCommands()


def build(glyphs: Glyphs, theme: str, plate: bool = True, full: bool = False) -> str:
    bg, paper_c, bo_c, face_c, line_c = THEMES[theme]

    # raw placement, then shift so the whole mark is optically centred
    p = (0.0, 0.0)
    s = (DX, DY)
    paper = square(*p, W + 2 * PAPER_MARGIN, PAPER_ROT)
    top = square(*s, W, SORT_ROT)
    bot = [(x + EXT[0], y + EXT[1]) for x, y in top]
    allpts = paper + top + bot
    minx, maxx = min(x for x, _ in allpts), max(x for x, _ in allpts)
    miny, maxy = min(y for _, y in allpts), max(y for _, y in allpts)
    ox, oy = S / 2 - (minx + maxx) / 2, S / 2 - (miny + maxy) / 2
    sh = lambda pts: [(x + ox, y + oy) for x, y in pts]
    paper, top, bot = sh(paper), sh(top), sh(bot)
    pcx, pcy = p[0] + ox, p[1] + oy
    scx, scy = s[0] + ox, s[1] + oy
    outline = hull(top + bot)

    st = f'stroke="{line_c}" stroke-width="{LW}" stroke-linejoin="round" stroke-linecap="round"'
    edges = []
    for i in range(4):  # vertical edges on the extrusion side
        a, b = top[i], top[(i + 1) % 4]
        nx, ny = b[1] - a[1], -(b[0] - a[0])
        if nx * EXT[0] + ny * EXT[1] > 0:
            for v in (a, b):
                edges.append(f'<line x1="{fmt(v[0])}" y1="{fmt(v[1])}" x2="{fmt(v[0]+EXT[0])}" y2="{fmt(v[1]+EXT[1])}"/>')
    edges = list(dict.fromkeys(edges))

    bo = glyphs.path("博", pcx, pcy, W * BO_SIZE, PAPER_ROT, mirror=False)
    wen = glyphs.path("文", scx, scy, W * WEN_SIZE, SORT_ROT, mirror=True)
    knock = GAP * 2 + LW
    gs = lambda c: f' stroke="{c}" stroke-width="{GLYPH_STROKE}" stroke-linejoin="round"' if GLYPH_STROKE else ""

    rect = FULL_RECT if full else ICON_RECT
    plate_el = (f'<rect x="{rect[0]}" y="{rect[0]}" width="{rect[1]}" height="{rect[1]}" '
                f'rx="{rect[2]}" fill="{bg}"/>\n  ') if plate else ""
    k = FULL_RECT[1] / ICON_RECT[1] if full else 1
    group = f'<g transform="translate({S/2} {S/2}) scale({k:.4f}) translate({-S/2} {-S/2})">' if full else "<g>"
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">
  <title>Blog Studio</title>
  <defs>
    <mask id="knockout" maskUnits="userSpaceOnUse" x="0" y="0" width="{S}" height="{S}">
      <rect width="{S}" height="{S}" fill="#fff"/>
      <polygon points="{poly(outline)}" fill="#000" stroke="#000" stroke-width="{knock}" stroke-linejoin="round"/>
    </mask>
  </defs>
  {plate_el}{group}
  <g id="paper" mask="url(#knockout)">
    <polygon points="{poly(paper)}" fill="{paper_c}"/>
    <path d="{bo}" fill="{bo_c}"{gs(bo_c)}/>
  </g>
  <g id="sort" fill="{face_c}" {st}>
    <polygon points="{poly(outline)}"/>
    {"".join(edges)}
    <polygon points="{poly(top)}"/>
  </g>
  <path id="wen" d="{wen}" fill="{line_c}"{gs(line_c)}/>
  </g>
</svg>
'''


def main():
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    glyphs = Glyphs(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) == 3 else OUT
    out.mkdir(parents=True, exist_ok=True)
    for theme in THEMES:
        (out / f"logo-{theme}.svg").write_text(build(glyphs, theme), encoding="utf-8")
    (out / "logo-light-full.svg").write_text(build(glyphs, "light", full=True), encoding="utf-8")
    (out / "mark.svg").write_text(build(glyphs, "light", plate=False), encoding="utf-8")
    (out / "mark-dark.svg").write_text(build(glyphs, "dark", plate=False), encoding="utf-8")
    print("wrote", ", ".join(p.name for p in sorted(out.glob("*.svg"))))


if __name__ == "__main__":
    main()
