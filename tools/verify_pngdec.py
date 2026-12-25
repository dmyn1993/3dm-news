"""Cross-check the JS PNG decoder against Pillow.

test_pngdec.js dumps the raw RGBA it decoded alongside the original file; this
compares the two pixel by pixel. A decoder that returns the right dimensions but
scrambled bytes would otherwise slip through.

Usage:
    python tools/verify_pngdec.py <dir-with-dec_N.raw-and-dec_N.png>
"""
import glob
import os
import struct
import sys

from PIL import Image

d = sys.argv[1] if len(sys.argv) > 1 else '_tmp'

pairs = []
for raw in sorted(glob.glob(os.path.join(d, 'dec_*.raw'))):
    idx = os.path.basename(raw)[4:-4]
    png = os.path.join(d, 'dec_%s.png' % idx)
    if os.path.exists(png):
        pairs.append((raw, png))

if not pairs:
    print('no dec_*.raw / dec_*.png pairs found in %s' % d)
    sys.exit(1)

bad = 0
for raw_path, png_path in pairs:
    with open(raw_path, 'rb') as f:
        w, h = struct.unpack('<II', f.read(8))
        data = f.read()

    mine = Image.frombytes('RGBA', (w, h), data)
    ref = Image.open(png_path).convert('RGBA')

    name = os.path.basename(png_path)
    if mine.size != ref.size:
        print('%-14s SIZE MISMATCH: js=%s pil=%s' % (name, mine.size, ref.size))
        bad += 1
        continue

    a = mine.tobytes()
    b = ref.tobytes()
    if a == b:
        print('%-14s %dx%d  identical to Pillow' % (name, w, h))
        continue

    # Report how far off it is rather than just failing.
    diff = sum(1 for i in range(0, len(a), 4) if a[i:i + 3] != b[i:i + 3])
    total = w * h
    worst = max(abs(a[i] - b[i]) for i in range(len(a)))
    print('%-14s %dx%d  %d/%d pixels differ (%.4f%%), max channel delta %d'
          % (name, w, h, diff, total, 100.0 * diff / total, worst))
    if diff:
        bad += 1

print()
print('ALL MATCH' if bad == 0 else '%d file(s) differ' % bad)
sys.exit(0 if bad == 0 else 1)
