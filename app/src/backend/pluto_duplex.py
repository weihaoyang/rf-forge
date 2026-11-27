#!/usr/bin/env python3
# pluto_duplex.py - full-duplex loopback self-test: transmit an IQ file on the
# TX port while capturing the RX port in the SAME libiio context (the Pluto's
# USB backend is exclusive per process, so TX and RX must share one process).
#
# usage:
#   python pluto_duplex.py --tx-file cw.iq --tx-freq 1000000000 \
#          --rx-freq 1000000000 --rx-out rx.iq --seconds 2 [--att -60] [--rx-gain 40]
import argparse
import ctypes
import os
import signal
import sys
import threading
import time

REL = os.environ.get('RF_FORGE_LIBIIO') or r'F:\gps\tools\libiio-win\Windows-VS-2022-x64\Release'
FS = 2600000
TX_BLOCK_SAMPLES = 260000
RX_BLOCK_SAMPLES = 131072
_stop = {'v': False}


def _sigint(signum, frame):
    _stop['v'] = True


class _Params(ctypes.Structure):
    _fields_ = [
        ('out', ctypes.c_void_p),
        ('err', ctypes.c_void_p),
        ('log_level', ctypes.c_int),
        ('stderr_level', ctypes.c_int),
        ('timestamp_level', ctypes.c_int),
        ('timeout_ms', ctypes.c_int),
        ('flags', ctypes.c_uint),
        ('__rsrv', ctypes.c_char * 32),
    ]


def load_lib():
    os.add_dll_directory(REL)
    lib = ctypes.CDLL(os.path.join(REL, 'libiio1.dll'))
    P = ctypes.c_void_p
    S = ctypes.c_char_p
    sz = ctypes.c_size_t
    lib.iio_create_context.argtypes = [ctypes.POINTER(_Params), S]
    lib.iio_create_context.restype = P
    lib.iio_context_destroy.argtypes = [P]
    lib.iio_context_find_device.argtypes = [P, S]
    lib.iio_context_find_device.restype = P
    lib.iio_device_get_channels_count.argtypes = [P]
    lib.iio_device_get_channels_count.restype = ctypes.c_uint
    lib.iio_device_find_channel.argtypes = [P, S, ctypes.c_bool]
    lib.iio_device_find_channel.restype = P
    lib.iio_channel_find_attr.argtypes = [P, S]
    lib.iio_channel_find_attr.restype = P
    lib.iio_attr_write_string.argtypes = [P, S]
    lib.iio_attr_write_string.restype = ctypes.c_ssize_t
    lib.iio_attr_write_longlong.argtypes = [P, ctypes.c_longlong]
    lib.iio_attr_write_longlong.restype = ctypes.c_int
    lib.iio_attr_write_double.argtypes = [P, ctypes.c_double]
    lib.iio_attr_write_double.restype = ctypes.c_int
    lib.iio_attr_write_bool.argtypes = [P, ctypes.c_bool]
    lib.iio_attr_write_bool.restype = ctypes.c_int
    lib.iio_device_get_buffer.argtypes = [P, ctypes.c_uint]
    lib.iio_device_get_buffer.restype = P
    lib.iio_create_channels_mask.argtypes = [ctypes.c_uint]
    lib.iio_create_channels_mask.restype = P
    lib.iio_channels_mask_destroy.argtypes = [P]
    lib.iio_channel_enable.argtypes = [P, P]
    lib.iio_buffer_open.argtypes = [P, P]
    lib.iio_buffer_open.restype = P
    lib.iio_buffer_close.argtypes = [P]
    lib.iio_buffer_stream_start.argtypes = [P]
    lib.iio_buffer_stream_start.restype = ctypes.c_int
    lib.iio_buffer_stream_stop.argtypes = [P]
    lib.iio_buffer_stream_stop.restype = ctypes.c_int
    lib.iio_buffer_stream_create_block.argtypes = [P, ctypes.c_size_t]
    lib.iio_buffer_stream_create_block.restype = P
    lib.iio_channel_write.argtypes = [P, P, ctypes.c_char_p, sz, ctypes.c_bool]
    lib.iio_channel_write.restype = ctypes.c_ssize_t
    lib.iio_channel_read.argtypes = [P, P, ctypes.c_char_p, sz, ctypes.c_bool]
    lib.iio_channel_read.restype = ctypes.c_ssize_t
    lib.iio_block_enqueue.argtypes = [P, sz, ctypes.c_bool]
    lib.iio_block_enqueue.restype = ctypes.c_int
    lib.iio_block_dequeue.argtypes = [P, ctypes.c_bool]
    lib.iio_block_dequeue.restype = ctypes.c_int
    lib.iio_block_destroy.argtypes = [P]
    lib.iio_block_start.argtypes = [P]
    lib.iio_block_start.restype = P
    lib.iio_block_end.argtypes = [P]
    lib.iio_block_end.restype = P
    return lib


def write_attr(lib, chn, name, fn, val):
    attr = lib.iio_channel_find_attr(chn, name.encode())
    if not attr:
        return -1
    return int(fn(attr, val))


def main():
    ap = argparse.ArgumentParser(description='PlutoSDR full-duplex loopback')
    ap.add_argument('--tx-file', required=True)
    ap.add_argument('--tx-freq', type=int, default=1000000000)
    ap.add_argument('--rx-freq', type=int, default=1000000000)
    ap.add_argument('--rx-out', required=True)
    ap.add_argument('--seconds', type=float, default=2.0)
    ap.add_argument('--att', type=float, default=-60.0)
    ap.add_argument('--rx-gain', type=float, default=40.0)
    ap.add_argument('--bw', type=float, default=3.0)
    ap.add_argument('--uri', default='usb:')
    args = ap.parse_args()

    if not (0.0 >= args.att >= -80.0):
        print('attenuation out of range', file=sys.stderr)
        return 1

    lib = load_lib()
    ctx = lib.iio_create_context(ctypes.byref(_Params()), args.uri.encode())
    if not ctx:
        print('iio_create_context failed', file=sys.stderr)
        return 1
    tx = lib.iio_context_find_device(ctx, b'cf-ad9361-dds-core-lpc')
    rx = lib.iio_context_find_device(ctx, b'cf-ad9361-lpc')
    phy = lib.iio_context_find_device(ctx, b'ad9361-phy')
    if not (tx and rx and phy):
        print('devices not found', file=sys.stderr)
        return 1

    ch_v0_out = lib.iio_device_find_channel(phy, b'voltage0', True)
    ch_alt1 = lib.iio_device_find_channel(phy, b'altvoltage1', True)
    ch_v0_in = lib.iio_device_find_channel(phy, b'voltage0', False)
    ch_alt0 = lib.iio_device_find_channel(phy, b'altvoltage0', True)

    bw = int(args.bw * 1e6)
    # --- PHY: RX ---
    write_attr(lib, ch_v0_in, 'sampling_frequency', lib.iio_attr_write_longlong, FS)
    write_attr(lib, ch_v0_in, 'rf_bandwidth', lib.iio_attr_write_longlong, bw)
    write_attr(lib, ch_v0_in, 'gain_control_mode', lib.iio_attr_write_string, b'manual')
    write_attr(lib, ch_v0_in, 'hardwaregain', lib.iio_attr_write_double, args.rx_gain)
    write_attr(lib, ch_alt0, 'frequency', lib.iio_attr_write_longlong, args.rx_freq)
    # the TX player powers the RX LO down; bring it back up for duplex
    write_attr(lib, ch_alt0, 'powerdown', lib.iio_attr_write_bool, False)
    # --- PHY: TX ---
    write_attr(lib, ch_v0_out, 'rf_port_select', lib.iio_attr_write_string, b'A')
    write_attr(lib, ch_v0_out, 'rf_bandwidth', lib.iio_attr_write_longlong, bw)
    write_attr(lib, ch_v0_out, 'sampling_frequency', lib.iio_attr_write_longlong, FS)
    write_attr(lib, ch_v0_out, 'hardwaregain', lib.iio_attr_write_double, args.att)
    write_attr(lib, ch_alt1, 'frequency', lib.iio_attr_write_longlong, args.tx_freq)
    write_attr(lib, ch_alt1, 'powerdown', lib.iio_attr_write_bool, False)

    # --- TX stream ---
    tx_i = lib.iio_device_find_channel(tx, b'voltage0', True)
    tx_q = lib.iio_device_find_channel(tx, b'voltage1', True)
    ntx = lib.iio_device_get_channels_count(tx)
    tmask = lib.iio_create_channels_mask(ntx)
    lib.iio_channel_enable(tx_i, tmask)
    lib.iio_channel_enable(tx_q, tmask)
    tbuf = lib.iio_device_get_buffer(tx, 0)
    tstream = lib.iio_buffer_open(tbuf, tmask)
    if not tstream:
        print('tx buffer open failed', file=sys.stderr)
        return 1

    # --- RX stream ---
    rx_i = lib.iio_device_find_channel(rx, b'voltage0', False)
    rx_q = lib.iio_device_find_channel(rx, b'voltage1', False)
    nrx = lib.iio_device_get_channels_count(rx)
    rmask = lib.iio_create_channels_mask(nrx)
    lib.iio_channel_enable(rx_i, rmask)
    lib.iio_channel_enable(rx_q, rmask)
    rbuf = lib.iio_device_get_buffer(rx, 0)
    rstream = lib.iio_buffer_open(rbuf, rmask)
    if not rstream:
        print('rx buffer open failed', file=sys.stderr)
        return 1

    TX_BYTES = TX_BLOCK_SAMPLES * 4
    RX_BYTES = RX_BLOCK_SAMPLES * 4
    fp = open(args.tx_file, 'rb')
    size = os.path.getsize(args.tx_file)

    tx_pool = []
    for _ in range(4):
        blk = lib.iio_buffer_stream_create_block(tstream, TX_BYTES)
        chunk = fp.read(TX_BYTES)
        if not chunk:
            fp.seek(0)
            chunk = fp.read(TX_BYTES)
        mv = memoryview(bytearray(chunk)).cast('h')
        keep = len(chunk) // 4 * 4
        lib.iio_channel_write(tx_i, blk, mv[0::2].tobytes()[:keep // 2], keep // 2, True)
        lib.iio_channel_write(tx_q, blk, mv[1::2].tobytes()[:keep // 2], keep // 2, True)
        lib.iio_block_enqueue(blk, keep if keep < TX_BYTES else 0, False)
        tx_pool.append(blk)

    rx_pool = []
    for _ in range(4):
        blk = lib.iio_buffer_stream_create_block(rstream, RX_BYTES)
        lib.iio_block_enqueue(blk, 0, False)
        rx_pool.append(blk)

    if lib.iio_buffer_stream_start(tstream) != 0:
        print('tx start failed', file=sys.stderr)
        return 1
    time.sleep(0.2)  # let the TX tone settle before RX starts
    if lib.iio_buffer_stream_start(rstream) != 0:
        print('rx start failed', file=sys.stderr)
        return 1

    out = open(args.rx_out, 'wb')
    stats = {'tx': 0, 'rx': 0}
    t0 = time.time()
    signal.signal(signal.SIGINT, _sigint)

    def tx_loop():
        idx = 0
        nblk = len(tx_pool)
        while not _stop['v'] and (time.time() - t0) < args.seconds:
            blk = tx_pool[idx % nblk]
            if lib.iio_block_dequeue(blk, False) < 0:
                break
            chunk = fp.read(TX_BYTES)
            if not chunk:
                fp.seek(0)
                chunk = fp.read(TX_BYTES)
            if not chunk:
                break
            mv = memoryview(bytearray(chunk)).cast('h')
            keep = len(chunk) // 4 * 4
            lib.iio_channel_write(tx_i, blk, mv[0::2].tobytes()[:keep // 2], keep // 2, True)
            lib.iio_channel_write(tx_q, blk, mv[1::2].tobytes()[:keep // 2], keep // 2, True)
            lib.iio_block_enqueue(blk, keep if keep < TX_BYTES else 0, False)
            idx += 1
            stats['tx'] += keep

    th = threading.Thread(target=tx_loop, daemon=True)
    th.start()

    drained = 0
    while not _stop['v'] and (time.time() - t0) < args.seconds:
        blk = rx_pool[drained % len(rx_pool)]
        if lib.iio_block_dequeue(blk, False) < 0:
            break
        p0 = lib.iio_block_start(blk)
        p1 = lib.iio_block_end(blk)
        n = int(p1) - int(p0) if p0 and p1 else 0
        if n > 0:
            data = ctypes.string_at(p0, n)
            out.write(data)
            stats['rx'] += n
        lib.iio_block_enqueue(blk, 0, False)
        drained += 1

    _stop['v'] = True
    th.join(timeout=2.0)
    try:
        lib.iio_buffer_stream_stop(tstream)
        lib.iio_buffer_stream_stop(rstream)
    except Exception:
        pass
    for blk in tx_pool + rx_pool:
        try:
            lib.iio_block_destroy(blk)
        except Exception:
            pass
    lib.iio_buffer_close(tstream)
    lib.iio_buffer_close(rstream)
    lib.iio_channels_mask_destroy(tmask)
    lib.iio_channels_mask_destroy(rmask)
    write_attr(lib, ch_alt1, 'powerdown', lib.iio_attr_write_bool, True)
    lib.iio_context_destroy(ctx)
    fp.close()
    out.close()

    dur = time.time() - t0
    print(f'duplex done: tx {stats["tx"]/4/FS:.2f}s, rx {stats["rx"]/4/FS:.2f}s ({stats["rx"]} bytes) in {dur:.2f}s wall', flush=True)
    return 0 if stats['rx'] > 0 else 2


if __name__ == '__main__':
    sys.exit(main())
