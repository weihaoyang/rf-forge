"""Find the PlutoSDR on the LAN: ARP scan + mDNS _iio._tcp probe."""
import socket
import struct
import subprocess
import sys
import time

def arp_scan(cidr_prefix='192.168.5', timeout=2.0):
    """ARP-scan the subnet using the system arp command (works on Windows)."""
    hosts = {}
    # first force arp for all hosts via ping (fast, 1ms)
    procs = []
    for i in range(1, 255):
        ip = f'{cidr_prefix}.{i}'
        p = subprocess.Popen(['ping', '-n', '1', '-w', '1', ip],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        procs.append((ip, p))
    time.sleep(timeout)
    for ip, p in procs:
        p.wait()
    out = subprocess.run(['arp', '-a'], capture_output=True, text=True).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0].startswith(cidr_prefix):
            mac = parts[1]
            if ':' in mac and mac.lower() != 'ff-ff-ff-ff-ff-ff':
                # check locally administered bit (bit 1 of first octet)
                first = int(mac.split('-')[0], 16)
                la = bool(first & 0x02)
                hosts[parts[0]] = (mac, la)
    return hosts

def mdns_query(name='_iio._tcp.local.', qtype=33):
    """Send an mDNS query and collect answers for ~2.5s."""
    # build DNS query packet: header + question (PTR)
    header = struct.pack('>HHHHHH', 0, 0, 1, 0, 0, 0)
    qname = b''.join(bytes([len(part)]) + part.encode() for part in name.rstrip('.').split('.')) + b'\x00'
    q = header + qname + struct.pack('>HH', qtype, 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', 5353))
    mreq = struct.pack('4s4s', socket.inet_aton('224.0.0.251'), socket.inet_aton('0.0.0.0'))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    s.settimeout(0.2)
    s.sendto(q, ('224.0.0.251', 5353))
    deadline = time.time() + 2.5
    answers = []
    while time.time() < deadline:
        try:
            data, addr = s.recvfrom(4096)
        except socket.timeout:
            continue
        if addr[0] == '127.0.0.1' or addr[0] == '224.0.0.251':
            continue
        # parse answers naively: look for A records (type 1) and PTR (type 12)
        try:
            ancount = struct.unpack('>H', data[6:8])[0]
            # skip header + questions
            off = 12
            qd = struct.unpack('>H', data[4:6])[0]
            for _ in range(qd):
                while data[off] != 0:
                    off += data[off] + 1
                off += 5  # null + type + class
            for _ in range(ancount):
                # name
                if data[off] & 0xC0:
                    off += 2
                else:
                    while data[off] != 0:
                        off += data[off] + 1
                    off += 1
                rtype, rclass, ttl, rdlen = struct.unpack('>HHIH', data[off:off + 10])
                off += 10
                rdata = data[off:off + rdlen]
                off += rdlen
                if rtype == 1 and rdlen == 4:
                    answers.append(('A', socket.inet_ntoa(rdata), addr[0]))
                elif rtype == 12:
                    # PTR: decode name (may be compressed)
                    try:
                        nm = decode_name(data, off - rdlen)
                        answers.append(('PTR', nm, addr[0]))
                    except Exception:
                        answers.append(('PTR', '<raw>', addr[0]))
                elif rtype == 12 or rtype == 258:
                    pass
        except Exception:
            pass
    s.close()
    return answers

def decode_name(buf, off):
    parts = []
    while True:
        l = buf[off]
        if l & 0xC0:
            off = (l & 0x3F) << 8 | buf[off + 1]
            continue
        if l == 0:
            break
        parts.append(buf[off + 1:off + 1 + l].decode('utf-8', 'replace'))
        off += 1 + l
    return '.'.join(parts)

print('=== ARP scan 192.168.5.0/24 ===')
hosts = arp_scan()
for ip in sorted(hosts, key=lambda x: int(x.split('.')[-1])):
    mac, la = hosts[ip]
    print(f'  {ip:15s} {mac}{"  <== locally administered (possible Pluto)" if la else ""}')

print('=== mDNS _iio._tcp.local ===')
ans = mdns_query()
if ans:
    for kind, val, src in ans:
        print(f'  {kind:5s} {val:40s} (from {src})')
else:
    print('  (no mDNS answers)')

print('done')
