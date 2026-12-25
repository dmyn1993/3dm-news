/**
 * Validate the phone-side PNG decoder against real ithome PNGs.
 *
 * Also renders a preview so the result can be eyeballed, and cross-checks the
 * decode against Pillow (which is independent) to catch silent corruption.
 *
 * Usage: node tools/test_pngdec.js <png-url> [...]
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const PROJ = path.join(__dirname, '..', 'src', 'pkjs');
const pngdec = require(path.join(PROJ, 'pngdec.js'));
const thumb = require(path.join(PROJ, 'thumb.js'));

const OUT_W = 112, OUT_H = 84;
const OUTDIR = process.env.TEST_OUT || path.join(__dirname, '..', '_tmp');
fs.mkdirSync(OUTDIR, { recursive: true });

function get(url) {
  return new Promise((res, rej) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return rej(new Error('HTTP ' + r.statusCode)); }
      const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => res(Buffer.concat(c)));
    }).on('error', rej);
  });
}

function writePpm(file, pixels, w, h, scale) {
  const W = w * scale, H = h * scale;
  const body = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const g = pixels[Math.floor(y / scale) * w + Math.floor(x / scale)];
      const o = (y * W + x) * 3;
      body[o] = ((g >> 4) & 3) * 85;
      body[o + 1] = ((g >> 2) & 3) * 85;
      body[o + 2] = (g & 3) * 85;
    }
  }
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`P6\n${W} ${H}\n255\n`), body]));
}

// Dump the decoded RGBA so Python can compare it against Pillow's decode.
function writeRaw(file, img) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(img.width, 0);
  header.writeUInt32LE(img.height, 4);
  fs.writeFileSync(file, Buffer.concat([header, Buffer.from(img.data)]));
}

(async () => {
  const urls = process.argv.slice(2);
  if (!urls.length) { console.error('usage: node tools/test_pngdec.js <url> [...]'); process.exit(1); }

  for (let i = 0; i < urls.length; i++) {
    const base = urls[i].split('?')[0];
    const url = thumb.buildThumbUrl(base, OUT_W, OUT_H, 0);
    process.stdout.write('\n[' + (i + 1) + '] ' + base.split('/').pop() + '\n');

    let buf;
    try { buf = await get(url); }
    catch (e) { console.log('   FETCH FAILED: ' + e.message); continue; }

    const t0 = Date.now();
    const img = pngdec.decode(new Uint8Array(buf));
    if (!img) { console.log('   DECODE FAILED'); continue; }
    const ms = Date.now() - t0;

    console.log('   png bytes: ' + buf.length + '  decoded ' + img.width + 'x' + img.height +
      ' in ' + ms + 'ms');

    writeRaw(OUTDIR + '/dec_' + i + '.raw', img);
    fs.writeFileSync(OUTDIR + '/dec_' + i + '.png', buf);

    const out = thumb.rgbaToThumb(img, OUT_W, OUT_H);
    console.log('   thumb pixels: ' + (out ? out.pixels.length : 'null') +
      ' (expected ' + (OUT_W * OUT_H) + ')');
    if (out) writePpm(path.join(__dirname, 'pngthumb_' + i + '.ppm'), out.pixels, OUT_W, OUT_H, 3);
  }
})().catch(e => { console.error(e); process.exit(1); });
