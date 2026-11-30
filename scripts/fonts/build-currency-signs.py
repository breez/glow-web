"""
Builds src/assets/fonts/glow-currency-signs.woff2: two glyphs, the Saudi riyal sign (U+20C1) and the UAE
dirham sign (U+20C3), drawn from the central banks' own SVG artwork. System fonts do not carry either
sign yet, so the app ships them for those two code points only (see the @font-face in src/index.css).

    python3 scripts/fonts/build-currency-signs.py <riyal.svg> <dirham.svg> [out.woff2]

The artwork is not stored in this repository. Riyal: Saudi Central Bank, currency page, symbol in SVG.
Dirham: Central Bank of the UAE, dirham currency symbol guideline, downloads, SVG.
Needs fonttools and brotli (pip install fonttools brotli).
"""
import re
import sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.svgLib.path import parse_path

UPM = 1000
# Both signs fit the box the euro sign occupies in Plus Jakarta Sans, the widest currency sign we draw
# next to digits (689 wide, as tall as the digits: 745). Fitting the box, not the digit height alone,
# keeps the wider dirham sign from reading larger than its neighbours.
BOX_WIDTH = 689
BOX_HEIGHT = 745
BEARING = 40
OUT = sys.argv[3] if len(sys.argv) > 3 else 'src/assets/fonts/glow-currency-signs.woff2'


def glyph_from_svg(path):
    svg = open(path, encoding='utf-8').read()
    ds = re.findall(r'<path[^>]*\sd="([^"]+)"', svg)
    box = [float(v) for v in re.search(r'viewBox="([^"]+)"', svg).group(1).split()]
    scale = min(BOX_HEIGHT / box[3], BOX_WIDTH / box[2])
    # SVG y runs down, font y runs up: flip, then sit the artwork on the baseline.
    transform = (scale, 0, 0, -scale, -box[0] * scale + BEARING, (box[1] + box[3]) * scale)
    pen = TTGlyphPen(None)
    for d in ds:
        parse_path(d, TransformPen(Cu2QuPen(pen, 1.0, reverse_direction=True), transform))
    glyph = pen.glyph()
    width = round(box[2] * scale) + 2 * BEARING
    return glyph, width


def main(riyal, dirham, *_):
    riyal_glyph, riyal_width = glyph_from_svg(riyal)
    dirham_glyph, dirham_width = glyph_from_svg(dirham)
    notdef = TTGlyphPen(None).glyph()
    order = ['.notdef', 'uni20C1', 'uni20C3']
    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({0x20C1: 'uni20C1', 0x20C3: 'uni20C3'})
    fb.setupGlyf({'.notdef': notdef, 'uni20C1': riyal_glyph, 'uni20C3': dirham_glyph})
    fb.setupHorizontalMetrics({'.notdef': (UPM // 2, 0), 'uni20C1': (riyal_width, BEARING), 'uni20C3': (dirham_width, BEARING)})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({'familyName': 'Glow Currency Signs', 'styleName': 'Regular'})
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.font.flavor = 'woff2'
    fb.save(OUT)
    print(f'wrote {OUT}: riyal {riyal_width}, dirham {dirham_width}')


if __name__ == '__main__':
    main(*sys.argv[1:3])
