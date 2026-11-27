#!/usr/bin/env python3
# pluto_tx.py - generic PlutoSDR IQ file transmitter (any LO frequency).
#
# Faithful port of F:\pluto\gps-sdr-sim\player\plutoplayer.c to the libiio 1.x
# "buffer stream" API, via ctypes against the local libiio-win DLLs (no install
# needed). Unlike plutoplayer (LO fixed at 1575.42 MHz), this takes --freq,
# which is what BDS B1I (1561.098 MHz) requires.
#
# IQ file format: interleaved int16 I,Q,I,Q,... at 2.6 MS/s baseband
# (same layout as gps-sdr-sim / bds_sim.js output).
#
# Usage:
#   python pluto_tx.py --file out.iq [--freq 1575420000] [--att -20]
#                      [--bw 3.0] [--uri usb:] [--loop] [--duration 0]
#
# Exit codes: 0 = clean stop (EOF / --duration / Ctrl+C), 1 = error.
import argparse
import ctypes
import os
import signal
import struct
import sys
import time

REL = r'F:\gps\tools\libiio-win\Windows-VS-2022-x64\Release'
FS_HZ = 2600000          # baseband sample rate (matches gps-sdr-sim / bds_sim)
BLOCK_SAMPLES = 260000   # 100 ms per block
BLOCK_BYTES = BLOCK_SAMPLES * 2 * 2  # int16 I + Q

_stop = {'v': False}


def _sigint(signum, frame):
    _stop['v'] = True


class _Params(ctypes.Structure):
    # struct iio_context_params (iio.h): all-zero => defaults (stdout/stderr,
    # backend timeout, no flags).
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
    lib.iio_create_context.argtypes = [ctypes.POINTER(_Params), ctypes.c_char_p]
    lib.iio_create_context.restype = P
    lib.iio_context_destroy.argtypes = [P]
    lib.iio_context_find_device.argtypes = [P, ctypes.c_char_p]
    lib.iio_context_find_device.restype = P
    lib.iio_device_get_channels_count.argtypes = [P]
    lib.iio_device_get_channels_count.restype = ctypes.c_uint
    lib.iio_device_find_channel.argtypes = [P, ctypes.c_char_p, ctypes.c_bool]
    lib.iio_device_find_channel.restype = P
    lib.iio_channel_find_attr.argtypes = [P, ctypes.c_char_p]
    lib.iio_channel_find_attr.restype = P
    lib.iio_attr_write_string.argtypes = [P, ctypes.c_char_p]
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
    lib.iio_buffer_stream_start.argtypes = [P]
    lib.iio_buffer_stream_start.restype = ctypes.c_int
    lib.iio_buffer_stream_stop.argtypes = [P]
    lib.iio_buffer_stream_stop.restype = ctypes.c_int
    lib.iio_buffer_stream_cancel.argtypes = [P]
    lib.iio_buffer_close.argtypes = [P]
    lib.iio_buffer_stream_create_block.argtypes = [P, ctypes.c_size_t]
    lib.iio_buffer_stream_create_block.restype = P
    lib.iio_channel_write.argtypes = [P, P, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_bool]
    lib.iio_channel_write.restype = ctypes.c_ssize_t
    lib.iio_block_enqueue.argtypes = [P, ctypes.c_size_t, ctypes.c_bool]
    lib.iio_block_enqueue.restype = ctypes.c_int
    lib.iio_block_dequeue.argtypes = [P, ctypes.c_bool]
    lib.iio_block_dequeue.restype = ctypes.c_int
    lib.iio_block_destroy.argtypes = [P]
    return lib


def write_chn_attr(lib, chn, name, fn, val, verbose=True):
    attr = lib.iio_channel_find_attr(chn, name.encode())
    if not attr:
        print(f'[warn] attribute {name} not found on channel', flush=True)
        return -1
    rc = fn(attr, val)
    if rc < 0:
        print(f'[error] writing {name}={val} -> rc={rc}', flush=True)
        return int(rc)
    if verbose:
        print(f'[ok] {name} = {val}', flush=True)
    return 0


def main():
    ap = argparse.ArgumentParser(description='PlutoSDR IQ file transmitter (any LO)')
    ap.add_argument('--file', required=False, default=None,
                    help='IQ file (interleaved int16 I/Q @2.6 MS/s); not needed for --selftest')
    ap.add_argument('--freq', type=int, default=1575420000, help='TX LO frequency in Hz')
    ap.add_argument('--att', type=float, default=-20.0, help='TX attenuation dB (<=0, >=-80)')
    ap.add_argument('--bw', type=float, default=3.0, help='RF bandwidth MHz (1..5)')
    ap.add_argument('--uri', default='usb:', help='IIO URI (default usb:)')
    ap.add_argument('--loop', action='store_true', help='repeat file after EOF')
    ap.add_argument('--duration', type=float, default=0.0, help='stop after N seconds (0=until EOF)')
    ap.add_argument('--selftest', action='store_true', help='load DLL + resolve symbols only')
    args = ap.parse_args()

    if args.selftest:
        pass
    elif not args.file:
        print('[error] --file is required (unless --selftest)', flush=True)
        return 1
    if not (0.0 >= args.att >= -80.0):
        print(f'[error] attenuation {args.att} out of range -80..0', flush=True)
        return 1
    if not (1.0 <= args.bw <= 5.0):
        args.bw = min(max(args.bw, 1.0), 5.0)

    lib = load_lib()
    if args.selftest:
        print('SELFTEST OK: libiio1.dll loaded, all 26 symbols resolved', flush=True)
        return 0

    fp = open(args.file, 'rb')
    size = os.path.getsize(args.file)
    dur = size / 4.0 / FS_HZ
    print(f'* file {args.file}: {size/1e6:.2f} MB ({dur:.2f} s of IQ)', flush=True)
    if size % 4:
        print(f'[warn] file size {size} not a multiple of 4 (I/Q int16 pair)', flush=True)

    print(f'* creating IIO context ({args.uri})', flush=True)
    ctx = lib.iio_create_context(ctypes.byref(_Params()), args.uri.encode())
    if not ctx:
        print(f'[error] iio_create_context failed for {args.uri}', flush=True)
        fp.close()
        return 1

    tx = lib.iio_context_find_device(ctx, b'cf-ad9361-dds-core-lpc')
    phy = lib.iio_context_find_device(ctx, b'ad9361-phy')
    if not tx or not phy:
        print(f'[error] devices not found (tx={bool(tx)} phy={bool(phy)})', flush=True)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    # --- configure PHY (exact sequence from plutoplayer.c) ---
    chn_v0_out = lib.iio_device_find_channel(phy, b'voltage0', True)
    chn_altv0_out = lib.iio_device_find_channel(phy, b'altvoltage0', True)
    chn_altv1_out = lib.iio_device_find_channel(phy, b'altvoltage1', True)
    chn_v0_in = lib.iio_device_find_channel(phy, b'voltage0', False)
    if not (chn_v0_out and chn_altv0_out and chn_altv1_out):
        print('[error] ad9361-phy output channels not found', flush=True)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    ok = True
    ok &= write_chn_attr(lib, chn_v0_out, 'rf_port_select', lib.iio_attr_write_string, b'A') == 0
    ok &= write_chn_attr(lib, chn_v0_out, 'rf_bandwidth', lib.iio_attr_write_longlong,
                         int(args.bw * 1e6)) == 0
    ok &= write_chn_attr(lib, chn_v0_out, 'sampling_frequency', lib.iio_attr_write_longlong,
                         FS_HZ) == 0
    ok &= write_chn_attr(lib, chn_v0_out, 'hardwaregain', lib.iio_attr_write_double,
                         args.att) == 0
    ok &= write_chn_attr(lib, chn_altv0_out, 'powerdown', lib.iio_attr_write_bool, True) == 0
    ok &= write_chn_attr(lib, chn_altv1_out, 'frequency', lib.iio_attr_write_longlong,
                         args.freq) == 0
    # ad9361_set_bb_rate() equivalent: sampling_frequency on the RX (input) side
    if chn_v0_in:
        ok &= write_chn_attr(lib, chn_v0_in, 'sampling_frequency', lib.iio_attr_write_longlong,
                             FS_HZ) == 0
    if not ok:
        print('[error] PHY configuration failed', flush=True)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    # --- open TX streaming ---
    tx_i = lib.iio_device_find_channel(tx, b'voltage0', True) or \
        lib.iio_device_find_channel(tx, b'altvoltage0', True)
    tx_q = lib.iio_device_find_channel(tx, b'voltage1', True) or \
        lib.iio_device_find_channel(tx, b'altvoltage1', True)
    if not (tx_i and tx_q):
        print('[error] TX streaming channels not found', flush=True)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    nb = lib.iio_device_get_channels_count(tx)
    mask = lib.iio_create_channels_mask(nb)
    if not mask:
        print('[error] iio_create_channels_mask failed', flush=True)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1
    lib.iio_channel_enable(tx_i, mask)
    lib.iio_channel_enable(tx_q, mask)

    buf = lib.iio_device_get_buffer(tx, 0)
    if not buf:
        print('[error] device has no buffers', flush=True)
        lib.iio_channels_mask_destroy(mask)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    stream = lib.iio_buffer_open(buf, mask)
    if not stream:
        print('[error] iio_buffer_open failed', flush=True)
        lib.iio_channels_mask_destroy(mask)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    # Turn ON TX LO (plutoplayer.c does this right after buffer creation)
    write_chn_attr(lib, chn_altv1_out, 'powerdown', lib.iio_attr_write_bool, False)

    def fill_block(block, data):
        """Write interleaved int16 I,Q bytes into the block's I/Q channels.
        Returns (ri, rq, keep) where keep = full I/Q pairs actually written."""
        mv = memoryview(bytearray(data)).cast('h')
        i_bytes = mv[0::2].tobytes()
        q_bytes = mv[1::2].tobytes()
        keep = len(data) // 4 * 4
        ri = lib.iio_channel_write(tx_i, block, i_bytes[:keep // 2], keep // 2, True)
        rq = lib.iio_channel_write(tx_q, block, q_bytes[:keep // 2], keep // 2, True)
        return ri, rq, keep

    # libiio 1.x: the stream cannot start with an empty block queue
    # ("Cannot start buffer before creating blocks") — pre-fill a small pool
    # of blocks (4 x 100 ms) and enqueue them before stream_start.
    POOL = 4
    pool = []
    preloaded = 0
    for _ in range(POOL):
        blk = lib.iio_buffer_stream_create_block(stream, BLOCK_BYTES)
        if not blk:
            print('[error] iio_buffer_stream_create_block failed', flush=True)
            break
        chunk = fp.read(BLOCK_BYTES)
        if not chunk and args.loop:
            fp.seek(0)
            chunk = fp.read(BLOCK_BYTES)
        if not chunk:
            lib.iio_block_destroy(blk)
            break
        ri, rq, keep = fill_block(blk, chunk)
        if ri < 0 or rq < 0:
            print(f'[error] iio_channel_write I={ri} Q={rq}', flush=True)
            lib.iio_block_destroy(blk)
            break
        if lib.iio_block_enqueue(blk, keep if keep < BLOCK_BYTES else 0, False) < 0:
            print('[error] iio_block_enqueue failed (preload)', flush=True)
            lib.iio_block_destroy(blk)
            break
        pool.append(blk)
        preloaded += keep
    if not pool:
        print('[error] no blocks could be preloaded', flush=True)
        lib.iio_buffer_close(stream)
        lib.iio_channels_mask_destroy(mask)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    rc = lib.iio_buffer_stream_start(stream)
    if rc != 0:
        print(f'[error] iio_buffer_stream_start rc={rc}', flush=True)
        for blk in pool:
            lib.iio_block_destroy(blk)
        lib.iio_buffer_close(stream)
        lib.iio_channels_mask_destroy(mask)
        lib.iio_context_destroy(ctx)
        fp.close()
        return 1

    print(f'* transmitting {args.freq} Hz, att={args.att} dB, bw={args.bw} MHz, '
          f'{FS_HZ/1e6:.1f} MS/s ({len(pool)} blocks preloaded)', flush=True)
    signal.signal(signal.SIGINT, _sigint)
    t0 = time.time()
    sent_bytes = preloaded
    idx = 0
    try:
        while not _stop['v']:
            if args.duration and (time.time() - t0) >= args.duration:
                break
            # Block until the hardware has consumed this block (paces
            # real-time), then refill and re-enqueue it. Dequeue order must
            # match enqueue order (FIFO) for correct pacing.
            blk = pool[idx % len(pool)]
            if lib.iio_block_dequeue(blk, False) < 0:
                break
            chunk = fp.read(BLOCK_BYTES)
            if not chunk:
                if args.loop:
                    fp.seek(0)
                    chunk = fp.read(BLOCK_BYTES)
                if not chunk:
                    break
            ri, rq, keep = fill_block(blk, chunk)
            if ri < 0 or rq < 0:
                print(f'[error] iio_channel_write I={ri} Q={rq}', flush=True)
                break
            if lib.iio_block_enqueue(blk, keep if keep < BLOCK_BYTES else 0, False) < 0:
                print('[error] iio_block_enqueue failed', flush=True)
                break
            idx += 1
            sent_bytes += keep
            done_s = sent_bytes / 4.0 / FS_HZ
            elapsed = time.time() - t0
            print(f'  tx {done_s:.2f} s of IQ ({elapsed:.1f} s elapsed)', flush=True)
    finally:
        lib.iio_buffer_stream_stop(stream)
        for blk in pool:
            lib.iio_block_destroy(blk)
        lib.iio_buffer_close(stream)
        lib.iio_channels_mask_destroy(mask)
        # Turn OFF TX LO (plutoplayer.c teardown)
        write_chn_attr(lib, chn_altv1_out, 'powerdown', lib.iio_attr_write_bool, True,
                       verbose=False)
        lib.iio_context_destroy(ctx)
        fp.close()

    total_s = sent_bytes / 4.0 / FS_HZ
    print(f'* done: {total_s:.2f} s of IQ transmitted in {time.time()-t0:.1f} s', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
