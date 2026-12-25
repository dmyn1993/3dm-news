"""Build the font character sets from a real corpus.

Why this exists
---------------
An ad-hoc sample of a few headlines covers today's text but misses characters
that turn up tomorrow, which then render as hollow boxes. The fix is to derive
the set from a large sample of the actual source and order it by frequency, so
the glyph budget is spent on characters that really occur.

The source is 3dmgame's news section: an HTML page, not a feed. List pages
carry a long summary per item, which makes them good corpus material on their
own; article pages are fetched too for extra breadth.

Budget
------
The App Store allows 256 KB of resources. Per glyph the bundled font costs
roughly 43 bytes at 14px and 55 bytes at 18px. Only the headline face needs
wide coverage — the 18px face draws the date, the weekday and a few labels —
so the split leaves almost the whole budget to the headlines.

Outputs
-------
  resources/fonts/charset_headline.txt   shared by both bundled fonts
  resources/fonts/corpus_freq.json       the frequency table (for inspection)

Usage
-----
    python tools/build_charset.py [list_pages] [article_pages]
"""
import html
import json
import os
import re
import ssl
import sys
import urllib.request
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FONTS = os.path.join(ROOT, 'resources', 'fonts')

HEADLINE_LIMIT = int(os.environ.get('HEADLINE_CHARS', '4600'))
UI_LIMIT = 400

UA = 'Mozilla/5.0 (compatible; pebble-watchface-font-builder)'

LIST_URL = 'https://www.3dmgame.com/news/%s'
ARTICLE_RE = re.compile(
    r'https://www\.3dmgame\.com/news/\d+/\d+\.html')

# Characters the UI itself prints, so they must survive even if the corpus
# happens not to contain them.
UI_TEXT = (
    '新闻'
    '刷新中已完'
    '夜间暂停省电页面解析失败'
    '周一二三四五六日'
    '月日'
    '充电中'
    '蓝牙未连接'
    '勿扰模式'
    '图片加载中'
    '暂无配图'
    'IT之家'
)

ASCII = ''.join(chr(c) for c in range(0x20, 0x7F))
CJK_PUNCT = (
    '　、。〃々〈〉《》「」『』【】〔〕〖〗！＂＃＄％＆＇（）＊＋，－．／'
    '０１２３４５６７８９：；＜＝＞？＠［＼］＾＿｀｛｜｝～'
    '·—…‘’“”'
)
EXTRA = '°%●○•'


def fetch(url, timeout=25):
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        raw = r.read()
    return raw.decode('utf-8', 'replace')


def harvest(freq, text):
    for ch in text:
        cp = ord(ch)
        if 0x4E00 <= cp <= 0x9FFF:
            freq[ch] += 1


def main():
    list_pages = int(sys.argv[1]) if len(sys.argv) > 1 else 15
    article_pages = int(sys.argv[2]) if len(sys.argv) > 2 else 60
    freq = Counter()
    article_links = []

    # 1. List pages. Each carries ~20 items with a full summary paragraph, so
    #    this alone is a substantial corpus.
    for i in range(1, list_pages + 1):
        url = LIST_URL % ('' if i == 1 else '%d/' % i)
        try:
            text = fetch(url)
            harvest(freq, text)
            n = len(set(c for c in text if '\u4e00' <= c <= '\u9fff'))
            print('  %-44s %7d bytes, %5d unique CJK' % (url, len(text), n))
            article_links += ARTICLE_RE.findall(text)
        except Exception as e:
            print('  %-44s FAILED (%s)' % (url, e))

    # 2. A little general Chinese, so vocabulary outside gaming still renders.
    for url in ('https://www.solidot.org/index.rss',
                'https://sspai.com/feed'):
        try:
            text = fetch(url)
            harvest(freq, text)
            print('  %-44s %7d bytes' % (url, len(text)))
        except Exception as e:
            print('  %-44s FAILED (%s)' % (url, e))

    # 3. Article pages, for characters the summaries miss.
    seen = set()
    article_links = [u for u in article_links
                     if not (u in seen or seen.add(u))]
    print('\narticle links: %d' % len(article_links))

    ok = 0
    for i, u in enumerate(article_links[:article_pages]):
        try:
            harvest(freq, fetch(u, timeout=20))
            ok += 1
            if (i + 1) % 20 == 0:
                print('  fetched %d/%d' % (i + 1, min(article_pages, len(article_links))))
        except Exception:
            pass
    print('articles fetched: %d' % ok)

    if not freq:
        print('no corpus harvested; leaving the existing charsets alone')
        return 1

    ordered = [c for c, _ in freq.most_common()]
    total = sum(freq.values())
    print('\ncorpus: %d CJK chars, %d unique' % (total, len(ordered)))

    for k in (1000, 2000, 3000, 4000, 5000, 6000, 8000):
        if k <= len(ordered):
            cov = sum(freq[c] for c in ordered[:k]) / total * 100
            print('  top %5d chars cover %6.3f%% of running text' % (k, cov))

    def build(limit, want, name):
        out = []
        have = set()
        for c in want + ASCII + CJK_PUNCT + EXTRA:
            if c not in have:
                have.add(c)
                out.append(c)
        for c in ordered:
            if len(out) >= limit:
                break
            if c not in have:
                have.add(c)
                out.append(c)
        cjk = sum(1 for c in out if '\u4e00' <= c <= '\u9fff')
        print('%-9s %5d total (%d CJK)' % (name, len(out), cjk))
        return out

    head = build(HEADLINE_LIMIT, UI_TEXT, 'headline')

    missing = [c for c in (UI_TEXT + ASCII + CJK_PUNCT) if c not in set(head)]
    if missing:
        print('WARNING: UI chars missing from headline set: %s' % ''.join(missing))

    with open(os.path.join(FONTS, 'charset_headline.txt'), 'w',
              encoding='utf-8') as f:
        f.write(''.join(head))
    with open(os.path.join(FONTS, 'corpus_freq.json'), 'w', encoding='utf-8') as f:
        json.dump({'total': total, 'ordered': ordered}, f, ensure_ascii=False)

    print('wrote charset_headline.txt, corpus_freq.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
