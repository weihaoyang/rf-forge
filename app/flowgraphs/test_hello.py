#!/usr/bin/env python3
# test_hello.py - headless GNU Radio self-test (no hardware): vector -> sink
import numpy as np
from gnuradio import gr, blocks


class fg(gr.top_block):
    def __init__(self):
        gr.top_block.__init__(self)
        self.src = blocks.vector_source_f([1.0, 2.0, 3.0, 4.0, 5.0], False)
        self.snk = blocks.vector_sink_f()
        self.connect(self.src, self.snk)


tb = fg()
tb.run()
data = np.array(tb.snk.data())
print('gnuradio OK, flowgraph ran, samples =', data)
assert len(data) == 5
