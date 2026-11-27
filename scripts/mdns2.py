"""Full mDNS DNS-SD discovery: instances, SRV (port!), TXT, A records."""
import socket, struct, time

def read_name(data, off):
    parts = []
    while True:
        l = data[off]
        if l & 0xC0:
            off = ((l & 0x3F) << 8) | data[off + 1]
            continue
        if l == 0:
            return parts, off + 1
        parts.append(data[off + 1:off + 1 + l].decode('utf-8', 'replace'))
        off += 1 + l
    return parts, off

def parse(data):
    try:
        qd, an = struct.unpack('>HH', data[4:8]), struct.unpack('>H', data[6:8])[0]
        qd = struct.unpack('>H', data[4:6])[0]
        off = 12
        for _ in range(qd):
            while data[off] != 0:
                off += data[off] + 1
            off += 5
        recs = []
        for _ in range(an):
            nm, off = read_name(data, off)
            rtype, rclass, ttl, rdlen = struct.unpack('>HHIH', data[off:off + 10])
            off += 10
            rd = data[off:off + rdlen]
            off += rdlen
            if rtype == 12 and rdlen:  # PTR
                tgt, _ = read_name(data, off - rdlen)
                recs.append(('PTR', '.'.join(nm), '.'.join(tgt)))
            elif rtype == 33 and rdlen >= 5:  # SRV
                prio, weight, port = struct.unpack('>HHH', rd[:6])
                host, _ = read_name(data, off - rdlen + 6)
                recs.append(('SRV', '.'.join(nm), prio, weight, port, '.'.join(host)))
            elif rtype == 1 and rdlen == 4:  # A
                recs.append(('A', '.'.join(nm), socket.inet_ntoa(rd)))
            elif rtype == 16 and rdlen:  # TXT
                txt = rd.decode('utf-8', 'replace')
                recs.append(('TXT', '.'.join(nm), txt))
        return recs
    except Exception as e:
        return [('PARSE_ERR', repr(e))]

def query(name, qtype, rounds=4, listen=1.5):
    header = struct.pack('>HHHHHH', 0, 0, 1, 0, 0, 0)
    qn = b''.join(bytes([len(p)]) + p.encode() for p in name.rstrip('.').split('.')) + b'\x00'
    q = header + qn + struct.pack('>HH', qtype, 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', 5353))
    mreq = struct.pack('4s4s', socket.inet_aton('224.0.0.251'), socket.inet_aton('0.0.0.0'))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    s.settimeout(0.3)
    seen = set()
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
            for rec in parse(data):
                key = (addr[0],) + tuple(str(x) for x in rec)
                if key not in seen:
                    seen.add(key)
                    print(f'  [{addr[0]}] {rec}', flush=True)
    s.close()

print('=== PTR _iio._tcp.local (service instances) ===')
query('_iio._tcp.local.', 33)
print('=== done ===')
