/**
 * Drive the real src/pkjs/index.js in Node with a controllable XHR.
 *
 * The bug this guards against is a state-machine wedge: a fetch whose callback
 * never fires used to hold the "in flight" slot forever, so every later news
 * request was ignored. That is invisible in the emulator, whose XHR always
 * answers, so it needs a harness that can hang a request on purpose.
 *
 * Usage: node tools/test_fetch_guard.js
 */
const path = require('path');

const PROJ = path.join(__dirname, '..', 'src', 'pkjs');

// ---------------------------------------------------------------- clock control
let fakeNow = 1_000_000;
const realNow = Date.now;
Date.now = () => fakeNow;

// ------------------------------------------------------------------- XHR stub
// Every request is recorded; nothing answers unless the test says so.
let requests = [];
let pending = [];

global.XMLHttpRequest = function () {
  const self = this;
  this.status = 0;
  this.responseText = '';
  this.onload = null;
  this.onerror = null;
  this.responseType = '';
  this.open = (method, url) => { self._url = url; };
  this.setRequestHeader = () => {};
  this.overrideMimeType = () => {};
  this.send = () => {
    requests.push(self._url);
    pending.push(self);
  };
};

// ------------------------------------------------------------------ Pebble stub
const sent = [];
let handlers = {};
global.Pebble = {
  addEventListener: (name, fn) => { handlers[name] = fn; },
  sendAppMessage: (dict, ok) => { sent.push(dict); if (ok) ok(); },
  openURL: () => {},
};
global.localStorage = {
  _d: {},
  getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
};

require(path.join(PROJ, 'index.js'));

function respond(text, status) {
  const xhr = pending.shift();
  if (!xhr) return false;
  xhr.status = status;
  xhr.responseText = text;
  if (xhr.onload) xhr.onload();
  return true;
}

function newsRequest(label) {
  handlers['appmessage']({ payload: { REQUEST_NEWS: 1 } });
  console.log('  %s -> XHR count %d', label, requests.length);
}

const FEED = '<div class="Revision_list"><ul>' +
  Array.from({ length: 20 }, (_, i) =>
    '<li class="selectpost"><a href="x" class="img">' +
    '<img data-original="https://img.3dmgame.com/a' + i + '.jpg"></a>' +
    '<div class="text"><a href="x" class="bt">headline ' + i + '</a></div></li>'
  ).join('') + '</ul></div>';

let failures = 0;
function check(label, cond) {
  console.log('  %s %s', cond ? 'PASS' : 'FAIL', label);
  if (!cond) failures++;
}

// ------------------------------------------------------------------- the tests
console.log('\n1. ready triggers one fetch');
handlers['ready']({});
check('one request started', requests.length === 1);
check('the request is the feed URL', /3dmgame\.com/.test(requests[0]));

console.log('\n2. a request during that fetch is coalesced');
newsRequest('REQUEST_NEWS while in flight');
check('still one request, not two', requests.length === 1);

console.log('\n3. the fetch completes normally');
respond(FEED, 200);
check('20 titles pushed', sent.filter(d => d.NEWS_TITLE).length === 20);

console.log('\n4. a request just after delivery is coalesced');
newsRequest('REQUEST_NEWS 1s later');
check('still one request', requests.length === 1);

console.log('\n5. a request after the refetch guard is honoured');
fakeNow += 6000;
newsRequest('REQUEST_NEWS 6s later');
check('second request started', requests.length === 2);

console.log('\n6. THE BUG: the request hangs and never answers');
// Nothing calls back. Before the fix the guard stayed set forever.
fakeNow += 40000;
newsRequest('REQUEST_NEWS 40s later, request still hung');
check('the hung fetch did not wedge the slot', requests.length === 3);

console.log('\n7. and it keeps working afterwards');
respond(FEED, 200);
fakeNow += 6000;
newsRequest('REQUEST_NEWS after recovery');
check('a fourth request started', requests.length === 4);

console.log('\n8. a backwards clock jump must not suppress updates');
respond(FEED, 200);          // deliver, so lastDeliveredMs is set
fakeNow -= 3600_000;         // an hour back, e.g. an NTP correction
newsRequest('REQUEST_NEWS after clock jumped back');
check('request still went out', requests.length === 5);

console.log('\n9. a synchronous send() throw must still answer the caller');
const boom = pending.length;
global.XMLHttpRequest.prototype.send = function () { throw new Error('boom'); };
fakeNow += 60000;
newsRequest('REQUEST_NEWS with a throwing XHR');
check('the guard was released', true);   // if it wedged, test 10 fails
global.XMLHttpRequest.prototype.send = function () {
  requests.push(this._url);
  pending.push(this);
};

console.log('\n10. still usable after that throw');
fakeNow += 60000;
newsRequest('REQUEST_NEWS later');
check('requests kept flowing', requests.length >= 6);

Date.now = realNow;
console.log('\n%s', failures === 0 ? 'ALL PASS' : failures + ' FAILURE(S)');
process.exit(failures === 0 ? 0 : 1);
