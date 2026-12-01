"""Brand assets: the Tally mark and the wordmark (Bricolage Grotesque Bold, outlined) as standalone SVGs."""
import os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.varLib.instancer import instantiateVariableFont

HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, "..", "..")
FONT = os.path.join(ROOT, "web", "node_modules", "@fontsource-variable", "bricolage-grotesque", "files",
                    "bricolage-grotesque-latin-standard-normal.woff2")
OUT = os.path.join(ROOT, "brand")
INK, PAPER, ACCENT = "#0f2328", "#f3f6f5", "#2a45c4"


def mark(x, y, s, ink=INK, paper=PAPER, accent=ACCENT):
    k = s / 32
    lines = "".join(f'<line x1="{x + xx * k:.2f}" y1="{y + 8 * k:.2f}" x2="{x + xx * k:.2f}" y2="{y + 24 * k:.2f}"/>'
                    for xx in (8.5, 13, 17.5, 22))
    return (f'<rect x="{x}" y="{y}" width="{s}" height="{s}" rx="{8 * k:.2f}" fill="{ink}"/>'
            f'<g stroke="{paper}" stroke-width="{2.2 * k:.2f}" stroke-linecap="round">{lines}</g>'
            f'<path transform="translate({x} {y}) scale({k:.4f})" d="M5.5 21.5 C 9 21.5, 10.5 14, 15.5 15.5 S 22 10, 26.5 10.5" '
            f'fill="none" stroke="{accent}" stroke-width="2.6" stroke-linecap="round"/>')


def word(text, x, y, size, fill):
    f = TTFont(FONT)
    if "fvar" in f:
        axes = {a.axisTag: a.defaultValue for a in f["fvar"].axes}
        axes.update({k: v for k, v in {"wght": 700, "opsz": 96, "wdth": 100}.items() if k in axes})
        f = instantiateVariableFont(f, axes)
    gs, cmap, upm = f.getGlyphSet(), f.getBestCmap(), f["head"].unitsPerEm
    sc = size / upm
    paths, cx = [], 0.0
    for ch in text:
        g = cmap[ord(ch)]
        pen = SVGPathPen(gs)
        gs[g].draw(TransformPen(pen, (sc, 0, 0, -sc, x + cx, y)))
        paths.append(pen.getCommands())
        cx += gs[g].width * sc - size * 0.03  # tighten like the UI (-0.03em)
    return f'<path fill="{fill}" d="{" ".join(paths)}"/>', cx


def svg(w, h, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{body}</svg>\n'


os.makedirs(OUT, exist_ok=True)
open(os.path.join(OUT, "tally-mark.svg"), "w").write(svg(64, 64, mark(0, 0, 64)))
for name, ink, paper, bg in (("tally-logo.svg", INK, PAPER, None), ("tally-logo-dark.svg", PAPER, INK, INK)):
    wpath, ww = word("Tally", 76, 50, 58, ink)
    body = (f'<rect width="{int(76 + ww + 12)}" height="64" fill="{bg}"/>' if bg else "") + \
        mark(0, 0, 64, ink=ink, paper=paper, accent="#5b74f0" if bg else ACCENT) + wpath
    open(os.path.join(OUT, name), "w").write(svg(int(76 + ww + 12), 64, body))
print("ok", os.listdir(OUT))
