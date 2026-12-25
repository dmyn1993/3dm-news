"""Check 3dmgame headline lengths and entities against the layout.

The news band renders 14px CJK (14px per character), so the character budget is
purely a function of the text box width. This reports how many lines a typical
headline needs after the accent column is widened to fit a two-digit counter
like "20/20".
"""
import html
import re
import sys

PATH = sys.argv[1] if len(sys.argv) > 1 else '_tmp/3d.html'
raw = open(PATH, 'rb').read().decode('utf-8', 'replace')

items = re.findall(r'<li class="selectpost">([\s\S]*?)</li>', raw)
titles = []
for it in items:
    m = re.search(r'class="bt">([\s\S]*?)</a>', it)
    if m:
        t = html.unescape(re.sub(r'<[^>]*>', '', m.group(1))).strip()
        if t:
            titles.append(t)

print('titles: %d' % len(titles))

# 14px CJK is 14px wide, digits 8px, ':' '：' approx 7px. Approximate a
# headline's rendered width the same way the layout budget does.
def width(s):
    w = 0
    for c in s:
        if '\u4e00' <= c <= '\u9fff':
            w += 14
        elif c.isdigit() or c.isalpha():
            w += 8
        else:
            w += 7
    return w

for box_w in (144, 156, 164):
    per_line = box_w // 14
    cap = per_line * 4          # four lines in TEXT_H = 64
    over = [t for t in titles if width(t) > cap * 14]
    print('\ntext box %dpx: ~%d CJK chars/line, 4 lines = %d chars'
          % (box_w, per_line, cap))
    print('  longest title: %d chars' % max(len(t) for t in titles))
    print('  average:       %.1f chars' % (sum(len(t) for t in titles) / len(titles)))
    print('  would ellipsise: %d/%d' % (len(over), len(titles)))

print('\nlongest 4:')
for t in sorted(titles, key=len, reverse=True)[:4]:
    print('  %2d  %s' % (len(t), t))
print('\ncounter width check (14px):')
for s in ('1/20', '9/20', '20/20'):
    print('  %-6s %d px' % (s, width(s)))
