"""Proper IIO protocol probe of candidate host + mDNS _iio._tcp discovery."""
import socket, struct, subprocess, time, sys

def iio_probe(ip, port=32412, timeout=8.0):
    """Speak the real libiio text protocol: send TIMEOUT then PRINT, read integer replies."""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout)
    out = []
    try:
        t0 = time.time()
        s.connect((ip, port))
        out.append(f'connected in {time.time()-t0:.2f}s')
        # wait briefly for any server-initiated banner
        s.settimeout(1.5)
        try:
            banner = s.recv(256)
            out.append(f'banner={banner!r}')
        except socket.timeout:
            out.append('no banner')
        s.settimeout(timeout)
        # send the first command the real client sends
        s.sendall(b'TIMEOUT 0\r\n')
        reply = b''
        try:
            while b'\n' not in reply:
                c = s.recv(64)
                if not c:
                    out.append(f'server closed after TIMEOUT (got {reply!r})')
                    return out
                reply += c
        except socket.timeout:
            out.append(f'TIMEOUT reply: no response in {timeout}s')
            return out
        out.append(f'TIMEOUT reply={reply!r}')
        # now PRINT to get the context
        s.sendall(b'PRINT\r\n')
        data = b''
        try:
            while b'\n' not in data:
                c = s.recv(256)
                if not c:
                    out.append(f'server closed after PRINT (got {data!r})')
                    return out
                data += c
        except socket.timeout:
            out.append(f'PRINT reply: no response')
            return out
        out.append(f'PRINT len-line={data!r}')
        try:
            n = int(data.strip().split()[0])
            body = b''
            while len(body) < n:
                c = s.recv(65536)
                if not c:
                    break
                body += c
            out.append(f'context bytes={len(body)} head={body[:120]!r}')
            open(r'F:\gps\tools\iio_ctx_%s.xml' % ip.replace('.', '_'), 'wb').write(body)
        except Exception as e:
            out.append(f'ctx parse: {e.__class__.__name__} {e}')
    except Exception as e:
        out.append(f'ERR {e.__class__.__name__}: {e}')
    finally:
        s.close()
    return out

def mdns_discover(service='_iio._tcp.local.', rounds=3, listen=2.0):
    header = struct.pack('>HHHHHH', 0, 0, 1, 0, 0, 0)
    qname = b''.join(bytes([len(p)]) + p.encode() for p in service.rstrip('.').split('.')) + b'\x00'
    q = header + qname + struct.pack('>HH', 33, 1)  # PTR
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(('', 5353))
    except OSError:
        s.bind(('', 0))
    mreq = struct.pack('4s4s', socket.inet_aton('224.0.0.251'), socket.inet_aton('0.0.0.0'))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    s.settimeout(0.3)
    found = set()
    for r in range(rounds):
        s.sendto(q, ('224.0.0.251', 5353))
        deadline = time.time() + listen
        while time.time() < deadline:
            try:
                data, addr = s.recvfrom(4096)
            except socket.timeout:
                continue
            if addr[0] in ('127.0.0.1', '224.0.0.251', '0.0.0.0'):
                continue
            found.add((addr[0], data[:80]))
    s.close()
    return found

print('=== IIO protocol probe of 192.168.5.33:32412 ===')
for line in iio_probe('192.168.5.33'):
    print('  ', line)

print('=== mDNS discovery _iio._tcp.local ===')
res = mdns_discover()
if res:
    for src, pkt in sorted(res):
        print(f'  from {src}: {pkt!r}')
else:
    print('  (no mDNS responses)')
print('done')
