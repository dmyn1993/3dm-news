"""TCP relay so the WSL-side Pebble SDK can reach the phone.

Why this exists
---------------
The Pebble SDK lives in WSL, but WSL2 sits behind a NAT: its own subnet is
172.20.0.0/20 and LAN traffic is translated through the Windows host. That mostly
works, but it makes the WSL side dependent on how the host routes to the phone,
and the phone is on the other side of that translation. A relay removes the
dependency: WSL talks to the Windows host (its default gateway, always
reachable), and Windows makes the LAN connection.

    pebble (WSL)  ->  ws://<windows-host>:19000/  ->  [this relay]  ->  phone:9000

The phone app listens on 0.0.0.0:9000 (DevConnectionLANServer in the mobile app
source), so this is a plain TCP forward with no protocol knowledge.

Usage (on Windows)
------------------
    python tools/phone_relay.py 192.168.31.166:9000 [--listen 19000]

Then, from WSL:
    pebble logs --phone <windows-host-ip>:19000

Get the host IP from WSL with:  ip route | awk '/^default/ {print $3}'
"""
import argparse
import socket
import sys
import threading
import time

BUF = 65536


def pipe(src, dst, label, counter):
    try:
        while True:
            data = src.recv(BUF)
            if not data:
                break
            dst.sendall(data)
            counter[0] += len(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        print('  %s closed after %d bytes' % (label, counter[0]))
        sys.stdout.flush()


def handle(client, addr, target_host, target_port, index):
    print('[%d] %s:%d connected, dialling %s:%d'
          % (index, addr[0], addr[1], target_host, target_port))
    sys.stdout.flush()
    try:
        upstream = socket.create_connection((target_host, target_port), timeout=10)
    except OSError as e:
        print('[%d] cannot reach the phone: %s' % (index, e))
        print('    (is the app open with its developer connection enabled?)')
        sys.stdout.flush()
        client.close()
        return

    print('[%d] relay established' % index)
    sys.stdout.flush()
    counter = [0]
    t = threading.Thread(target=pipe, args=(upstream, client, 'down', counter), daemon=True)
    t.start()
    pipe(client, upstream, 'up', counter)
    t.join(timeout=2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('target', help='phone address, e.g. 192.168.31.166:9000')
    ap.add_argument('--listen', type=int, default=19000,
                    help='port to listen on (default 19000)')
    args = ap.parse_args()

    host, _, port = args.target.partition(':')
    target_port = int(port or 9000)

    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(('0.0.0.0', args.listen))
    srv.listen(16)

    print('relay listening on 0.0.0.0:%d  ->  %s:%d' % (args.listen, host, target_port))
    print('from WSL:  pebble logs --phone <windows-host>:%d' % args.listen)
    sys.stdout.flush()

    n = 0
    while True:
        try:
            client, addr = srv.accept()
        except KeyboardInterrupt:
            break
        n += 1
        threading.Thread(target=handle,
                         args=(client, addr, host, target_port, n),
                         daemon=True).start()


if __name__ == '__main__':
    main()
