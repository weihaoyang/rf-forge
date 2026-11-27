"""Watch USB bus for new/removed devices; print full details on change.
Polls usbtest2.exe (libusb) every 1.5s. Run for ~180s or until a 0456/0483 device appears."""
import subprocess, time, sys

def enum():
    try:
        out = subprocess.run([r'F:\gps\tools\usbtest2.exe'],
                             capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        return set()
    devs = set()
    for line in (out.stdout or '').splitlines():
        line = line.strip()
        if 'vid=' in line and 'pid=' in line:
            try:
                vid = line.split('vid=')[1].split()[0]
                pid = line.split('pid=')[1].split()[0]
                devs.add(vid + ':' + pid)
            except Exception:
                pass
    return devs

TARGETS = ('0456', '0483')  # Analog Devices (Pluto) / ST (Pluto DFU)
prev = enum()
print('initial devices:', sorted(prev), flush=True)
start = time.time()
found_target = False
while time.time() - start < 180:
    time.sleep(1.5)
    cur = enum()
    added = cur - prev
    removed = prev - cur
    if added or removed:
        print(f'[{time.strftime("%H:%M:%S")}] ADDED={sorted(added)} REMOVED={sorted(removed)}', flush=True)
    for a in added:
        if a.split(':')[0].lower() in TARGETS:
            found_target = True
            print('>>> TARGET SDR DEVICE APPEARED:', a, flush=True)
            # dump details
            det = subprocess.run([r'F:\gps\tools\usbtest2.exe'],
                                 capture_output=True, text=True, timeout=15)
            print((det.stdout or ''), flush=True)
    prev = cur
    if found_target:
        break
print('watcher done, found_target =', found_target, flush=True)
