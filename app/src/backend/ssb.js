// ssb.js - Weaver-style SSB (USB/LSB) demodulator with tunable BFO,
// passband low-pass, DC blocker and slow AGC. Shared by live SDR and self-test.
'use strict';

const AUDIO_RATE = 48000;

class SsbDemod {
  constructor(opts = {}) {
    this.rate = Number(opts.rate) || AUDIO_RATE;
    this.sideband = opts.sideband === 'lsb' ? 'lsb' : 'usb';
    this.bfo = Number(opts.bfo) || 0;            // Hz, tuning offset
    this.bandwidth = Number(opts.bandwidth) || 2800;
    this.agc = opts.agc !== false;
    this.phase = 0;
    this.lpPrev = 0;
    this.dcX = 0; this.dcY = 0;
    this.gain = 1;
    this._sum = 0; this._n = 0;
    const w = 2 * Math.PI * this.bandwidth / this.rate;
    this.alpha = w / (w + 1);                    // one-pole LPF at passband edge
    this.step = 2 * Math.PI * this.bfo / this.rate;
  }

  configure(opts = {}) {
    if (opts.sideband) this.sideband = opts.sideband === 'lsb' ? 'lsb' : 'usb';
    if (opts.bfo != null) { this.bfo = Number(opts.bfo) || 0; this.step = 2 * Math.PI * this.bfo / this.rate; }
    if (opts.bandwidth) { this.bandwidth = Number(opts.bandwidth); const w = 2 * Math.PI * this.bandwidth / this.rate; this.alpha = w / (w + 1); }
  }

  // feed one complex baseband sample (scaled int16 I/Q), return one audio sample
  push(I, Q) {
    // mix by exp(-j*theta) for USB or exp(+j*theta) for LSB
    const c = Math.cos(this.phase), s = Math.sin(this.phase);
    const re = this.sideband === 'usb' ? I * c + Q * s : I * c - Q * s;
    this.phase += this.step;
    if (this.phase > Math.PI) this.phase -= 2 * Math.PI;
    else if (this.phase < -Math.PI) this.phase += 2 * Math.PI;
    // single-pole low-pass (choose audio bandwidth)
    this.lpPrev += (re - this.lpPrev) * this.alpha;
    let x = this.lpPrev;
    // DC blocker (removes residual carrier / LO leakage)
    this.dcY = x - this.dcX + 0.998 * this.dcY;
    this.dcX = x;
    x = this.dcY;
    // slow AGC
    if (this.agc) {
      this._sum += x * x; this._n++;
      if (this._n >= 2048) {
        const rms = Math.sqrt(this._sum / this._n);
        const want = rms > 1e-5 ? Math.max(0.2, Math.min(20, 0.25 / rms)) : this.gain;
        this.gain = this.gain * 0.85 + want * 0.15;
        this._sum = 0; this._n = 0;
      }
      x *= this.gain;
    }
    return Math.max(-1, Math.min(1, x));
  }

  level(I, Q) { return 20 * Math.log10(Math.sqrt(I * I + Q * Q) / 2048 + 1e-9); }
}

// offline helper: demod an int16 interleaved IQ buffer (used by self-test / file analysis)
function demodBuffer(buf, opts = {}) {
  const rate = Number(opts.rate) || AUDIO_RATE;
  const n = buf.length / 4 | 0;
  if (n < 16) return { ok: false, error: 'IQ 数据太短' };
  const d = new SsbDemod({ ...opts, rate });
  const audio = new Float32Array(n);
  let peak = 0, sum = 0;
  for (let i = 0; i < n; i++) {
    const I = buf.readInt16LE(i * 4), Q = buf.readInt16LE(i * 4 + 2);
    audio[i] = d.push(I, Q);
    const m2 = I * I + Q * Q; if (m2 > peak) peak = m2; sum += m2;
  }
  return {
    ok: true, audio, rate, sideband: d.sideband, bfo: d.bfo,
    samples: n, duration: +(n / rate).toFixed(3),
    peakDb: +(10 * Math.log10(peak + 1e-9) - 66).toFixed(1),
    rmsDb: +(10 * Math.log10(sum / n + 1e-9) - 66).toFixed(1),
  };
}

function goertzel(s, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < s.length; i++) { const s0 = s[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function selftest() {
  // synthesize USB analytic signal: audio tones 700 Hz + 1900 Hz
  const rate = AUDIO_RATE, n = rate * 1;
  const buf = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const a = Math.sin(2 * Math.PI * 700 * t) * 0.5 + Math.sin(2 * Math.PI * 1900 * t) * 0.3;
    const h = -Math.cos(2 * Math.PI * 700 * t) * 0.5 - Math.cos(2 * Math.PI * 1900 * t) * 0.3;
    buf.writeInt16LE(Math.round(a * 12000), i * 4);
    buf.writeInt16LE(Math.round(h * 12000), i * 4 + 2);
  }
  const r = demodBuffer(buf, { rate, sideband: 'usb', bfo: 0, agc: false });
  if (!r.ok) return r;
  const p700 = goertzel(r.audio, 700, rate);
  const p1900 = goertzel(r.audio, 1900, rate);
  const pOther = goertzel(r.audio, 1300, rate);
  r.tone700 = +p700.toExponential(2); r.tone1900 = +p1900.toExponential(2); r.other = +pOther.toExponential(2);
  r.expected = '700 + 1900 Hz';
  r.ok = p700 > pOther * 5 && p1900 > pOther * 5;
  return r;
}

module.exports = { SsbDemod, demodBuffer, selftest };
