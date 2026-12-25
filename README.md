# 3DM NEWS — a Pebble Time 2 watchface

A watchface for the **Pebble Time 2 (emery, 200×228)** in the style of Piet
Mondrian's grid paintings. It shows a headline from the 3DM news page with the
story's photo, a mini month calendar, the clock, battery, Bluetooth and
Do-Not-Disturb status.

The project directory is still `mondrian-news` and the store UUID is unchanged;
the name on the watch, in the phone's settings list and in the store is
**3DM NEWS**.

![3DM NEWS](store/banner.png)

This is the only document in the project: the design notes, how to build it, how
to debug it on real hardware, and the conventions the next person — or the next
agent — needs to keep it working. It absorbed the old `AGENTS.md`; there is no
separate short version to keep in step.

## What it shows

| Region | Content |
|---|---|
| Status band | Bluetooth rune, Do-Not-Disturb ring, clock (`HH:MM`), **watch** battery bar + `%` |
| News band | Red accent column with the 新闻 label and the `n/20` counter, then the current headline |
| Media band | The story's photo (112×84), with a mini month calendar in a blue block beside it |
| Footer | Status word, and the **phone's** battery beside it |

Headlines advance on the carousel and the feed re-fetches on its own interval;
both are configurable from the phone. A nightly window stops the refresh and slows
the rotation, but keeps showing the news and its photos.

Two batteries, two places, deliberately: the watch's own is a horizontal outline in
the status band, the phone's is a vertical phone-shaped gauge in the footer. See
[the phone's battery](#the-phones-battery).

## Layout

```
y   0 ..  34   status band : BT | DND | clock (white) | battery (yellow)
y  38 .. 102   news band   : red accent column + headline
y 106 .. 190   media band  : photo 112x84 | month calendar (right, blue)
y 194 .. 226   footer band : status word + coloured blocks
```

The accent column is 46px wide so the feed counter fits two digits on each side
("20/20" measures 39px at 14px). That leaves the headline 140px, which at 14px
is ten CJK glyphs per line and four lines — enough for the longest 3DM headline
seen, exactly 40 characters.

The status band is 34px tall so the LECO 32 clock face clears it. Text boxes are
sized from measured font metrics (`tools/measure_text.py`) rather than guesses.

The clock picks its own font size each redraw (`prv_fit_time_font`): LECO's
digits are not all the same width, so a size that fits `22:21` can overflow at
`22:22`.

### The battery gauge

The gauge sits on the yellow block, and that decides its colours. **No tier may
be yellow**: the 21–40% tier used to be, and the bar disappeared at exactly the
charge where reading it starts to matter. On the watch at 36%, the whole interior
measured the same as the block behind it, with nothing but the 1 px outline left.

It has two states rather than three for a related reason. This display renders the
palette's red as `(227,84,98)` and a full orange step away from it as
`(230,110,107)` — twenty levels apart at the pixel level, which is not a
distinction anyone reads at a glance. A third tier cannot be a warmer orange, and
it cannot be the pale yellow, so there is nowhere for it to go:

| State | Colour | Rendered |
|---|---|---|
| charging | `C_BLUE` | `(22,99,141)` |
| 20% or below | `C_RED` | `(227,84,98)` |
| above 20% | `C_CHARGE_OK` | `(94,152,96)` |

The bar's length carries the rest — it is drawn from `(w-4) * pct / 100`, so 80%
fills 12 px of the 16 px interior and 10% fills 1 px. All three states were
checked by measurement, the green one on the watch and the other two through
`pebble emu-battery`.

Green is the one place the face leaves Mondrian's five colours, and it is a
deliberate exception: on a yellow block the palette has nothing left that says
"healthy", and the gauge is an instrument, not part of the painting.

### The phone's battery

The footer used to hold the painting's red/yellow/blue blocks. They now hold the
phone's charge: a phone-shaped outline filled from the bottom, a bolt beside it
when the phone is charging, and the number. It is a *vertical* gauge so it cannot
be confused with the watch's own horizontal one in the status band — two identical
bars on one face would read as the same measurement twice.

The watch cannot read the phone's charge, so the phone pushes it, using the W3C
Battery Status API:

```js
navigator.getBattery().then(function (b) {
  b.addEventListener('levelchange', sendPhoneBatt);
  b.addEventListener('chargingchange', sendPhoneBatt);
  sendPhoneBatt();
});
```

**The event listeners are what make it live.** There is no polling anywhere: the
phone's own gauge moving is what fires the message, so the face follows it with
nothing asking. Verified on the watch — the reading arrived at 46% and moved to
47% on its own while the phone charged.

That leaves only the cases where a push could not have arrived, and those are what
the watch's `QUERY_PHONE_BATT` is for: its own start, and Bluetooth coming back,
since anything pushed during a drop went with the drop. The ask goes through the
same queue-and-retry path as every other request, but that path refuses to
displace a queued refresh — and at startup, when settings and a whole batch of
headlines are in flight, the ask can still be turned away. So the minute tick
re-asks while the reading is still unknown, up to five times two minutes apart.
That is what makes it converge instead of depending on one message landing.

Three states, and they are not the same thing:

| | Shown | When |
|---|---|---|
| unknown | empty glyph, `--` | no reading has arrived yet; the watch keeps asking |
| unsupported | empty glyph, `--` | the phone answered that it cannot report a level; the watch stops asking |
| reading | filled glyph, `NN%` | the normal case |

"Unsupported" is an explicit message (level `-1`) rather than silence, because
silence would leave the watch asking on a timer and then guessing why. The
distinction is real: the emulator's pypkjs has no `navigator.getBattery`, and it
is the one place the second state was exercised.

The empty glyph is deliberate too — a glyph filled to zero would say "0%", which
is a different and much more alarming claim than "I don't know".

### The month block

The blue block beside the photo is a mini month calendar: the whole current
month, Monday first, with today blocked out in red. It replaced a `10月1日` /
`周四` pair, which took the same space to say much less.

Everything about it follows from one number: the block is 78 px wide, so the grid
is 76 px inside the border and each of the seven columns is 10.9 px. That decides
the two faces it uses, and neither is a guess:

| | face | measured |
|---|---|---|
| month heading, column headers | `FONT_CJK_10` | 一二三四五六日 is 70 px at size 10 and **77 px at size 11** — seven full-width characters simply do not fit a 76 px row any wider |
| day numbers | `FONT_DIGIT_08` | a two-digit pair is 10 px at sizes 9 and 10 — edge to edge in a 10.9 px column, which renders a week as one unbroken run of digits — and 8 px at size 8, which leaves a visible gap |

The 8 px day face is the one place on this watchface where legibility is bought
rather than assumed. A rendered frame measures the result: each number takes 6 px
of ink, numbers sit 4–5 px apart while the digits *within* a number sit 2 px
apart, so the eye groups them correctly. Size 8 is the largest face that does
this — a system font is no help, since `GOTHIC_09`'s digits are 5 px wide and two
of them fill a column exactly.

Row height follows the month rather than being fixed: a 5-row month gets 12 px
cells, a 6-row month 10 px, and the grid is centred in whatever is left. Verified
both shapes on the emulator by moving its clock — `pebble emu-set-time` takes Unix
seconds, so any month can be checked:

```bash
pebble emu-set-time --emulator emery \
  $(python3 -c 'import calendar,datetime;print(calendar.timegm(
      datetime.datetime(2026,3,15,12,0,30).timetuple()))')
```

March 2026 is the tightest case for 2026 — the 1st is a Sunday, so it needs all
six rows — and the last row still clears the block's bottom border by 4 px.

The month's shape is derived arithmetically rather than through `mktime()`: the
weekday of the 1st is today's weekday stepped back `tm_mday - 1` days, which is
exact and needs no timezone handling. Leap years are the usual rule.

Numbers are centred in their cell by ink, not by line box: the API reports the
line box, and an 8 px face in a 12 px row would otherwise sit 1 px from the top
and 6 px from the bottom — very visible inside the red today cell. The offset is
computed from the row height using two constants measured off a frame, and the
result was checked the same way (3 px above, 3 px below).

Two layouts were tried and reverted: a two-column list of all twenty headlines
(which left the photo 52×39 and the cells unreadable past seven characters) and a
sketch-driven layout with an info band over a large photo and five stacked cells.
Both are recorded in the commit-less history of this file only as prose, but the
lesson is the same — twenty headlines, a large photo and a full headline do not
coexist on 228px.

## Controls

**There are none.** A watchface is not given the buttons — the system keeps
Up/Down for the timeline and Select for the launcher — and the face is fully
automatic: headlines rotate on the carousel and the feed refreshes on its
interval.

### Remembering the headline

Opening the menu or another app tears the face down, and the headline index lived
only in RAM, so it came back on the newest story every time — the reader was on
headline 5, glanced at the menu, and was back at 1. The index is now written to
persist storage (`PERSIST_KEY_HEADLINE`) when the face is unloaded, and again in
`prv_deinit` in case unload is skipped, and restored as soon as the first batch of
the new session is **complete**. Complete matters: a batch arrives one title at a
time, and jumping at index 0 would flash an empty band until the title for the
saved index landed.

The restored picture is requested by index and answered from the phone's
URL-keyed store, so coming back costs the seven chunks over Bluetooth and no
download:

```
[00:18:41] restored headline 5/20 from the last session
[00:18:41] watch requested image 4
[00:18:41] image 4 cache: stored hit (9408B)      ← no download
[00:18:42] image 4 sent (7 chunks)
```

Written on teardown rather than on every carousel step on purpose: persist
writes go to flash, and a write a minute would be ~1400 a day for a value that
only matters when the face goes away. The cost is that a watch that dies without
unloading (a battery pull) returns to the last app switch rather than to the last
rotation.

This was measured rather than assumed, with tap and click handlers temporarily
wired up to log. On the emulator, `emu-tap` reached the app while `emu-button`
for select/up/down and a long select press produced nothing at all.

Touch was implemented and then removed at the owner's request. For the record,
it needs **two** calls, and getting either wrong leaves it dead:

| Call | Why |
|---|---|
| `app_touch_navigation_enable(true)` | third-party apps are opted out by default and *"stays inert under every pref combination"* without it — `touch_nav_dispatch()` returns before the recognizer manager is fed, so an attached recognizer receives nothing |
| `window_set_touch_bridge_disabled(window, true)` | routes the gesture to `TouchNavRoute_None` so the bridge synthesizes no button clicks, handing the stream to the attached recognizers |

Touches on a watchface are also gated by an "interaction session": they are
inert unless the backlight is on or a wake gesture armed it moments ago, so the
first tap on a dark screen only wakes the watch. The accelerometer service is
left unsubscribed, so nothing at all can wake the watch except its own schedule.

## Settings

Settings live on the phone, in a page that ships inside the app.

```
Pebble → Settings → 3DM NEWS
```

| Setting | Default | Choices |
|---|---|---|
| 轮播间隔 (carousel interval) | 1 min | off, 10s, 20s, 30s, 1min, 2min |
| 自动刷新间隔 (refresh interval) | 30 min | 5, 15, 30, 60 min, off |
| 夜间省电 (night quiet) | on | on / off |
| 夜间显示图片 (night photos) | show | show / hide |
| 夜间轮播间隔 (night rotation) | 5 min | follow daytime, 1, 2, 5, 10, 30 min |
| 夜间开始 (night starts) | 23:00 | 20:00 – 01:00 |
| 夜间结束 (night ends) | 06:00 | 04:00 – 09:00 |

The page is generated from a table in `src/pkjs/config-page.js` and handed to
the phone as a base64 `data:` URI — nothing is fetched from a server, and no
configuration library is used. Saving navigates to
`pebblejs://close#<url-encoded json>`, which arrives back as the
`webviewclosed` event; the values are stored in `localStorage` and pushed to the
watch as `SET_*` messages.

**Why not Clay?** The standard `@rebble/clay` package cannot be `require()`d
without first running its gulp build (`tmp/config-page.html` is generated, not
shipped), and its prebuilt `dist.zip` bundle has unresolved internal requires.
That is a lot of packaging risk and ~300 KB of JavaScript for five dropdowns.
The hand-written page is ~2 KB and round-trips correctly.

Two details worth knowing if you edit it: `btoa`/`atob` are not available in
every PebbleKit JS runtime (pypkjs has neither), so the page does its own UTF-8
and base64 encoding.

> The emulator cannot host this page. pypkjs appends `return_to=...` to the URL
> before opening it in a browser, which corrupts a `data:` URI. Test the page on
> a phone; the settings channel itself was verified on the emulator by pushing
> values directly.

## Debugging on a real watch

Pick the transport in this order, and let `tools/debug_target.py` do it — it
walks the chain and prints the commands for whichever one answered:

```bash
python tools/debug_target.py
```

It exits 0 for usb or wifi and 3 for the emulator, so a script can tell "on the
watch" from "on the emulator".

| | Transport | Needs | Fails when |
|---|---|---|---|
| 1 | **USB over adb** | USB debugging on the phone | nothing, really — this is the only path with no network in it |
| 2 | **Wi-Fi** | phone and PC on one subnet | AP isolation, or the phone on another network |
| 3 | **Emulator** | nothing | never — but see the caveat below |

USB first because the phone's developer server is reached over a forwarded
loopback port, so there is nothing between the two machines to misconfigure.
Wi-Fi is next because it needs no cable, and the emulator is the floor.

**The emulator is a real check of layout and drawing** — same SDK, same renderer,
same font resources the watch loads — and it is what verified the month calendar's
5-row and 6-row shapes. It is *not* a check of timing, power, Bluetooth or
anything that talks to the phone. A change verified only on the emulator has not
been on hardware, and should be described that way.

### The Wi-Fi setup that works: phone hotspot

If the router isolates clients (see below) and that setting cannot be found, a
**phone hotspot** sidesteps it entirely — the phone *is* the access point, so
there is nothing between it and the PC to isolate them:

```
PC (10.41.69.25)  ->  hotspot gateway = the phone (10.41.69.55)  ->  watch
```

Then, from the repo root:

```bash
pebble ping --phone 10.41.69.55:9000        # Pong! means the link is up
pebble install --phone 10.41.69.55:9000 --logs mondrian-news.pbw
```

Find the gateway with `ipconfig`: it is the phone, and it is the address to use.
The IP the phone's own settings shows may be its *cellular* address instead —
that is a different interface and the wrong one to connect to.

One behaviour worth knowing, because it looks like a broken stream: **a watchface
only logs on events**, so at night — a 10-minute rotation and no refresh — a
`pebble logs` session can legitimately print nothing for many minutes. `install
--logs` always shows something, because starting up is an event.

### What actually blocks the LAN path: client isolation

Measured on the real setup, and worth knowing before chasing anything else:

```
phone:  SSID "Xiaomi_3250", IP 192.168.31.166          (on Wi-Fi, same /24 as the PC)
phone -> https://www.3dmgame.com/news/  ->  200 in 0.87s     (its internet is fine)
PC    -> 192.168.31.166                 ->  no ARP entry, every port times out
```

Both devices are on `192.168.31.x`, both have working internet, and neither can
reach the other. That is **AP/client isolation** on the router, and it makes the
entire Wi-Fi path — scanning, the LAN developer connection, and the relay — a dead
end. It is not a WSL problem, and moving the connection to Windows does not help,
because the last hop is blocked by the router rather than by WSL's NAT.

**Use USB.** `adb` reaches the phone regardless, and `pebble logs --adb` both
starts the developer connection and port-forwards over the cable:

```bash
pebble logs --adb
pebble install --adb --logs mondrian-news.pbw     # install and follow the startup
```

For wireless debugging, turn off client isolation for the band in the router's
wireless settings and the LAN path starts working.

Two things about that connection: **`DevConnectionServer.start()` stops the
existing server before starting another**, so any second `pebble` command —
including `send-app-message` — tears down a log stream that is already running;
run one at a time. And a watchface only logs on events, so a quiet stream is
normal, not a broken one.

### Then: the app setting that stops everything

Before any of the networking below matters, the phone app has to be listening.
Its developer connection is **off by default**:

> **Settings → Connectivity → "Use LAN developer connection"**
> *"Allow connecting to developer connection over LAN, this is not secure and
> should only be used on trusted networks"*

`LibPebbleConfig.lanDevConnection` defaults to `false`, so until that is turned on
the app never binds port 9000, and **nothing on the network can find the phone at
all** — no scan, no relay, no direct connection. This is the usual reason a
connection "just does not work", and it is invisible from the PC side: the
symptom is simply that no host answers.

### The simplest path: logs from Windows

`pebble logs` needs no compiler — only the Python tool and a WebSocket — so it
runs happily on the Windows Python that already has pebble-tool installed. That
takes WSL out of the path completely, and with it the NAT question:

```bash
python tools/watch_logs.py              # find the phone, then stream its logs
python tools/watch_logs.py 192.168.31.166
python tools/watch_logs.py --out logs.txt
```

It scans for **tcp/9000** rather than pinging — a phone answers ARP and TCP while
dropping ICMP, so a ping sweep reports it absent when it is right there. If
nothing answers it prints the app setting above, because that is nearly always
what it means.

Building still happens in WSL; only log streaming moves to Windows.

### If the phone is Android and can be plugged in

This is the most reliable path, and the one the day-long stall was diagnosed
over. Forward the phone's developer port over USB with adb, then point the Windows
`pebble` at the forwarded socket — no Wi-Fi, no app setting, no relay:

```bash
adb forward tcp:9000 tcp:9000
pebble ping  --phone 127.0.0.1:9000        # expect: Pong!
pebble logs  --phone 127.0.0.1:9000
pebble install --phone 127.0.0.1:9000 --logs mondrian-news.pbw
```

Requires USB debugging enabled on the phone. Windows has adb at
`%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe` — plain `adb` on PATH is
enough. `pebble logs --adb` also works and sets the connection up for you, but
needs the tool to find the adb binary, which the two-step form above avoids.

**Run one `pebble` command at a time.** Starting a command stops the phone's
developer server first, so a second one kills any log stream already running —
including a `send-app-message` fired while you are watching logs.

`pebble install --logs` is the reliable entry point even when `logs` alone looks
dead: a watchface only logs when something happens, so a quiet capture is normal
and says nothing about the link. `install` always produces the startup lines.

And when you do want to see the face itself rather than infer it from logs:

```bash
pebble screenshot --phone 127.0.0.1:9000 face.png
```

### If you would rather use the WSL tool

The relay still exists for that (see below) — WSL talks to the Windows host, and
Windows makes the LAN connection. Verified end to end with the real CLI.

### The relay, for the WSL-side SDK


WSL2 sits behind a NAT — its own subnet is `172.20.0.0/20`, and LAN traffic is
translated through the Windows host. That makes the WSL side depend on how the
host routes to the phone, and a phone is on the far side of that translation.
`tools/phone_relay.py` removes the dependency:

```
pebble (WSL)  ->  ws://172.20.0.1:19000/  ->  [relay on Windows]  ->  phone:9000
                   (the WSL gateway,                       (plain LAN,
                    always reachable)                       where Windows works)
```

**1. Find the phone** (on Windows, from the repo root):

```bash
python tools/find_phone.py              # scans 192.168.31.0/24 for tcp/9000
python tools/find_phone.py 192.168.1    # another subnet
```

It probes **port 9000**, not ping, on purpose: a phone answers ARP and TCP while
dropping ICMP, so a ping sweep reports it absent when it is right there. The port
is the app's own — `DevConnectionLANServer` in the mobile app source listens on
`0.0.0.0:9000`.

**2. Start the relay** (on Windows; keep it running):

```bash
python tools/phone_relay.py <phone-ip>:9000 --listen 19000
```

**3. Point the SDK at the relay** (in WSL):

```bash
pebble logs --phone 172.20.0.1:19000
```

`172.20.0.1` is the WSL default gateway, i.e. the Windows host; get it with
`ip route | awk '/^default/ {print $3}'`. Everything else — `pebble install`,
`pebble ping`, `pebble screenshot` — takes the same `--phone` address, and the
`--phone` flag accepts `ip:port`, so no config change is needed on either side.

The relay is a plain TCP forward with no protocol knowledge, and the whole path
was verified with the real CLI: `pebble logs --phone 172.20.0.1:19000` through a
stand-in target produced the expected
`GET / HTTP/1.1

Upgrade: websocket

Host: 172.20.0.1:19000` on the far side.

> An alternative is mirrored networking — `networkingMode=mirrored` in
> `%UserProfile%\.wslconfig` gives WSL the host's interfaces directly — but that
> edits machine-wide config and needs a WSL restart, so the relay is the default
> here.

## Keeping the requests alive

A long-running face has to keep asking the phone for things, and for a while it
did not. The symptom was that after a day or more the news stopped updating and
the band sat on 新闻获取失败. Two separate faults in the request path caused it.

**Requests were dropped silently.** `app_message_outbox_begin()` fails while an
earlier send is still in flight, and the code returned without retrying, so the
request simply vanished. That is invisible on the watch but expensive, because
`prv_start_refresh()` had already reset the countdown — a lost news request cost
a whole *interval*, thirty minutes in normal use, not thirty seconds. Over a day
some refreshes never happened at all, and any transient HTTP error on the ones
that did would sit on screen being skipped over and over.

Instrumented over four minutes at a 10-second carousel and a one-minute refresh:

| | before | after |
|---|---|---|
| news requests that never went out | 1 in 5 | 0 |
| image requests that never went out | 24 in 53 | 0 |

`prv_request()` now parks a request in a one-slot queue and retries it every
second for up to six seconds when the outbox is busy. A queued news request is
never displaced by a photo request, and the refresh countdown restarts only once
the message has really gone out.

**Photos were requested twice per step.** The carousel callback asked for the new
photo and then, in the same tick, its stall-retry block asked again; and at launch
the settings push asked for photo 0 and then the arriving headline asked again
while the first transfer was still running. The phone answered both, the two
chunk streams interleaved, the sequence check threw the photo away, and an
`APP_MSG_BUSY` inbox drop followed. Six aborted transfers in four minutes.

`prv_show_index()` now no-ops when the photo is already on screen *or already on
its way*, and the stall retry moved to its own timer that only re-asks when no
chunk has arrived during the window — a slow transfer is left alone. The inbox
also grew from 2048 to 4096, which had held barely one 1400-byte chunk.

| | before | after |
|---|---|---|
| aborted transfers | 6 in 4 min | **0** |
| inbox drops | 1 in 4 min | **0** |

**And a third, introduced by the fix for the first two.** Coalescing duplicate
fetches used a plain `fetchInFlight` boolean, cleared only inside the XHR
callbacks. The phone's HTTP client configures **no timeout of its own** (the
mobile app builds its Ktor client with no timeout plugin), so a connection that
stalls without erroring never calls back — the flag stayed set for the life of
the JS context, every later request was dismissed as a duplicate, and the watch
sat on the last message it had received. That reproduces the reported symptom
exactly: one transient failure, then silence forever.

The slot is now a **deadline** (`fetchBusyUntil = now + 25s`) rather than a flag,
so it expires whether or not anything ever answers, and `xhrText()` calls back on
every path including a synchronous throw. `tools/test_fetch_guard.js` drives the
real `index.js` in Node with a controllable XHR — including one that never
answers — and asserts the slot is released; it is the only way to test this, since
the emulator's XHR always replies.

**Also:** a request that cannot be delivered is retried for ~20 s rather than 6.
Six was measured giving up at the very moment pkjs announced itself ready after a
restart, and giving up costs a whole interval.

The two fetch-failure kinds now send different messages, so a future report says
which one happened: 新闻获取失败 for a network/HTTP failure, 页面解析失败 when the
page downloaded but no longer matches the parser.

**One more, found while measuring:** launching the face fetched the feed twice —
once from this script's own `ready` handler and once from the watch's opening
`REQUEST_NEWS`, which is often queued behind the settings push and so lands after
the first fetch has finished. Forty titles were pushed where twenty would do.
`fetchNews()` now ignores a request that arrives within five seconds of a
delivered feed, and ignores one that arrives while a fetch is in flight.

### The day-long stall, diagnosed from the device

It came back, and this time the logs were good enough to finish the job. The face
read `1/1` and 新闻获取失败 again after about twenty hours of running.

The decisive clue was a count, not a message. `pkjs/index.js` logs
`watch requested news` **before** calling `fetchNews()`, so that line appears for
every request that arrives no matter how the fetch then behaves. Over seventy
minutes of captured logcat and `pebble logs` there were zero of them, while the
carousel kept stepping every sixty seconds and every photo request was answered.
So the watch was not asking. An earlier failure had set the countdown past its
threshold, which makes the face retry **every minute** — seventy silent minutes
meant seventy requests that were never sent.

Three faults behind it, all real, all fixed:

**The photo stall timer was created twice on the retry path.** `prv_img_retry_cb()`
called `prv_request_image()`, which armed the timer, and then armed a second one
itself and overwrote the stored handle. The first timer kept running with nothing
able to cancel it, two callbacks arrived for one stall, and each could arm another
pair. `prv_img_retry_arm()` is now the only place the timer is created, so exactly
one is ever pending and the handle always names it.

**Every `app_timer_register()` return value was discarded.** That call returns
`NULL` when the timer pool is full, and `prv_start_refresh()` depended on a
fire-and-forget 20-second timer to release `s_refreshing`. A refresh that set the
latch and then failed to get its timer would never release it: `prv_start_refresh()`
returns at the guard forever, and the face stops refreshing for the rest of its
life. No error, no notice — just news that stops changing, which reads exactly like
a dead source.

The latch is now released from two places: the app timer (fast, and it logs if it
could not be created) and a **watchdog on the minute tick**. The minute tick is a
service callback rather than an app timer, so it cannot be lost, and it is the
thing that actually keeps the state machine honest:

```c
if (!s_refreshing && s_req_key != MESSAGE_KEY_REQUEST_NEWS) {
  s_refresh_watchdog = 0;
} else if (++s_refresh_watchdog >= REFRESH_STALL_MIN) {   // 3 minutes
  APP_LOG(APP_LOG_LEVEL_WARNING, "refresh stalled %d min ...");
  s_refreshing = false;
  if (s_req_key == MESSAGE_KEY_REQUEST_NEWS) s_req_key = 0;
  s_refresh_watchdog = 0;
}
```

**Neither XHR had a timeout.** `XMLHttpRequest.timeout` defaults to `0`, meaning
"no timeout", and the phone engines set nothing of their own — which is the same
root cause as the `fetchInFlight` wedge above, reached from the other side. A
connection that goes half-open, and the phone changing network mid-request is
enough to do that, fires neither `onload` nor `onerror`, so `fetchNews()` was
entered, the request was sent, and no branch of it ever ran again. Both helpers
now set a deadline (15 s for the feed, 20 s for a photo) and handle `ontimeout`;
`fetchNews()` also logs `fetching <url>` *before* sending, so a request that is
never answered is visible on its own instead of being indistinguishable from one
that never arrived.

**And the failure notice no longer destroys the news.** Writing the notice into
`s_news[0]` and setting the count to 1 replaced twenty stories with one error line
— a momentary network problem looked like a dead watchface, and it threw away the
only content the watch had. The notice now goes to the footer and the headlines
stay; the list falls back to the notice only when there is nothing else to show.
`s_news_missing` follows the same rule, so a face that still has news stays quiet
at night as intended.

Verified on the watch. The failure path was exercised by pushing a bare
`NEWS_SOURCE` message straight at the face:

```
20:02:02  main.c:961> carousel -> 4/20      <- headlines kept
20:03:02  main.c:961> carousel -> 5/20
20:04:02  main.c:961> carousel -> 6/20      footer reads 新闻获取失败
```

The screenshot at that moment shows `6/20` with the headline, its photo and the
date intact, and 新闻获取失败 in the footer band.

One thing this round ruled out rather than fixed: the weekday looked wrong on the
captured screenshot — 周一 on a date that was a Tuesday. Dumping the pixels of the
glyph settled it: two horizontal strokes, the upper one 12 px and the lower one
16 px, which is the shape of 二 (upper stroke shorter). The upper stroke sits
directly under the box border and merges with it at normal viewing size. The
weekday was correct.

## Battery

The face is built to be idle when nothing needs to change:

- **`MINUTE_UNIT` only.** The clock is the only thing that must update every
  minute; there is no per-second tick and no animation timer.
- **No input subscriptions.** No accelerometer, no click provider, no touch —
  nothing can wake the watch except its own schedule.
- **Five cells, not twenty.** The face shows a window of five headlines; the rest
  wait their turn as the carousel moves.
- **A slower rotation at night** — see below.
- **The refresh is off between 23:00 and 06:00**, which also keeps the phone's
  image cache warm: the feed cannot change while nothing re-fetches it, so the
  20 photos are downloaded at most once per night rather than once per lap.

### Night: photos stay, the pace changes

Night mode used to hide the photos. It does not any more — a face of pure text
is dull — and the arithmetic says it does not have to, because the recurring
cost of a rotation is not the download:

| | per rotation | per hour at the default |
|---|---|---|
| HTTP download | 0 (URL-keyed cache, feed frozen at night) | 0 |
| Bluetooth to the watch | 7 AppMessages (~9.4 KB) | **84** at a 5-minute rotation |
| redraw | 1, cheap, screen usually dark | 12 |

The download is a one-off per article: the cache is keyed by URL, and with the
refresh stopped the feed does not change, so a warm cache means **zero downloads
all night**. What recurs is the 2 KB of photo over Bluetooth, and the only lever
for that is how often the face rotates — hence a separate night interval.

So the night table above compares against daytime like this:

| | rotation | AppMessages per hour |
|---|---|---|
| daytime default | 60 s | 420 |
| night default | 300 s | **84** |

Night is **one fifth of daytime traffic** and still shows the photograph. The
setting runs from "follow daytime" to 30 minutes, and 夜间省电 turns the whole
window off.

夜间显示图片 turns the photograph off for the night if you would rather have the
last drop of battery: the face then shows a 夜间省电 card in the photo slot and
sends **nothing** over Bluetooth while the headlines keep rotating. Measured on
the emulator, a night with photos hidden produces zero image requests, zero
downloads and zero AppMessages; with photos shown it produces one download per
article and seven messages per rotation. The default is to show them.

**Unless the face has nothing to show.** Suppressing the routine refresh is right
for an idle face, but it also suppressed the *retry*: a fetch that failed at 22:00
left 新闻获取失败 on screen until 06:00 with no attempt in between, which is exactly
what "it stopped updating overnight" looks like. `s_news_missing` now records
whether the last attempt produced headlines, and while it is set the night window
keeps trying. Verified on the watch: at 23:23, inside the window, it fetched
twenty headlines and a 26 KB photo.

**And a failure retries on a short cadence even in the window.** This is the other
half of the same problem, and it is what the second report was about. A transient
failure at 23:05 used to sit there all night, because the window suppressed the
very refresh that would have cleared it. A failed attempt now earns retries two
minutes apart, up to three of them, quiet window included — bounded work, and the
only case where the night does any fetching it was not going to do anyway. The
first retry usually succeeds, because the failure was the phone's network moving
under it.

After those three the notice **retires**: the face cannot fix the phone's network
by staring at it, and the batch it holds is still valid, so the footer goes back
to its resting text and the next attempt waits a full interval. The streak resets
at that point, so a later outage raises a fresh notice rather than being silent
forever. By day that reads as a brief notice following each failure instead of a
permanent banner; by night it means nothing is stuck on the face until morning.

Measured on the watch, inside the quiet window, by pushing a bare `NEWS_SOURCE`
message at the face to simulate the phone's failure notice:

| | result |
|---|---|
| inject one failure at 01:08:41 | `refresh requested` at 01:10:03, 20 headlines at 01:10:04, notice cleared |
| inject four failures in a row | notice retired, footer back to 夜间省电, no further refreshes in 3.5 min |

And the phone now absorbs the blip before the watch ever hears about it —
`FETCH_TRIES = 2`, so a single failed request is retried in place. Probed against
the live feed from the same network the phone sits on: 30 requests, **0 failures**,
median 240 ms, so the first attempt rarely fails and the second is cheap. That
retry exists because most of these failures never needed to reach the watch at all.

The one exception is the fetch at startup: if the face is loaded at 3am it still
pulls headlines once, because a watchface that shows 暂无新闻 all night would
look broken. Only the *repeating* work stops.

## How news photos reach the watch

**The watch cannot decode JPEG.** PebbleOS ships uPNG only — there is no JPEG
decoder in the firmware. And its PNG decoder is narrow: handing it a normal
24-bit PNG fails with

```
gbitmap_png.c: Unsupported PNG format, only PNG8 is supported!
```

That is a format limit, not a size limit, so "the images are small" does not make
them displayable on the watch. The only viable arrangement is: **the phone
decodes, the watch receives pixels.**

```
     JPEG (18/20 items)          PNG (1/20)         WebP (1/20)
             |                       |                   |
       fetched as served      fetched as served     not decodable
       15-30 KB, no rewrite    ~38 KB, no rewrite    anywhere here
             |                       |                   |
        jpeg-js decode         pngdec.js decode     -> placeholder
             \_______________________/
                        |
        box downscale -> quantise to Pebble's
        64-colour palette (Floyd-Steinberg)
                        |
        9408 bytes (112x84), chunked over AppMessage
                        |
          gbitmap_create_blank(8Bit) on the watch
```

### Caching: keyed by URL, not by index

The carousel walks *forward* and only returns to an index after a full lap, so an
index-keyed cache never hits — measured on the first version, 15 steps produced
**0 hits and 14 downloads**. Keying by image URL fixes it: the second lap is
free. The cache holds a whole page (`MAX_ITEMS`, ~2 KB each now), and entries for
articles that have scrolled off are pruned on refresh rather than the cache being
cleared, so a refresh does not force a re-download of the twenty stories that are
still there.

Measured across 53 carousel steps at a 4-second interval (about two and a half
laps), when photos were still 112×84:

| | index-keyed, 4 slots | URL-keyed, 20 slots |
|---|---|---|
| carousel steps | 15 | 53 |
| cache hits | **0** | **34** |
| downloads + decodes | 14 | 20 |
| **downloads per step** | **0.93** | **0.38** |

20 downloads is exactly one per distinct article, even though most indices were
visited three times. Downloads now track *new articles*, not rotations.

Two deliberate exceptions: a **network failure is not cached** (a flaky fetch
gets another chance next rotation), while a **deterministic failure is cached**
(WebP, oversized, decode error — those cannot succeed on a retry).

### The bytes decide the decoder

The URL extension is a claim, not a fact: a CDN can answer a `.jpg` request with
WebP, and an error page can come back with status 200 under a picture's address.
Both used to be handled as "probably a JPEG", which meant the decode threw and
the failure was cached against that URL — the article then stayed pictureless for
as long as it was in the feed, with `decode produced nothing` as the only clue.

So the payload is identified by its magic bytes (`sniffImage()`), and that decides
the decoder and the cache: `.jpg`, `.png` decode; WebP/GIF/BMP are remembered as
"no picture" because nothing here can read them; **a payload that is not an image
at all is not cached**, because that is a transport fault rather than a property
of the article, and the next rotation deserves another attempt.

That distinction caught a second failure in the same place. `xhrBinary()` had two
ways to get bytes — `responseType = 'arraybuffer'`, or the latin-1
`overrideMimeType` trick — and the second one only returns the real bytes if the
engine hands back a latin-1 string. An engine that ignores `responseType` and
decodes the body as UTF-8 mangles every byte above 0x7f, which for a JPEG is most
of them; the first bytes of such a response are `ef bf bd`, the UTF-8 replacement
character. Headlines kept working (that content really is text), every photo
failed, and the watch showed the placeholder for all twenty. A response that does
not look like an image is now fetched once more through a Blob and read with
`FileReader`, which never goes through a text decode: on the same engine the
retry returns the full 20,596-byte JPEG.

`tools/test_image_xhr.js` runs the real `index.js` against both engines and
asserts 7 chunks and 9408 bytes from each.

### The cache that survives a restart

Everything above lives in the JS context, and PebbleKit JS is torn down whenever
the phone app is backgrounded — so the cache is gone on the next start, which then
re-downloaded all twenty pictures: 400 KB for headlines that had not changed. The
same URL keying is therefore written through to `localStorage`
([src/pkjs/store.js](src/pkjs/store.js)):

| Key | Value |
|---|---|
| `mn_feed_v1` | the last batch: `[{u: link, t: title, i: image url}]` |
| `mn_img_v1:<image url>` | `{t: ms, d: base64 of 9408 GColor8 bytes}`, or `null` for "no picture we can use" |

Persisting it also settles a second problem the rolling feed has always had: an
index is not an article. Three new stories push the rest down, so what was
index 0 is now index 3 — and an index-keyed store would hand the watch the wrong
picture at every position. The link (for the list) and the image URL (for the
pixels) are the two things that travel with an article, so those are the keys.

What it buys, measured by `tools/test_image_cache.js`:

| | downloads of the visible picture | headlines |
|---|---|---|
| first run (cold) | 1 | from the network |
| restart, same feed | **0** | from the network |
| restart, network down | **0** | **20, from the store** |
| three new stories on top | index 0: 1, index 3: **0** | from the network |

The last row is the one that matters for a rolling feed: with three new stories,
the article that was index 0 is now index 3, and it is served from the store
without a download because its *link* is what the cache knows.

Sizing: 9408 bytes is ~12.5 KB as base64, so thirty entries is ~375 KB — a feed
and a half, which is enough for a rotation of new stories without risking a
quota the WebView will refuse. Entries are dropped when their article leaves the
feed, and the store is capped at thirty regardless.

Two rules keep it honest:

- **Only deterministic outcomes are stored.** Decoded pixels and "this article
  has no picture" (WebP, a decode the phone cannot do) are worth remembering. A
  network failure is not: it must be retried, and caching it would make a blip
  permanent.
- **The stored batch is a fallback, not the default.** The fresh fetch starts
  first and normally lands in a quarter of a second; the stored batch is only
  pushed if it has not arrived within 2.5 s. Pushing both would reset the face
  twice and send every title twice.

One more thing follows from this: when a batch arrives, the watch drops its photo
index (`s_img_index = -1`) before asking again. The photo on screen may belong to
the article that used to be at index 0, and the index cannot tell them apart. The
picture is then answered from the phone's store, so the cost is the seven chunks
over Bluetooth and no download.

### The chunked transfer

AppMessage payloads are small, so an image goes over as numbered chunks:

| Key | Meaning |
|---|---|
| `REQUEST_IMAGE` | watch → phone: which headline's picture to send |
| `IMG_INDEX` | which headline this picture belongs to |
| `IMG_MODE` | `0` raw pixels, `1` this attempt failed, `2` no picture |
| `IMG_SEQ` / `IMG_TOTAL` | chunk position, so loss is detectable |
| `IMG_DATA` | up to 1400 bytes |

Chunks are sent one at a time; any failure abandons the whole picture rather than
letting a torn one through. The watch drops chunks whose `IMG_INDEX` is stale
(so a fast carousel cannot splice two photos), and a stalled transfer is retried
up to three times.

### One stream per headline

The stall retry and the transfer have to agree about what a retry means. They
did not, and it cost two headlines their pictures on a real watch:

1. A phone that is slow to produce the picture — a fetch plus decode, or waking
   from doze — has not sent a single chunk after eight seconds.
2. The watch decides the transfer has stalled and asks again, which **resets its
   reassembly** to seq 0.
3. The phone answers the second request as well, so two `sendImageChunks` loops
   are running. Each waits for its own acknowledgement, so they interleave:
   measured `0,1,2,3,4,0,5,1,6,...`.
4. The watch sees seq 0 where it expected 5, throws the whole picture away, and
   the retry runs into the same trap. Three attempts later the block settles on
   暂无图 — and it stays there until the carousel comes all the way back round,
   which at the night rotation is over an hour.

Both ends are fixed:

- **The phone keeps one stream per headline** (`startImageStream()`). A request
  that arrives mid-stream becomes a *restart*, applied on a chunk boundary: the
  old stream stops after the chunk already in flight is acknowledged and a new
  one starts at seq 0, which is what the watch is waiting for. A duplicate while
  the download is still running is absorbed, not answered twice.
- **The first wait is 15 s, not 8.** The phone has to fetch and decode before the
  first chunk can exist; the later waits stay at 8 s, where "no progress" really
  does mean a lost chunk.

### A failure is not "no picture"

`IMG_MODE` used to be binary — pixels or nothing — so a transient failure and an
article without a picture looked identical, and both ended the same way: the
block sat on 暂无图 until the next lap. `MODE_FAIL` separates them. A fetch
failure, a body that is not an image, a decode error and a quantise error are
now reported as failures; WebP/GIF/BMP, an oversized file and a missing `img`
attribute stay "no picture" because a retry cannot change them.

A failure also gets its own retry budget: after the three attempts for the
current request are spent, the minute tick re-asks the photo every two minutes,
up to five times. Retrying on the tick rather than on the carousel is the
point — the user is looking at the empty block now, and a lap is twenty
rotations away. Verified on the watch by injecting `MODE_FAIL` for the visible
headline: `photo 0 failed; retry 1/5` on the next tick, the photo back eight
seconds later.

Two traps are handled explicitly:

- **Headlines must be paced.** Firing all 20 in a loop overran the watch's inbox
  — it reported `APP_MSG_INBOX_FULL` and dropped the last five. Each send now
  waits for the previous acknowledgement.
- **Hosts reject non-browser clients.** 3DM returns 403 to some clients, and the
  emulator's PebbleKit JS sends a Python `requests` User-Agent. `setHeaders()`
  sets a browser one, guarded because a phone engine may treat `User-Agent` as a
  forbidden header.

## Chinese text and the bundled fonts

Pebble's built-in system fonts contain **no CJK glyphs** — Chinese text renders
as empty boxes. This project bundles a subset of Noto Sans CJK SC:

| Resource | Glyphs | Purpose |
|---|---|---|
| `FONT_CJK_14` | ~2445 | the headline, the status word, every label |
| `FONT_CJK_10` | **18** | the calendar's heading and column headers |
| `FONT_DIGIT_08` | **10** | the calendar's day numbers |

Only the 14px face draws arbitrary text, so only it needs the corpus-derived set.
The other two print closed sets — the calendar headings are digits, 月 and
一二三四五六日 (18 glyphs); the day numbers are digits alone (10) — which is what
makes extra faces affordable at all. Total resources are 117 KB of the 256 KB
budget.

Why the day numbers get their own face rather than sharing the 10px one is in
[The month block](#the-month-block): it is a width constraint, not a taste one.

The character set is built from a real corpus, not a guess
(`tools/build_charset.py`): it harvests 15 list pages and 60 article pages from
3DM plus two general feeds, then takes characters in frequency order. The top
2000 characters cover 99.9% of running text, and the set includes all 2278 the
corpus contains. A character outside the set renders as a hollow box.

### Font resource gotchas

1. **`characterList` is a *path*, not an inline string.** The SDK calls `open()`
   on it and expects `{"codepoints": [...]}` — see
   `sdk-core/pebble/common/tools/font/fontgen.py: set_codepoint_list`.
2. **A normal Pebble font holds at most 256 glyphs** (`MAX_GLYPHS`), so a
   resource with more must set `"extended": true` to raise the ceiling to
   `255 * 128`. Only `FONT_CJK_14` needs it; setting it on the small faces would
   just enlarge them.
3. **A `pixelHeight` change is a different face, not a scaled one.** Digit
   advances do not scale smoothly — in Noto Sans CJK a two-digit pair measures
   8 px at size 8, then 10 px at both 9 and 10 — so the size that fits has to be
   measured, not interpolated.

## Building

The Pebble SDK toolchain is Linux-only (ARM GCC + QEMU), so on Windows build
inside WSL:

```bash
# one-time
pip3 install --break-system-packages pebble-tool
pebble sdk install 4.33.1

# build
cd mondrian-news
pebble build                       # -> build/mondrian-news.pbw

# run and look at it
pebble install --emulator emery
pebble screenshot --no-open --emulator emery shot.png
```

Installing `pebble-tool` on native Windows fails: the SDK installer looks for the
venv interpreter at `bin/python` (`sdk/manager.py:192`), which does not exist on
Windows, and the toolchain it downloads is a Linux build.

Two things about the WSL path before it bites:

- **The WSL tree is a copy, not a mount.** `~/mondrian-news` does not see edits
  made on the Windows side until they are copied over:
  ```bash
  wsl -e bash -lc "cp /mnt/c/.../mondrian-news/src/c/main.c ~/mondrian-news/src/c/main.c && \
                   cd ~/mondrian-news && pebble build"
  ```
- **Keep the build warning-free.** A `-Wformat-truncation` warning about a
  `char[4]` that holds a day number is noise, and noise is what hides the next
  real one.

### Building on Windows (no WSL distro)

This machine has a native Windows toolchain under `refs/pbw-build`: a `pebble`
venv plus `~/.pebble-sdk/SDKs/4.33.1` with the ARM GCC and the SDK itself. It is
how the `.pbw` in this repository was last built, and it works — with three
things that are easy to miss:

- **webpack 1** for the pkjs bundle. The SDK's own `node_modules` is empty here;
  `refs/pbw-build/webpack-deps` holds the five packages (`webpack@1.15`,
  `json-loader`, `webpack-fail-plugin`, `restrict-resource-webpack-plugin`,
  `utf8`). waf cannot launch a `.cmd`, so the build copy's `wscript` has to point
  `WEBPACK` at node itself:
  ```python
  def configure(ctx):
      ctx.load('pebble_sdk')
      ctx.env.WEBPACK = [r'<node.exe>', r'<...>/webpack-deps/node_modules/webpack/bin/webpack.js']
  ```
- **A `node_modules` junction** in the build copy, so the generated
  `webpack.config.js` can `require('webpack')` by name.
- **`PYTHONUTF8=1`**, because the SDK reads `pebble-js-app.js.map` with the
  default locale encoding and dies on GBK otherwise.

Build from a *copy* whose directory is named `mondrian-news` — the SDK names the
PBW after the directory. And when deleting that copy, **remove the `node_modules`
junction first**: `robocopy /MIR` and recursive deletes follow junctions and will
empty `webpack-deps` through it.

## Publishing to the appstore

The listing lives at [apps.rebble.com](https://apps.rebble.com); the developer
dashboard is [developer.repebble.com/dashboard](https://developer.repebble.com/dashboard)
and the CLI flow is `pebble login` followed by `pebble publish`. Apps go live as
soon as they are submitted — there is no review queue — and a new app starts as
*Listed*.

**Published:** <https://apps.rebble.com/e4a314ef2a084b6abf582ac8> — 3DM NEWS,
release 1.0.0, emery only. The CLI upload took the name, description and
screenshots; the banner (`store/banner.png`) is not a `pebble publish` flag and is
added from the dashboard's *Edit* page.

Submission assets are in `store/`:

| File | Use |
|---|---|
| `store/emery_1.png` … `emery_3.png` | screenshots, exactly 200×228, up to 5 |
| `store/banner.png` | 720×320 banner, optional (`tools/make_store_banner.py` builds it from a real screenshot) |
| `store/description.txt` | the listing description, Chinese and English |

Icons are optional for a watchface (the store generates them from the name when
they are missing), so there are none here.

The publish command builds the project first, so on this machine it has to run
from the Windows build copy (the one with the patched `wscript` and the
`node_modules` junction), or the same `WEBPACK`/`NODE_PATH`/`PYTHONUTF8`
environment has to be set:

```bash
pebble publish --non-interactive \
  --name "3DM NEWS" --version 1.0.0 \
  --description "$(cat store/description.txt)" \
  --screenshots store/emery_1.png store/emery_2.png store/emery_3.png \
  --is-published
```

Bump `version` in `package.json` for every later release: a version can be used
only once, and the UUID is how a release is matched to the existing listing.

## Project layout

```
mondrian-news/
├── package.json                 generated by tools/gen_package_json.py
├── wscript                      stock Pebble build config
├── src/c/main.c                 the watchface
├── src/pkjs/
│   ├── index.js                 3DM scrape, image pipeline, chunk sender
│   ├── config-page.js           local settings page + base64 data URI
│   ├── store.js                 headline + picture caches, in localStorage
│   ├── thumb.js                 downscale + palette quantise
│   ├── jpegdec.js               vendored jpeg-js (ES5-patched)
│   ├── pngdec.js                PNG decoder (firmware only accepts PNG8)
│   ├── fflate.js                vendored inflate for pngdec
│   └── *.LICENSE                upstream licences
├── resources/fonts/             source font + generated charsets
├── tools/                       build scripts and test harnesses
├── screenshots/                 verified watch captures
├── store/                       appstore assets (banner, emery_*.png, description.txt)
└── mondrian-news.pbw            built package
```

## Tools

| Script | Purpose |
|---|---|
| `gen_package_json.py` | regenerate package.json + codepoint files from the charsets |
| `build_charset.py` | rebuild the charsets from a live corpus |
| `vendor_jpegdec.py` | re-vendor jpeg-js and apply the ES5 downgrade |
| `measure_text.py` | print rendered text widths against the bundled font |
| `inspect_3dmgame.py` | report the page's item/image structure, formats and sizes |
| `test_thumb.js` | run the thumbnail pipeline on real photos in Node |
| `test_pngdec.js` | run the PNG decoder on real PNGs, dumping raw RGBA |
| `verify_pngdec.py` | cross-check that output against Pillow, pixel by pixel |
| `test_carousel.sh` | exercise the carousel and the settings channel |
| `test_fetch_guard.js` | drive the real pkjs fetch guard with a hanging XHR |
| `test_image_xhr.js` | drive the real image path with a text-mangling XHR engine |
| `test_image_dup.js` | two requests for one photo must not produce two chunk streams |
| `test_image_cache.js` | pictures and headlines must survive a restart, offline, and a shifted feed |
| `probe_feed.js` | hammer the live feed and report anything that would fail the fetch |
| `watch_logs.py` | find the phone and stream its logs, from Windows |
| `find_phone.py` | locate the phone on the LAN by probing tcp/9000 (not ping) |
| `debug_target.py` | pick a transport in order: usb, then wifi, then the emulator |
| `phone_relay.py` | TCP relay so the WSL-side SDK can reach the phone |

### Rebuilding the fonts

```bash
python tools/build_charset.py 15 60   # harvest a corpus (network required)
python tools/gen_package_json.py      # emit codepoints + package.json
pebble build                          # watch the resource total stays < 256 KB
```

### Vendored code

- **jpeg-js** (Apache-2.0) — JS JPEG decoder. Patched to ES5 by
  `tools/vendor_jpegdec.py`, because the SDK bundles pkjs with an ES5 webpack
  target that rejects default parameters and object spread.
- **fflate** (MIT) — inflate for the PNG decoder. Already ES5, unmodified.

## Conventions

The rules that are easy to break by accident, with the section that explains why:

- **C has no floating point** (`sin_lookup`/`cos_lookup`), no per-frame
  allocation, and only `MINUTE_UNIT` timers. GPaths are pre-allocated in
  `window_load`.
- **Text boxes come from measured metrics** ([`tools/measure_text.py`](tools/measure_text.py)),
  never from guessed glyph advances. Two sizes that look equally roomy on paper
  measured 8 px and 10 px wide; guessing is how text ends up clipped.
- **Layout constants live together** near the top of `src/c/main.c`;
  `DATE_X`/`DATE_W` and friends describe the month block and are matched by
  `IMG_W`/`IMG_H` in `src/pkjs/index.js`.
- **The phone decodes images**, because the firmware cannot: no JPEG decoder, and
  its PNG decoder accepts PNG8 only. Anything sent to the watch is raw 8-bit
  GColor8. See [How news photos reach the watch](#how-news-photos-reach-the-watch).
- **An image is what its magic bytes say, not what its URL ends in**, and a
  payload that is not an image is a transport fault — never cache it as "no
  picture" against that URL. See [The bytes decide the decoder](#the-bytes-decide-the-decoder);
  `tools/test_image_xhr.js` is the check.
- **One chunk stream per headline, ever.** A retry means the watch has reset its
  reassembly to seq 0, so a second stream beside the first interleaves (measured
  `0,1,2,3,4,0,5,1,6,`) and neither side can finish. The phone restarts on a
  chunk boundary instead, and the first stall wait is 15 s because a fetch plus a
  decode can take that long. See [One stream per headline](#one-stream-per-headline);
  `tools/test_image_dup.js` is the check.
- **`MODE_FAIL` and 暂无图 are different states.** A failure is retried; "no
  picture" is not. Collapsing them is how a transient blip became a headline that
  stayed empty until the next lap. See
  [A failure is not "no picture"](#a-failure-is-not-no-picture).
- **Cache by link, never by position.** The feed is a rolling window, so index 3
  is a different article after three new stories arrive. Store only deterministic
  outcomes: pixels and "no picture", never a network failure. See
  [The cache that survives a restart](#the-cache-that-survives-a-restart);
  `tools/test_image_cache.js` is the check.
- **Remember the headline on teardown, not on every step.** Persist writes go to
  flash; one per carousel step would be ~1400 a day for a value that only matters
  when the face goes away. Save in `prv_unload` (and `prv_deinit`), restore at the
  end of the first complete batch — see
  [Remembering the headline](#remembering-the-headline).
- **Nothing drawn on a coloured block may use that block's colour**, and the
  screen is not a monitor: check a colour by measuring a screenshot, not by
  reading `GColorFromHEX`. That is what the battery gauge ran into — see
  [the battery gauge](#the-battery-gauge).
- **Message keys are appended, never inserted**, to `messageKeys` in
  [`tools/gen_package_json.py`](tools/gen_package_json.py): the SDK numbers them
  in order, so a key added in the middle renumbers every key after it. The
  names-to-numbers table for the CLI is the generated
  `build/js/message_keys.json`; `NEWS_SOURCE` is 10003.
- **Anything the phone must push** (its own battery) is pushed from an event
  listener, not polled, and the watch keeps a query for the cases where a push
  could not arrive — its own start, and Bluetooth returning. Distinguish "no
  reading yet" from "cannot report" from "0": they mean different things and look
  different on screen.
- **A screenshot is the cheapest check there is**, and it works on all three
  transports: `pebble screenshot`. For a value the watch has to tell you about,
  the emulator can be driven directly — `pebble emu-battery --percent N
  [--charging]`, `pebble emu-set-time`, `pebble emu-tap`. Its pypkjs has no
  `navigator.getBattery`, which makes it the one place to exercise the
  phone-battery "unsupported" path.

## Known limitations

- **One headline at a time.** The band shows the current story in full; the
  `n/20` counter says where in the feed you are, and the carousel moves through
  the rest.
- **The calendar shows the current month only**, with no year and no way to page
  to another month. It is a glance at where you are in the month, and the only
  cell that carries information beyond the grid is today's.
- **The calendar's day numbers are 8 px.** That is small, and it is the price of
  seven columns in a 78 px block — see
  [The month block](#the-month-block) for why no larger face fits. The number
  that matters at a glance is the one on the red block, and that is the one the
  eye finds without reading the grid.
- **Photos cost 7 AppMessages per rotation** — 112×84 is 9.4 KB over Bluetooth.
  The night rotation and the night photo switch are the levers if it matters.
- **WebP images (~5% of items) are skipped** and show a placeholder. Neither
  jpeg-js, pngdec nor the firmware can read WebP, and the host offers no JPEG
  alternative for the same file.
- **Rare characters** outside the bundled set render as hollow boxes. The set is
  tuned for 3DM; point `build_charset.py` at another source to retune it.
- **The settings page cannot be tested in the emulator** (see Settings).
- **No manual input of any kind** — the face is fully automatic.
- **Night rotation is a compromise.** At the 5-minute default a headline holds
  for five minutes; browsing at night is slow by design. 10 or 30 minutes save
  more, "follow daytime" saves least.
- **夜间显示图片 only applies inside the night window.** Outside it the photos
  always load; there is no daytime equivalent.
- **The night window is whole hours only**, so the boundary cannot be set to
  e.g. 23:30.
- **A request that cannot be sent within about twenty seconds is given up on**
  and logged as `request N gave up`. The next interval tries again; the log line
  is there because silent loss is what caused the original bug.
- **A failed refresh leaves its notice in the footer** for the next few attempts
  and then retires, two minutes apart, up to three times. The headlines above it
  are the last good batch, not stale-but-empty — the notice never replaces them,
  and it never outlives the night.
- **An occasional refresh does fail, and it is the phone's network, not the
  site.** 3DM sits behind a third-party anti-DDoS CDN and the feed itself is
  solid — 30 consecutive requests from the phone's own network returned 200 with
  20 items and a median of 240 ms. What fails is a request that goes out while the
  phone is handing between Wi-Fi and cellular. `FETCH_TRIES = 2` now absorbs
  those in the phone, and the short retries above absorb the rest.
- **The 3DM parser is layout-coupled.** It keys off `Revision_list` and
  `li.selectpost`; if the site restructures, `parseFeed` returns nothing and the
  face shows 页面解析失败 in the footer over the previous batch.
  `tools/inspect_3dmgame.py` reports the current structure.

## License

Watchface code: your own. Bundled third-party code and fonts keep their own
licences (see `src/pkjs/*.LICENSE` and `resources/fonts/LICENSE`).
