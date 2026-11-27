"""HTTP-probe live LAN hosts looking for the PlutoSDR web console."""
import socket
import time

HOSTS = ['192.168.5.1', '192.168.5.2', '192.168.5.3', '192.168.5.7',
         '192.168.5.9', '192.168.5.11', '192.168.5.15', '192.168.5.23',
         '192.168.5.33', '192.168.5.39', '192.168.5.120']

def http_get(ip, port, wait=6.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(wait)
    try:
        s.connect((ip, port))
        s.sendall(b'GET / HTTP/1.0\r\nHost: %s\r\nConnection: close\r\n\r\n' % ip.encode())
        data = b''
        t0 = time.time()
        try:
            while time.time() - t0 < wait:
                c = s.recv(8192)
                if not c:
                    break
                data += c
                if len(data) > 60000:
                    break
        except socket.timeout:
            pass
        return data
    except Exception as e:
        return b'ERR:' + e.__class__.__name__.encode()
    finally:
        s.close()

for ip in HOSTS:
    for port in (80, 32412):
        data = http_get(ip, port, wait=5.0)
        if data.startswith(b'ERR'):
            print(f'{ip}:{port:<6} {data.decode()}', flush=True)
            continue
        head = data[:400]
        low = data.lower()
        sig = ''
        for kw in (b'pluto', b'iio', b'analog', b'<?xml', b'<!doctype html', b'http/1.1 200', b'http/1.0 200', b'http/1.1 302'):
            if kw in low:
                sig += kw.decode() + ' '
        print(f'{ip}:{port:<6} {len(data):>7}B sig=[{sig}] {head[:150]!r}', flush=True)
print('done')
