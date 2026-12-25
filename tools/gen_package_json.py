"""Generate the font codepoint files and package.json.

Font resources
--------------
The App Store allows 256 KB of resources while a full CJK font needs tens of
thousands of glyphs, so the character sets are derived from a real news corpus
(see tools/build_charset.py) and split by how each face is used:

  FONT_CJK_10    the mini month calendar's heading and column headers
  FONT_DIGIT_08  the calendar's day numbers
  FONT_CJK_14    headline, labels and the footer status word

FONT_CJK_14 takes the full character set because it draws arbitrary headline
text. The other two take fixed lists.

The day numbers need a face of their own because they are the only text on the
face that is packed seven to a row: 14 digits have to share the 76 px inside the
month block, so the longest pair ("30") must stay well under the 10.9 px column.
Measured against the bundled face, a two-digit pair is 10 px at sizes 9 and 10 —
edge to edge, which renders a whole week as one unbroken run of digits — and
8 px at size 8, which leaves a visible gap. Hence 8, not 10.

SDK contract
------------
`characterList` is a *path* to a JSON file of the form {"codepoints": [...]} —
the SDK calls open() on it (sdk-core/pebble/common/tools/font/fontgen.py,
set_codepoint_list). A normal Pebble font also caps out at MAX_GLYPHS = 256,
which the headline set exceeds, so that resource sets "extended": true. The two
small sets are nowhere near the limit and must not set it.

Usage
-----
    python tools/gen_package_json.py
"""
import json
import os

HEADLINE_CHARSET = 'resources/fonts/charset_headline.txt'
HEADLINE_CODEPOINTS = 'resources/fonts/codepoints_headline.json'
CALENDAR_CODEPOINTS = 'resources/fonts/codepoints_calendar.json'
DIGIT_CODEPOINTS = 'resources/fonts/codepoints_digits.json'

# The calendar heading and column headers. Size 10 is the largest that fits:
# seven full-width characters share the 76 px inside the block, which is 70 px
# at size 10 and 77 px at size 11. Measured with tools/measure_text.py.
CALENDAR_CHARS = '0123456789月一二三四五六日'
CALENDAR_PX = 10

# The day numbers, on their own face. See the note above.
DIGIT_CHARS = '0123456789'
DIGIT_PX = 8

FONT_FILE = 'fonts/NotoSansCJKsc-DemiLight.otf'


def write_codepoints(charset_path, out_path, label):
    chars = open(charset_path, encoding='utf-8').read()
    seen = sorted({ord(c) for c in chars})
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump({'codepoints': seen}, f)
    cjk = sum(1 for cp in seen if 0x4E00 <= cp <= 0x9FFF)
    print('%-9s %4d codepoints (%d CJK) -> %s' % (label, len(seen), cjk, out_path))
    return len(seen)


def main():
    os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

    write_codepoints(HEADLINE_CHARSET, HEADLINE_CODEPOINTS, 'headline')

    cal_cps = sorted({ord(c) for c in CALENDAR_CHARS})
    with open(CALENDAR_CODEPOINTS, 'w', encoding='utf-8') as f:
        json.dump({'codepoints': cal_cps}, f)
    print('%-9s %4d codepoints -> %s' % ('calendar', len(cal_cps),
                                         CALENDAR_CODEPOINTS))

    dig_cps = sorted({ord(c) for c in DIGIT_CHARS})
    with open(DIGIT_CODEPOINTS, 'w', encoding='utf-8') as f:
        json.dump({'codepoints': dig_cps}, f)
    print('%-9s %4d codepoints -> %s' % ('digits', len(dig_cps),
                                         DIGIT_CODEPOINTS))

    pkg = {
        "name": "mondrian-news",
        "author": "dmyn1993",
        "version": "1.0.0",
        "keywords": ["pebble-app"],
        "private": True,
        "dependencies": {},
        "pebble": {
            "displayName": "3DM NEWS",
            "uuid": "9726b795-9a98-494e-a13f-2f0a58dcb5b7",
            "sdkVersion": "3",
            "enableMultiJS": True,
            "targetPlatforms": ["emery"],
            "watchapp": {"watchface": True},
            "capabilities": ["configurable"],
            "messageKeys": [
                "NEWS_TITLE", "NEWS_INDEX", "NEWS_TOTAL", "NEWS_SOURCE",
                "REQUEST_NEWS",
                "REQUEST_IMAGE", "IMG_INDEX", "IMG_MODE",
                "IMG_SEQ", "IMG_TOTAL", "IMG_DATA",
                "REQUEST_SETTINGS", "SET_CAROUSEL_SEC", "SET_REFRESH_MIN",
                "SET_NIGHT_ENABLED", "SET_NIGHT_START", "SET_NIGHT_END",
                "SET_NIGHT_CAROUSEL_SEC", "SET_NIGHT_PHOTOS",
                # Appended, never inserted: the SDK numbers these in order, so a
                # key added in the middle would renumber every key after it.
                "PHONE_BATT_LEVEL", "PHONE_BATT_CHARGING", "QUERY_PHONE_BATT",
            ],
            "resources": {
                "media": [
                    {
                        "type": "font",
                        "name": "FONT_CJK_10",
                        "file": FONT_FILE,
                        "characterList": CALENDAR_CODEPOINTS,
                        "pixelHeight": CALENDAR_PX,
                        "compress": "RLE4",
                    },
                    {
                        "type": "font",
                        "name": "FONT_DIGIT_08",
                        "file": FONT_FILE,
                        "characterList": DIGIT_CODEPOINTS,
                        "pixelHeight": DIGIT_PX,
                        "compress": "RLE4",
                    },
                    {
                        "type": "font",
                        "name": "FONT_CJK_14",
                        "file": FONT_FILE,
                        "characterList": HEADLINE_CODEPOINTS,
                        "pixelHeight": 14,
                        # More than MAX_GLYPHS (256) glyphs, so the extended
                        # table (255 * 128 entries) is required.
                        "extended": True,
                        "compress": "RLE4",
                    },
                ]
            },
        },
    }

    with open('package.json', 'w', encoding='utf-8') as f:
        json.dump(pkg, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('package.json written')


if __name__ == '__main__':
    main()
