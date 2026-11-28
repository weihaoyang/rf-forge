#!/usr/bin/env python3
# droneid_capture.py - capture 2.4 GHz IQ with PlutoSDR and decode DJI DroneID
# via the bundled droneid-native Windows DLLs (single droneid_process call).
# usage: droneid_capture.py [--freq 2429500000] [--rate 25000000] [--seconds 1.0]
import argparse
import ctypes
import json
import os
import subprocess
import sys
import time

DLL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'vendor', 'droneid')
READDEV = r'F:\pluto\deps\libiio\Windows-MinGW-W64\iio_readdev.exe'
ATTR = r'F:\pluto\deps\libiio\Windows-MinGW-W64\iio_attr.exe'


def attr(ch, a, v):
    try:
        subprocess.run([ATTR, '-u', 'usb:', '-c', 'ad9361-phy', ch, a, str(v)],
                       capture_output=True, timeout=8)
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--freq', type=int, default=2429500000)
    ap.add_argument('--rate', type=int, default=25000000)
    ap.add_argument('--seconds', type=float, default=1.0)
    ap.add_argument('--flags', type=int, default=0)
    args = ap.parse_args()

    # configure RX
    attr('altvoltage0', 'frequency', args.freq)
    attr('voltage0', 'sampling_frequency', args.rate)
    attr('voltage0', 'rf_bandwidth', min(args.rate, 56000000))
    attr('voltage0', 'gain_control_mode', 'manual')
    attr('voltage0', 'hardwaregain', 40)

    # capture raw int16 interleaved I/Q into memory
    proc = subprocess.Popen([READDEV, '-u', 'usb:', '-b', '262144',
                             'cf-ad9361-lpc', 'voltage0', 'voltage1'],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    chunks = []
    total = 0
    deadline = time.time() + max(0.2, args.seconds)
    while time.time() < deadline:
        c = proc.stdout.read(262144 * 4)
        if not c:
            break
        chunks.append(c)
        total += len(c)
        if total > args.rate * 8 * 2:  # safety cap
            break
    try:
        proc.kill()
    except Exception:
        pass
    proc.wait(timeout=5)

    nsamp = total // 4
    if nsamp < 100000:
        print(json.dumps({'ok': False, 'error': f'RX 数据量不足 ({total} bytes, {nsamp} samples) — 采样率可能超过 USB 吞吐', 'capturedBytes': total}))
        return 2

    # convert int16 -> double interleaved
    os.add_dll_directory(DLL_DIR)
    lib = ctypes.CDLL(os.path.join(DLL_DIR, 'droneid_bridge.dll'))
    fn = lib.droneid_process
    fn.argtypes = [
        ctypes.POINTER(ctypes.c_double), ctypes.c_uint32, ctypes.c_double, ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_int32), ctypes.POINTER(ctypes.c_int32),
        ctypes.c_char_p,
        ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
        ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
        ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
        ctypes.POINTER(ctypes.c_int16), ctypes.POINTER(ctypes.c_int16),
        ctypes.POINTER(ctypes.c_uint16), ctypes.POINTER(ctypes.c_uint8),
        ctypes.c_char_p, ctypes.c_uint32,
    ]
    fn.restype = ctypes.c_int32

    arr = (ctypes.c_double * (nsamp * 2))()
    # bulk convert via int16 view
    raw = b''.join(chunks)[:nsamp * 4]
    iv = (ctypes.c_int16 * (nsamp * 2)).from_buffer_copy(raw)
    scale = 1.0 / 2048.0
    for i in range(nsamp * 2):
        arr[i] = iv[i] * scale

    nframes = ctypes.c_int32(0)
    crc = ctypes.c_int32(-1)
    serial = ctypes.create_string_buffer(64)
    lat, lon, alt, hgt, alat, alon = [ctypes.c_double(0) for _ in range(6)]
    vn, ve = ctypes.c_int16(0), ctypes.c_int16(0)
    seq = ctypes.c_uint16(0)
    dtype = ctypes.c_uint8(0)
    js = ctypes.create_string_buffer(8192)
    rc = fn(arr, ctypes.c_uint32(nsamp), ctypes.c_double(args.rate), ctypes.c_uint32(args.flags),
            ctypes.byref(nframes), ctypes.byref(crc), serial,
            ctypes.byref(lat), ctypes.byref(lon), ctypes.byref(alt), ctypes.byref(hgt),
            ctypes.byref(alat), ctypes.byref(alon),
            ctypes.byref(vn), ctypes.byref(ve), ctypes.byref(seq), ctypes.byref(dtype),
            js, ctypes.c_uint32(len(js)))

    out = {
        'ok': True, 'status': rc, 'frames': nframes.value, 'crcValid': crc.value,
        'serial': serial.value.decode('utf8', 'replace'),
        'latitude': lat.value, 'longitude': lon.value,
        'altitudeM': alt.value, 'heightM': hgt.value,
        'appLatitude': alat.value, 'appLongitude': alon.value,
        'vNorth': vn.value, 'vEast': ve.value,
        'sequence': seq.value, 'deviceType': dtype.value,
        'rate': args.rate, 'freq': args.freq, 'capturedBytes': total,
        'json': js.value.decode('utf8', 'replace')[:4000],
    }
    print('DRONEID_RESULT ' + json.dumps(out, ensure_ascii=False))
    return 0 if rc == 0 else 0  # no frames is a valid result


if __name__ == '__main__':
    sys.exit(main())
