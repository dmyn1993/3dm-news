"""Pick the transport to debug the watchface over, in the order that works.

  1. USB via adb       -- most reliable, and the only one that needs no network
  2. Wi-Fi via the LAN -- phone and PC on the same subnet, developer port open
  3. The emulator      -- always available, no watch and no phone needed

The order is not arbitrary. USB does not care what network the phone is on, and
the phone's developer server is reached over a forwarded loopback port, so there
is nothing between the two machines to misconfigure. Wi-Fi is next because it
needs no cable, but it depends on the phone and PC sharing a subnet *and* on the
router not isolating clients from each other -- AP isolation is the usual reason
it fails, and it is not something the phone can fix. When both are out the
emulator is still there, and for layout and drawing work it renders through the
same SDK and the same font resources the watch does.

Run this before starting a log stream, not during one: every `pebble` command
starts by stopping the phone's developer server, so a second one tears down a
stream that is already running.

Usage
-----
    python tools/debug_target.py                # choose and print the commands
    python tools/debug_target.py --ping         # also prove it with pebble ping

Exit status is 0 for usb or wifi, 3 for the emulator fallback, so a script can
tell "on the watch" from "on the emulator" -- a layout change verified on the
emulator has not been verified on hardware.
"""
import os
import socket
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from find_phone import PORT, local_subnet, probe, scan   # noqa: E402

PEBBLE = os.path.expandvars(
    r'%LOCALAPPDATA%\Programs\Python\Python313\Scripts\pebble.exe')
ADB_CANDIDATES = [
    'adb',
    os.path.expandvars(
        r'%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe'),
]


def run(cmd, timeout=20):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout or '') + (p.stderr or '')
    except FileNotFoundError:
        return 127, 'not found'
    except subprocess.TimeoutExpired:
        return 124, 'timed out'


def adb_binary():
    for c in ADB_CANDIDATES:
        rc, out = run([c, 'version'])
        if rc == 0:
            return c
    return None


def try_usb():
    """Return the phone address over USB, or None.

    adb reports a device that is present but unauthorized differently from one
    that is ready, and forwarding to the former silently gives a port that never
    answers -- so the device state is checked, and then the forwarded port is
    actually connected to.
    """
    adb = adb_binary()
    if not adb:
        print('  1. usb     : no adb on this machine')
        return None

    rc, out = run([adb, 'devices'])
    if rc != 0:
        print('  1. usb     : adb failed: %s' % out.strip().splitlines()[:1])
        return None

    ready = [l.split()[0] for l in out.splitlines()[1:]
             if l.strip() and l.split()[1:2] == ['device']]
    other = [l.split()[0] for l in out.splitlines()[1:]
             if l.strip() and l.split()[1:2] not in ([], ['device'])]

    if not ready:
        print('  1. usb     : no device%s'
              % (' (present but ' + ', '.join(other) + ')' if other else ''))
        return None

    run([adb, 'forward', 'tcp:%d' % PORT, 'tcp:%d' % PORT])
    if probe('127.0.0.1'):
        print('  1. usb     : %s -> forwarded, port answers' % ready[0])
        return '127.0.0.1:%d' % PORT

    print('  1. usb     : %s is connected but the developer port does not answer'
          % ready[0])
    print('               (the Pebble app may be closed, or the watch disconnected)')
    return None


def try_wifi():
    print('  2. wifi    : scanning %s.0/24 for tcp/%d ...' % (local_subnet(), PORT))
    found, n = scan()
    if found:
        print('  2. wifi    : %s:%d answers' % (found[0], PORT))
        return '%s:%d' % (found[0], PORT)
    print('  2. wifi    : nothing on this subnet answers (%d addresses tried)' % n)
    print('               AP isolation, or the phone is on another network')
    return None


def main():
    want_ping = '--ping' in sys.argv

    print('choosing a transport:')
    addr = try_usb()
    transport = 'usb' if addr else None
    if not addr:
        addr = try_wifi()
        transport = 'wifi' if addr else None

    print()
    if addr:
        flags = '--phone %s' % addr
        print('transport  : %s' % transport)
        print('pebble args: %s' % flags)
        if want_ping:
            rc, out = run([PEBBLE, 'ping', '--phone', addr])
            print('pebble ping: %s' % out.strip().splitlines()[-1:])
        print()
        print('  %s install --phone %s --logs mondrian-news.pbw' % (PEBBLE, addr))
        print('  %s logs    --phone %s' % (PEBBLE, addr))
        print('  %s screenshot --phone %s face.png' % (PEBBLE, addr))
        print()
        print('  one pebble command at a time: each one stops the phone\'s')
        print('  developer server first, so a second kills a running log stream.')
        return 0

    print('  3. emulator: falling back')
    print()
    print('transport  : emulator')
    print('pebble args: --emulator emery')
    print()
    print('  build in WSL, then:')
    print('    cd ~/mondrian-news && pebble install --emulator emery')
    print('    pebble screenshot --emulator emery shot.png')
    print()
    print('  any month can be checked by moving its clock (Unix seconds):')
    print("    pebble emu-set-time --emulator emery \\")
    print("      $(python3 -c 'import calendar,datetime;print(calendar.timegm(")
    print("          datetime.datetime(2026,3,15,12,0,30).timetuple()))')")
    print()
    print('  NOTE: a layout built this way has not been on the watch. The fonts')
    print('  and renderer are the same, so geometry transfers; timing, power and')
    print('  anything touching the phone do not.')
    return 3


if __name__ == '__main__':
    sys.exit(main())
