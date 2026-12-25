#include <pebble.h>
#include <string.h>

// ============================================================================
// Mondrian News — a watchface in the style of Piet Mondrian's grid paintings
//
// Emery (Pebble Time 2), 200 x 228.
//
// The composition is a Mondrian grid: thick black lines dividing blocks of
// white, red, yellow and blue. The blocks carry a headline and photo scraped
// from the 3DM news page (https://www.3dmgame.com/news) plus the clock, date,
// weekday, battery, Bluetooth and Do-Not-Disturb indicators.
//
// The face runs unattended. A watchface gets no buttons (the system keeps
// Up/Down for the timeline and Select for the launcher), the accelerometer
// service is left unsubscribed, and touch is not used, so nothing at all can
// wake the watch except its own schedule: headlines advance on the carousel and
// the feed re-fetches on an interval, both configurable from the phone.
//
// The layout shows every headline at once — the list band holds all twenty, two
// columns of ten — with the current story's photo and full text in the featured
// band above it.
//
// A nightly quiet window (23:00-06:00 by default) stops the refresh and the
// photo fetching while leaving the headlines carouselling. This is where the
// real saving is: each photo costs a ~20 KB download plus seven AppMessages over
// Bluetooth, far more than the 30-minute refresh countdown does. The face shows
// text only for the duration.
//
// Chinese text needs a font with CJK glyphs — the built-in system fonts have
// none — so this project bundles a corpus-derived subset of Noto Sans CJK SC
// (see tools/build_charset.py).
//
// Photos arrive from the phone as a chunked AppMessage stream. PebbleOS has no
// JPEG decoder (only uPNG), so the phone decodes every picture and sends plain
// 8-bit pixels.
// ============================================================================

#define GRID        4          // thickness of the black grid lines
#define NEWS_MAX    132        // headline buffer, bytes of UTF-8
#define NEWS_SLOTS  24         // headlines kept from each refresh

#define IMG_BUF_MAX 16384      // reassembly buffer (raw payload is 9408B)

// How long to keep showing "refreshing" if the phone never answers.
#define REFRESH_TIMEOUT_MS 20000

// --- Mondrian palette -------------------------------------------------------
#define C_RED    GColorFromHEX(0xD42A1F)
#define C_YELLOW GColorFromHEX(0xF5C518)
#define C_BLUE   GColorFromHEX(0x1B4FA0)
#define C_INK    GColorBlack
#define C_PAPER  GColorWhite

// The battery gauge is the one place that leaves the painting's five colours,
// because on a yellow block the palette has nothing left that says "healthy".
//
// It also cannot have the three tiers it used to. The gauge sits on C_YELLOW, so
// no tier may be yellow — the 21-40% tier was, and the bar disappeared at exactly
// the charge where reading it starts to matter. Nor can a third tier be a warmer
// orange: measured off a watch screenshot, this display renders the palette's red
// as (227,84,98) and a full orange step from it as (230,110,107) — twenty levels
// apart, which is not a distinction anyone reads at a glance. So the gauge has
// two states, and the bar's length carries the rest.
#define C_CHARGE_OK   GColorFromHEX(0x00A020)

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
static Window *s_window;
static Layer  *s_canvas;

static char s_news[NEWS_SLOTS][NEWS_MAX];
static int  s_news_count = 0;
static int  s_news_index = 0;

// A watchface is torn down whenever the user opens the menu or another app, and
// `s_news_index` lives in RAM — so without this the face came back on the newest
// story every time, even though the user had been reading headline 7. The index
// is written to persist storage when the face is unloaded (and in deinit, in case
// unload was skipped) and restored once the first batch of the new session is
// complete.
//
// Written on teardown rather than on every carousel step on purpose: a write a
// minute would be a lot of flash for a value that only matters when the face goes
// away, and the value is unchanged while it is on screen.
#define PERSIST_KEY_HEADLINE 1
static int  s_restore_index = -1;   // >= 0 while the first batch is pending

static int  s_battery = 100;
static bool s_charging = false;
static bool s_bt = true;
static bool s_dnd = false;      // Quiet Time, via quiet_time_is_active()

// The phone's charge, pushed by the phone. -1 until the first reading arrives,
// which is a different thing from 0% and has to look different on screen.
static int  s_phone_batt = -1;
static bool s_phone_charging = false;

// The phone's charge is pushed by the phone, so the watch only has to ask when a
// push could not have reached it: at startup, and after Bluetooth comes back.
// `prv_request()` already retries a busy outbox, but it refuses to displace a
// queued refresh — so at startup, when settings and a whole batch of headlines
// are in flight, the ask can still be turned away. The minute tick re-asks while
// the reading is still unknown, which is what makes this converge rather than
// depend on one message landing.
#define PHONE_BATT_UNKNOWN     (-1)   // nothing has arrived yet
#define PHONE_BATT_UNSUPPORTED (-2)   // the phone has no battery API; stop asking
#define PHONE_BATT_TRIES  5           // re-asks, two minutes apart
#define PHONE_BATT_EVERY_MIN 2
static int  s_phone_batt_tries = 0;
static int  s_phone_batt_wait  = 0;   // minutes since the last re-ask

static GFont s_font_10;   // calendar heading and column headers (月 + 一二三四五六日)
static GFont s_font_d8;   // calendar day numbers — 8 px so a week's seven
                          // two-digit days keep a gap between them
static GFont s_font_14;   // headline, labels, status word

// Settings, pushed from the phone's configuration page.
#define DEFAULT_CAROUSEL_SEC 60
#define DEFAULT_NIGHT_CAROUSEL_SEC 300   // 5 min: the night rotation is the main
                                         // power lever, since every step costs
                                         // two AppMessages of photo over BLE
#define DEFAULT_REFRESH_MIN  30
#define DEFAULT_NIGHT_START  23
#define DEFAULT_NIGHT_END    6
static int  s_carousel_sec = DEFAULT_CAROUSEL_SEC;
static int  s_night_carousel_sec = DEFAULT_NIGHT_CAROUSEL_SEC;
static int  s_refresh_min  = DEFAULT_REFRESH_MIN;

// Nightly quiet window. Headlines keep carouselling, but the refresh and the
// photo fetching stop — each photo costs a ~20 KB download plus seven
// AppMessages over Bluetooth, so dropping them is where the saving is. The face
// shows text only for the duration, and the clock keeps ticking because a
// watchface has to show the time.
static bool s_night_enabled = true;
static int  s_night_start   = DEFAULT_NIGHT_START;   // hour, 0-23
static int  s_night_end     = DEFAULT_NIGHT_END;     // hour, 0-23
static bool s_night_quiet   = false;                 // currently inside it
static bool s_night_photos  = true;                  // show photos at night?

static bool s_refreshing = false;
static int  s_minutes_since_refresh = 0;

// Minutes the current refresh attempt has been holding its latch. `s_refreshing`
// and a queued REQUEST_NEWS are the two things that stop a second refresh being
// asked for, and every normal path releases them — but "every normal path"
// includes two one-shot app timers, and app_timer_register() returns NULL once
// the timer pool is full. A latch left set by a timer that was never created
// stops the face refreshing for the rest of its life: no error, no notice, just
// news that stops changing. The minute tick is a service callback and cannot be
// lost, so it carries a second watchdog that releases both.
#define REFRESH_STALL_MIN 3
static int  s_refresh_watchdog = 0;

// The last failure the phone reported, kept beside the headlines rather than
// written over them: a refresh that fails is usually transient, and the batch
// already on screen is still the best thing to show.
//
// A failed refresh earns short retries rather than a whole interval, because the
// failure is usually the phone's network moving under it and the next attempt a
// couple of minutes later succeeds. That matters most inside the quiet window,
// where nothing else would ever clear the notice: without the retries a failure
// at 23:05 would sit on the face until morning, over news that is perfectly
// good. After a few tries the failure has stopped being news, so the notice
// retires and the face goes back to showing the batch it has.
#define REFRESH_RETRY_MIN   2    // minutes between attempts after a failure
#define REFRESH_RETRY_MAX   3    // failures before the notice retires
static int  s_fail_streak = 0;
static char s_last_error[24] = "";
static bool s_has_error = false;

// True while the face has nothing real to show: no headline batch has arrived
// yet, or the last attempt reported a failure and there was nothing to fall back
// on. The night window suppresses routine refreshes, but not this — a face with
// nothing on it is broken, not idle, and it has to keep trying or an evening
// failure sits there until dawn.
static bool s_news_missing = true;

// The carousel timer is declared here rather than beside its callbacks because
// the quiet-window check touches it.
static AppTimer *s_carousel_timer = NULL;

// Static buffers — no per-frame allocation.
static char s_time_text[8]  = "00:00";
static char s_month_text[16] = "";     // the calendar's "10月" heading
static char s_pct_text[8]   = "100%";
static char s_news_text[NEWS_MAX] = "";
static char s_status_text[24] = "";

// The month the calendar block is showing. Recomputed from localtime() on every
// update rather than kept as a date, because the only thing that ever changes it
// is the date itself.
static int s_cal_days = 31;        // days in this month
static int s_cal_first_col = 0;    // column of the 1st, 0 = Monday
static int s_cal_today = 1;        // day to highlight

// Column headers, Monday first. Separate strings rather than one literal so the
// drawing loop can take one column at a time without slicing UTF-8 by hand.
static const char *const CAL_HDR[7] = { "一","二","三","四","五","六","日" };

// ---------------------------------------------------------------------------
// Incoming image
//
// The phone sends the picture for the currently displayed headline only, so a
// single buffer and bitmap are enough. Chunks carry the headline index they
// belong to; anything for a stale index is dropped, which keeps a fast
// carousel from splicing two different photos together.
// ---------------------------------------------------------------------------
typedef enum {
  IMG_NONE = 0,      // no picture for this headline
  IMG_LOADING = 1,   // transfer in flight
  IMG_READY = 2,     // s_img_bitmap holds the picture
  IMG_FAILED = 3,    // the attempt failed: worth retrying, unlike IMG_NONE
} ImgState;

// Wire format: what the phone put in the payload. There is no PNG mode — the
// firmware's decoder accepts only PNG8, so the phone decodes and always sends
// pixels.
#define MODE_RAW  0    // IMG_W * IMG_H GColor8 bytes, row major
#define MODE_FAIL 1    // this attempt failed: worth retrying, unlike MODE_NONE
#define MODE_NONE 2    // no picture for this headline

static GBitmap *s_img_bitmap = NULL;
static ImgState s_img_state = IMG_NONE;
static uint8_t  s_img_buf[IMG_BUF_MAX];
static int      s_img_len   = 0;
static int      s_img_mode  = MODE_NONE;
static int      s_img_total = 0;
static int      s_img_seq   = -1;
static int      s_img_index = -1;   // headline the buffer belongs to

// A dropped AppMessage chunk leaves the picture incomplete. Rather than keep
// the placeholder up until the next headline, the carousel retries a few times.
#define IMG_MAX_ATTEMPTS 3
static int      s_img_attempts = 0;

// After the attempts for one request are spent, the photo is not abandoned:
// the minute tick re-asks it a couple of minutes apart. Waiting for the carousel
// to come back round is twenty rotations — over an hour at night — and the user
// is looking at an empty block right now. Bounded, so a headline with a broken
// picture is not asked for forever.
#define IMG_FAIL_RETRY_MIN   2
#define IMG_FAIL_MAX_RETRIES 5
static int      s_img_fail_retries = 0;   // attempts since the last success
static int      s_img_fail_wait = 0;      // minutes since the last re-ask

// ---------------------------------------------------------------------------
// Layout
//
// Vertical bands (with GRID-wide black rules between them):
//   y   0 ..  34   status band : BT | DND | clock (white) | battery (yellow)
//   y  38 .. 102   news band   : red accent column + headline
//   y 106 .. 190   media band  : photo (left) | date + weekday (right, blue)
//   y 194 .. 226   footer band : status word + coloured blocks
//
// The accent column is 46px wide so the feed counter fits two digits on each
// side ("20/20" measures 39px at 14px). That leaves the headline 140px, which is
// ten CJK glyphs per line — the longest 3DM headline seen is exactly 40
// characters, so it still lands in four lines.
//
// The status band is 34px tall so the LECO 32 clock face clears it; every band
// is inset by GRID/2 on the outer edges so the separating rules stay on-screen.
// ---------------------------------------------------------------------------
#define MARGIN   (GRID / 2)

#define STATUS_Y 0
#define STATUS_H 34

#define NEWS_Y   38
#define NEWS_H   64
#define ACC_W    46          // accent column width

#define MEDIA_Y  106
#define IMG_X    MARGIN
#define IMG_W    112
#define IMG_H    84
#define DATE_X   (IMG_X + IMG_W + GRID)          // 118
#define DATE_W   (200 - MARGIN - DATE_X)         // 80

#define FOOT_Y   194

// ---------------------------------------------------------------------------
// Small drawing helpers
// ---------------------------------------------------------------------------
static void prv_draw_block(GContext *ctx, GRect r, GColor fill) {
  graphics_context_set_fill_color(ctx, fill);
  graphics_fill_rect(ctx, r, 0, GCornerNone);
  graphics_context_set_stroke_color(ctx, C_INK);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, r);
}

static void prv_draw_rule(GContext *ctx, GRect r) {
  graphics_context_set_fill_color(ctx, C_INK);
  graphics_fill_rect(ctx, r, 0, GCornerNone);
}

// Bluetooth rune: the classic "B" — a spine with two mirrored triangles.
static void prv_bt_glyph(GContext *ctx, GPoint c, bool on) {
  GColor col = on ? C_INK : C_RED;
  graphics_context_set_stroke_color(ctx, col);
  graphics_context_set_stroke_width(ctx, 2);

  graphics_draw_line(ctx, GPoint(c.x, c.y - 8), GPoint(c.x, c.y + 8));
  graphics_draw_line(ctx, GPoint(c.x, c.y - 8), GPoint(c.x + 5, c.y - 4));
  graphics_draw_line(ctx, GPoint(c.x + 5, c.y - 4), GPoint(c.x - 5, c.y + 2));
  graphics_draw_line(ctx, GPoint(c.x, c.y + 8), GPoint(c.x + 5, c.y + 4));
  graphics_draw_line(ctx, GPoint(c.x + 5, c.y + 4), GPoint(c.x - 5, c.y - 2));
}

// Do-Not-Disturb: a ring with a bar across it.
static void prv_dnd_glyph(GContext *ctx, GPoint c, bool on) {
  GColor col = on ? C_RED : C_INK;

  graphics_context_set_stroke_color(ctx, col);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, c, 8);

  graphics_context_set_fill_color(ctx, on ? col : C_PAPER);
  graphics_fill_rect(ctx, GRect(c.x - 6, c.y - 2, 13, 4), 0, GCornerNone);

  graphics_context_set_stroke_color(ctx, col);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, c, 8);
}

// Battery bar with terminal nub.
static void prv_battery_glyph(GContext *ctx, GRect r, int pct, bool charging) {
  graphics_context_set_stroke_color(ctx, C_INK);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, r);

  int nub_h = r.size.h / 3;
  graphics_context_set_fill_color(ctx, C_INK);
  graphics_fill_rect(ctx, GRect(r.origin.x + r.size.w + 1,
                                r.origin.y + (r.size.h - nub_h) / 2,
                                3, nub_h), 0, GCornerNone);

  int inner_w = r.size.w - 4;
  int fill_w = (inner_w * pct) / 100;
  if (fill_w < 1 && pct > 0) fill_w = 1;

  // Two states, and no tier may match the block behind it — see C_CHARGE_OK.
  GColor bar = charging ? C_BLUE
             : (pct <= 20 ? C_RED : C_CHARGE_OK);
  graphics_context_set_fill_color(ctx, bar);
  graphics_fill_rect(ctx, GRect(r.origin.x + 2, r.origin.y + 2,
                                fill_w, r.size.h - 4), 0, GCornerNone);
}

/**
 * Pick the largest numeric face whose "HH:MM" actually fits the clock block.
 *
 * The LECO digits are not all the same width, so a fixed size that looks right
 * at 22:21 can overflow at 22:22 and get truncated to an ellipsis. Measuring the
 * real string each redraw removes that whole class of surprise; this runs once
 * a minute, so the cost is irrelevant.
 */
static GFont prv_fit_time_font(const char *text, int w, int h) {
  static const char *const KEYS[] = {
    FONT_KEY_LECO_42_NUMBERS,
    FONT_KEY_LECO_38_BOLD_NUMBERS,
    FONT_KEY_LECO_32_BOLD_NUMBERS,
    FONT_KEY_LECO_26_BOLD_NUMBERS_AM_PM,
    FONT_KEY_LECO_20_BOLD_NUMBERS,
  };

  for (unsigned i = 0; i < ARRAY_LENGTH(KEYS); i++) {
    GFont f = fonts_get_system_font(KEYS[i]);
    // A tall measuring box so only the natural line height is considered.
    GSize s = graphics_text_layout_get_content_size(
        text, f, GRect(0, 0, w, 400),
        GTextOverflowModeFill, GTextAlignmentCenter);
    if (s.w <= w && s.h <= h) return f;
  }
  return fonts_get_system_font(FONT_KEY_LECO_20_BOLD_NUMBERS);
}

static void prv_set_news_text(void) {
  if (s_news_count == 0) {
    snprintf(s_news_text, sizeof(s_news_text), "%s",
             s_refreshing ? "正在获取新闻…" : "暂无新闻");
  } else {
    snprintf(s_news_text, sizeof(s_news_text), "%s", s_news[s_news_index]);
  }
}

// ---------------------------------------------------------------------------
// Image handling
// ---------------------------------------------------------------------------
// Defined below, next to the stall timer they control. The stall check and the
// arming helper call each other, so one of the two needs a forward declaration.
static void prv_img_retry_stop(void);
static void prv_img_retry_cb(void *data);
static void prv_request_image(int index);

static void prv_img_release(void) {
  if (s_img_bitmap) {
    gbitmap_destroy(s_img_bitmap);
    s_img_bitmap = NULL;
  }
}

/**
 * Turn the reassembled buffer into a GBitmap.
 *
 * Payloads are exactly IMG_W * IMG_H GColor8 bytes with no row padding, so they
 * are copied row by row into a blank bitmap at its own stride.
 */
static void prv_img_finalize(void) {
  prv_img_release();

  if (s_img_mode != MODE_RAW || s_img_len != IMG_W * IMG_H) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "bad image payload: mode %d size %d",
            s_img_mode, s_img_len);
    s_img_state = IMG_LOADING;   // let the carousel retry, then give up
    s_img_len = 0;
    return;
  }

  s_img_bitmap = gbitmap_create_blank(GSize(IMG_W, IMG_H), GBitmapFormat8Bit);
  if (s_img_bitmap) {
    uint8_t *dst = (uint8_t *)gbitmap_get_data(s_img_bitmap);
    uint16_t stride = gbitmap_get_bytes_per_row(s_img_bitmap);
    for (int y = 0; y < IMG_H; y++) {
      memcpy(dst + (size_t)y * stride, s_img_buf + (size_t)y * IMG_W, IMG_W);
    }
  }

  s_img_len = 0;
  prv_img_retry_stop();

  if (s_img_bitmap) {
    s_img_state = IMG_READY;
    s_img_fail_retries = 0;
    s_img_fail_wait = 0;
  } else {
    APP_LOG(APP_LOG_LEVEL_ERROR, "could not allocate image bitmap");
    s_img_state = IMG_LOADING;
  }
}

// ---------------------------------------------------------------------------
// Requests to the phone
//
// app_message_outbox_begin() fails while an earlier send is still in flight, and
// this code used to return without retrying — so the request simply vanished. It
// is invisible on the watch but expensive: a lost news request costs a whole
// interval (thirty minutes in normal use), because the countdown had already
// been reset, and lost image requests leave the placeholder up.
//
// Measured before the fix, over four minutes at a 10-second carousel and a
// one-minute refresh: 1 news request in 5, and 24 image requests in 53, never
// went out. Requests are parked here and retried instead.
//
// One slot is enough. A queued news request is never displaced, and an image
// request for a stale index is worth dropping anyway — the carousel asks again
// for whatever it is showing.
// ---------------------------------------------------------------------------
// The window has to outlast a phone-side restart: PebbleKit JS is torn down and
// rebuilt whenever the phone app is backgrounded, and a request that lands in
// that gap is answered with APP_MSG_SEND_TIMEOUT. Six seconds was not enough —
// observed giving up at the exact moment pkjs announced itself ready again —
// and giving up costs a whole refresh interval. Twenty seconds covers it for the
// price of a timer that almost never runs.
#define REQ_RETRY_MS   2000
#define REQ_MAX_TRIES  10

static uint32_t s_req_key = 0;      // 0 = nothing queued (keys start at 10000)
static int  s_req_value = 0;
static int  s_req_tries = 0;
static AppTimer *s_req_timer = NULL;

static bool prv_outbox_send(uint32_t key, int value) {
  DictionaryIterator *it;
  if (app_message_outbox_begin(&it) != APP_MSG_OK) return false;
  dict_write_int32(it, key, value);
  return app_message_outbox_send() == APP_MSG_OK;
}

static void prv_req_retry_cb(void *data) {
  s_req_timer = NULL;
  if (s_req_key == 0) return;

  if (prv_outbox_send(s_req_key, s_req_value)) {
    // The refresh countdown restarts only now, when the request is really out.
    if (s_req_key == MESSAGE_KEY_REQUEST_NEWS) s_minutes_since_refresh = 0;
    APP_LOG(APP_LOG_LEVEL_INFO, "request %d went out after %d retries",
            s_req_key, s_req_tries);
    s_req_key = 0;
    return;
  }

  if (++s_req_tries < REQ_MAX_TRIES) {
    s_req_timer = app_timer_register(REQ_RETRY_MS, prv_req_retry_cb, NULL);
  } else {
    APP_LOG(APP_LOG_LEVEL_ERROR, "request %d gave up", s_req_key);
    s_req_key = 0;
  }
}

/** Ask the phone for something, retrying while the outbox is busy. */
static bool prv_request(uint32_t key, int value) {
  if (prv_outbox_send(key, value)) {
    if (key == MESSAGE_KEY_REQUEST_NEWS) s_minutes_since_refresh = 0;
    return true;
  }

  if (s_req_key == MESSAGE_KEY_REQUEST_NEWS &&
      key != MESSAGE_KEY_REQUEST_NEWS) {
    return false;   // never let a photo displace a queued refresh
  }

  s_req_key = key;
  s_req_value = value;
  s_req_tries = 0;
  if (!s_req_timer) {
    s_req_timer = app_timer_register(REQ_RETRY_MS, prv_req_retry_cb, NULL);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Photo stall retry
//
// A dropped chunk aborts a transfer, and the carousel would not notice until its
// next step — five minutes away at night. This retries on its own short timer.
//
// It deliberately no longer lives in the carousel callback: that asked for the
// photo a second time in the same tick as the step, so the phone answered both,
// the interleaved chunk streams failed the sequence check, and the photo never
// settled. Measured: six aborted transfers in four minutes.
// ---------------------------------------------------------------------------
// The first wait is much longer than the ones after it. The phone has to fetch
// and decode the picture before the first chunk can arrive, and a slow network
// or a phone waking from doze easily takes ten seconds. Declaring a stall that
// early is what made the watch re-ask while the first transfer was still
// starting, and two streams for one headline is a picture neither side can
// finish — the watch sees interleaved sequence numbers and throws it away.
#define IMG_FIRST_WAIT_MS 15000
#define IMG_RETRY_MS       8000

static AppTimer *s_img_retry_timer = NULL;
static int s_img_last_len = 0;     // bytes seen at the last stall check

static void prv_img_retry_stop(void) {
  if (s_img_retry_timer) {
    app_timer_cancel(s_img_retry_timer);
    s_img_retry_timer = NULL;
  }
}

/**
 * (Re)start the stall check. This is the only place the timer is created, so
 * exactly one is ever pending and the stored handle always names it.
 *
 * It used to be created in two places on the retry path — once inside
 * prv_request_image() and once in the caller — which left the first timer
 * running with its handle overwritten. Two callbacks then arrived for one stall
 * and each of them could arm another, and nothing could cancel the orphans.
 */
static void prv_img_retry_arm(uint32_t ms) {
  prv_img_retry_stop();
  s_img_retry_timer = app_timer_register(ms, prv_img_retry_cb, NULL);
  if (!s_img_retry_timer) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "no timer for the photo stall check");
  }
}

static void prv_img_retry_cb(void *data) {
  s_img_retry_timer = NULL;
  if (s_img_state != IMG_LOADING) return;

  // Chunks arrived since the last check: the transfer is slow, not stalled.
  // Asking again would open a second stream and interleave the two.
  if (s_img_len > s_img_last_len) {
    s_img_last_len = s_img_len;
    s_img_attempts = 1;
    prv_img_retry_arm(IMG_RETRY_MS);
    return;
  }

  if (s_img_attempts >= IMG_MAX_ATTEMPTS) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "photo %d gave up after %d tries",
            s_img_index, s_img_attempts);
    // Failed, not "no picture": the minute tick re-asks this one rather than
    // leaving the block empty until the carousel comes back round.
    s_img_state = IMG_FAILED;
    s_img_fail_wait = 0;
    if (s_canvas) layer_mark_dirty(s_canvas);
    return;
  }

  s_img_attempts++;
  s_img_len = 0;
  s_img_seq = -1;
  APP_LOG(APP_LOG_LEVEL_INFO, "photo %d retry %d", s_img_index, s_img_attempts);
  prv_request_image(s_img_index);
}

/** Ask for a photo, and start the stall timer that covers a lost chunk. */
static void prv_request_image(int index) {
  // The timer is armed whether or not the ask went out on the first try. A
  // request parked behind a busy outbox can still be displaced by a refresh
  // request that arrives while it waits (`prv_request()` lets news replace a
  // queued image on purpose), and when that happens there is nothing
  // outstanding and nothing watching: the block sat on 载入中 until the carousel
  // happened to move to another headline. The stall timer is the only thing that
  // notices a photo nobody is fetching, so it always runs.
  s_img_last_len = 0;            // fresh transfer: nothing received yet
  prv_request(MESSAGE_KEY_REQUEST_IMAGE, index);
  prv_img_retry_arm(IMG_FIRST_WAIT_MS);
}

/**
 * Should the photo be withheld right now?
 *
 * Only when the owner has asked for a text-only night. Showing photos at night
 * is the default and is affordable: the recurring cost is two AppMessages per
 * rotation, and with the refresh stopped the phone's URL-keyed cache stays warm,
 * so a night costs one download per article rather than one per rotation.
 */
static bool prv_photos_withheld(void) {
  return s_night_quiet && !s_night_photos;
}

/**
 * Show the picture for `index`, clearing the old one first so a stale photo is
 * never left on screen next to a new headline.
 *
 * @return true when a photo was actually requested, so callers can tell "asked
 *         for it" from "already had it".
 */
static bool prv_show_index(int index) {
  // Nothing to do if the photo is already on screen *or already on its way*.
  // The LOADING case matters: at startup the settings push asks for photo 0,
  // then the arriving headline asks again while the first transfer is still
  // running. The phone answers both, the two chunk streams interleave, and the
  // sequence check throws the photo away — measured as "chunk out of sequence"
  // plus an APP_MSG_BUSY inbox drop within the first second of a launch.
  if (index == s_img_index &&
      (s_img_state == IMG_READY || s_img_state == IMG_LOADING)) {
    return false;
  }

  prv_img_release();
  prv_img_retry_stop();
  s_img_index = index;
  s_img_len = 0;
  s_img_seq = -1;
  s_img_total = 0;
  s_img_fail_retries = 0;
  s_img_fail_wait = 0;

  if (prv_photos_withheld()) {
    s_img_state = IMG_NONE;
    return false;
  }

  s_img_state = IMG_LOADING;
  s_img_attempts = 1;
  prv_request_image(index);
  return true;
}

/**
 * Re-apply the photo policy after the setting or the window changed.
 *
 * Turning photos off drops what is on screen; turning them on fetches the photo
 * for the headline already being shown. Both directions no-op when the state
 * already matches, because this runs on every settings push and every window
 * transition — re-requesting an image that is already on screen or in flight
 * would restart the transfer for nothing.
 */
static void prv_apply_photo_policy(void) {
  if (prv_photos_withheld()) {
    if (s_img_state == IMG_NONE && s_img_bitmap == NULL) return;   // already off
    prv_img_release();
    s_img_state = IMG_NONE;
    s_img_len = 0;
    s_img_seq = -1;
  } else {
    if (s_img_state == IMG_READY || s_img_state == IMG_LOADING) return;
    // A relaunch is waiting to restore the headline it was left on. Its picture
    // is not known until the batch arrives, so fetching the one for the index
    // the face happens to be at (0) would be thrown away a second later.
    if (s_restore_index >= 0) return;
    prv_img_release();
    s_img_index = -1;
    prv_show_index(s_news_index);
  }
  if (s_canvas) layer_mark_dirty(s_canvas);
}

// Placeholder drawn while loading, or when a headline carries no picture.
static void prv_draw_img_placeholder(GContext *ctx, GRect r, const char *caption) {
  // A miniature Mondrian composition so the block stays part of the painting.
  graphics_context_set_fill_color(ctx, C_RED);
  graphics_fill_rect(ctx, GRect(r.origin.x + 6, r.origin.y + 6, 26, 26),
                     0, GCornerNone);
  graphics_context_set_fill_color(ctx, C_YELLOW);
  graphics_fill_rect(ctx, GRect(r.origin.x + r.size.w - 32, r.origin.y + 6,
                                26, 16), 0, GCornerNone);
  graphics_context_set_fill_color(ctx, C_BLUE);
  graphics_fill_rect(ctx, GRect(r.origin.x + 6, r.origin.y + r.size.h - 32,
                                r.size.w - 12, 26), 0, GCornerNone);

  if (caption && caption[0]) {
    GSize cs = graphics_text_layout_get_content_size(
        caption, s_font_14, GRect(0, 0, r.size.w - 8, 40),
        GTextOverflowModeFill, GTextAlignmentCenter);

    int bw = cs.w + 8;
    int bh = cs.h + 2;
    if (bw > r.size.w - 8) bw = r.size.w - 8;
    GRect bg = GRect(r.origin.x + (r.size.w - bw) / 2,
                     r.origin.y + (r.size.h - bh) / 2, bw, bh);

    graphics_context_set_fill_color(ctx, C_PAPER);
    graphics_fill_rect(ctx, bg, 0, GCornerNone);
    graphics_context_set_stroke_color(ctx, C_INK);
    graphics_context_set_stroke_width(ctx, 1);
    graphics_draw_rect(ctx, bg);

    graphics_context_set_text_color(ctx, C_INK);
    graphics_draw_text(ctx, caption, s_font_14,
                       GRect(bg.origin.x, bg.origin.y, bg.size.w, bh),
                       GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  }
}

// ---------------------------------------------------------------------------
// News band: a red accent column carrying the feed label and the position, then
// the current headline.
// ---------------------------------------------------------------------------
static void prv_draw_news_band(GContext *ctx, GRect band) {
  graphics_context_set_fill_color(ctx, C_RED);
  graphics_fill_rect(ctx, GRect(band.origin.x, band.origin.y, ACC_W, 30),
                     0, GCornerNone);
  graphics_context_set_text_color(ctx, C_PAPER);
  graphics_draw_text(ctx, "新闻", s_font_14,
                     GRect(band.origin.x, band.origin.y + 7, ACC_W, 18),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);

  if (s_news_count > 0) {
    // Sized for the widest int the compiler must assume, not for the values
    // that actually reach it: a short buffer here only earns a
    // -Wformat-truncation warning that would bury a real one.
    static char cnt[24];
    snprintf(cnt, sizeof(cnt), "%d/%d", s_news_index + 1, s_news_count);
    graphics_context_set_text_color(ctx, C_INK);
    graphics_draw_text(ctx, cnt, s_font_14,
                       GRect(band.origin.x, band.origin.y + 32, ACC_W, 18),
                       GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  }

  graphics_context_set_fill_color(ctx, C_YELLOW);
  graphics_fill_rect(ctx, GRect(band.origin.x, band.origin.y + 52, ACC_W, 12),
                     0, GCornerNone);

  prv_draw_rule(ctx, GRect(band.origin.x + ACC_W, band.origin.y,
                           GRID, band.size.h));

  const int txt_x = band.origin.x + ACC_W + GRID + 2;
  graphics_context_set_text_color(ctx, C_INK);
  graphics_draw_text(ctx, s_news_text, s_font_14,
                     GRect(txt_x, band.origin.y + 2,
                           band.origin.x + band.size.w - txt_x - 4,
                           band.size.h - 4),
                     GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
}

// ---------------------------------------------------------------------------
// Media band: the photo, with the month calendar in a blue block beside it.
// ---------------------------------------------------------------------------

/**
 * Draw `text` centred in one calendar cell, with the text box offset by `dy`.
 *
 * The box is deliberately taller than the cell: graphics_draw_text lays text out
 * from the top of its box at the font's full line height, so a box exactly one
 * cell tall clips the glyphs rather than centring them — the same trap the old
 * weekday block worked around.
 */
static void prv_draw_cell(GContext *ctx, GRect cell, const char *text,
                          GColor color, GFont font, int dy) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font,
                     GRect(cell.origin.x, cell.origin.y + dy,
                           cell.size.w, cell.size.h + 4),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);
}

// Where the day-number face puts its ink inside the text box, measured off a
// rendered frame: with the box top at T the digits occupy T+2 .. T+7. The API
// reports the line box, not the ink box, so these cannot be derived from
// graphics_text_layout_get_content_size() — they belong to the 8 px face.
#define DIGIT_INK_TOP 2
#define DIGIT_INK_H   6

/** Text-box offset that centres the day numbers in a row of `row_h` pixels. */
static int prv_digit_dy(int row_h) {
  return (row_h - DIGIT_INK_H) / 2 - DIGIT_INK_TOP;
}

/**
 * The whole current month, Monday first, with today blocked out in red.
 *
 * The grid is 7 x up to 6 at 10 px, which is the largest face that fits: seven
 * full-width characters share the 76 px inside the block, and a two-digit day
 * has to sit in a 10.9 px column. Row height follows the month — a 5-row month
 * gets taller cells than a 6-row one — and the grid is centred in whatever space
 * is left so both look deliberate.
 */
static void prv_draw_calendar(GContext *ctx, GRect block) {
  prv_draw_block(ctx, block, C_BLUE);

  const int x0 = block.origin.x + 1;          // inside the 1 px border
  const int y0 = block.origin.y + 1;
  const int w  = block.size.w - 2;
  const int h  = block.size.h - 2;

  const int title_h  = 11;
  const int header_h = 11;
  const int grid_h   = h - title_h - header_h;

  int rows = (s_cal_first_col + s_cal_days + 6) / 7;
  if (rows < 1) rows = 1;

  const int col_w = w / 7;
  const int row_h = grid_h / rows;

  const int gx = x0 + (w - 7 * col_w) / 2;
  const int gy = y0 + title_h + header_h + (grid_h - rows * row_h) / 2;

  // The month heading, left-aligned the way a printed calendar sets it.
  graphics_context_set_text_color(ctx, C_PAPER);
  graphics_draw_text(ctx, s_month_text, s_font_10,
                     GRect(x0 + 2, y0 - 1, w - 4, title_h + 4),
                     GTextOverflowModeFill, GTextAlignmentLeft, NULL);

  for (int c = 0; c < 7; c++) {
    prv_draw_cell(ctx, GRect(gx + c * col_w, y0 + title_h, col_w, header_h),
                  CAL_HDR[c], C_PAPER, s_font_10, -1);
  }

  // Wider than any day number needs, for the same reason as the counter above.
  char num[16];
  const int dy = prv_digit_dy(row_h);
  for (int d = 1; d <= s_cal_days; d++) {
    int slot = s_cal_first_col + d - 1;
    GRect cell = GRect(gx + (slot % 7) * col_w,
                       gy + (slot / 7) * row_h, col_w, row_h);

    // Today is the one cell that is not blue: a red block, as the painting
    // would have it, with the number reversed out of it.
    if (d == s_cal_today) {
      graphics_context_set_fill_color(ctx, C_RED);
      graphics_fill_rect(ctx, cell, 0, GCornerNone);
    }

    snprintf(num, sizeof(num), "%d", d);
    prv_draw_cell(ctx, cell, num, C_PAPER, s_font_d8, dy);
  }
}

static void prv_draw_media_band(GContext *ctx, GRect band) {
  GRect photo = GRect(IMG_X, band.origin.y, IMG_W, IMG_H);

  if (s_img_state == IMG_READY && s_img_bitmap) {
    graphics_context_set_compositing_mode(ctx, GCompOpSet);
    graphics_draw_bitmap_in_rect(ctx, s_img_bitmap, photo);
    graphics_context_set_compositing_mode(ctx, GCompOpAssign);
  } else {
    const char *caption = prv_photos_withheld() ? "夜间省电"
                        : (s_img_state == IMG_LOADING ? "载入中" : "暂无图");
    prv_draw_img_placeholder(ctx, photo, caption);
  }

  graphics_context_set_stroke_color(ctx, C_INK);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, photo);

  prv_draw_calendar(ctx, GRect(DATE_X, band.origin.y, DATE_W, IMG_H));
}

// ---------------------------------------------------------------------------
// Footer band: what the face is doing, and the painting's colour blocks.
// ---------------------------------------------------------------------------
/**
 * The phone's charge, in the footer where the painting's colour blocks used to
 * be.
 *
 * Deliberately a *vertical* gauge: the watch's own battery sits in the status
 * band as a horizontal outline, and two identical bars on one face would read as
 * the same measurement twice. A phone-shaped outline filled from the bottom, with
 * the number beside it, cannot be mistaken for anything else.
 *
 * `level < 0` means no reading has arrived yet — which is not 0%, and must not
 * look like it, so the glyph is drawn empty and the number shows "--".
 */
static void prv_draw_phone_batt(GContext *ctx, GRect band) {
  const int gx = band.origin.x + band.size.w - 6 - 56;
  const int gy = band.origin.y + 5;
  const int gw = 11;
  const int gh = 20;

  const bool known = (s_phone_batt >= 0);
  const bool low   = known && s_phone_batt <= 20;

  // Body, with a speaker line at the top and a home button at the bottom.
  graphics_context_set_stroke_color(ctx, C_INK);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_round_rect(ctx, GRect(gx, gy, gw, gh), 2);
  graphics_context_set_fill_color(ctx, C_INK);
  graphics_fill_rect(ctx, GRect(gx + 4, gy + 2, 3, 1), 0, GCornerNone);
  graphics_fill_rect(ctx, GRect(gx + 4, gy + gh - 3, 3, 1), 0, GCornerNone);

  // The screen is the gauge: filled from the bottom, 12 px of travel.
  const int sy = gy + 5;
  const int sh = gh - 10;
  if (known) {
    int fill = (sh * s_phone_batt) / 100;
    if (fill < 1) fill = 1;
    graphics_context_set_fill_color(ctx, low ? C_RED : C_CHARGE_OK);
    graphics_fill_rect(ctx, GRect(gx + 3, sy + sh - fill, gw - 6, fill),
                       0, GCornerNone);
  }

  if (s_phone_charging) {
    // A bolt beside the gauge rather than inside it: over a filled screen the
    // two shapes fight, and at 6 px wide neither survives.
    const int bx = gx + gw + 2;
    const int by = gy + 5;
    graphics_context_set_stroke_color(ctx, C_INK);
    graphics_context_set_stroke_width(ctx, 1);
    graphics_draw_line(ctx, GPoint(bx + 4, by - 1), GPoint(bx, by + 6));
    graphics_draw_line(ctx, GPoint(bx, by + 6),     GPoint(bx + 4, by + 6));
    graphics_draw_line(ctx, GPoint(bx + 4, by + 6), GPoint(bx, by + 12));
  }

  char pct[8];
  if (known) {
    snprintf(pct, sizeof(pct), "%d%%", s_phone_batt);
  } else {
    snprintf(pct, sizeof(pct), "--");
  }
  graphics_context_set_text_color(ctx, low ? C_RED : C_INK);
  graphics_draw_text(ctx, pct, s_font_14,
                     GRect(gx + gw + 1, gy - 1, 45, gh + 4),
                     GTextOverflowModeFill, GTextAlignmentRight, NULL);
}

static void prv_draw_footer(GContext *ctx, GRect band) {
  // The status word stops short of the phone gauge so the two cannot collide,
  // whatever the status text happens to be.
  graphics_context_set_text_color(ctx, C_INK);
  graphics_draw_text(ctx, s_status_text, s_font_14,
                     GRect(band.origin.x + 6, band.origin.y + 6,
                           band.size.w - 12 - 60, band.size.h - 8),
                     GTextOverflowModeFill, GTextAlignmentLeft, NULL);

  prv_draw_phone_batt(ctx, band);
}

// ---------------------------------------------------------------------------
// The whole composition is one canvas.
// ---------------------------------------------------------------------------
static void prv_canvas_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  const int W = b.size.w;          // 200 on emery
  const int H = b.size.h;          // 228 on emery

  graphics_context_set_fill_color(ctx, C_PAPER);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  GRect status = GRect(MARGIN, STATUS_Y, W - GRID, STATUS_H);
  GRect news   = GRect(MARGIN, NEWS_Y,   W - GRID, NEWS_H);
  GRect media  = GRect(MARGIN, MEDIA_Y,  W - GRID, IMG_H);
  GRect foot   = GRect(MARGIN, FOOT_Y,   W - GRID, H - FOOT_Y - MARGIN);

  prv_draw_block(ctx, status, C_PAPER);
  prv_draw_block(ctx, news,   C_PAPER);
  prv_draw_block(ctx, foot,   C_PAPER);

  // ---- status band: BT | DND | clock | battery ----------------------------
  const int clock_x = 56;
  const int clock_w = 88;
  prv_draw_rule(ctx, GRect(clock_x - GRID, STATUS_Y, GRID, STATUS_H));
  prv_draw_rule(ctx, GRect(clock_x + clock_w, STATUS_Y, GRID, STATUS_H));

  prv_bt_glyph(ctx,  GPoint(15, STATUS_Y + STATUS_H / 2), s_bt);
  prv_dnd_glyph(ctx, GPoint(40, STATUS_Y + STATUS_H / 2), s_dnd);

  const int bat_x = clock_x + clock_w + GRID;
  const int bat_w = W - MARGIN - bat_x;
  prv_draw_block(ctx, GRect(bat_x, STATUS_Y, bat_w, STATUS_H), C_YELLOW);

  prv_battery_glyph(ctx, GRect(bat_x + 4, STATUS_Y + 7, 20, 9),
                    s_battery, s_charging);
  graphics_context_set_text_color(ctx, C_INK);
  graphics_draw_text(ctx, s_pct_text, s_font_14,
                     GRect(bat_x + 2, STATUS_Y + 17, bat_w - 4, 16),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);

  graphics_context_set_text_color(ctx, C_INK);
  graphics_draw_text(ctx, s_time_text,
                     prv_fit_time_font(s_time_text, clock_w, STATUS_H),
                     GRect(clock_x, STATUS_Y, clock_w, STATUS_H),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);

  prv_draw_news_band(ctx, news);
  prv_draw_media_band(ctx, media);
  prv_draw_footer(ctx, foot);
}

// ---------------------------------------------------------------------------
// Time, refresh state and the footer sentence
// ---------------------------------------------------------------------------
// The month block
// ---------------------------------------------------------------------------

/**
 * Work out the grid for the month `t` falls in.
 *
 * The month's shape is derived from today's date rather than from a table of
 * month lengths plus a starting weekday: the weekday of the 1st is just today's
 * weekday stepped back (tm_mday - 1) days, which is exact and needs no mktime()
 * and therefore no timezone handling.
 */
static void prv_calendar_update(struct tm *t) {
  static const int MDAYS[12] = {31,28,31,30,31,30,31,31,30,31,30,31};
  int mon = t->tm_mon;                 // 0-11
  int year = t->tm_year + 1900;

  int days = MDAYS[(mon < 0 || mon > 11) ? 0 : mon];
  if (mon == 1 && year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) {
    days = 29;
  }

  int wday_first = ((t->tm_wday - (t->tm_mday - 1)) % 7 + 7) % 7;   // 0 = Sunday
  s_cal_first_col = (wday_first + 6) % 7;   // grid runs Monday first

  s_cal_days  = days;
  s_cal_today = t->tm_mday;

  snprintf(s_month_text, sizeof(s_month_text), "%d月", mon + 1);

  APP_LOG(APP_LOG_LEVEL_INFO, "calendar: %d月, %d days, starts %s",
          mon + 1, days, CAL_HDR[s_cal_first_col]);
}

// ---------------------------------------------------------------------------
static void prv_update_time(void) {
  time_t now = time(NULL);
  struct tm *t = localtime(&now);
  if (!t) return;

  // Quiet Time has no change notification, so sample it on every update.
  s_dnd = quiet_time_is_active();

  strftime(s_time_text, sizeof(s_time_text),
           clock_is_24h_style() ? "%H:%M" : "%I:%M", t);

  prv_calendar_update(t);

  snprintf(s_pct_text, sizeof(s_pct_text), "%d%%", s_battery);

  // The footer says what the face is doing. A failure from the phone outranks
  // the resting states: it is the one line the owner needs to see, and the
  // headlines above it are now the last good batch rather than an error string.
  snprintf(s_status_text, sizeof(s_status_text), "%s",
           s_refreshing ? "正在刷新"
                        : (s_has_error ? s_last_error
                                       : (s_night_quiet ? "夜间省电"
                                         : (s_charging ? "充电中"
                                           : (!s_bt ? "蓝牙未连接"
                                              : (s_dnd ? "勿扰模式"
                                                       : "3DM新闻"))))));
}

/**
 * Is `hour` inside the quiet window?
 *
 * The window normally wraps midnight (23 -> 6), which makes it two ranges
 * rather than one, so the comparison differs depending on which side is later.
 * Equal endpoints are treated as "no window" instead of "all day".
 */
static bool prv_hour_in_night(int hour) {
  if (!s_night_enabled) return false;
  if (s_night_start == s_night_end) return false;
  if (s_night_start < s_night_end) {
    return hour >= s_night_start && hour < s_night_end;
  }
  return hour >= s_night_start || hour < s_night_end;
}

/**
 * Enter or leave the quiet window.
 *
 * Called from the minute tick, so the transition happens within a minute of the
 * boundary.
 *
 * The headlines keep carouselling and the photos keep loading in both
 * directions. What changes is the pace: the night rotation is slower, so the
 * timer is rescheduled on every transition. The refresh countdown is reset on
 * the way out so the first daytime fetch is a full interval away.
 */
static int prv_carousel_period(void);
static void prv_carousel_reschedule(void);

static void prv_check_night(void) {
  time_t now = time(NULL);
  struct tm *t = localtime(&now);
  if (!t) return;

  bool night = prv_hour_in_night(t->tm_hour);
  if (night == s_night_quiet) return;

  s_night_quiet = night;

  if (night) {
    s_refreshing = false;
    APP_LOG(APP_LOG_LEVEL_INFO,
            "night quiet: on (%02d:00-%02d:00), rotation %ds, photos %s",
            s_night_start, s_night_end, prv_carousel_period(),
            s_night_photos ? "on" : "off");
  } else {
    s_minutes_since_refresh = 0;
    APP_LOG(APP_LOG_LEVEL_INFO, "night quiet: off, rotation %ds",
            prv_carousel_period());
  }

  // The interval and the photo policy both follow from the window.
  prv_apply_photo_policy();
  prv_carousel_reschedule();

  prv_update_time();
  if (s_canvas) layer_mark_dirty(s_canvas);
}

static void prv_request_news(void) {
  // Logged either way. The refresh is a chain — outbox, the phone's fetch, the
  // batch of headings coming back — and a link that goes quiet produces no error
  // anywhere; the only symptom is news that stops changing, which reads exactly
  // like a dead source. One line per attempt makes the cadence visible in a log.
  if (prv_request(MESSAGE_KEY_REQUEST_NEWS, 1)) {
    APP_LOG(APP_LOG_LEVEL_INFO, "refresh requested");
  } else {
    APP_LOG(APP_LOG_LEVEL_INFO, "refresh queued (outbox busy)");
  }
}

/** Ask the phone for its charge. Harmless to repeat; the phone just re-sends. */
static void prv_query_phone_batt(void) {
  if (!s_bt) return;
  if (s_phone_batt != PHONE_BATT_UNKNOWN) return;
  if (s_phone_batt_tries >= PHONE_BATT_TRIES) return;

  s_phone_batt_tries++;

  // prv_request() returns false both for "queued behind a busy outbox" and for
  // "refused, because a refresh is already queued" — and it refuses to displace a
  // refresh on purpose. Those want different log lines: one is going out shortly,
  // the other is not going out at all, and saying "queued" for both is how a
  // silent drop gets read as a delivery.
  bool sent = prv_request(MESSAGE_KEY_QUERY_PHONE_BATT, 1);
  APP_LOG(APP_LOG_LEVEL_INFO, "phone battery: %s (try %d)",
          sent ? "asked"
               : (s_req_key == MESSAGE_KEY_QUERY_PHONE_BATT
                    ? "ask queued" : "ask declined, outbox busy"),
          s_phone_batt_tries);
}

static void prv_refresh_timeout_cb(void *data) {
  if (s_refreshing) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "refresh timed out after %dms",
            REFRESH_TIMEOUT_MS);
    s_refreshing = false;
    s_refresh_watchdog = 0;
    prv_update_time();
    if (s_canvas) layer_mark_dirty(s_canvas);
  }
}

/**
 * Is a failed refresh still being retried on the short cadence?
 *
 * This is what carries the retries through the quiet window. The window exists
 * to stop fetching, and it still does — but a failure that has just been reported
 * is not the case it was written for, and without this the notice would sit on
 * the face until 06:00 because nothing else would ever clear it.
 */
static bool prv_retrying(void) {
  return s_fail_streak > 0 && s_fail_streak <= REFRESH_RETRY_MAX;
}

/**
 * Ask the phone for fresh headlines and show that we are waiting.
 *
 * The timeout matters: a watchface has no visible error channel, so without it
 * a failed refresh would leave "正在刷新" on screen indefinitely.
 */
static void prv_start_refresh(void) {
  if (s_night_quiet && !s_news_missing && !prv_retrying()) return;

  // Already waiting on the phone, or the request is still queued behind a busy
  // outbox: do not stack another one on top. The countdown is not reset here —
  // prv_request() does that once the message has really gone out, so a request
  // that had to be queued no longer costs a whole interval.
  if (s_refreshing || s_req_key == MESSAGE_KEY_REQUEST_NEWS) return;

  s_refreshing = true;
  s_refresh_watchdog = 0;
  prv_update_time();
  if (s_canvas) layer_mark_dirty(s_canvas);

  // Fast path only. This timer is not guaranteed to exist — see the minute
  // watchdog in prv_tick(), which is what actually keeps the latch honest.
  if (!app_timer_register(REFRESH_TIMEOUT_MS, prv_refresh_timeout_cb, NULL)) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "no timer for the refresh timeout");
  }
  prv_request_news();
}

// ---------------------------------------------------------------------------
// Carousel
// ---------------------------------------------------------------------------

/**
 * The rotation to use right now.
 *
 * Inside the quiet window a slower one applies: each step ships a photo over
 * Bluetooth, so stretching the interval is what keeps night photos affordable.
 * A night interval of 0 means "same as daytime".
 */
static int prv_carousel_period(void) {
  if (s_night_quiet && s_night_carousel_sec > 0) return s_night_carousel_sec;
  return s_carousel_sec;
}

static bool prv_carousel_step(int delta) {
  if (s_news_count < 1) return false;

  s_news_index = (s_news_index + delta) % s_news_count;
  if (s_news_index < 0) s_news_index += s_news_count;

  APP_LOG(APP_LOG_LEVEL_INFO, "carousel -> %d/%d", s_news_index + 1, s_news_count);
  prv_set_news_text();
  bool requested = prv_show_index(s_news_index);
  if (s_canvas) layer_mark_dirty(s_canvas);
  return requested;
}

static void prv_carousel_cb(void *data) {
  s_carousel_timer = NULL;

  // The step asks for the photo itself; a stalled transfer is covered by
  // prv_img_retry_cb, not here.
  prv_carousel_step(1);

  int period = prv_carousel_period();
  if (period > 0) {
    s_carousel_timer = app_timer_register(period * 1000,
                                         prv_carousel_cb, NULL);
  }
}

static void prv_carousel_reschedule(void) {
  if (s_carousel_timer) {
    app_timer_cancel(s_carousel_timer);
    s_carousel_timer = NULL;
  }
  int period = prv_carousel_period();
  if (period > 0) {
    s_carousel_timer = app_timer_register(period * 1000,
                                         prv_carousel_cb, NULL);
  }
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------
static void prv_battery(BatteryChargeState st) {
  s_battery = st.charge_percent;
  s_charging = st.is_charging || st.is_plugged;
  prv_update_time();
  if (s_canvas) layer_mark_dirty(s_canvas);
}

static void prv_bt_cb(bool connected) {
  s_bt = connected;
  if (!connected) vibes_short_pulse();
  prv_update_time();
  if (s_canvas) layer_mark_dirty(s_canvas);

  if (connected) {
    // Anything the phone pushed while the link was down was lost with it, so the
    // reading on screen is now of unknown age. Re-ask for it.
    s_phone_batt = PHONE_BATT_UNKNOWN;
    s_phone_batt_tries = 0;
    s_phone_batt_wait = PHONE_BATT_EVERY_MIN;   // ask on the next tick
    prv_query_phone_batt();
  }
}

static void prv_tick(struct tm *tick_time, TimeUnits units_changed) {
  prv_update_time();

  // Enter or leave the quiet window; the minute tick is the natural place to
  // notice a boundary crossing.
  prv_check_night();

  if (s_canvas) layer_mark_dirty(s_canvas);

  // Auto refresh, counted in minutes because that is the tick we already have.
  // The quiet window suppresses it, except when there is nothing to show, or
  // when the last attempt failed and is still being retried: then the face keeps
  // trying, so neither a failure nor an empty face outlasts the night.
  if ((units_changed & MINUTE_UNIT) && s_refresh_min > 0 &&
      (!s_night_quiet || s_news_missing || prv_retrying())) {
    int due = prv_retrying() ? REFRESH_RETRY_MIN : s_refresh_min;
    if (++s_minutes_since_refresh >= due) {
      prv_start_refresh();
    }
  }

  // Re-ask for the phone's charge while it is still unknown. A reading pushed
  // during a Bluetooth drop is simply lost, so this is what the face falls back
  // on; it stops the moment one arrives, and stops for good if the phone answers
  // that it cannot report a level at all.
  if ((units_changed & MINUTE_UNIT) &&
      s_phone_batt == PHONE_BATT_UNKNOWN && s_bt) {
    if (++s_phone_batt_wait >= PHONE_BATT_EVERY_MIN) {
      s_phone_batt_wait = 0;
      prv_query_phone_batt();
    }
  }

  // A photo that failed is re-asked here, on the minute tick, a couple of
  // minutes apart. Its own three attempts are spent by the time it reaches this
  // state, and waiting for the carousel to come back round is twenty rotations —
  // over an hour at night — while the user is looking at an empty block now.
  // Bounded, so a headline with a genuinely broken picture is not fetched
  // forever; a headline the phone reports has *no* picture is IMG_NONE and is
  // not retried at all.
  if ((units_changed & MINUTE_UNIT) && s_img_state == IMG_FAILED &&
      !prv_photos_withheld() && s_img_fail_retries < IMG_FAIL_MAX_RETRIES) {
    if (++s_img_fail_wait >= IMG_FAIL_RETRY_MIN) {
      s_img_fail_wait = 0;
      s_img_fail_retries++;
      APP_LOG(APP_LOG_LEVEL_INFO, "photo %d failed; retry %d/%d",
              s_img_index, s_img_fail_retries, IMG_FAIL_MAX_RETRIES);
      s_img_len = 0;
      s_img_seq = -1;
      s_img_attempts = 1;
      s_img_state = IMG_LOADING;
      prv_request_image(s_img_index);
      if (s_canvas) layer_mark_dirty(s_canvas);
    }
  } else if (s_img_state != IMG_FAILED) {
    s_img_fail_wait = 0;
  }

  // Watchdog on the refresh latch. Everything that sets `s_refreshing` or queues
  // a REQUEST_NEWS also arranges to clear it, but two of those arrangements are
  // app timers, and app_timer_register() silently returns NULL when the timer
  // pool is full. Nothing else would ever notice: the countdown keeps running,
  // prv_start_refresh() keeps returning at the guard, and the face shows its last
  // batch forever. Three minutes is far longer than a healthy refresh (the
  // phone answers in about a second) and far shorter than an interval.
  if (!s_refreshing && s_req_key != MESSAGE_KEY_REQUEST_NEWS) {
    s_refresh_watchdog = 0;
  } else if (++s_refresh_watchdog >= REFRESH_STALL_MIN) {
    APP_LOG(APP_LOG_LEVEL_WARNING,
            "refresh stalled %d min (refreshing=%d queued=%u, tries=%d); retrying",
            s_refresh_watchdog, s_refreshing ? 1 : 0,
            (unsigned)s_req_key, s_req_tries);
    s_refreshing = false;
    if (s_req_key == MESSAGE_KEY_REQUEST_NEWS) s_req_key = 0;
    s_refresh_watchdog = 0;
    prv_update_time();
  }
}

// ---------------------------------------------------------------------------
// AppMessage
// ---------------------------------------------------------------------------
static void prv_handle_image(DictionaryIterator *it) {
  Tuple *idx_t   = dict_find(it, MESSAGE_KEY_IMG_INDEX);
  Tuple *mode_t  = dict_find(it, MESSAGE_KEY_IMG_MODE);
  Tuple *seq_t   = dict_find(it, MESSAGE_KEY_IMG_SEQ);
  Tuple *total_t = dict_find(it, MESSAGE_KEY_IMG_TOTAL);
  Tuple *data_t  = dict_find(it, MESSAGE_KEY_IMG_DATA);

  if (!mode_t) return;

  int idx = idx_t ? (int)idx_t->value->int32 : 0;

  // Drop anything that arrived for a headline we have already moved past.
  if (idx != s_img_index) return;

  // A transfer started just before photos were withheld would otherwise finish
  // and put a picture back on screen.
  if (prv_photos_withheld()) {
    s_img_len = 0;
    s_img_seq = -1;
    return;
  }

  int mode = (int)mode_t->value->int32;
  if (mode == MODE_NONE) {
    prv_img_release();
    s_img_state = IMG_NONE;
    s_img_len = 0;
    return;
  }
  if (mode == MODE_FAIL) {
    // The phone tried and could not. Worth retrying, unlike "this article has
    // no picture", so this is its own state: the minute tick carries it.
    prv_img_release();
    s_img_state = IMG_FAILED;
    s_img_len = 0;
    s_img_seq = -1;
    s_img_fail_wait = 0;
    return;
  }

  int seq = seq_t ? (int)seq_t->value->int32 : 0;
  int total = total_t ? (int)total_t->value->int32 : 1;

  if (seq == 0) {
    s_img_len = 0;
    s_img_mode = mode;
    s_img_total = total;
  } else if (mode != s_img_mode || seq != s_img_seq + 1) {
    // Missing or out-of-order chunk: abandon this attempt rather than draw a
    // half-decoded picture. The carousel will ask again.
    APP_LOG(APP_LOG_LEVEL_ERROR, "image chunk out of sequence (%d after %d)",
            seq, s_img_seq);
    s_img_len = 0;
    s_img_state = IMG_LOADING;
    s_img_seq = -1;
    return;
  }

  if (data_t) {
    int len = data_t->length;
    if (len > 0 && s_img_len + len <= IMG_BUF_MAX) {
      memcpy(s_img_buf + s_img_len, data_t->value->data, len);
      s_img_len += len;
    } else {
      APP_LOG(APP_LOG_LEVEL_ERROR, "image overflow (%d + %d)", s_img_len, len);
      s_img_len = 0;
      s_img_state = IMG_LOADING;
      s_img_seq = -1;
      return;
    }
  }

  s_img_seq = seq;

  if (seq >= total - 1) {
    s_img_seq = -1;
    prv_img_finalize();
  }
}

static void prv_inbox(DictionaryIterator *it, void *context) {
  Tuple *title  = dict_find(it, MESSAGE_KEY_NEWS_TITLE);
  Tuple *index  = dict_find(it, MESSAGE_KEY_NEWS_INDEX);
  Tuple *total  = dict_find(it, MESSAGE_KEY_NEWS_TOTAL);
  Tuple *source = dict_find(it, MESSAGE_KEY_NEWS_SOURCE);
  Tuple *carousel = dict_find(it, MESSAGE_KEY_SET_CAROUSEL_SEC);
  Tuple *refresh  = dict_find(it, MESSAGE_KEY_SET_REFRESH_MIN);
  Tuple *night_on = dict_find(it, MESSAGE_KEY_SET_NIGHT_ENABLED);
  Tuple *night_a  = dict_find(it, MESSAGE_KEY_SET_NIGHT_START);
  Tuple *night_b  = dict_find(it, MESSAGE_KEY_SET_NIGHT_END);
  Tuple *night_c  = dict_find(it, MESSAGE_KEY_SET_NIGHT_CAROUSEL_SEC);
  Tuple *night_p  = dict_find(it, MESSAGE_KEY_SET_NIGHT_PHOTOS);
  Tuple *pb_level = dict_find(it, MESSAGE_KEY_PHONE_BATT_LEVEL);
  Tuple *pb_chg   = dict_find(it, MESSAGE_KEY_PHONE_BATT_CHARGING);

  // The phone's charge arrives on its own, whenever the phone's gauge moves.
  if (pb_level || pb_chg) {
    if (pb_level) {
      int v = (int)pb_level->value->int32;
      if (v < 0) {
        // The phone answered "I cannot report a level" — a different thing from
        // a level of zero, and the one answer that should stop the watch asking.
        s_phone_batt = PHONE_BATT_UNSUPPORTED;
      } else {
        s_phone_batt = (v > 100) ? 100 : v;
      }
      if (s_phone_batt >= 0) s_phone_batt_tries = 0;
    }
    if (pb_chg) s_phone_charging = (pb_chg->value->int32 != 0);
    APP_LOG(APP_LOG_LEVEL_INFO, "phone battery: %s",
            s_phone_batt == PHONE_BATT_UNSUPPORTED ? "not reported by this phone"
            : s_phone_batt < 0 ? "unknown" : "reading received");
    if (s_canvas) layer_mark_dirty(s_canvas);
    // Deliberately not returning: a settings push and a battery reading can
    // share a dictionary, and the battery must not swallow the settings.
  }

  // Settings can arrive on their own or alongside headlines.
  if (carousel || refresh || night_on || night_a || night_b || night_c || night_p) {
    if (carousel) {
      int v = (int)carousel->value->int32;
      s_carousel_sec = (v < 0) ? 0 : v;
    }
    if (refresh) {
      int v = (int)refresh->value->int32;
      s_refresh_min = (v < 0) ? 0 : v;
      s_minutes_since_refresh = 0;
    }
    if (night_on) s_night_enabled = (night_on->value->int32 != 0);
    if (night_a)  s_night_start = (int)night_a->value->int32 % 24;
    if (night_b)  s_night_end   = (int)night_b->value->int32 % 24;
    if (night_c) {
      int v = (int)night_c->value->int32;
      s_night_carousel_sec = (v < 0) ? 0 : v;
    }
    if (night_p) s_night_photos = (night_p->value->int32 != 0);

    APP_LOG(APP_LOG_LEVEL_INFO,
            "settings: carousel %ds (night %ds) refresh %dmin "
            "night %s %02d-%02d photos %s",
            s_carousel_sec, s_night_carousel_sec, s_refresh_min,
            s_night_enabled ? "on" : "off", s_night_start, s_night_end,
            s_night_photos ? "on" : "off");

    // Re-evaluate the window against the new values: a change can move us into
    // or out of it immediately, and the photo policy follows from that.
    prv_check_night();
    prv_apply_photo_policy();
    prv_carousel_reschedule();
    prv_update_time();
    if (s_canvas) layer_mark_dirty(s_canvas);
  }

  // A bare source string is a status/error notice, not a headline.
  if (source && !title) {
    // Keep the headlines that are already on screen and report the notice in the
    // footer instead. Writing it into s_news[0] and setting the count to 1 turned
    // one failed refresh into a face that showed nothing but the error — a
    // momentary network problem looked like a dead watchface, and it threw away
    // the only content the watch had until the next fetch succeeded. The count
    // drops to the notice only when there is genuinely nothing else.
    bool had_news = (s_news_count > 0);

    snprintf(s_last_error, sizeof(s_last_error), "%s", source->value->cstring);
    s_refreshing = false;
    s_refresh_watchdog = 0;

    s_fail_streak++;
    if (s_fail_streak > REFRESH_RETRY_MAX) {
      // Out of short retries. The failure has stopped being news — the face
      // cannot fix the phone's network by staring at it, and the news it holds
      // is still valid — so the notice retires and the next attempt waits a
      // full interval. Resetting the streak is what lets a later outage raise
      // a fresh notice instead of being silent forever.
      s_fail_streak = 0;
      s_has_error = false;
      s_minutes_since_refresh = 0;
    } else {
      s_has_error = true;
    }

    if (!had_news) {
      snprintf(s_news[0], NEWS_MAX, "%s", s_last_error);
      s_news_count = 1;
      s_news_index = 0;
      // Nothing to go back to: a restore would only put the notice in place.
      s_restore_index = -1;
    }
    s_news_missing = !had_news;     // the last attempt did not deliver

    APP_LOG(APP_LOG_LEVEL_WARNING,
            "phone reported '%s' (%d headlines kept, attempt %d/%d); "
            "notice %s, next try in %d min",
            s_last_error, had_news ? s_news_count : 0,
            s_fail_streak ? s_fail_streak : REFRESH_RETRY_MAX + 1,
            REFRESH_RETRY_MAX + 1,
            s_has_error ? "shown" : "retired",
            prv_retrying() ? REFRESH_RETRY_MIN : s_refresh_min);

    prv_set_news_text();
    prv_update_time();
    if (s_canvas) layer_mark_dirty(s_canvas);
    return;
  }

  if (!title) {
    // Not a headline, not settings, not a notice — must be an image chunk.
    if (dict_find(it, MESSAGE_KEY_IMG_MODE)) {
      prv_handle_image(it);
      if (s_canvas) layer_mark_dirty(s_canvas);
    }
    return;
  }

  int idx = index ? (int)index->value->int32 : 0;
  if (total) {
    int n = (int)total->value->int32;
    s_news_count = (n < 0) ? 0 : (n > NEWS_SLOTS ? NEWS_SLOTS : n);
  }
  if (idx < 0) idx = 0;
  if (idx >= NEWS_SLOTS) idx = NEWS_SLOTS - 1;

  snprintf(s_news[idx], NEWS_MAX, "%s", title->value->cstring);
  if (idx + 1 > s_news_count) s_news_count = idx + 1;

  // The first headline of a batch means a fresh fetch has landed: jump back to
  // the newest story and load its photo.
  if (idx == 0) {
    s_refreshing = false;
    s_refresh_watchdog = 0;
    s_news_missing = false;     // a real batch landed
    s_fail_streak = 0;          // any earlier failure is over
    s_has_error = false;        // the footer can go back to its resting text
    s_last_error[0] = '\0';
    s_news_index = 0;
    // The photo on screen may belong to a different article: the feed is a
    // rolling window, so "headline 0" is a different story as soon as anything
    // new arrives. The index cannot tell them apart, so ask for the picture
    // again; the phone answers from its URL-keyed store, which costs the seven
    // chunks and no download.
    s_img_index = -1;
    prv_set_news_text();
    prv_update_time();
    // A relaunch is on its way back to the headline the reader was on; asking
    // for picture 0 here would only be thrown away when the batch completes.
    if (s_restore_index < 0) prv_show_index(0);
    if (s_canvas) layer_mark_dirty(s_canvas);
    return;
  }

  // The batch is complete with its last title, so every headline on the face is
  // now real. If this session is a relaunch, go back to where the reader was —
  // here rather than at index 0, because the title (and its photo) have to exist
  // before the face jumps, or the band flashes empty on the way.
  if (s_restore_index >= 0 && idx >= s_news_count - 1) {
    int want = s_restore_index;
    s_restore_index = -1;
    if (want >= s_news_count) want = s_news_count - 1;
    if (want < 0) want = 0;
    s_news_index = want;
    s_img_index = -1;
    APP_LOG(APP_LOG_LEVEL_INFO, "restored headline %d/%d from the last session",
            want + 1, s_news_count);
    prv_set_news_text();
    prv_show_index(want);
    if (s_canvas) layer_mark_dirty(s_canvas);
    return;
  }

  prv_set_news_text();
  if (s_canvas) layer_mark_dirty(s_canvas);
}

static void prv_inbox_dropped(AppMessageResult r, void *c) {
  APP_LOG(APP_LOG_LEVEL_ERROR, "inbox dropped %d", (int)r);
}
static void prv_outbox_failed(DictionaryIterator *i, AppMessageResult r, void *c) {
  APP_LOG(APP_LOG_LEVEL_ERROR, "outbox failed %d", (int)r);
}
static void prv_outbox_sent(DictionaryIterator *i, void *c) {}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_canvas = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_canvas, prv_canvas_update);
  layer_add_child(root, s_canvas);

  s_font_10 = fonts_load_custom_font(resource_get_handle(RESOURCE_ID_FONT_CJK_10));
  s_font_d8 = fonts_load_custom_font(resource_get_handle(RESOURCE_ID_FONT_DIGIT_08));
  s_font_14 = fonts_load_custom_font(resource_get_handle(RESOURCE_ID_FONT_CJK_14));

  prv_set_news_text();
  prv_update_time();
}

static void prv_unload(Window *w) {
  if (s_carousel_timer) {
    app_timer_cancel(s_carousel_timer);
    s_carousel_timer = NULL;
  }

  // Remember where the reader was. This is the moment it matters: the face is
  // being torn down for the menu or another app, and the next start has no other
  // way to know which headline was on screen.
  if (s_news_count > 0) {
    persist_write_int(PERSIST_KEY_HEADLINE, s_news_index);
    APP_LOG(APP_LOG_LEVEL_INFO, "saved headline %d/%d for the next start",
            s_news_index + 1, s_news_count);
  }

  prv_img_release();
  fonts_unload_custom_font(s_font_14);
  fonts_unload_custom_font(s_font_d8);
  fonts_unload_custom_font(s_font_10);
  layer_destroy(s_canvas);
  s_canvas = NULL;
}

static void prv_init(void) {
  // Before the window is pushed, so the very first batch already knows whether
  // this is a relaunch. `persist_exists` is what distinguishes "the user was on
  // headline 1" from "this face has never run".
  s_restore_index = persist_exists(PERSIST_KEY_HEADLINE)
      ? persist_read_int(PERSIST_KEY_HEADLINE) : -1;

  s_window = window_create();
  window_set_background_color(s_window, C_PAPER);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = prv_load, .unload = prv_unload,
  });
  window_stack_push(s_window, true);

  BatteryChargeState bs = battery_state_service_peek();
  s_battery = bs.charge_percent;
  s_charging = bs.is_charging || bs.is_plugged;
  s_bt = connection_service_peek_pebble_app_connection();

  battery_state_service_subscribe(prv_battery);
  connection_service_subscribe((ConnectionHandlers) {
    .pebble_app_connection_handler = prv_bt_cb,
  });
  // The minute tick drives the clock, the quiet window and the refresh
  // countdown. No accelerometer, no click provider and no touch: a watchface is
  // given no manual input, so the face is fully automatic.
  tick_timer_service_subscribe(MINUTE_UNIT, prv_tick);

  app_message_register_inbox_received(prv_inbox);
  app_message_register_inbox_dropped(prv_inbox_dropped);
  app_message_register_outbox_failed(prv_outbox_failed);
  app_message_register_outbox_sent(prv_outbox_sent);
  // 2048 held barely one 1400-byte chunk, so a burst made the inbox refuse
  // arrivals with APP_MSG_BUSY and the transfer aborted. 4096 leaves room for
  // two chunks plus a title.
  app_message_open(4096, 256);

  // Work out whether we are starting inside the quiet window, then start the
  // carousel; the phone overrides the defaults as soon as it reports the saved
  // settings.
  prv_check_night();
  prv_carousel_reschedule();

  // Ask for settings; the refresh below brings the first batch of headlines,
  // and the photo for headline 0 is requested as that batch arrives.
  {
    DictionaryIterator *it;
    if (app_message_outbox_begin(&it) == APP_MSG_OK) {
      dict_write_uint8(it, MESSAGE_KEY_REQUEST_SETTINGS, 1);
      app_message_outbox_send();
    }
  }
  prv_start_refresh();

  // Last, so it is the least likely to be the request that loses the outbox
  // race — and if it does, the minute tick asks again.
  prv_query_phone_batt();
}

static void prv_deinit(void) {
  // Unload normally does this and the window destroy below calls it, but being
  // explicit costs one write and covers a teardown that skips unload.
  if (s_news_count > 0) persist_write_int(PERSIST_KEY_HEADLINE, s_news_index);

  prv_img_retry_stop();
  if (s_req_timer) {
    app_timer_cancel(s_req_timer);
    s_req_timer = NULL;
  }
  tick_timer_service_unsubscribe();
  battery_state_service_unsubscribe();
  connection_service_unsubscribe();
  window_destroy(s_window);
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
  return 0;
}
