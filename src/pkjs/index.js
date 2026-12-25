// ============================================================================
// Mondrian News — PebbleKit JS
//
// Runs on the phone. Scrapes the 3DM news page and pushes headlines plus photos
// to the watch, and hosts the local settings page.
//
// The source is HTML, not a feed, so the list is parsed out of
// <div class="Revision_list"> where each <li class="selectpost"> carries a
// title (<a class="bt">) and a lazy-loaded thumbnail
// (<img data-original="...">).
//
// Photos need care because the watch firmware cannot decode them itself:
// PebbleOS ships uPNG only, and even its PNG decoder accepts PNG8 alone. So
// every picture is decoded here and sent as plain 8-bit pixels, whatever its
// source format.
// ============================================================================

var thumb = require('./thumb');
var jpegDecode = require('./jpegdec');
var pngdec = require('./pngdec');
var configPage = require('./config-page');
var store = require('./store');

// The trailing slash avoids a 301 on every fetch.
var FEED_URL = 'https://www.3dmgame.com/news/';

var MAX_ITEMS = 20;            // the page's list length; matches NEWS_SLOTS
var MAX_TITLE = 128;           // bytes of UTF-8 per headline

// Must match IMG_W / IMG_H in src/c/main.c.
var IMG_W = 112;
var IMG_H = 84;

var CHUNK = 1400;              // AppMessage payload bytes per chunk
var MAX_FETCH = 60000;         // refuse absurd downloads

// Wire modes — must match MODE_* in src/c/main.c.
var MODE_RAW = 0;              // IMG_W * IMG_H GColor8 bytes
var MODE_FAIL = 1;             // this attempt failed; the watch should retry
var MODE_NONE = 2;             // no picture for this headline, now or later

var DEFAULTS = {
  CAROUSEL_SEC: 60,
  REFRESH_MIN: 30,
  NIGHT_ENABLED: 1,
  NIGHT_PHOTOS: 1,
  NIGHT_CAROUSEL_SEC: 300,
  NIGHT_START: 23,
  NIGHT_END: 6
};

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function loadSettings() {
  var out = {};
  for (var i = 0; i < configPage.ORDER.length; i++) {
    var k = configPage.ORDER[i];
    var v = DEFAULTS[k];
    try {
      var stored = localStorage.getItem('set_' + k);
      if (stored !== null && stored !== undefined && stored !== '') {
        var n = parseInt(stored, 10);
        if (!isNaN(n)) v = n;
      }
    } catch (e) { /* storage unavailable; keep the default */ }
    out[k] = v;
  }
  return out;
}

function saveSettings(dict) {
  for (var i = 0; i < configPage.ORDER.length; i++) {
    var k = configPage.ORDER[i];
    if (dict[k] === undefined || dict[k] === null) continue;
    var n = parseInt(dict[k], 10);
    if (isNaN(n) || n < 0) continue;
    try {
      localStorage.setItem('set_' + k, String(n));
    } catch (e) { /* ignore */ }
  }
}

function pushSettings() {
  var s = loadSettings();
  console.log('pushing settings carousel=' + s.CAROUSEL_SEC +
    's (night ' + s.NIGHT_CAROUSEL_SEC + 's) refresh=' + s.REFRESH_MIN +
    'min night=' + (s.NIGHT_ENABLED ? 'on ' : 'off ') +
    s.NIGHT_START + '-' + s.NIGHT_END +
    ' nightPhotos=' + (s.NIGHT_PHOTOS ? 'on' : 'off'));
  Pebble.sendAppMessage({
    'SET_CAROUSEL_SEC': s.CAROUSEL_SEC,
    'SET_REFRESH_MIN': s.REFRESH_MIN,
    'SET_NIGHT_ENABLED': s.NIGHT_ENABLED,
    'SET_NIGHT_PHOTOS': s.NIGHT_PHOTOS,
    'SET_NIGHT_CAROUSEL_SEC': s.NIGHT_CAROUSEL_SEC,
    'SET_NIGHT_START': s.NIGHT_START,
    'SET_NIGHT_END': s.NIGHT_END
  }, function () {}, function (e) {
    console.log('settings push failed: ' + JSON.stringify(e));
  });
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------
function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (m, d) {
      return String.fromCharCode(parseInt(d, 10));
    })
    .replace(/&#x([0-9a-fA-F]+);/g, function (m, h) {
      return String.fromCharCode(parseInt(h, 16));
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function clean(s) {
  return decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

// Truncate to a byte budget without splitting a multi-byte character.
function truncateBytes(s, maxBytes) {
  var out = '';
  var bytes = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    var size = c < 0x80 ? 1 : (c < 0x800 ? 2 : 3);
    if (bytes + size > maxBytes) break;
    out += s.charAt(i);
    bytes += size;
  }
  return out;
}

function imageExtension(url) {
  var path = url.split('?')[0];
  var m = /\.(\w{3,4})$/.exec(path);
  return m ? m[1].toLowerCase() : '';
}

// ---------------------------------------------------------------------------
// Feed parsing
// ---------------------------------------------------------------------------

/**
 * Pull headlines and thumbnails out of the 3DM news page.
 *
 * Anchored on the Revision_list container so the sidebar and footer lists are
 * ignored, then split on the repeating <li class="selectpost"> element.
 */
function parseFeed(page, limit) {
  var start = page.indexOf('Revision_list');
  if (start < 0) return [];

  var out = [];
  var re = /<li class="selectpost">([\s\S]*?)<\/li>/g;
  var m;

  while ((m = re.exec(page.substring(start))) !== null && out.length < limit) {
    var block = m[1];

    // <a href="..." class="bt">TITLE</a>. The href is the article's own address
    // and is what the caches key on: the feed is a rolling window, so a
    // headline's position says nothing about which article it is, and two
    // consecutive refreshes put different stories at the same index.
    var t = /<a([^>]*class="bt"[^>]*)>([\s\S]*?)<\/a>/.exec(block);
    if (!t) continue;
    var title = clean(t[2]);
    if (!title) continue;

    var link = '';
    var href = /href="([^"]+)"/.exec(t[1]);
    if (href) link = href[1];

    // Thumbnails are lazy-loaded, so the real URL is in data-original.
    var img = '';
    var im = /<img[^>]*data-original="([^"]+)"/.exec(block);
    if (im) img = im[1];

    out.push({ title: truncateBytes(title, MAX_TITLE), img: img, link: link });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/**
 * 3DM's hosts reject some non-browser clients, and the emulator's PebbleKit JS
 * sends a Python `requests` User-Agent. Set a browser one.
 *
 * These calls are no-ops in a real engine: `User-Agent` and `Referer` are both
 * forbidden header names, so a WebView ignores them silently rather than
 * throwing, and what goes out is the WebView's own UA — which is a real browser
 * UA and is what the site wants anyway. They are kept for the emulator's pypkjs,
 * where they do take effect, and because the guard costs nothing. Nothing
 * depends on them: the feed was probed from the phone's own network with an
 * ordinary browser UA and returned 200 every time.
 */
function setHeaders(xhr) {
  try {
    xhr.setRequestHeader('User-Agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  } catch (e) { /* ignore */ }
  try {
    xhr.setRequestHeader('Referer', 'https://www.3dmgame.com/');
  } catch (e) { /* ignore */ }
}

// A deadline on every request.
//
// XMLHttpRequest.timeout defaults to 0, which means "no timeout", and the phone
// engines set nothing of their own either. A connection that goes half-open —
// the phone changing network mid-request is enough — then fires neither onload
// nor onerror, and the caller waits forever. That is how the feed silently
// stopped updating: fetchNews() had been entered, the request had been sent, and
// no branch of it ever ran again, so nothing was logged and the watch was never
// answered. With a deadline the same stall becomes an error the code already
// knows how to report and retry.
var XHR_TIMEOUT_MS = 15000;
var XHR_BIN_TIMEOUT_MS = 20000;   // the thumbnails are bigger than they look

/** Set the deadline, tolerating an engine that refuses the property. */
function setTimeout_(xhr, ms) {
  try { xhr.timeout = ms; } catch (e) { /* engine has no timeout support */ }
}

function xhrText(url, cb) {
  var xhr = new XMLHttpRequest();
  var answered = false;

  // Every exit must reach the callback. A request that neither loads nor errors
  // would otherwise leave the caller waiting forever.
  function answer(status, text, why) {
    if (answered) return;
    answered = true;
    if (why) console.log('feed xhr ' + why);
    cb(status, text);
  }

  xhr.onload = function () { answer(xhr.status, xhr.responseText); };
  xhr.onerror = function () { answer(0, null, 'error'); };
  xhr.ontimeout = function () {
    answer(0, null, 'timed out after ' + XHR_TIMEOUT_MS + 'ms');
  };

  try {
    xhr.open('GET', url);
    setTimeout_(xhr, XHR_TIMEOUT_MS);
    setHeaders(xhr);
    xhr.send();
  } catch (e) {
    console.log('xhr setup threw: ' + e);
    answer(0, null);
  }
}

// ---------------------------------------------------------------------------
// What the bytes are
// ---------------------------------------------------------------------------

/**
 * Identify an image by its magic bytes.
 *
 * The extension in the URL is not trustworthy: a CDN can answer a `.jpg`
 * request with WebP (it decides by client, not by path), and an error page can
 * come back with status 200 under a picture's URL. The bytes are the only
 * honest answer, and they also decide which decoder to use.
 *
 * Returns 'jpg', 'png', 'webp', 'gif', 'bmp', or '' for "not an image".
 */
function sniffImage(b) {
  if (!b || b.length < 4) return '';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return 'png';
  }
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 &&
      b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 &&
      b[11] === 0x50) {
    return 'webp';
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  return '';
}

/** First bytes as hex, so a log line can say what actually arrived. */
function hexHead(b, n) {
  if (!b) return 'none';
  var out = '';
  var max = Math.min(n || 8, b.length);
  for (var i = 0; i < max; i++) {
    var h = b[i].toString(16);
    out += (h.length < 2 ? '0' : '') + h + ' ';
  }
  return out.replace(/ $/, '');
}

/**
 * Fetch bytes through a Blob, and read them with FileReader.
 *
 * This is the one binary path that cannot be corrupted by a text decode: the
 * engine hands back a Blob and FileReader produces the raw ArrayBuffer, so no
 * character encoding is applied to a JPEG on the way. Used only when the
 * ordinary request came back with something that is not an image.
 */
function xhrBlob(url, cb) {
  var xhr = new XMLHttpRequest();
  var done = false;

  function finish(status, bytes) {
    if (done) return;
    done = true;
    cb(status, bytes);
  }

  try {
    xhr.responseType = 'blob';
  } catch (e) {
    return finish(0, null);   // engine has no Blob responses
  }

  xhr.onload = function () {
    var blob = null;
    try { blob = xhr.response; } catch (e) { /* ignore */ }
    if (!blob || typeof FileReader === 'undefined') {
      return finish(xhr.status, null);
    }
    try {
      var fr = new FileReader();
      fr.onload = function () {
        var bytes = null;
        try { bytes = new Uint8Array(fr.result); } catch (e) { /* ignore */ }
        finish(xhr.status, bytes);
      };
      fr.onerror = function () { finish(xhr.status, null); };
      fr.readAsArrayBuffer(blob);
    } catch (e) {
      finish(xhr.status, null);
    }
  };
  xhr.onerror = function () { finish(0, null); };
  xhr.ontimeout = function () { finish(0, null); };

  try {
    xhr.open('GET', url);
    setTimeout_(xhr, XHR_BIN_TIMEOUT_MS);
    setHeaders(xhr);
    xhr.send();
  } catch (e) {
    finish(0, null);
  }
}

/**
 * Fetch bytes.
 *
 * Binary XHR behaves differently across PebbleKit JS implementations, so this
 * probes the response rather than trusting one shape: the emulator hands back
 * an ArrayBuffer, while a phone WebView may only offer the latin-1 text trick
 * (overrideMimeType with charset=x-user-defined, then mask each code unit).
 *
 * Those two are not equivalent, and the difference is invisible until it bites.
 * The text trick only recovers the real bytes if the engine hands back a
 * latin-1 string; an engine that ignores `responseType` and decodes the body as
 * UTF-8 returns every byte above 0x7f mangled, which for a JPEG is most of them.
 * The decode then fails on the phone — for every image, always — while the HTML
 * feed, which really is text, keeps working. That is why a response which does
 * not look like an image is fetched a second time through a Blob before it is
 * believed: FileReader never goes through a text decode.
 */
function xhrBinary(url, cb) {
  var xhr = new XMLHttpRequest();
  var wantBuffer = false;
  var answered = false;

  // One callback per request, like xhrText: an engine that fires both onerror
  // and onload would otherwise have the picture sent twice.
  function finish(status, bytes, why) {
    if (answered) return;
    answered = true;
    if (why) console.log('image xhr ' + why);
    cb(status, bytes);
  }

  try {
    xhr.responseType = 'arraybuffer';
    wantBuffer = true;
  } catch (e) { /* not supported; use the text path */ }

  if (!wantBuffer) {
    try {
      xhr.overrideMimeType('text/plain; charset=x-user-defined');
    } catch (e) { /* ignore */ }
  }

  // Pull bytes out of whatever shape this engine produced. Every branch is
  // inside try/catch: a responseType the engine ignored can make any of these
  // throw instead of answering.
  function extract() {
    var r = null;
    try { r = xhr.response; } catch (e) { return null; }

    var bytes = null;
    if (r !== null && r !== undefined) {
      try {
        var u = new Uint8Array(r);
        if (u.length > 0) bytes = u;
      } catch (e) { /* not a buffer */ }

      if (!bytes) {
        try {
          if (typeof r.length === 'number' && r.length > 0) {
            var u2 = new Uint8Array(r.length);
            for (var i = 0; i < r.length; i++) u2[i] = r[i] & 0xff;
            bytes = u2;
          }
        } catch (e) { /* not array-like */ }
      }
    }

    if (!bytes) {
      try {
        var t = xhr.responseText;
        if (typeof t === 'string' && t.length) {
          var n = t.length;
          var a = new Uint8Array(n);
          for (var j = 0; j < n; j++) a[j] = t.charCodeAt(j) & 0xff;
          bytes = a;
        }
      } catch (e) { /* no text either */ }
    }
    return bytes;
  }

  xhr.onload = function () {
    var bytes = extract();
    var fmt = sniffImage(bytes);
    console.log('xhrBinary status=' + xhr.status + ' got=' +
      (bytes ? bytes.length : 'null') + (fmt ? ' (' + fmt + ')' : '') +
      ' head=' + hexHead(bytes));

    if (fmt) {
      finish(xhr.status, bytes);
      return;
    }

    // A non-200 is a plain failure and there is nothing to sniff — asking again
    // through another transport would only duplicate a 403.
    if (xhr.status !== 200) {
      finish(xhr.status, bytes);
      return;
    }

    // A 200 that is not an image: either the body really is not a picture (an
    // error page served with 200, a redirect body) or the engine mangled it on
    // the way in. The Blob path tells the two apart, because it never decodes
    // the body.
    xhrBlob(url, function (status2, bytes2) {
      if (sniffImage(bytes2)) {
        console.log('image xhr: blob retry got ' + bytes2.length + 'B (' +
          sniffImage(bytes2) + ')');
        finish(status2 || xhr.status, bytes2);
        return;
      }
      // Hand back whatever the first request produced; the caller reports it and
      // deliberately does not cache it, because this is not a property of the
      // article.
      finish(xhr.status, bytes);
    });
  };
  xhr.onerror = function () { finish(0, null, 'error'); };
  xhr.ontimeout = function () {
    finish(0, null, 'timed out after ' + XHR_BIN_TIMEOUT_MS + 'ms');
  };

  try {
    xhr.open('GET', url);
    setTimeout_(xhr, XHR_BIN_TIMEOUT_MS);
    setHeaders(xhr);
    xhr.send();
  } catch (e) {
    console.log('image xhr setup threw: ' + e);
    finish(0, null);
  }
}

function sendStatus(text) {
  Pebble.sendAppMessage({ 'NEWS_SOURCE': text },
    function () {},
    function () { console.log('status send failed'); });
}

// ---------------------------------------------------------------------------
// AppMessage sending
// ---------------------------------------------------------------------------

// AppMessage preserves order per app, but a dropped chunk leaves the watch's
// reassembly short, so chunks go out one at a time and any failure aborts the
// whole picture rather than letting a torn image through.
function sendImageChunks(index, mode, bytes, onDone, keepGoing) {
  var total = Math.max(1, Math.ceil(bytes.length / CHUNK));
  var seq = 0;

  function step() {
    // A stream that has been superseded stops at the next chunk boundary
    // instead of running alongside its replacement. Two streams for one
    // headline interleave their sequence numbers (measured: 0,1,2,3,4,0,5,1,
    // 6,...) and the watch throws that picture away — that is how a slow phone
    // turned into 暂无图.
    if (keepGoing && !keepGoing()) {
      console.log('image ' + index + ' stream superseded at ' + seq + '/' + total);
      if (onDone) onDone(false);
      return;
    }
    if (seq >= total) {
      console.log('image ' + index + ' sent (' + total + ' chunks)');
      if (onDone) onDone(true);
      return;
    }

    var start = seq * CHUNK;
    var end = Math.min(start + CHUNK, bytes.length);
    var payload = [];
    for (var i = start; i < end; i++) payload.push(bytes[i]);

    Pebble.sendAppMessage({
      'IMG_INDEX': index,
      'IMG_MODE': mode,
      'IMG_SEQ': seq,
      'IMG_TOTAL': total,
      'IMG_DATA': payload
    }, function () {
      seq++;
      step();
    }, function (e) {
      console.log('chunk ' + seq + '/' + total + ' failed: ' + JSON.stringify(e));
      if (onDone) onDone(false);
    });
  }

  step();
}

function sendNoImage(index) {
  sendImageStatus(index, MODE_NONE);
}

/** Tell the watch there is no picture to wait for (MODE_NONE or MODE_FAIL). */
function sendImageStatus(index, mode) {
  Pebble.sendAppMessage({
    'IMG_INDEX': index, 'IMG_MODE': mode, 'IMG_SEQ': 0,
    'IMG_TOTAL': 1, 'IMG_DATA': []
  }, function () {}, function () {});
}

// ---------------------------------------------------------------------------
// Image pipeline
// ---------------------------------------------------------------------------

// Decoded pixels, keyed by image URL.
//
// Keying by URL rather than by headline index is what makes the cache useful at
// all: the carousel walks forward and only revisits an index after a full lap,
// so an index-keyed cache of any size never hit (measured: 0 hits over 15
// steps, 14 downloads, 270 KB). Keyed by URL, the second lap is free.
//
// Sized to hold a whole page, so every article in the current feed stays
// resident: at ~9408 bytes each, MAX_ITEMS entries is roughly 190 KB, which a
// phone JS heap handles comfortably. Entries drop out when their article leaves
// the feed, so it cannot grow without bound.
//
// A cached value is either:
//   Uint8Array  pixels, ready to send
//   null        this article has no picture we can use (WebP, decode failure);
//               remembered so a rotation does not re-attempt it every time
//   absent      not cached
var imgCache = {};
var imgOrder = [];             // LRU order, oldest first
var cacheHits = 0;
var cacheMisses = 0;

function cacheGet(url) {
  if (!Object.prototype.hasOwnProperty.call(imgCache, url)) return undefined;

  var at = imgOrder.indexOf(url);
  if (at >= 0) {
    imgOrder.splice(at, 1);
    imgOrder.push(url);
  }
  return imgCache[url];
}

function cachePut(url, pixels, persist) {
  if (!Object.prototype.hasOwnProperty.call(imgCache, url)) imgOrder.push(url);
  imgCache[url] = pixels;

  // Written through to localStorage as well, so a phone that tears the JS
  // context down (backgrounding the app, a restart) does not re-download the
  // twenty pictures it already had. `null` is stored too: "this article has no
  // picture we can use" cannot become true on a retry.
  //
  // A value read back *from* the store is inserted with persist=false: it is
  // already there, and rewriting 12.5 KB per carousel step would be a lot of
  // storage traffic for nothing.
  if (persist !== false) store.saveImage(url, pixels);

  while (imgOrder.length > MAX_ITEMS) {
    delete imgCache[imgOrder.shift()];
  }
}

// Drop anything whose article has left the feed. Deliberately not a full clear:
// during a refresh most articles are unchanged, and wiping the cache would make
// the next lap re-download all of them. The stored copy goes with it, so the
// 9408-byte blobs cannot accumulate for articles that will never come back.
function cachePrune(items) {
  var keep = {};
  for (var i = 0; i < items.length; i++) {
    if (items[i].img) keep[items[i].img] = true;
  }
  for (var j = imgOrder.length - 1; j >= 0; j--) {
    if (!keep[imgOrder[j]]) {
      store.dropImage(imgOrder[j]);
      delete imgCache[imgOrder[j]];
      imgOrder.splice(j, 1);
    }
  }
}

// At most one chunk stream per headline.
//
// The watch re-asks when a transfer looks stalled, and when it does, its
// reassembly starts again from zero. A second stream running beside the first
// therefore cannot be completed by either side: the watch sees the two
// sequence runs interleaved and throws the picture away. Requests that arrive
// mid-stream become "restart", and the restart happens on a chunk boundary —
// the old stream stops once the chunk already in flight is acknowledged and the
// new one starts at seq 0, which is exactly what the watch is waiting for.
var imgStream = {};     // headline index -> stream record
var imgFetching = {};   // image url -> true while its download is running

function startImageStream(index, pixels) {
  var running = imgStream[index];
  if (running) {
    running.restart = true;
    return;
  }

  var s = { restart: false };
  imgStream[index] = s;

  sendImageChunks(index, MODE_RAW, pixels, function (done) {
    if (imgStream[index] !== s) return;
    delete imgStream[index];
    if (s.restart) {
      console.log('image ' + index + ' restarting for a newer request');
      startImageStream(index, pixels);
    } else if (!done) {
      console.log('image ' + index + ' stream stopped before the end');
    }
  }, function () {
    return imgStream[index] === s && !s.restart;
  });
}

function sendImageFor(index, entry) {
  if (!entry || !entry.img) {
    sendNoImage(index);
    return;
  }

  var url = entry.img;
  var cached = cacheGet(url);

  // Not in this session's memory: the phone may still have it from an earlier
  // one. This is the case the store exists for — a JS context restart used to
  // mean twenty fresh downloads for headlines that had not changed at all.
  if (cached === undefined) {
    var saved = store.loadImage(url);
    if (saved !== undefined) {
      console.log('image ' + index + ' cache: stored hit' +
        (saved === null ? ' (known to have no picture)'
                        : ' (' + saved.length + 'B)'));
      cachePut(url, saved, false);
      cached = saved;
    }
  }

  if (cached !== undefined) {
    cacheHits++;
    if (cached === null) {
      console.log('image ' + index + ' cache: known to have no picture');
      sendNoImage(index);
    } else {
      console.log('image ' + index + ' cache: hit (' + cached.length + 'B) ' +
        '[' + cacheHits + ' hits / ' + cacheMisses + ' misses]');
      startImageStream(index, cached);
    }
    return;
  }

  // Already downloading this picture. Answering twice would mean two streams
  // for one headline, so let the download in progress serve the request: it
  // starts its stream at seq 0, after the watch has already reset.
  if (imgFetching[url]) {
    console.log('image ' + index + ' already downloading; one stream will do');
    return;
  }
  cacheMisses++;

  // WebP cannot be decoded here (jpeg-js is JPEG-only, pngdec is PNG-only) and
  // is not decodable on the watch either, so those items show a placeholder.
  var ext = imageExtension(url);
  if (ext === 'webp') {
    console.log('image ' + index + ' is webp; skipping');
    cachePut(url, null);
    sendNoImage(index);
    return;
  }

  // The thumbnails are small (15-30 KB), so they are used as served.
  console.log('image ' + index + ' (' + ext + ') ' + url);
  imgFetching[url] = true;

  xhrBinary(url, function (status, bytes) {
    imgFetching[url] = false;

    if (status !== 200 || !bytes || bytes.length < 8) {
      // Transient: the watch is told to retry rather than that this article has
      // no picture, so a network blip cannot leave the block empty until the
      // carousel comes all the way back round.
      console.log('fetch failed status=' + status + '; asking the watch to retry');
      sendImageStatus(index, MODE_FAIL);
      return;
    }
    if (bytes.length > MAX_FETCH) {
      console.log('image too large: ' + bytes.length);
      cachePut(url, null);
      sendNoImage(index);
      return;
    }

    var t0 = Date.now();
    var fmt = sniffImage(bytes);
    if (!fmt) {
      // Not a picture at all: an error page, an empty body, or bytes the engine
      // mangled on the way in. That is a transport problem, not a property of
      // this article, so it is deliberately not cached — the next attempt gets
      // another chance instead of this headline staying pictureless for as long
      // as it is in the feed.
      console.log('image ' + index + ' payload is not an image (' + bytes.length +
        'B, head ' + hexHead(bytes) + '); not caching');
      sendImageStatus(index, MODE_FAIL);
      return;
    }
    if (fmt === 'webp' || fmt === 'gif' || fmt === 'bmp') {
      // A URL ending .jpg can come back as WebP: the CDN decides by client, not
      // by path. Nothing here decodes it and the watch cannot either, so this
      // one *is* worth remembering — a retry cannot succeed either.
      console.log('image ' + index + ' is ' + fmt + ' (not decodable); skipping');
      cachePut(url, null);
      sendNoImage(index);
      return;
    }

    var img = null;
    try {
      if (fmt === 'png') {
        img = pngdec.decode(bytes);
      } else {
        img = jpegDecode(bytes, { useTArray: true, formatAsRGBA: true });
      }
    } catch (e) {
      console.log('decode threw: ' + e);
    }
    if (!img) {
      // Could be a truncated download (transient) or a format the decoder
      // cannot handle. Retry; the watch gives up after a few of these.
      console.log('decode produced nothing (' + fmt + ', head ' +
        hexHead(bytes) + '); asking the watch to retry');
      sendImageStatus(index, MODE_FAIL);
      return;
    }

    var out = thumb.rgbaToThumb(img, IMG_W, IMG_H);
    if (!out) {
      console.log('quantise produced nothing; asking the watch to retry');
      sendImageStatus(index, MODE_FAIL);
      return;
    }

    console.log(fmt + ' ' + bytes.length + 'B -> ' + img.width + 'x' +
      img.height + ' decoded+quantised in ' + (Date.now() - t0) + 'ms ' +
      '[' + cacheHits + ' hits / ' + cacheMisses + ' misses]');

    cachePut(url, out.pixels);
    startImageStream(index, out.pixels);
  });
}

// ---------------------------------------------------------------------------
// Feed refresh
// ---------------------------------------------------------------------------
var feed = [];

// The last batch this phone saw, kept in localStorage. It exists for two
// reasons: the watch's opening photo request can be answered from it when the
// network has not answered yet, and a fetch that fails leaves the face showing
// the last known headlines instead of nothing.
//
// It is not pushed to the watch on every start — the fresh feed is the truth and
// two batches would reset the face twice. It is only used when the network is
// slow or down (see serveCachedFeed).
var cachedFeed = [];
var CACHE_FALLBACK_MS = 2500;
var cacheTimer = null;

// The watch asks for its opening picture as soon as it starts, which can race
// the feed fetch. Remember the request instead of dropping it, and answer once
// the headlines (and therefore the image URLs) are known.
var pendingImage = -1;

// True from the moment a fetch starts until its headlines have all gone out.
//
// Two things ask for news at launch — this script's own 'ready' handler and the
// watch's opening REQUEST_NEWS — so without this the feed was fetched twice and
// forty titles were pushed, which is double the traffic and more chance of the
// AppMessage contention that loses messages.
// How long a fetch may hold the "in flight" slot before another request is
// allowed through regardless. This is a deadline rather than a flag on purpose:
// a flag cleared only by the XHR callbacks would stay set for the life of this
// JS context if one of them never ran, and every later request would be silently
// ignored — the news would simply stop updating while the watch sat on the last
// message it had received. XHR_TIMEOUT_MS now bounds the callbacks themselves,
// and this deadline is the second line of defence behind it.
var FETCH_TIMEOUT_MS = 25000;
var fetchBusyUntil = 0;

// When the feed was last delivered, so a request arriving just after one has
// gone out can be ignored. The watch's opening REQUEST_NEWS is frequently queued
// behind the settings push and only goes out once this script's own 'ready'
// fetch has already finished, which would otherwise fetch the same page twice
// and push forty titles instead of twenty.
var lastDeliveredMs = 0;
var REFETCH_GUARD_MS = 5000;

/** Release the slot; `delivered` also starts the refetch guard. */
function fetchDone(delivered) {
  fetchBusyUntil = 0;
  if (delivered) lastDeliveredMs = Date.now();
}

function fetchNews() {
  var now = Date.now();

  // In flight, judged by the deadline. The extra comparison covers a clock that
  // jumped backwards, which would otherwise make the deadline look far away.
  if (now < fetchBusyUntil && (fetchBusyUntil - now) <= FETCH_TIMEOUT_MS) {
    console.log('fetch already in flight; ignoring duplicate request');
    return;
  }

  var since = now - lastDeliveredMs;
  // `since >= 0` guards against a backwards clock jump, which would otherwise
  // read as "just delivered" and suppress updates indefinitely.
  if (lastDeliveredMs && since >= 0 && since < REFETCH_GUARD_MS) {
    console.log('feed delivered ' + Math.round(since / 1000) +
      's ago; ignoring duplicate request');
    return;
  }

  // Logged before the request goes out, not from its callbacks. Every exit below
  // reports something, so a fetch that never finishes used to leave no trace at
  // all in the log — indistinguishable from a request that never arrived. With
  // the line in place, "requested but never answered" is visible on its own.
  console.log('fetching ' + FEED_URL);

  fetchAttempt(1);
}

// How many times to ask before telling the watch it failed.
//
// A single failed request is almost always the phone's network moving under it —
// a Wi-Fi to cellular handoff, or a request that went out in the middle of one —
// and it succeeds on the next try. Retrying here costs one extra request in the
// rare case and keeps a blip the watch would otherwise have to report, and the
// owner would have to look at, from ever reaching the watch. Measured against
// the live feed from the same network the phone is on: 30 requests, 0 failures,
// median 240 ms, so a second attempt is cheap and the first one rarely fails.
var FETCH_TRIES = 2;

function fetchAttempt(n) {
  // Held across the retries as well: the slot is about "a fetch is working on
  // this", and that is still true between two attempts.
  fetchBusyUntil = Date.now() + FETCH_TIMEOUT_MS;

  xhrText(FEED_URL, function (status, body) {
    if (status !== 200 || !body) {
      if (n < FETCH_TRIES) {
        console.log('fetch attempt ' + n + ' failed (status=' + status +
          '); trying again');
        fetchAttempt(n + 1);
        return;
      }
      fetchDone(false);
      console.log('3DM fetch failed, status=' + status + ' after ' + n +
        ' attempts');
      sendStatus('新闻获取失败');
      return;
    }

    var items = parseFeed(body, MAX_ITEMS);
    console.log('parsed ' + items.length + ' headlines');
    if (!items.length) {
      fetchDone(false);
      // A different message from the network failure above: this one means the
      // page was fetched but no longer looks like the layout this parser knows.
      console.log('Revision_list not found — page layout may have changed');
      sendStatus('页面解析失败');
      return;
    }

    feed = items;
    if (cacheTimer) {
      clearTimeout(cacheTimer);
      cacheTimer = null;
    }

    // Keep the pixels of articles that are still in the feed; only drop the
    // ones that have scrolled off.
    cachePrune(items);
    store.saveFeed(items);

    sendTitles(items, 0);
  });
}

/**
 * Fall back to the stored batch when the network has not answered.
 *
 * Deliberately on a timer rather than on every start: the fresh feed is the
 * truth, and pushing twenty cached headlines and then twenty fresh ones would
 * reset the face twice and send every title twice. A healthy fetch lands in
 * about a quarter of a second, so this only runs when something is wrong — and
 * then the watch shows the last known headlines, with their pictures coming out
 * of the store instead of the network.
 */
function serveCachedFeed() {
  cacheTimer = null;
  if (feed.length || !cachedFeed.length) return;
  console.log('feed cache: serving ' + cachedFeed.length + ' stored headlines');
  feed = cachedFeed;
  sendTitles(feed, 0);
}

/**
 * Send headlines one at a time.
 *
 * Firing all 20 in a loop overruns the watch's AppMessage inbox (it reports
 * APP_MSG_INBOX_FULL and drops the tail), so each send waits for the previous
 * one to be acknowledged.
 */
function sendTitles(items, i) {
  if (i >= items.length) {
    fetchDone(true);
    console.log('headlines sent (' + items.length + ')');

    // An image request that arrived before the feed did is answered here, once
    // the URLs are known.
    if (pendingImage >= 0 && pendingImage < feed.length) {
      console.log('serving deferred image request ' + pendingImage);
      var idx = pendingImage;
      pendingImage = -1;
      sendImageFor(idx, feed[idx]);
    }
    return;
  }

  Pebble.sendAppMessage({
    'NEWS_TITLE': items[i].title,
    'NEWS_INDEX': i,
    'NEWS_TOTAL': items.length
  }, function () {
    sendTitles(items, i + 1);
  }, function (e) {
    // A stalled batch must not hold the slot, or news would never refresh again
    // for the life of this JS context.
    fetchDone(false);
    console.log('title ' + i + ' failed: ' + JSON.stringify(e) +
      ' — stopping this batch');
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Phone battery
//
// The watch cannot read the phone's charge, so the phone pushes it. The push is
// what makes this live rather than polled: `levelchange` fires whenever the
// phone's own gauge moves, so the face follows it without the watch asking.
//
// The API is the W3C Battery Status one, and it is not present everywhere — a
// WebView may not expose it, and where it does not there is no fallback that can
// read the level. So the two cases are kept apart in the log: "no API" is a
// permanent state of the host engine, and is worth knowing about, while a
// missing reading is just a reading that has not arrived yet.
// ---------------------------------------------------------------------------
var phoneBatt = null;
var phoneBattSupported = null;   // null until ready has run

function sendPhoneBatt() {
  if (!phoneBatt) return;
  var dict = {
    'PHONE_BATT_LEVEL': Math.min(100, Math.max(0,
                          Math.floor(phoneBatt.level * 100))),
    'PHONE_BATT_CHARGING': phoneBatt.charging ? 1 : 0
  };
  Pebble.sendAppMessage(dict, function () {}, function (e) {
    // A send during a Bluetooth drop is expected and not worth a warning; the
    // watch re-asks when the link comes back.
    console.log('phone battery send failed: ' + JSON.stringify(e));
  });
}

/**
 * Tell the watch this phone cannot report a level.
 *
 * Worth an explicit message rather than silence: the watch shows "--" either
 * way, but an answer is what stops it asking again. Without this it re-asks on
 * a timer until it runs out of tries and then has to guess why.
 */
function sendPhoneBattUnsupported() {
  Pebble.sendAppMessage({ 'PHONE_BATT_LEVEL': -1, 'PHONE_BATT_CHARGING': 0 },
    function () {}, function () { /* nothing useful to do */ });
}

function watchPhoneBattery() {
  if (typeof navigator.getBattery !== 'function') {
    phoneBattSupported = false;
    console.log('phone battery: navigator.getBattery is NOT available in this ' +
      'engine; telling the watch so it stops asking');
    try {
      console.log('phone battery: user agent ' + navigator.userAgent);
    } catch (e) { /* some engines hide it */ }
    sendPhoneBattUnsupported();
    return;
  }

  phoneBattSupported = true;
  navigator.getBattery().then(function (b) {
    phoneBatt = b;
    console.log('phone battery: level=' + Math.floor(b.level * 100) +
      '% charging=' + b.charging);
    b.addEventListener('levelchange', sendPhoneBatt);
    b.addEventListener('chargingchange', sendPhoneBatt);
    sendPhoneBatt();
  }, function (e) {
    phoneBattSupported = false;
    console.log('phone battery: getBattery() rejected: ' + e);
    sendPhoneBattUnsupported();
  });
}

Pebble.addEventListener('ready', function () {
  console.log('PebbleKit JS ready');
  // Push stored settings first so the watch starts on the right intervals.
  pushSettings();

  // The stored batch only covers a slow or dead network: the fresh fetch is
  // started first, and the cache is served if it has not landed in time.
  cachedFeed = store.loadFeed();
  if (cachedFeed.length) {
    console.log('feed cache: ' + cachedFeed.length +
      ' headlines from an earlier run');
    cacheTimer = setTimeout(serveCachedFeed, CACHE_FALLBACK_MS);
  } else {
    console.log('feed cache: empty');
  }

  fetchNews();
  watchPhoneBattery();
});

Pebble.addEventListener('showConfiguration', function () {
  var url = configPage.buildUrl(loadSettings());
  console.log('opening config page (' + url.length + ' bytes)');
  Pebble.openURL(url);
});

Pebble.addEventListener('webviewclosed', function (e) {
  var dict = configPage.parseResponse(e && e.response);
  if (!dict) {
    console.log('config cancelled or unparseable');
    return;
  }
  console.log('config saved: ' + JSON.stringify(dict));
  saveSettings(dict);
  pushSettings();
});

Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload;
  if (!p) return;

  if (p['REQUEST_NEWS']) {
    console.log('watch requested news');
    fetchNews();
  }

  if (p['REQUEST_SETTINGS']) {
    console.log('watch requested settings');
    pushSettings();
  }

  // The watch asks on its own start and whenever Bluetooth comes back, which is
  // the point where a reading pushed during the drop was lost.
  if (p['QUERY_PHONE_BATT']) {
    console.log('watch queried the phone battery');
    if (phoneBattSupported === false) {
      sendPhoneBattUnsupported();
    } else {
      sendPhoneBatt();
    }
  }

  if (p['REQUEST_IMAGE'] !== undefined) {
    var idx = p['REQUEST_IMAGE'];
    console.log('watch requested image ' + idx);
    if (idx >= 0 && idx < feed.length) {
      sendImageFor(idx, feed[idx]);
    } else {
      // Feed not in yet (or the watch is ahead of it) — answer after fetchNews.
      pendingImage = idx;
    }
  }
});
