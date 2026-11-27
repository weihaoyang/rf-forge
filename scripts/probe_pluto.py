"""Probe candidate hosts for the PlutoSDR iiod (port 32412) with real protocol handshakes."""
import socket
import time

CANDIDATES = [
    '192.168.5.1', '192.168.5.2', '192.168.5.3', '192.168.5.7',
    '192.168.5.9', '192.168.5.11', '192.168.5.15', '192.168.5.23',
    '192.168.5.33', '192.168.5.39', '192.168.5.120',
]

def probe(ip, port, hello, wait=8.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(wait)
    try:
        t0 = time.time()
        s.connect((ip, port))
        if hello:
            s.sendall(hello)
        data = b''
        try:
            while time.time() - t0 < wait:
                c = s.recv(65536)
                if not c:
                    break
                data += c
                if len(data) > 200000:
                    break
        except socket.timeout:
            pass
        return data
    except Exception as e:
        return b'ERR:' + e.__class__.__name__.encode()
    finally:
        s.close()

for ip in CANDIDATES:
    results = []
    for label, hello in (('ZPRINT', b'ZPRINT\r\n'), ('PRINT', b'PRINT\r\n'), ('NONE', None)):
        data = probe(ip, 32412, hello, wait=6.0)
        if data and not data.startswith(b'ERR'):
            results.append(f'{label}={len(data)}B {data[:60]!r}')
        elif data.startswith(b'ERR'):
            results.append(f'{label}={data.decode()}')
    status = ' | '.join(results) if results else 'no response'
    print(f'{ip:15s} {status}', flush=True)
print('done')
