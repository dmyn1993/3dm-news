// Ask the feed the way pkjs does, N times, and report anything that would make
// the watch show 新闻获取失败.
//
// This exists to answer one question when the face reports a failure: is the
// source down, or is the phone? Run it from the same network the phone is on and
// compare. A clean run means the source is fine and the failure was the phone's
// network moving under it; a run full of non-200s means 3DM itself is unhappy.
//
//     node tools/probe_feed.js            # 30 requests, ~1 s apart
//     node tools/probe_feed.js 100 200    # 100 requests, 200 ms apart
//
// Only the status, the item count and the presence of Revision_list are reported,
// because those are exactly the three things the watch's failure notice is
// derived from: status !== 200 || !body, and parseFeed() finding no items.
var https = require('https');

var args = process.argv.slice(2);
var N = parseInt(args[0], 10) || 30;
var GAP_MS = parseInt(args[1], 10) || 700;

function once(cb) {
  var t0 = Date.now();
  var req = https.get({
    host: 'www.3dmgame.com',
    path: '/news/',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
                    'AppleWebKit/537.36 (KHTML, like Gecko) ' +
                    'Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.3dmgame.com/',
      'Accept-Language': 'zh-CN,zh;q=0.9'
    },
    timeout: 15000
  }, function (res) {
    var buf = '';
    res.setEncoding('utf8');
    res.on('data', function (d) { buf += d; });
    res.on('end', function () {
      cb(res.statusCode, buf.length,
         (buf.match(/<li class="selectpost"/g) || []).length,
         Date.now() - t0, /Revision_list/.test(buf));
    });
  });
  req.on('timeout', function () { req.destroy(new Error('timeout')); });
  req.on('error', function (e) { cb(0, 0, 0, Date.now() - t0, false, e.message); });
}

var i = 0, bad = 0, times = [], codes = {};
(function next() {
  if (i >= N) {
    times.sort(function (a, b) { return a - b; });
    console.log('---- done ----');
    console.log('requests: ' + N + '   failures: ' + bad);
    console.log('status codes: ' + JSON.stringify(codes));
    console.log('median ms: ' + times[Math.floor(times.length / 2)] +
                '   max ms: ' + times[times.length - 1]);
    process.exitCode = bad ? 1 : 0;
    return;
  }
  i++;
  once(function (st, len, items, ms, hasList, err) {
    times.push(ms);
    codes[st] = (codes[st] || 0) + 1;
    var ok = (st === 200 && items > 0 && hasList);
    if (!ok) bad++;
    console.log('#' + i + ' status=' + st + ' bytes=' + len +
                ' items=' + items + ' Revision_list=' + hasList +
                ' ' + ms + 'ms' + (err ? ' err=' + err : '') +
                (ok ? '' : '   <<< WOULD FAIL'));
    setTimeout(next, GAP_MS);
  });
})();
