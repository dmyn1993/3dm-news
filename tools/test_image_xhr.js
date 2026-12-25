/**
 * Drive src/pkjs/index.js against two XHR engines and check the photo arrives.
 *
 *   good  responseType=arraybuffer is honoured — the working path
 *   text  the engine ignores responseType and hands the body back decoded as
 *         UTF-8. Every byte above 0x7f is then mangled, so a JPEG cannot be
 *         decoded and the face shows no picture at all, while the headlines
 *         (real text) keep working. That is the shape of the "no photos any
 *         more" report, and it is also the bug the Blob retry in xhrBinary()
 *         exists for.
 *
 * Both modes must produce 7 chunks and 9408 bytes of pixels — the same count
 * the watch's reassembly expects (IMG_W * IMG_H). The bytes come from the live
 * feed, so this needs a network, like probe_feed.js.
 *
 * Usage:
 *   node tools/test_image_xhr.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const vm = require('vm');

const PKJS = path.join(__dirname, '..', 'src', 'pkjs');
const src = fs.readFileSync(path.join(PKJS, 'index.js'), 'utf8');

function realGet(url, cb) {
  https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } },
    (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(res.statusCode, Buffer.concat(chunks)));
    }).on('error', () => cb(0, null));
}

function run(mode) {
  return new Promise((resolve, reject) => {
    const sent = [];
    const handlers = {};

    class XHR {
      constructor() { this.headers = {}; this.status = 0; this.response = null; this.responseText = ''; }
      open(m, u) { this.method = m; this.url = u; }
      setRequestHeader(k, v) { this.headers[k] = v; }
      overrideMimeType() {}
      send() {
        realGet(this.url, (status, buf) => {
          this.status = status;
          this.responseText = buf.toString('utf8');
          if (this.responseType === 'blob') {
            this.response = { blob: true, buf };
          } else if (mode === 'text') {
            // What a text-decoding engine produces: UTF-8 round trip of bytes.
            const mangled = Buffer.from(buf.toString('utf8'), 'utf8');
            this.response = new Uint8Array(mangled);
          } else {
            this.response = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
          }
          if (this.onload) this.onload();
        });
      }
    }

    class Reader {
      readAsArrayBuffer(blob) {
        setImmediate(() => {
          const b = blob.buf;
          this.result = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
          if (this.onload) this.onload();
        });
      }
    }

    const sandbox = {
      console, JSON, Math, Date, Uint8Array, Int16Array, setTimeout, setImmediate,
      XMLHttpRequest: XHR, FileReader: Reader,
      localStorage: { getItem() { return null; }, setItem() {} },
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

    const wait = (fn, next) => {
      let n = 0;
      const tick = () => {
        if (fn()) return next();
        if (++n > 400) return reject(new Error('timeout in mode ' + mode));
        setTimeout(tick, 50);
      };
      tick();
    };

    wait(() => sent.filter((m) => m.NEWS_TITLE !== undefined).length >= 20, () => {
      sent.length = 0;
      handlers.appmessage({ payload: { REQUEST_IMAGE: 0 } });
      wait(() => sent.some((m) => m.IMG_TOTAL !== undefined &&
        m.IMG_SEQ === m.IMG_TOTAL - 1), () => {
        const chunks = sent.filter((m) => m.IMG_MODE !== undefined);
        const bytes = chunks.reduce((n, c) => n + (c.IMG_DATA ? c.IMG_DATA.length : 0), 0);
        resolve({ mode, chunks: chunks.length, bytes, mode0: chunks[0] && chunks[0].IMG_MODE });
      });
    });
  });
}

(async () => {
  for (const mode of ['good', 'text']) {
    const r = await run(mode);
    const ok = r.chunks === 7 && r.bytes === 9408 && r.mode0 === 0;
    console.log(r.mode + ': chunks=' + r.chunks + ' bytes=' + r.bytes +
      ' mode=' + r.mode0 + ' -> ' + (ok ? 'PASS' : 'FAIL'));
    if (!ok) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exit(1); });
