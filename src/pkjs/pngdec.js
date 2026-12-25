/**
 * Minimal PNG decoder for the phone side.
 *
 * Why not let the watch do it? PebbleOS's decoder only accepts PNG8 (indexed
 * palette) — handing it a normal 24-bit PNG fails with:
 *
 *     gbitmap_png.c: Unsupported PNG format, only PNG8 is supported!
 *
 * ithome serves PNGs straight from the CDN, and the CDN's image service refuses
 * `format,jpg`, so a PNG-only article would otherwise have no picture at all.
 * Decoding here keeps every image on the single, already-working path: one
 * GColor8 byte per pixel.
 *
 * Supports the encodings that actually occur on the web: bit depths 1/2/4/8/16
 * for greyscale and palette, 8/16 for RGB and RGBA, adaptive filtering. Adam7
 * interlacing is not supported and returns null, which the caller treats as
 * "no picture".
 *
 * Deflate comes from fflate (vendored, ES5, no dependencies).
 */

var fflate = require('./fflate');

var SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// PNG colour types.
var GRAY = 0;
var RGB = 2;
var PALETTE = 3;
var GRAY_ALPHA = 4;
var RGBA = 6;

function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function channelsFor(colorType) {
  switch (colorType) {
    case GRAY: return 1;
    case RGB: return 3;
    case PALETTE: return 1;
    case GRAY_ALPHA: return 2;
    case RGBA: return 4;
    default: return 0;
  }
}

/**
 * Reverse the per-scanline filters PNG applies before compression.
 * Filters are applied against the previous byte and the byte bpp back, so the
 * reconstruction needs the already-unfiltered output as it goes.
 */
function unfilter(raw, width, height, bpp, bytesPerLine) {
  var out = new Uint8Array(height * bytesPerLine);
  var pos = 0;

  for (var y = 0; y < height; y++) {
    var filter = raw[pos++];
    var rowStart = y * bytesPerLine;
    var prevStart = (y - 1) * bytesPerLine;

    for (var x = 0; x < bytesPerLine; x++) {
      var rawByte = raw[pos++];
      var a = x >= bpp ? out[rowStart + x - bpp] : 0;   // left
      var b = y > 0 ? out[prevStart + x] : 0;           // up
      var c = (x >= bpp && y > 0) ? out[prevStart + x - bpp] : 0; // up-left
      var value;

      switch (filter) {
        case 0: value = rawByte; break;
        case 1: value = rawByte + a; break;
        case 2: value = rawByte + b; break;
        case 3: value = rawByte + ((a + b) >> 1); break;
        case 4: {
          // Paeth predictor
          var p = a + b - c;
          var pa = p > a ? p - a : a - p;
          var pb = p > b ? p - b : b - p;
          var pc = p > c ? p - c : c - p;
          value = rawByte + ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c));
          break;
        }
        default:
          return null; // unknown filter: refuse rather than emit garbage
      }
      out[rowStart + x] = value & 0xff;
    }
  }
  return out;
}

/**
 * Pull one sample (already scaled to 8 bits) out of a scanline.
 * Sub-byte depths pack several pixels per byte, most significant first.
 */
function sampleAt(row, index, depth) {
  if (depth === 8) return row[index];
  if (depth === 16) return row[index * 2];   // keep the high byte
  var perByte = 8 / depth;
  var byteIndex = (index / perByte) | 0;
  var shift = 8 - depth * ((index % perByte) + 1);
  var mask = (1 << depth) - 1;
  var v = (row[byteIndex] >> shift) & mask;
  // Scale the sample up to fill the 0-255 range.
  return Math.round((v * 255) / mask);
}

function decode(bytes) {
  if (!bytes || bytes.length < 8) return null;
  for (var i = 0; i < 8; i++) {
    if (bytes[i] !== SIGNATURE[i]) return null;
  }

  var pos = 8;
  var width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  var palette = null;
  var idat = null;      // concatenated IDAT payloads
  var idatLen = 0;
  var seenIhdr = false;

  while (pos + 8 <= bytes.length) {
    var len = readU32(bytes, pos);
    var type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5],
                                   bytes[pos + 6], bytes[pos + 7]);
    var dataStart = pos + 8;

    if (dataStart + len + 4 > bytes.length) break;  // truncated

    if (type === 'IHDR') {
      width = readU32(bytes, dataStart);
      height = readU32(bytes, dataStart + 4);
      depth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
      seenIhdr = true;
      if (width <= 0 || height <= 0) return null;
      if (interlace !== 0) return null;             // Adam7 unsupported
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataStart + len);
    } else if (type === 'IDAT') {
      if (!idat) {
        idat = new Uint8Array(4096);
      }
      if (idatLen + len > idat.length) {
        var grow = new Uint8Array(Math.max(idat.length * 2, idatLen + len));
        grow.set(idat.subarray(0, idatLen));
        idat = grow;
      }
      idat.set(bytes.subarray(dataStart, dataStart + len), idatLen);
      idatLen += len;
    } else if (type === 'IEND') {
      break;
    }

    pos = dataStart + len + 4;   // skip data + CRC
  }

  if (!seenIhdr || !idat || idatLen === 0) return null;

  var channels = channelsFor(colorType);
  if (!channels) return null;
  if (colorType === PALETTE && !palette) return null;

  // Decompress; a failure here means a corrupt or unsupported stream.
  var raw;
  try {
    raw = fflate.unzlibSync(idat.subarray(0, idatLen));
  } catch (e) {
    return null;
  }

  var bitsPerPixel = channels * depth;
  var bytesPerLine = Math.ceil((width * bitsPerPixel) / 8);
  var bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));

  if (raw.length < height * (bytesPerLine + 1)) return null;

  var lines = unfilter(raw, width, height, bpp, bytesPerLine);
  if (!lines) return null;

  // Expand into RGBA so the rest of the pipeline sees one format.
  var out = new Uint8Array(width * height * 4);

  for (var y = 0; y < height; y++) {
    var row = lines.subarray(y * bytesPerLine, (y + 1) * bytesPerLine);

    for (var x = 0; x < width; x++) {
      var o = (y * width + x) * 4;

      if (colorType === PALETTE) {
        var pi = sampleAt(row, x, depth);
        var e = pi * 3;
        if (e + 2 >= palette.length) { out[o + 3] = 255; continue; }
        out[o] = palette[e];
        out[o + 1] = palette[e + 1];
        out[o + 2] = palette[e + 2];
        out[o + 3] = 255;
      } else if (colorType === GRAY) {
        var g = sampleAt(row, x, depth);
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      } else if (colorType === GRAY_ALPHA) {
        var g2 = sampleAt(row, x * 2, depth);
        out[o] = g2; out[o + 1] = g2; out[o + 2] = g2;
        out[o + 3] = sampleAt(row, x * 2 + 1, depth);
      } else if (colorType === RGB) {
        out[o] = sampleAt(row, x * 3, depth);
        out[o + 1] = sampleAt(row, x * 3 + 1, depth);
        out[o + 2] = sampleAt(row, x * 3 + 2, depth);
        out[o + 3] = 255;
      } else { // RGBA
        out[o] = sampleAt(row, x * 4, depth);
        out[o + 1] = sampleAt(row, x * 4 + 1, depth);
        out[o + 2] = sampleAt(row, x * 4 + 2, depth);
        out[o + 3] = sampleAt(row, x * 4 + 3, depth);
      }
    }
  }

  return { width: width, height: height, data: out };
}

module.exports = { decode: decode };
