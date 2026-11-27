#!/usr/bin/env python3
# pluto_probe.py - PlutoSDR RX through gr-soapy (headless).
#   usage: pluto_probe.py [freq_hz] [rate_sps] [gain_db]
# Captures ~0.5 s, prints sample count, peak and median level (dBFS).
import sys
import time
import numpy as np
from gnuradio import gr, blocks
from gnuradio import soapy

freq = float(sys.argv[1]) if len(sys.argv) > 1 else 100e6
rate = float(sys.argv[2]) if len(sys.argv) > 2 else 2.4e6
gain = float(sys.argv[3]) if len(sys.argv) > 3 else 40.0

DEV = 'driver=plutosdr,uri=usb:'


class probe(gr.top_block):
    def __init__(self):
        gr.top_block.__init__(self)
        # gr-soapy API: newer builds tune/set-rate after construction,
        # older ones take center_freq/samp_rate positionally - support both.
        try:
            self.src = soapy.source(DEV, 'fc32', 1, '', '', [''], [''])
            self.src.set_sample_rate(0, rate)
            self.src.set_frequency(0, freq)
        except TypeError:
            self.src = soapy.source(DEV, 'fc32', 1, '', freq, rate, '', [''])
        for key in ('PGA', 'RF', 'LNA'):
            try:
                self.src.set_gain(0, key, gain)
                break
            except Exception:
                continue
        try:
            self.src.set_bandwidth(0, rate * 0.8)
        except Exception:
            pass
        self.snk = blocks.vector_sink_c()
        self.connect(self.src, self.snk)


def main():
    tb = probe()
    tb.start()
    time.sleep(0.5)
    tb.stop()
    tb.wait()
    data = np.array(tb.snk.data(), dtype=np.complex64)
    if data.size < 4096:
        print(f'no samples (got {data.size}) - is the Pluto free?', flush=True)
        return 1
    n = min(65536, data.size)
    w = np.hanning(n).astype(np.float32)
    spec = np.abs(np.fft.fftshift(np.fft.fft(data[:n] * w)))
    # gr-soapy delivers normalized float samples (full scale = 1.0), so a
    # full-scale tone lands at |X| ~ n/2 (Hann coherent gain included).
    db = 20 * np.log10(spec / (n / 2.0) + 1e-12)
    rms = float(np.sqrt(np.mean(np.abs(data[:n]) ** 2)))
    print(f'freq={freq/1e6:.3f} MHz rate={rate/1e6:.2f} MSPS gain={gain:.0f} dB', flush=True)
    print(f'samples={data.size} rms={20*np.log10(rms+1e-12):.1f} dB  peak={db.max():.1f} dB (相对电平)', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
