/**
 * Node harness for the thumbnail pipeline.
 *
 * Fetches real ithome photos through the CDN resize path, runs the same code
 * the phone will run (src/pkjs/thumb.js), and writes an upscaled preview plus
 * the packed byte count.
 *
 * Usage (from a dir with jpeg-js installed, or with NODE_PATH set):
 *   node tools/test_thumb.js <url> [url...]
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const jpeg = require('jpeg-js');

const thumb = require(path.join(__dirname, '..', 'src', 'pkjs', 'thumb.js'));

// Display block we are targeting, and the size we actually request from the
// CDN. Requesting 2x gives boxDownscale real detail to average.
const OUT_W = 120;
const OUT_H = 72;
const REQ_SCALE = 2;

function get(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

// Write a PPM (P6) of the quantised thumbnail, scaled up for inspection.
function writePpm(file, pixels, w, h, scale) {
  const W = w * scale;
  const H = h * scale;
  const header = Buffer.from(`P6\n${W} ${H}\n255\n`, 'ascii');
  const body = Buffer.alloc(W * H * 3);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const g = pixels[Math.floor(y / scale) * w + Math.floor(x / scale)];
      // GColor8: 0b11RRGGBB, 2 bits per channel -> value * 85
      const r = ((g >> 4) & 3) * 85;
      const gr = ((g >> 2) & 3) * 85;
      const b = (g & 3) * 85;
      const o = (y * W + x) * 3;
      body[o] = r;
      body[o + 1] = gr;
      body[o + 2] = b;
    }
  }
  fs.writeFileSync(file, Buffer.concat([header, body]));
}

async function main() {
  const urls = process.argv.slice(2);
  if (!urls.length) {
    console.error('usage: node tools/test_thumb.js <image-url> [...]');
    process.exit(1);
  }

  const outDir = process.argv.includes('--out')
    ? process.argv[process.argv.indexOf('--out') + 1]
    : __dirname;

  for (let i = 0; i < urls.length; i++) {
    const src = urls[i];
    const thumbUrl = thumb.buildThumbUrl(
      src, OUT_W * REQ_SCALE, OUT_H * REQ_SCALE, 85);
    console.log('\n[' + (i + 1) + '] ' + src);
    console.log('    thumb url: ' + thumbUrl);

    let origLen = 0;
    try {
      origLen = (await get(thumb.buildThumbUrl(src, 1200, 800, 85))).length;
    } catch (e) { /* ignore probe failure */ }

    let buf;
    try {
      buf = await get(thumbUrl);
    } catch (e) {
      console.log('    FETCH FAILED: ' + e.message);
      continue;
    }

    const t0 = Date.now();
    const res = thumb.makeThumb(new Uint8Array(buf), OUT_W, OUT_H, function (b) {
      const d = jpeg.decode(b, { useTArray: true, formatAsRGBA: true });
      return { width: d.width, height: d.height, data: d.data };
    });
    const ms = Date.now() - t0;

    if (!res) {
      console.log('    DECODE FAILED');
      continue;
    }

    console.log('    jpeg bytes: ' + buf.length +
      '  (same photo at 1200px: ' + origLen + ' bytes, ' +
      (origLen ? (100 * buf.length / origLen).toFixed(1) : '?') + '%)');
    console.log('    decode+quantise: ' + ms + ' ms');
    console.log('    pixels: ' + res.width + 'x' + res.height +
      ' = ' + res.pixels.length + ' bytes (8-bit)');

    const file = path.join(outDir, 'thumb_' + i + '.ppm');
    writePpm(file, res.pixels, res.width, res.height, 4);
    console.log('    preview: ' + file);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
