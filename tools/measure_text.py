"""Measure rendered text widths against the bundled CJK font.

Guessing at glyph advances is how text ends up clipped, so this asks the font
itself. Sizes correspond to the FONT_CJK_* resources (pixelHeight).

The calendar cases are the ones that decided the 10 px face: seven full-width
column headers have to fit the 76 px inside the month block, and a two-digit day
has to fit a 10.9 px grid column.
"""
from PIL import ImageFont

FONT = 'resources/fonts/NotoSansCJKsc-DemiLight.otf'

# (label, text, pixel size, box width available)
CASES = [
    # The month block: 76 px inside its border, 7 columns -> 10.9 px each.
    ('headers 10px',  '一二三四五六日', 10, 76),
    ('headers 11px',  '一二三四五六日', 11, 76),
    ('day "30" 10px', '30',             10, 10),
    ('day "30" 11px', '30',             11, 10),
    ('month 10px',    '10月',           10, 76),

    # The rest of the face, on FONT_CJK_14. The counter box is the full width of
    # the label column (ACC_W), not the label's own text width.
    ('news label',   '新闻',      14, 46),
    ('counter',      '1/20',      14, 46),
    ('counter long', '20/20',     14, 46),
    ('battery pct',  '100%',      14, 46),
    ('status',       '蓝牙未连接', 14, 96),
    ('hint load',    '图片加载中', 14, 104),
    ('hint none',    '暂无配图',   14, 104),
]

print('%-16s %-12s %5s %6s %6s %s' % ('label', 'text', 'size', 'width', 'box', ''))
for label, text, size, box in CASES:
    f = ImageFont.truetype(FONT, size)
    w = f.getlength(text)
    ok = 'ok' if w <= box else 'OVERFLOW by %d' % (w - box)
    print('%-16s %-12s %5d %6.0f %6d %s' % (label, text, size, w, box, ok))

# Character advance for CJK, used to estimate chars-per-line for headlines.
for size in (10, 14):
    f = ImageFont.truetype(FONT, size)
    cjk = f.getlength('新')
    print('\nsize %d: CJK advance %.1f px, latin digit %.1f px'
          % (size, cjk, f.getlength('8')))
