"""USB+PnP watcher for the PlutoSDR. 300s window. Catches 0456 (Pluto) / 0483 (Pluto DFU)."""
import subprocess, time, re

def enum_libusb():
    try:
        out = subprocess.run([r'F:\gps\tools\usbtest2.exe'], capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        return set()
    devs = set()
    for line in (out.stdout or '').splitlines():
        m = re.search(r'vid=([0-9a-f]{4})\s+pid=([0-9a-f]{4})', line)
        if m:
            devs.add(m.group(1) + ':' + m.group(2))
    return devs

def enum_pnp():
    try:
        out = subprocess.run(
            ['powershell','-NoProfile','-Command',
             "Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPDeviceID -like 'USB\\*' } | Select-Object -ExpandProperty PNPDeviceID"],
            capture_output=True, text=True, timeout=25)
        return set(l.strip() for l in (out.stdout or '').splitlines() if l.strip())
    except Exception:
        return set()

TARGETS = ('0456', '0483')
prev_u = enum_libusb()
prev_p = enum_pnp()
print('initial libusb:', sorted(prev_u), flush=True)
print('initial pnp count:', len(prev_p), flush=True)
start = time.time()
found = None
while time.time() - start < 480:
    time.sleep(2.0)
    cur_u = enum_libusb()
    added_u = cur_u - prev_u
    removed_u = prev_u - cur_u
    if added_u or removed_u:
        print(f'[{time.strftime("%H:%M:%S")}] USB ADDED={sorted(added_u)} REMOVED={sorted(removed_u)}', flush=True)
    for a in added_u:
        if a.split(':')[0].lower() in TARGETS:
            found = a
            det = subprocess.run([r'F:\gps\tools\usbtest2.exe'], capture_output=True, text=True, timeout=15)
            print('>>> TARGET APPEARED:', a, flush=True)
            print((det.stdout or ''), flush=True)
            break
    if found:
        break
    prev_u = cur_u
print('watcher done, found =', found, flush=True)
