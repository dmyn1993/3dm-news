"""Find the phone on the LAN by probing its developer-connection port.

Scanning by ping is unreliable here: a phone answers ARP and TCP while dropping
ICMP, so a ping sweep reports it absent. This probes the port the app actually
listens on instead (9000, per DevConnectionLANServer in the mobile app source).

Usage
-----
    python tools/find_phone.py                 # this machine's own /24
    python tools/find_phone.py 192.168.1       # another /24
    python tools/find_phone.py 192.168.31.166  # check one address

With no argument it scans the subnet this machine is actually on. It used to
default to a hardcoded 192.168.31, which meant the PC spent its time scanning
somewhere the phone was not and reporting "none found" quite correctly for the
wrong network.

To choose a transport rather than just find the phone, use tools/debug_target.py,
which walks usb -> wifi -> emulator in that order.
"""
import concurrent.futures
import ipaddress
import socket
import sys
import time

PORT = 9000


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
    """This machine's /24 prefix, e.g. '192.168.31'."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('1.1.1.1', 80))     # picks a source address, sends nothing
        ip = s.getsockname()[0]
    except Exception:
        ip = '192.168.1.1'
    finally:
        s.close()
    return '.'.join(ip.split('.')[:3])


def scan(prefix=None):
    """Return (hosts with tcp/PORT open, number of addresses tried)."""
    prefix = prefix or local_subnet()
    if prefix.count('.') == 3:
        hosts = [prefix]
    else:
        hosts = [str(h) for h in
                 ipaddress.ip_network(prefix + '.0/24', strict=False).hosts()]

    found = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=128) as ex:
        for ip, ok in zip(hosts, ex.map(probe, hosts)):
            if ok:
                found.append(ip)
    return found, len(hosts)


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else None
    t0 = time.time()

    found, n = scan(arg)

    print('scanned %d addresses for tcp/%d in %.1fs (subnet %s)'
          % (n, PORT, time.time() - t0, arg or local_subnet()))
    if found:
        for ip in found:
            print('  FOUND  %s:%d  <- developer connection is listening' % (ip, PORT))
        print()
        print('use it directly:      pebble logs --phone %s' % found[0])
        print('or through the relay: see tools/phone_relay.py')
    else:
        print('  none found.')
        print()
        print('that means no host on this subnet is listening on tcp/%d. Check:' % PORT)
        print('  * the phone is on the same Wi-Fi as this PC (same SSID and band)')
        print('  * the Pebble app is open and its developer connection is enabled')
        print('  * the router is not isolating clients from each other')
        print('  * the address has not changed (DHCP) - this scan is the reliable way')
        print('    to find the current one, since phones often ignore ping')
        print()
        print('tools/debug_target.py walks the whole chain (usb -> wifi -> emulator).')
    return 0


if __name__ == '__main__':
    sys.exit(main())
