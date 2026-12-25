"""Get logs off the watch, in one command, from Windows.

Why from Windows rather than WSL
--------------------------------
`pebble logs` needs no compiler — only the Python tool and a WebSocket — so it
runs fine on the Windows Python that already has pebble-tool installed. That
removes WSL from the path entirely: no LAN translation, no relay. Building still
happens in WSL; only the log streaming moves over.

The one prerequisite is in the phone app, not here: Settings -> Connectivity ->
**"Use LAN developer connection"**. It is off by default, so the app does not bind
port 9000 at all and nothing on the network can find it. That toggle is the usual
reason a connection fails.

Usage (from the repo root, on Windows)
--------------------------------------
    python tools/watch_logs.py                  # find the phone, then stream logs
    python tools/watch_logs.py 192.168.31.166   # use a known address
    python tools/watch_logs.py --find-only      # just report what is listening
    python tools/watch_logs.py --out logs.txt   # also write to a file
"""
import argparse
import concurrent.futures
import ipaddress
import os
import re
import socket
import subprocess
import sys
import time

PORT = 9000

# The Windows Python that has pebble-tool, rather than the WSL one.
PEBBLE = os.path.expandvars(
    r'%LOCALAPPDATA%\Programs\Python\Python313\Scripts\pebble.exe')


def probe(ip, port=PORT, timeout=0.7):
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect((ip, port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def local_subnet():
    """Best guess at this machine's /24, from the route to a public address."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('1.1.1.1', 80))       # no packets sent, just picks a source
        ip = s.getsockname()[0]
    except Exception:
        ip = '192.168.31.225'
    finally:
        s.close()
    return str(ipaddress.ip_network(ip + '/24', strict=False).network_address)


def find_phone(subnet):
    hosts = [str(h) for h in
             ipaddress.ip_network(subnet + '/24', strict=False).hosts()]
    t0 = time.time()
    found = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=128) as ex:
        for ip, ok in zip(hosts, ex.map(probe, hosts)):
            if ok:
                found.append(ip)
    print('scanned %d addresses for tcp/%d in %.1fs' % (len(hosts), PORT, time.time() - t0))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ip', nargs='?', help='phone address; omit to scan')
    ap.add_argument('--find-only', action='store_true')
    ap.add_argument('--out', help='also append the stream to this file')
    ap.add_argument('--which', help='path to pebble.exe if not the default')
    args = ap.parse_args()

    ip = args.ip

    if not ip:
        subnet = local_subnet()
        print('looking for a host listening on tcp/%d on %s.0/24 ...' % (PORT, subnet))
        found = find_phone(subnet)
        if not found:
            print()
            print('Nothing is listening on tcp/%d anywhere on this subnet.' % PORT)
            print()
            print('That is almost always the app setting, not the network:')
            print('  1. open the Pebble app on the phone')
            print('  2. Settings -> Connectivity')
            print('  3. turn ON "Use LAN developer connection"')
            print('     (it is off by default, so the app never opens port 9000)')
            print()
            print('Also worth checking, in order:')
            print('  * the phone is on this same Wi-Fi (same SSID and band)')
            print('  * the router is not isolating clients from each other')
            print()
            print('If the phone is attached by USB instead, skip Wi-Fi entirely:')
            print('  pebble logs --adb          (Android; starts the dev connection)')
            return 1
        ip = found[0]
        print('  found: %s' % ip)

    if args.find_only:
        return 0

    pebble = args.which or PEBBLE
    if not os.path.exists(pebble):
        print('pebble.exe not found at %s\\npass --which <path>' % pebble)
        return 1

    if not probe(ip):
        print('%s:%d is not accepting connections right now.' % (ip, PORT))
        print('Re-run without an address to rescan; DHCP may have moved it.')
        return 1

    print('streaming logs from %s  (ctrl-c to stop)\n' % ip)
    cmd = [pebble, 'logs', '--phone', '%s:%d' % (ip, PORT)]
    out = open(args.out, 'a', encoding='utf-8') if args.out else None
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True,
                                encoding='utf-8', errors='replace', bufsize=1)
        for line in proc.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            if out:
                out.write(line)
                out.flush()
    except KeyboardInterrupt:
        print('\nstopped')
    finally:
        if out:
            out.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
