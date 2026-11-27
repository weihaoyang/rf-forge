"""Browse mDNS/DNS-SD for the PlutoSDR IIO service using zeroconf."""
import time
from zeroconf import Zeroconf, ServiceBrowser, ServiceListener

class L(ServiceListener):
    def add_service(self, zc, type_, name):
        print(f'  ADD {type_} {name}', flush=True)
    def remove_service(self, zc, type_, name):
        print(f'  REMOVE {type_} {name}', flush=True)
    def update_service(self, zc, type_, name):
        print(f'  UPDATE {type_} {name}', flush=True)

zconf = Zeroconf()
listener = L()
browser = ServiceBrowser(zconf, ['_iio._tcp.local.'], [listener])
time.sleep(15)
print('=== known services in cache ===', flush=True)
try:
    names = zconf.cache.services()
except Exception:
    names = list(zconf.cache.cache.keys())
for name in names:
    if not name.endswith('_iio._tcp.local.'):
        continue
    try:
        info = zconf.get_service_info(name, timeout=2000)
    except Exception:
        continue
    if info is None:
        continue
    ips = [a.packed for a in (info.ip_addresses or [])]
    print(f'  SERVICE {name} server={info.server} port={info.port} ip={ips}', flush=True)
    if info.properties:
        for k, v in info.properties.items():
            try:
                print(f'      {k.decode()}={v.decode()}', flush=True)
            except Exception:
                print(f'      {k!r}={v!r}', flush=True)
zconf.close()
print('done', flush=True)
