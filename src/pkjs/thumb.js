/**
 * Thumbnail pipeline for the Mondrian News watchface (phone side).
 *
 * Runs in PebbleKit JS on the phone. The watch firmware has no JPEG decoder
 * (PebbleOS ships uPNG only), so the phone must decode the news photo and hand
 * over plain pixels.
 *
 * Steps:
 *   1. boxDownscale()  — area-average down to the block we actually draw.
 *   2. quantize()      — map to Pebble's 64-colour palette, which is exactly
 *      the 4x4x4 RGB cube (2 bits per channel, GColor8 byte = 0b11RRGGBB).
 *
 * Decoding itself lives in jpegdec.js / pngdec.js; both produce RGBA which
 * rgbaToThumb() below turns into the packed form the watch expects.
 *
 * 3DM's thumbnails are already small (15-30 KB), so no resize service is used
 * and the images are fetched exactly as served.
 */

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/**
 * Area-average resize. Each destination pixel is the mean of the source
 * rectangle it covers, which avoids the aliasing a nearest-neighbour
 * downscale would introduce on a photo.
 */
function boxDownscale(rgb, sw, sh, dw, dh) {
  var out = new Uint8Array(dw * dh * 3);

  for (var dy = 0; dy < dh; dy++) {
    var y0 = Math.floor((dy * sh) / dh);
    var y1 = Math.max(y0 + 1, Math.floor(((dy + 1) * sh) / dh));

    for (var dx = 0; dx < dw; dx++) {
      var x0 = Math.floor((dx * sw) / dw);
      var x1 = Math.max(x0 + 1, Math.floor(((dx + 1) * sw) / dw));

      var r = 0, g = 0, b = 0, n = 0;
      for (var y = y0; y < y1 && y < sh; y++) {
        var row = y * sw;
        for (var x = x0; x < x1 && x < sw; x++) {
          var i = (row + x) * 3;
          r += rgb[i];
          g += rgb[i + 1];
          b += rgb[i + 2];
          n++;
        }
      }
      if (n === 0) n = 1;

      var o = (dy * dw + dx) * 3;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

// Pebble's 64 colours are the 4x4x4 RGB cube: each channel is one of
// {0, 85, 170, 255}. Quantising is therefore just nearest-of-4 per channel.
var LEVELS = [0, 85, 170, 255];
var OPAQUE = 0xc0; // alpha bits of a GColor8

function nearestLevel(v) {
  if (v < 43) return 0;    // midway between 0 and 85
  if (v < 128) return 1;   // midway between 85 and 170
  if (v < 213) return 2;   // midway between 170 and 255
  return 3;
}

function packGColor(r, g, b) {
  return OPAQUE | (r << 4) | (g << 2) | b;
}

/**
 * Floyd-Steinberg error diffusion into the 4x4x4 cube.
 *
 * Plain nearest-colour rounding flattens photographic gradients into visible
 * bands; diffusing the error keeps the thumbnail legible at this size.
 */
function quantize(rgb, w, h) {
  var out = new Uint8Array(w * h);

  // Work in signed 16-bit so diffused error can push values out of 0..255.
  var buf = new Int16Array(w * h * 3);
  for (var i = 0; i < rgb.length; i++) buf[i] = rgb[i];

  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var o = (y * w + x) * 3;

      var r = nearestLevel(clamp256(buf[o]));
      var g = nearestLevel(clamp256(buf[o + 1]));
      var b = nearestLevel(clamp256(buf[o + 2]));

      out[y * w + x] = packGColor(r, g, b);

      var er = buf[o] - LEVELS[r];
      var eg = buf[o + 1] - LEVELS[g];
      var eb = buf[o + 2] - LEVELS[b];

      diffuse(buf, w, h, x + 1, y, er, eg, eb, 7 / 16);
      diffuse(buf, w, h, x - 1, y + 1, er, eg, eb, 3 / 16);
      diffuse(buf, w, h, x, y + 1, er, eg, eb, 5 / 16);
      diffuse(buf, w, h, x + 1, y + 1, er, eg, eb, 1 / 16);
    }
  }
  return out;
}

function clamp256(v) {
  return v < 0 ? 0 : (v > 255 ? 255 : v);
}

function diffuse(buf, w, h, x, y, er, eg, eb, f) {
  if (x < 0 || x >= w || y < 0 || y >= h) return;
  var o = (y * w + x) * 3;
  buf[o] += er * f;
  buf[o + 1] += eg * f;
  buf[o + 2] += eb * f;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Downscale and quantise decoded RGBA pixels into a packed GColor8 thumbnail.
 *
 * @param {{width:number,height:number,data:Uint8Array}} img  RGBA source
 * @param {number} outW  display width  (must be a multiple of 4)
 * @param {number} outH  display height
 * @returns {{pixels: Uint8Array, width: number, height: number}|null}
 */
function rgbaToThumb(img, outW, outH) {
  if (!img || !img.width || !img.height || !img.data) return null;

  // Drop alpha into a tightly packed RGB buffer.
  var rgba = img.data;
  var rgb = new Uint8Array(img.width * img.height * 3);
  for (var i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }

  // Scale to fit the box rather than to fill it: boxDownscale maps source
  // rectangle onto destination rectangle, so calling it with a differently
  // shaped target would stretch the photo. The 3DM thumbnails are 196x118 and
  // the block is 104x63, which match closely, but not every source does.
  var scale = Math.min(outW / img.width, outH / img.height);
  var fitW = Math.max(1, Math.round(img.width * scale));
  var fitH = Math.max(1, Math.round(img.height * scale));

  var fitted = (fitW === img.width && fitH === img.height)
    ? rgb
    : boxDownscale(rgb, img.width, img.height, fitW, fitH);

  // Centre it in the box. The canvas starts at zero, i.e. black, so any slack
  // reads as a dark photo border instead of a hole in the layout.
  var canvas = new Uint8Array(outW * outH * 3);
  var offX = ((outW - fitW) / 2) | 0;
  var offY = ((outH - fitH) / 2) | 0;

  for (var y = 0; y < fitH; y++) {
    var dy = y + offY;
    if (dy < 0 || dy >= outH) continue;
    for (var x = 0; x < fitW; x++) {
      var dx = x + offX;
      if (dx < 0 || dx >= outW) continue;
      var so = (y * fitW + x) * 3;
      var dobj = (dy * outW + dx) * 3;
      canvas[dobj] = fitted[so];
      canvas[dobj + 1] = fitted[so + 1];
      canvas[dobj + 2] = fitted[so + 2];
    }
  }

  return {
    pixels: quantize(canvas, outW, outH),
    width: outW,
    height: outH
  };
}

/**
 * Decode a JPEG buffer into a packed GColor8 thumbnail.
 *
 * @param {Uint8Array} jpegBytes  resized JPEG from the CDN
 * @param {number} outW           display width  (must be a multiple of 4)
 * @param {number} outH           display height
 * @param {function} decodeJpeg   (bytes) -> {width, height, data} RGBA
 * @returns {{pixels: Uint8Array, width: number, height: number}|null}
 */
function makeThumb(jpegBytes, outW, outH, decodeJpeg) {
  return rgbaToThumb(decodeJpeg(jpegBytes), outW, outH);
}

// Exported for both the watch bundle (webpack) and the Node test harness.
module.exports = {
  boxDownscale: boxDownscale,
  quantize: quantize,
  rgbaToThumb: rgbaToThumb,
  makeThumb: makeThumb,
  LEVELS: LEVELS,
  packGColor: packGColor
};
