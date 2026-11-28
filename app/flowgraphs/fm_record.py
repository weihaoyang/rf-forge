#!/usr/bin/env python3
# fm_record.py - headless WBFM receiver: Pluto -> audio WAV file
#   usage: fm_record.py <output.wav> [freq_hz] [seconds]
import os
import sys
from gnuradio import gr, blocks, analog, soapy

DEV = 'driver=plutosdr,uri=usb:'


class fg(gr.top_block):
    def __init__(self, out, freq, seconds, fs=1200000, audio_rate=48000):
        gr.top_block.__init__(self)
        decim = int(fs / audio_rate)
        self.src = soapy.source(DEV, 'fc32', 1, '', '', [''], [''])
        try:
            self.src.set_sample_rate(0, fs)
            self.src.set_frequency(0, freq)
            for key in ('PGA', 'RF', 'LNA'):
                try:
                    self.src.set_gain(0, key, 40)
                    break
                except Exception:
                    continue
        except TypeError:
            self.src = soapy.source(DEV, 'fc32', 1, '', freq, fs, '', [''])
        self.fm = analog.wfm_rcv(quad_rate=fs, audio_decimation=decim)
        self.vol = blocks.multiply_const_ff(0.7)
        self.head = blocks.head(gr.sizeof_float, int(audio_rate * seconds))
        self.sink = blocks.wavfile_sink(out, 1, audio_rate, blocks.FORMAT_WAV, blocks.FORMAT_PCM_16)
        self.connect(self.src, self.fm, self.vol, self.head, self.sink)


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'cache', 'fm_record.wav')
    freq = float(sys.argv[2]) if len(sys.argv) > 2 else 97400000
    sec = float(sys.argv[3]) if len(sys.argv) > 3 else 10.0
    tb = fg(out, freq, sec)
    tb.run()
    print(f'FM recorded: {out} ({sec}s @ {freq/1e6:.3f} MHz)', flush=True)
