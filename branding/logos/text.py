# Outlines a line of text from Inter as SVG path data, for the "Made with Rigby2D" files, so they
# don't depend on a font being installed. The text starts at x 0 with its baseline at y 0.
# Prints JSON: { "d": path, "width": advance without the last letter's tracking, "cap": cap height }.
# Usage: python -I text.py <InterVariable.woff2> <text> <weight> <size> <tracking in em>
import json
import re
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

path, text, weight, size, tracking = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
source = TTFont(path)
axes = {'wght': weight}
if 'opsz' in [a.axisTag for a in source['fvar'].axes]:
    axes['opsz'] = 32
font = instantiateVariableFont(source, axes)
upm = font['head'].unitsPerEm
cmap = font.getBestCmap()
glyphs = font.getGlyphSet()
hmtx = font['hmtx']
scale = size / upm

d = ''
x = 0.0
for i, c in enumerate(text):
    name = cmap[ord(c)]
    pen = SVGPathPen(glyphs)
    glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
    d += pen.getCommands()
    x += hmtx[name][0] * scale
    if i < len(text) - 1:
        x += tracking * size

d = re.sub(r'-?\d+\.\d+', lambda m: f'{float(m.group()):.2f}'.rstrip('0').rstrip('.'), d)
cap = font['OS/2'].sCapHeight * scale
print(json.dumps({'d': d, 'width': round(x, 2), 'cap': round(cap, 2)}))
