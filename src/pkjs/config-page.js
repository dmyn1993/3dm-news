/**
 * Local settings page for 3DM NEWS.
 *
 * The page is a single HTML string that lives inside the app. It is handed to
 * the phone with Pebble.openURL() as a base64 data URI, so nothing is fetched
 * from a server and no third-party configuration library is needed — Clay is a
 * ~300 KB dependency whose npm package cannot even be require()d without a gulp
 * build step, which is a lot of weight and risk for two dropdowns.
 *
 * Saving navigates to pebblejs://close#<url-encoded json>, which PebbleKit JS
 * delivers back as the 'webviewclosed' event.
 *
 * btoa/atob are not available in every PebbleKit JS runtime (pypkjs has
 * neither), so UTF-8 and base64 encoding are done by hand below.
 */

// Keys and choices. index.js imports this table so the page and the app can
// never disagree about what a value means.
var OPTIONS = {
  CAROUSEL_SEC: {
    label: '轮播间隔',
    hint: '每条新闻在表盘上停留的时间。设为关闭则固定显示第一条。',
    values: [
      { v: 0, label: '关闭轮播' },
      { v: 10, label: '10 秒' },
      { v: 20, label: '20 秒' },
      { v: 30, label: '30 秒' },
      { v: 60, label: '1 分钟' },
      { v: 120, label: '2 分钟' }
    ]
  },
  REFRESH_MIN: {
    label: '自动刷新间隔',
    hint: '多久重新抓取一次 3DM 新闻列表，只在白天进行。',
    values: [
      { v: 5, label: '5 分钟' },
      { v: 15, label: '15 分钟' },
      { v: 30, label: '30 分钟' },
      { v: 60, label: '1 小时' },
      { v: 0, label: '关闭自动刷新' }
    ]
  },
  NIGHT_ENABLED: {
    label: '夜间省电',
    hint: '夜间停止自动刷新，并改用下面的夜间轮播速度和图片开关。',
    values: [
      { v: 1, label: '开启' },
      { v: 0, label: '关闭' }
    ]
  },
  NIGHT_PHOTOS: {
    label: '夜间显示图片',
    hint: '关闭后夜间只显示文字（图片位置显示"夜间省电"）。夜间每条新闻的成本' +
          '主要是一张图走蓝牙，所以关掉能省一些；开着则观感更好。仅在上面的' +
          '「夜间省电」开启时生效。',
    values: [
      { v: 1, label: '显示' },
      { v: 0, label: '不显示' }
    ]
  },
  NIGHT_CAROUSEL_SEC: {
    label: '夜间轮播间隔',
    hint: '夜间单独使用的轮播速度。每翻一条都要通过蓝牙传一张图，所以夜里放慢' +
          '是省电的关键；图片本身仍会正常显示。',
    values: [
      { v: 0, label: '跟随白天' },
      { v: 60, label: '1 分钟' },
      { v: 120, label: '2 分钟' },
      { v: 300, label: '5 分钟' },
      { v: 600, label: '10 分钟' },
      { v: 1800, label: '30 分钟' }
    ]
  },
  NIGHT_START: {
    label: '夜间开始',
    hint: '从这个整点开始停止自动刷新，并切换到夜间轮播速度。',
    values: hours([20, 21, 22, 23, 0, 1])
  },
  NIGHT_END: {
    label: '夜间结束',
    hint: '到这个整点恢复正常轮播速度和自动刷新。',
    values: hours([4, 5, 6, 7, 8, 9])
  }
};

function hours(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var h = list[i];
    out.push({ v: h, label: (h < 10 ? '0' : '') + h + ':00' });
  }
  return out;
}

var ORDER = ['CAROUSEL_SEC', 'REFRESH_MIN', 'NIGHT_ENABLED', 'NIGHT_PHOTOS',
             'NIGHT_CAROUSEL_SEC', 'NIGHT_START', 'NIGHT_END'];

function utf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c < 0xd800 || c >= 0xe000) {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    } else {
      // Surrogate pair: combine into one code point.
      var lo = str.charCodeAt(++i);
      var cp = 0x10000 + (((c & 0x3ff) << 10) | (lo & 0x3ff));
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
               0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return out;
}

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(str) {
  var bytes = utf8Bytes(str);
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i];
    var b1 = i + 1 < bytes.length ? bytes[i + 1] : -1;
    var b2 = i + 2 < bytes.length ? bytes[i + 2] : -1;

    out += B64.charAt(b0 >> 2);
    out += B64.charAt(((b0 & 3) << 4) | (b1 < 0 ? 0 : b1 >> 4));
    out += b1 < 0 ? '=' : B64.charAt(((b1 & 15) << 2) | (b2 < 0 ? 0 : b2 >> 6));
    out += b2 < 0 ? '=' : B64.charAt(b2 & 63);
  }
  return out;
}

function selectHtml(key, current) {
  var spec = OPTIONS[key];
  var html = '<label class="row"><span class="k">' + spec.label + '</span>' +
             '<select id="' + key + '">';
  for (var i = 0; i < spec.values.length; i++) {
    var o = spec.values[i];
    html += '<option value="' + o.v + '"' +
            (o.v === current ? ' selected' : '') + '>' + o.label + '</option>';
  }
  html += '</select></label><p class="hint">' + spec.hint + '</p>';
  return html;
}

/**
 * Build the data URI for the settings page, pre-selecting the live values.
 */
function buildUrl(settings) {
  var body = '';
  for (var i = 0; i < ORDER.length; i++) {
    body += selectHtml(ORDER[i], settings[ORDER[i]]);
  }

  var keysJs = JSON.stringify(ORDER);

  var html =
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>3DM NEWS 设置</title><style>' +
    'body{font-family:-apple-system,Roboto,sans-serif;margin:0;padding:18px;' +
    'background:#f2f2f2;color:#111}' +
    'h1{font-size:19px;margin:0 0 4px}' +
    '.sub{color:#666;font-size:13px;margin:0 0 18px}' +
    '.row{display:flex;align-items:center;justify-content:space-between;' +
    'background:#fff;border-left:5px solid #d42a1f;padding:12px;margin:0 0 6px}' +
    '.k{font-size:15px}' +
    'select{font-size:15px;padding:6px;border:1px solid #ccc;background:#fff}' +
    '.hint{color:#777;font-size:12px;margin:0 0 16px;line-height:1.4}' +
    'button{width:100%;padding:14px;font-size:16px;color:#fff;background:#1b4fa0;' +
    'border:0;border-radius:4px;margin-top:8px}' +
    '</style></head><body>' +
    '<h1>3DM NEWS</h1>' +
    '<p class="sub">3DM 游戏新闻表盘</p>' +
    body +
    '<button id="save">保存</button>' +
    '<script>' +
    'var KEYS=' + keysJs + ';' +
    'document.getElementById("save").onclick=function(){' +
    'var o={};for(var i=0;i<KEYS.length;i++){' +
    'o[KEYS[i]]=parseInt(document.getElementById(KEYS[i]).value,10);}' +
    'document.location="pebblejs://close#"+encodeURIComponent(JSON.stringify(o));' +
    '};' +
    '</script></body></html>';

  return 'data:text/html;base64,' + base64(html);
}

/**
 * Parse the 'webviewclosed' response back into a settings object.
 * Returns null when the user backed out without saving.
 */
function parseResponse(response) {
  if (!response) return null;

  var s = String(response);
  var hash = s.indexOf('#');
  if (hash >= 0) s = s.substring(hash + 1);
  if (!s) return null;

  try {
    s = decodeURIComponent(s);
  } catch (e) { /* not encoded; fall through and try as-is */ }

  try {
    return JSON.parse(s);
  } catch (e) {
    return null;
  }
}

module.exports = {
  OPTIONS: OPTIONS,
  ORDER: ORDER,
  buildUrl: buildUrl,
  parseResponse: parseResponse,
  base64: base64
};
