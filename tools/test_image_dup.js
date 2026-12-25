/**
 * Regression test for the "two streams for one headline" failure.
 *
 * A slow phone (fetch latency plus a chunk-at-a-time BLE link) makes the watch
 * decide the transfer has stalled and ask again. The phone used to answer both:
 * the two chunk streams interleaved their sequence numbers (measured:
 * 0,1,2,3,4,0,5,1,6,...) and the watch's sequence check threw the picture away.
 * Three attempts later the block settled on 暂无图 and stayed there until the
 * carousel came back round.
 *
 * The phone now keeps one stream per headline and restarts it on a chunk
 * boundary. This asserts what the watch sees: every run of chunks is contiguous
 * from seq 0, and the last run is complete — never `0,1,2,3,4,0,5,...`.
 *
 * Usage:
 *   node tools/test_image_dup.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const vm = require('vm');

const PKJS = path.join(__dirname, '..', 'src', 'pkjs');
const src = fs.readFileSync(path.join(PKJS, 'index.js'), 'utf8');
const CHUNKS = 7;

function get(url, cb) {
  https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(res.statusCode, Buffer.concat(chunks)));
  }).on('error', () => cb(0, null));
}

const sent = [];
const handlers = {};

class XHR {
  constructor() { this.headers = {}; this.status = 0; this.response = null; this.responseText = ''; }
  open(m, u) { this.method = m; this.url = u; }
  setRequestHeader(k, v) { this.headers[k] = v; }
  overrideMimeType() {}
  send() {
    // A phone that is slow to produce the picture, as during doze.
    setTimeout(() => get(this.url, (status, buf) => {
      this.status = status;
      this.responseText = buf.toString('utf8');
      this.response = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
      if (this.onload) this.onload();
    }), 1000);
  }
}

const sandbox = {
  console, JSON, Math, Date, Uint8Array, Int16Array, setTimeout,
  XMLHttpRequest: XHR,
  localStorage: { getItem() { return null; }, setItem() {} },
  navigator: { userAgent: 'harness' },
  Pebble: {
    addEventListener(n, f) { handlers[n] = f; },
    // A chunk-at-a-time BLE link: an ack takes a moment.
    sendAppMessage(d, ok) { sent.push(d); setTimeout(() => ok && ok(), 300); },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  handlers.ready();
  for (let i = 0; i < 300; i++) {
    if (sent.filter((m) => m.NEWS_TITLE !== undefined).length >= 20) break;
    await sleep(100);
  }
  sent.length = 0;

  // Ask, then ask again while the first transfer is still going — exactly what
  // the watch's stall retry does.
  handlers.appmessage({ payload: { REQUEST_IMAGE: 0 } });
  await sleep(1500);
  handlers.appmessage({ payload: { REQUEST_IMAGE: 0 } });

  // Wait until a complete run has gone out.
  for (let i = 0; i < 300; i++) {
    const seqs = sent.filter((m) => m.IMG_MODE !== undefined).map((m) => m.IMG_SEQ);
    if (seqs.length >= CHUNKS && seqs.slice(-CHUNKS).join(',') ===
        [0, 1, 2, 3, 4, 5, 6].join(',')) break;
    await sleep(100);
  }

  const seqs = sent.filter((m) => m.IMG_MODE !== undefined).map((m) => m.IMG_SEQ);
  console.log('sequence numbers as the watch sees them: ' + seqs.join(','));

  // Every run must start at 0 and step by one; a run that restarts at 0 after a
  // partial run is the supported pattern (the watch has reset by then).
  let runs = [];
  let cur = null;
  let ok = true;
  for (const s of seqs) {
    if (s === 0) { cur = [0]; runs.push(cur); continue; }
    if (!cur) { ok = false; break; }
    if (s !== cur[cur.length - 1] + 1) { ok = false; break; }
    cur.push(s);
  }
  const complete = runs.length > 0 &&
    runs[runs.length - 1].length === CHUNKS;
  const noneInterleaved = ok;

  console.log('runs: ' + runs.map((r) => r.join('')).join(' | '));
  if (!noneInterleaved) {
    console.log('FAIL: sequence numbers are not contiguous within a run');
    process.exitCode = 1;
  } else if (!complete) {
    console.log('FAIL: the last run did not deliver all ' + CHUNKS + ' chunks');
    process.exitCode = 1;
  } else {
    console.log('PASS: one stream at a time, last run complete');
  }
})().catch((e) => { console.error(e); process.exit(1); });
