#!/usr/bin/env python3
# adsb_receive.py - headless ADS-B 1090 MHz decoder via gr-soapy + gr-adsb.
#   usage: adsb_receive.py [seconds]
# Decoded aircraft messages are printed through the logging framework.
import sys
import time
from gnuradio import gr, blocks, soapy
from gnuradio.adsb.framer import framer
from gnuradio.adsb.demod import demod
from gnuradio.adsb.decoder import decoder

FS = 2000000
DEV = 'driver=plutosdr,uri=usb:'


class fg(gr.top_block):
    def __init__(self, seconds):
        gr.top_block.__init__(self)
        self.src = soapy.source(DEV, 'fc32', 1, '', '', [''], [''])
        try:
            self.src.set_sample_rate(0, FS)
            self.src.set_frequency(0, 1090e6)
            for key in ('PGA', 'RF', 'LNA'):
                try:
                    self.src.set_gain(0, key, 40)
                    break
                except Exception:
                    continue
        except TypeError:
            self.src = soapy.source(DEV, 'fc32', 1, '', 1090e6, FS, '', [''])
        self.head = blocks.head(gr.sizeof_gr_complex, int(FS * seconds))
        self.c2f = blocks.complex_to_float(1)  # ADS-B framer takes float samples
        self.framer = framer(FS, 5)
        self.demod = demod(FS)
        # 'None' (not 'Brief') avoids asciimatics full-screen UI; messages go
        # through logging to the runner's output console.
        self.dec = decoder('', True, 'None')
        self.connect(self.src, self.head, self.c2f)
        self.connect((self.c2f, 0), self.framer)
        self.connect(self.framer, self.demod)
        self.sink = blocks.null_sink(gr.sizeof_float)  # demod requires a stream sink
        self.connect(self.demod, self.sink)
        self.msg_connect((self.demod, 'demodulated'), (self.dec, 'demodulated'))


if __name__ == '__main__':
    sec = float(sys.argv[1]) if len(sys.argv) > 1 else 15.0
    tb = fg(sec)
    tb.start()
    tb.wait()
    print(f'ADS-B capture finished ({sec}s)', flush=True)
