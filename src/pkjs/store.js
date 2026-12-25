/**
 * Persistent caches, on the phone.
 *
 * Everything is keyed by the article's URL, never by its position in the feed.
 * The feed is a rolling window — three new stories at the top push the other
 * seventeen down — so "headline 4" is a different article every refresh, and an
 * index-keyed cache would hand the watch the wrong picture. The URL is the one
 * thing that stays with an article, so it is the key for both the title and the
 * pixels, and a photo is fetched and decoded once per article rather than once
 * per position.
 *
 * Two stores:
 *
 *   mn_feed_v1          the last batch: [{u: link, t: title, i: image url}]
 *   mn_img_v1:<url>     {t: ms, d: base64 of IMG_W*IMG_H GColor8 | null}
 *
 * The value `null` means "this article has no picture we can use" (WebP, a
 * decode the phone cannot do) — worth remembering, because a retry cannot
 * change it. A transient failure is never stored: it must be retried.
 *
 * Nothing here may throw. A WebView can refuse localStorage (private mode,
 * quota), and pypkjs has none at all; the face has to work without a cache.
 */

var FEED_KEY = 'mn_feed_v1';
var IMG_PREFIX = 'mn_img_v1:';

// 9408 bytes of pixels is ~12.5 KB as base64. Thirty entries is a feed and a
// half — enough for a rotation of new stories without letting the store grow
// without bound (or into a quota the WebView will refuse).
var IMG_MAX = 30;

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
var B64_INV = null;

function storage() {
  try {
    return (typeof localStorage !== 'undefined' && localStorage) || null;
  } catch (e) {
    return null;
  }
}

function getItem(key) {
  var s = storage();
  if (!s) return null;
  try {
    return s.getItem(key);
  } catch (e) {
    return null;
  }
}

function setItem(key, value) {
  var s = storage();
  if (!s) return false;
  try {
    s.setItem(key, value);
    return true;
  } catch (e) {
    // Quota, private mode, a WebView that has withdrawn storage: treat as "no
    // cache" rather than breaking the transfer.
    return false;
  }
}

function removeItem(key) {
  var s = storage();
  if (!s) return;
  try {
    s.removeItem(key);
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// base64, byte-wise
//
// btoa/atob are missing in pypkjs and cannot carry arbitrary bytes through
// UTF-16, so the encoding is done by hand. config-page.js has its own encoder
// for UTF-8 *text*; this one is for raw bytes and must not be confused with it.
// ---------------------------------------------------------------------------

function base64Bytes(bytes) {
  var out = '';
  var i = 0;
  var n = bytes.length;

  for (; i + 2 < n; i += 3) {
    var v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] +
           B64[(v >> 6) & 63] + B64[v & 63];
  }
  if (i < n) {
    var rem = n - i;
    var last = bytes[i] << 16;
    if (rem === 2) last |= bytes[i + 1] << 8;
    out += B64[(last >> 18) & 63] + B64[(last >> 12) & 63];
    out += (rem === 2) ? B64[(last >> 6) & 63] : '=';
    out += '=';
  }
  return out;
}

function bytesFromBase64(str) {
  if (!B64_INV) {
    B64_INV = {};
    for (var k = 0; k < B64.length; k++) B64_INV[B64.charAt(k)] = k;
  }

  var len = str.length;
  if (len % 4 !== 0) return null;

  var pad = 0;
  if (len && str.charAt(len - 1) === '=') pad++;
  if (len > 1 && str.charAt(len - 2) === '=') pad++;
  var out = new Uint8Array((len / 4) * 3 - pad);
  var o = 0;

  for (var i = 0; i < len; i += 4) {
    var c0 = B64_INV[str.charAt(i)];
    var c1 = B64_INV[str.charAt(i + 1)];
    var c2 = B64_INV[str.charAt(i + 2)];
    var c3 = B64_INV[str.charAt(i + 3)];
    if (c0 === undefined || c1 === undefined) return null;
    var v = (c0 << 18) | (c1 << 12) |
            ((c2 === undefined ? 0 : c2) << 6) | (c3 === undefined ? 0 : c3);
    if (o < out.length) out[o++] = (v >> 16) & 0xff;
    if (o < out.length) out[o++] = (v >> 8) & 0xff;
    if (o < out.length) out[o++] = v & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The headline list
// ---------------------------------------------------------------------------

/** The last batch this phone saw, or [] when there is none. */
function loadFeed() {
  var raw = getItem(FEED_KEY);
  if (!raw) return [];
  var obj = null;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    return [];
  }
  if (!obj || !obj.items || !obj.items.length) return [];

  // Stored compactly (u/t/i) so the JSON stays small; the rest of the script
  // works with the parser's field names.
  var out = [];
  for (var i = 0; i < obj.items.length; i++) {
    var it = obj.items[i];
    if (!it || !it.t) continue;
    out.push({ title: it.t, img: it.i || '', link: it.u || '' });
  }
  return out;
}

function saveFeed(items) {
  if (!items || !items.length) return;
  var slim = [];
  for (var i = 0; i < items.length && i < 20; i++) {
    var it = items[i];
    if (!it || !it.title) continue;
    slim.push({ u: it.link || '', t: it.title, i: it.img || '' });
  }
  setItem(FEED_KEY, JSON.stringify({ t: Date.now(), items: slim }));
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

/**
 * @return Uint8Array pixels, `null` for "known to have no picture", or
 *         `undefined` when this URL was never stored.
 */
function loadImage(url) {
  if (!url) return undefined;
  var raw = getItem(IMG_PREFIX + url);
  if (raw === null || raw === undefined) return undefined;

  var obj = null;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    removeItem(IMG_PREFIX + url);
    return undefined;
  }
  if (!obj) return undefined;
  if (obj.d === null) return null;

  var bytes = bytesFromBase64(obj.d || '');
  if (!bytes) {
    removeItem(IMG_PREFIX + url);
    return undefined;
  }
  return bytes;
}

/** @param pixels Uint8Array, or null to remember "no picture". */
function saveImage(url, pixels) {
  if (!url) return;
  var d = null;
  if (pixels) {
    d = base64Bytes(pixels);
    if (typeof d !== 'string' || !d.length) return;
  }
  var ok = setItem(IMG_PREFIX + url, JSON.stringify({ t: Date.now(), d: d }));
  if (ok) pruneImages(url);
}

function dropImage(url) {
  if (url) removeItem(IMG_PREFIX + url);
}

/**
 * Keep at most IMG_MAX entries, oldest first — except `keep`, the one just
 * written, which must survive even if the clock is wrong.
 */
function pruneImages(keep) {
  var s = storage();
  if (!s) return;

  var keys = [];
  try {
    for (var i = 0; i < s.length; i++) {
      var k = s.key(i);
      if (k && k.indexOf(IMG_PREFIX) === 0) keys.push(k);
    }
  } catch (e) {
    return;
  }
  if (keys.length <= IMG_MAX) return;

  var entries = [];
  for (var j = 0; j < keys.length; j++) {
    var t = 0;
    try {
      var obj = JSON.parse(s.getItem(keys[j]));
      t = (obj && obj.t) || 0;
    } catch (e) { /* treat as oldest */ }
    entries.push({ k: keys[j], t: t });
  }
  entries.sort(function (a, b) { return a.t - b.t; });

  var over = entries.length - IMG_MAX;
  for (var m = 0; m < entries.length && over > 0; m++) {
    if (entries[m].k === IMG_PREFIX + keep) continue;
    removeItem(entries[m].k);
    over--;
  }
}

module.exports = {
  loadFeed: loadFeed,
  saveFeed: saveFeed,
  loadImage: loadImage,
  saveImage: saveImage,
  dropImage: dropImage,
  // exported for tools/test_image_cache.js
  base64Bytes: base64Bytes,
  bytesFromBase64: bytesFromBase64,
};
