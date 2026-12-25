#!/bin/bash
# Exercise the carousel and the settings channel.
#
# Sends a settings message with a short carousel interval, then watches the log
# for the expected number of advances, and finally taps to confirm a manual
# refresh still works.
set -u
unset PATH
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/dmyn/.local/bin
cd "$HOME/mondrian-news" || exit 1

LOG=plogs.txt
rm -f "$LOG"
nohup pebble logs --emulator emery > "$LOG" 2>&1 &
LOGPID=$!

sleep 14
echo "=== install ==="
pebble install --emulator emery 2>&1 | grep -E 'succeeded|failed' | tail -1
sleep 14

echo
echo "=== push settings: carousel 10s, refresh 30min ==="
pebble send-app-message --emulator emery \
  --int SET_CAROUSEL_SEC=10 --int SET_REFRESH_MIN=30 2>&1 | tail -2
sleep 3
grep -E 'settings:' "$LOG" | tail -2

echo
echo "=== watching the carousel for 35s ==="
sleep 35
echo "advances seen:"
grep -E 'carousel ->' "$LOG" | tail -6

echo
echo "=== tap (manual refresh) ==="
pebble emu-tap --emulator emery >/dev/null 2>&1
sleep 5
grep -E 'input: tap|requested news|headlines sent' "$LOG" | tail -4

kill $LOGPID 2>/dev/null
exit 0
