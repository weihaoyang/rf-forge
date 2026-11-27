import urllib.request, re
req = urllib.request.Request('http://192.168.5.1/', headers={'User-Agent': 'Mozilla/5.0'})
r = urllib.request.urlopen(req, timeout=5)
data = r.read(8000)
m = re.search(rb'<title>(.*?)</title>', data)
if m:
    for enc in ('gbk', 'utf-8', 'gb18030'):
        try:
            print('title', enc, ':', m.group(1).decode(enc))
        except Exception:
            pass
for kw in (b'MERCURY', b'FAST', b'TP-LINK', b'JCG', b'edimax', b'HUAWEI', b'ASUS', b'Xiaomi', b'miwifi', b'ORAY', b'metax', b'Router', b'mercury', b'fast'):
    if kw in data:
        print('found:', kw)
print([s.decode() for s in re.findall(rb'src=["\']?([\w/.]+\.js)', data)][:10])
