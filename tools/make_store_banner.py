#!/usr/bin/env python3
"""Build the store listing banner: store/banner.png, 720x320 (the size the
Pebble appstore asks for), from a real 200x228 watchface screenshot.

Usage:
    python tools/make_store_banner.py [screenshot.png]

The banner is optional in the listing, but a listing without one shows only the
icon and the text at the top. Screenshots are 200x228 and must not be framed in a
watch outline, so the banner is the place where the face can sit next to its name.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'store', 'banner.png')
DEFAULT_SHOT = os.path.join(ROOT, 'screenshots', 'watch-photo-3of20.png')

W, H = 720, 320
WHITE = (255, 255, 255)
BLACK = (17, 17, 17)
RED = (212, 42, 31)
YELLOW = (245, 197, 24)
BLUE = (27, 79, 160)


def font(names, size):
    for name in names:
        for base in (r'C:\Windows\Fonts', '/usr/share/fonts/truetype', '/System/Library/Fonts'):
            path = os.path.join(base, name)
            if os.path.exists(path):
                try:
                    return ImageFont.truetype(path, size)
                except OSError:
                    pass
    return ImageFont.load_default()


def main():
    shot_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SHOT
    shot = Image.open(shot_path).convert('RGB')
    if shot.size != (200, 228):
        print('warning: screenshot is %dx%d, expected 200x228' % shot.size)

    img = Image.new('RGB', (W, H), WHITE)
    d = ImageDraw.Draw(img)

    # The Mondrian grid: a black rule around the whole banner and three blocks.
    d.rectangle([0, 0, W - 1, H - 1], outline=BLACK, width=6)
    d.rectangle([34, 214, 94, 274], fill=RED)
    d.rectangle([106, 214, 166, 274], fill=YELLOW)
    d.rectangle([178, 214, 238, 274], fill=BLUE)

    title = font(['segoeuib.ttf', 'DejaVuSans-Bold.ttf'], 66)
    sub = font(['msyh.ttc', 'msyhbd.ttc', 'simhei.ttf'], 26)
    small = font(['msyh.ttc', 'simhei.ttf'], 20)

    d.text((40, 54), '3DM NEWS', font=title, fill=BLACK)
    d.text((42, 148), '3DM 游戏新闻 · 蒙德里安风格', font=sub, fill=BLACK)
    d.text((42, 282), '每 20 条轮播 · 月历 · 电量 · 夜间省电', font=small, fill=(90, 90, 90))

    # The face itself, at the right, inside the same black rule.
    frame_h = 292
    frame_w = round(200 * frame_h / 228)
    face = shot.resize((frame_w, frame_h), Image.LANCZOS)
    fx = W - frame_w - 24
    fy = (H - frame_h) // 2
    d.rectangle([fx - 5, fy - 5, fx + frame_w + 5, fy + frame_h + 5],
                fill=WHITE, outline=BLACK, width=5)
    img.paste(face, (fx, fy))

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    img.save(OUT)
    print('wrote %s (%dx%d)' % (OUT, W, H))


if __name__ == '__main__':
    main()
