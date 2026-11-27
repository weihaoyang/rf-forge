"""Robust mDNS DNS-SD: get real responses (instance, SRV port, A record) + IIO port scan of .2."""
import socket, struct, time

def read_name(data, off):
    parts = []
    seen = set()
    while True:
        if off >= len(data):
            return parts, off
        l = data[off]
        if l & 0xC0:
            if off in seen:
                return parts, off + 2
            seen.add(off)
            off = ((l & 0x3F) << 8) | data[off + 1]
            continue
        if l == 0:
            return parts, off + 1
        parts.append(data[off + 1:off + 1 + l].decode('utf-8', 'replace'))
        off += 1 + l

def parse_response(data):
    flags = struct.unpack('>H', data[2:4])[0]
    if not (flags & 0x8000):
        return None  # not a response
    qd = struct.unpack('>H', data[4:6])[0]
    an = struct.unpack('>H', data[6:8])[0]
    off = 12
    for _ in range(qd):
        while off < len(data) and data[off] != 0:
            off += data[off] + 1
        off += 5
    recs = []
    for _ in range(an):
        if off + 10 > len(data):
            break
        nm, off = read_name(data, off)
        rtype, rclass, ttl, rdlen = struct.unpack('>HHIH', data[off:off + 10])
        off += 10
        rd = data[off:off + rdlen]
        off += rdlen
        if rtype == 12 and rdlen:
            tgt, _ = read_name(data, off - rdlen)
            recs.append(('PTR', '.'.join(nm), '.'.join(tgt)))
        elif rtype == 33 and rdlen >= 6:
            prio, weight, port = struct.unpack('>HHH', rd[:6])
            host, _ = read_name(data, off - rdlen + 6)
            recs.append(('SRV', '.'.join(nm), port, '.'.join(host)))
        elif rtype == 1 and rdlen == 4:
            recs.append(('A', '.'.join(nm), socket.inet_ntoa(rd)))
        elif rtype == 16 and rdlen:
            recs.append(('TXT', '.'.join(nm), rd.decode('utf-8', 'replace')))
    return recs

def mdns_query(name, qtype, rounds=6, listen=1.2):
    header = struct.pack('>HHHHHH', 0, 0, 1, 0, 0, 0)
    qn = b''.join(bytes([len(p)]) + p.encode() for p in name.rstrip('.').split('.')) + b'\x00'
    q = header + qn + struct.pack('>HH', qtype, 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', 5353))
    mreq = struct.pack('4s4s', socket.inet_aton('224.0.0.251'), socket.inet_aton('0.0.0.0'))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    s.settimeout(0.25)
    out = []
    for r in range(rounds):
        s.sendto(q, ('224.0.0.251', 5353))
        deadline = time.time() + listen
        while time.time() < deadline:
            try:
                data, addr = s.recvfrom(4096)
            except socket.timeout:
                continue
            if addr[0] in ('127.0.0.1', '224.0.0.251'):
                continue
            recs = parse_response(data)
            if recs:
                for rec in recs:
                    key = (addr[0],) + tuple(str(x) for x in rec)
                    if key not in out:
                        out.append(key)
    s.close()
    return out

print('=== mDNS PTR _iio._tcp.local ===')
ptrs = mdns_query('_iio._tcp.local.', 33)
for p in ptrs:
    print('  ', p)

# collect instance names
instances = set()
hosts = set()
ports = set()
ips = set()
for p in ptrs:
    src = p[0]
    rec = p[1:]
    if rec[0] == 'PTR':
        instances.add((src, rec[2]))
    elif rec[0] == 'SRV':
        ports.add(rec[2]); hosts.add(rec[3])
    elif rec[0] == 'A':
        ips.add(rec[2])

print('instances:', instances)
for (src, inst) in sorted(instances):
    print(f'--- query SRV/A/TXT for {inst} ---')
    for r in mdns_query(inst, 33) + mdns_query(inst, 1) + mdns_query(inst, 16):
        print('   ', r)
print('ports seen:', ports, 'hosts:', hosts, 'ips:', ips)

# Fallback: IIO protocol scan of 192.168.5.2 on candidate ports
print('=== IIO protocol scan of 192.168.5.2 ===')
def iio_port(ip, port, timeout=3.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect((ip, port))
        s.sendall(b'TIMEOUT 0\r\n')
        try:
            d = b''
            while b'\n' not in d:
                c = s.recv(32)
                if not c:
                    return f'{port}: closed-after-TIMEOUT {d!r}'
                d += c
            return f'{port}: TIMEOUT-reply {d.strip()!r}'
        except socket.timeout:
            return f'{port}: open, no reply'
    except Exception as e:
        return f'{port}: {e.__class__.__name__}'
    finally:
        s.close()

for port in (80, 443, 8080, 8000, 30431, 32412, 32413, 32414, 5000, 6000):
    print('  ', iio_port('192.168.5.2', port), flush=True)
print('done')
