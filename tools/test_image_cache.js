/**
 * The persistence test: news and pictures that survive a JS-context restart.
 *
 * PebbleKit JS is torn down whenever the phone app is backgrounded, so this is
 * the normal case, not an edge one. Four scenarios, one shared localStorage
 * (which is what the WebView gives the app between starts):
 *
 *   1  network up      downloads the picture, stores it and the headline list
 *   2  restart         sends the same picture with ZERO image downloads
 *   3  network down    serves the stored headlines and the stored picture
 *   4  feed shifted    three new stories on top: index 3 is now the article that
 *                      was index 0 last time, and it must come from the store
 *                      without a download — the position says nothing, the link
 *                      does
 *
 * Usage:
 *   node tools/test_image_cache.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const vm = require('vm');

const PKJS = path.join(__dirname, '..', 'src', 'pkjs');
const src = fs.readFileSync(path.join(PKJS, 'index.js'), 'utf8');
const CHUNKS = 7;

class Storage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return Array.from(this.map.keys())[i]; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

const storage = new Storage();

// store.js is loaded by Node's require, not inside the sandbox, so it reads the
// Node realm's globals. On the phone both are one WebView localStorage.
global.localStorage = storage;
const store = require(path.join(PKJS, 'store.js'));

function get(url, cb) {
  https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(res.statusCode, Buffer.concat(chunks)));
  }).on('error', () => cb(0, null));
}

function feedHtml(items) {
  var out = '<html><body><div class="Revision_list">';
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    out += '<li class="selectpost">' +
      '<a href="' + it.link + '" target="_blank" class="img">' +
      '<img data-original="' + it.img + '"></a>' +
      '<div class="text"><a href="' + it.link + '" target="_blank" class="bt">' +
      it.title + '</a></div></li>';
  }
  return out + '</div></body></html>';
}

function run(opts) {
  const network = opts.network || 'up';
  const indices = opts.indices || [0];
  const useStore = opts.storage !== false;

  return new Promise((resolve) => {
    const sent = [];
    const handlers = {};
    const xhrs = [];

    class XHR {
      constructor() { this.headers = {}; this.status = 0; this.response = null; this.responseText = ''; }
      open(m, u) { this.method = m; this.url = u; }
      setRequestHeader(k, v) { this.headers[k] = v; }
      overrideMimeType() {}
      send() {
        xhrs.push(this.url);
        if (opts.feedHtml && this.url.indexOf('3dmgame.com/news') >= 0) {
          const body = opts.feedHtml;
          setTimeout(() => {
            this.status = 200;
            this.responseText = body;
            this.response = Buffer.from(body).buffer;
            if (this.onload) this.onload();
          }, 20);
          return;
        }
        const isImage = this.url.indexOf('img.') >= 0 || this.url.indexOf('127.0.0.1') >= 0;
        if (network === 'down' || this.url.indexOf('http://') === 0) {
          setTimeout(() => { this.status = 0; if (this.onerror) this.onerror(); }, 20);
          return;
        }
        setTimeout(() => get(this.url, (status, buf) => {
          this.status = status;
          this.responseText = buf.toString('utf8');
          this.response = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
          if (this.onload) this.onload();
        }), isImage ? 150 : 20);
      }
    }

    const sandbox = {
      console, JSON, Math, Date, Uint8Array, Int16Array,
      setTimeout, clearTimeout,
      XMLHttpRequest: XHR,
      localStorage: useStore ? storage : { getItem() { return null; }, setItem() {}, removeItem() {}, length: 0, key() { return null; } },
      navigator: { userAgent: 'harness' },
      Pebble: {
        addEventListener(n, f) { handlers[n] = f; },
        sendAppMessage(d, ok) { sent.push(d); setImmediate(() => ok && ok()); },
        openURL() {},
      },
      require: (p) => require(path.join(PKJS, p)),
      module: { exports: {} },
      exports: {},
    };
    sandbox.global = sandbox;
    vm.createContext(sandbox);
    vm.runInContext('(function(require,module,exports){' + src + '\n})(require,module,exports);',
      sandbox, { filename: 'index.js' });

    handlers.ready();

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const titles = () => sent.filter((m) => m.NEWS_TITLE !== undefined);
    const imgMsgs = () => sent.filter((m) => m.IMG_MODE !== undefined);
    const imgXhrs = () => xhrs.filter((u) => u.indexOf('img.') >= 0 || u.indexOf('127.0.0.1') >= 0);

    (async () => {
      for (let i = 0; i < 120; i++) {
        if (titles().length >= 20) break;
        await sleep(100);
      }
      const titleCount = titles().length;
      const firstTitle = titles()[0] && titles()[0].NEWS_TITLE;

      const results = [];
      for (const idx of indices) {
        const before = imgXhrs().length;
        sent.length = 0;
        handlers.appmessage({ payload: { REQUEST_IMAGE: idx } });
        for (let i = 0; i < 60; i++) {
          const done = imgMsgs().some((m) => m.IMG_INDEX === idx &&
            (m.IMG_MODE !== 0 || m.IMG_SEQ === m.IMG_TOTAL - 1));
          if (done) break;
          await sleep(100);
        }
        const msgs = imgMsgs().filter((m) => m.IMG_INDEX === idx);
        results.push({
          index: idx,
          mode: msgs.length ? msgs[0].IMG_MODE : -1,
          chunks: msgs.filter((m) => m.IMG_SEQ >= 0).length,
          bytes: msgs.reduce((n, c) => n + (c.IMG_DATA ? c.IMG_DATA.length : 0), 0),
          downloads: imgXhrs().length - before,
        });
      }

      resolve({
        titles: titleCount,
        firstTitle: firstTitle,
        results,
        storedImages: Array.from(storage.map.keys())
          .filter((k) => k.indexOf('mn_img_v1:') === 0).length,
        storedFeed: storage.map.has('mn_feed_v1'),
      });
    })();
  });
}

let ok = true;
function check(cond, msg) {
  if (!cond) { console.log('FAIL: ' + msg); ok = false; }
}

(async () => {
  const a = await run({ network: 'up' });
  const ra = a.results[0];
  console.log('run 1 (cold):     titles=' + a.titles + ' picture=' + ra.chunks +
    ' chunks/' + ra.bytes + 'B downloads=' + ra.downloads +
    ' stored=' + a.storedImages);
  check(ra.chunks === CHUNKS && ra.bytes === 9408, 'run 1 sent no picture');
  check(ra.downloads === 1, 'run 1 should download once');
  check(a.storedImages === 1, 'run 1 should store the picture');
  check(a.storedFeed, 'run 1 should store the headline list');

  const first = JSON.parse(storage.getItem('mn_feed_v1') || '{"items":[]}').items[0];
  check(/^https:\/\/www\.3dmgame\.com\/news\//.test(first.u || ''),
    'stored headlines must be keyed by the article link');

  const b = await run({ network: 'up' });
  const rb = b.results[0];
  console.log('run 2 (restart):  titles=' + b.titles + ' picture=' + rb.chunks +
    ' chunks/' + rb.bytes + 'B downloads=' + rb.downloads);
  check(rb.chunks === CHUNKS && rb.bytes === 9408, 'run 2 sent no picture');
  check(rb.downloads === 0, 'run 2 re-downloaded a stored picture');

  const c = await run({ network: 'down' });
  const rc = c.results[0];
  console.log('run 3 (offline):  titles=' + c.titles + ' picture=' + rc.chunks +
    ' chunks/' + rc.bytes + 'B downloads=' + rc.downloads);
  check(c.titles === 20, 'run 3 did not serve the stored headlines');
  check(rc.chunks === CHUNKS && rc.bytes === 9408, 'run 3 sent no stored picture');
  check(rc.downloads === 0, 'run 3 downloaded despite the cache');

  // --- the shift ----------------------------------------------------------
  // Seed the store with the *old* page, then serve a page with three new
  // stories on top. Index 3 is now the article that was index 0.
  const base = 'https://www.3dmgame.com/news/202612/';
  const oldItems = [];
  const px = new Uint8Array(9408);
  for (let i = 0; i < px.length; i++) px[i] = 0xc0;
  for (let i = 0; i < 20; i++) {
    oldItems.push({
      link: base + (1000 + i) + '.html',
      title: 'old ' + i,
      img: 'http://127.0.0.1:1/old' + i + '.jpg',
    });
    store.saveImage(oldItems[i].img, px);
  }
  const shifted = [
    { link: base + '2000.html', title: 'new 0', img: 'http://127.0.0.1:1/new0.jpg' },
    { link: base + '2001.html', title: 'new 1', img: 'http://127.0.0.1:1/new1.jpg' },
    { link: base + '2002.html', title: 'new 2', img: 'http://127.0.0.1:1/new2.jpg' },
  ].concat(oldItems.slice(0, 17));

  const d = await run({
    network: 'up',
    feedHtml: feedHtml(shifted),
    indices: [0, 3],
  });
  const r0 = d.results[0];
  const r3 = d.results[1];
  console.log('run 4 (shifted):  index 0 downloads=' + r0.downloads +
    ' mode=' + r0.mode + ' | index 3 downloads=' + r3.downloads +
    ' chunks=' + r3.chunks + '/' + r3.bytes + 'B');
  check(r3.chunks === CHUNKS && r3.bytes === 9408,
    'the shifted headline should be served from the store');
  check(r3.downloads === 0,
    'the shifted headline downloaded again instead of using the cache');
  check(r0.downloads === 1, 'a genuinely new story should download');

  console.log(ok ? 'PASS: pictures and headlines survive a restart, offline, and a shifted feed'
                 : 'FAIL');
  if (!ok) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
