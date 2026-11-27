"""Comprehensive full-subnet IIO scan: find the PlutoSDR definitively.
For each host, try ports 32412/30431/80; on connect speak the IIO text protocol
(TIMEOUT then PRINT) and validate a real context XML comes back."""
import socket, time
from concurrent.futures import ThreadPoolExecutor

HOSTS = [f'192.168.5.{i}' for i in range(1, 255)]
PORTS = (32412, 30431, 80)

def try_iio(ip, port, timeout=4.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect((ip, port))
    except Exception as e:
        return (ip, port, f'{e.__class__.__name__}', None)
    try:
        # send first command
        s.sendall(b'TIMEOUT 0\r\n')
        line = b''
        try:
            while b'\n' not in line:
                c = s.recv(64)
                if not c:
                    return (ip, port, 'closed-after-TIMEOUT', None)
                line += c
        except socket.timeout:
            return (ip, port, 'no-reply-to-TIMEOUT', None)
        code = line.strip().split()[0].decode('ascii', 'replace')
        # now request context
        s.sendall(b'PRINT\r\n')
        line2 = b''
        try:
            while b'\n' not in line2:
                c = s.recv(64)
                if not c:
                    return (ip, port, f'TIMEOUT={code} closed-after-PRINT', None)
                line2 += c
        except socket.timeout:
            return (ip, port, f'TIMEOUT={code} no-reply-to-PRINT', None)
        try:
            n = int(line2.strip().split()[0])
        except Exception:
            return (ip, port, f'TIMEOUT={code} PRINT={line2.strip()!r}', None)
        body = b''
        try:
            while len(body) < n:
                c = s.recv(65536)
                if not c:
                    break
                body += c
        except socket.timeout:
            pass
        return (ip, port, f'TIMEOUT={code} PRINTlen={n} got={len(body)}', body)
    finally:
        s.close()

results = []
def work(args):
    ip, port = args
    return try_iio(ip, port)

tasks = [(ip, port) for ip in HOSTS for port in PORTS]
t0 = time.time()
with ThreadPoolExecutor(160) as ex:
    for r in ex.map(work, tasks):
        ip, port, status, body = r
        if body:
            results.append(r)
            print(f'*** IIO CONTEXT from {ip}:{port}  {status}  {time.time()-t0:.1f}s', flush=True)
            print('    head:', body[:160], flush=True)
            open(r'F:\gps\tools\iio_%s_%d.xml' % (ip.replace('.', '_'), port), 'wb').write(body)
        # also note open-but-no-context
        elif 'TIMEOUT=' in status:
            print(f'    (open, partial) {ip}:{port}  {status}', flush=True)
print('--- open-with-partial or context hosts listed above ---')
print('scan done in %.1fs; contexts found: %d' % (time.time() - t0, len(results)))
