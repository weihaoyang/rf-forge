// signalgen.js - generate test IQ signals into the replay library
'use strict';
const fs = require('fs');
const path = require('path');

const FS = 2600000;
const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');

const KINDS = ['cw', 'two-tone', 'noise', 'chirp', 'fm-ctcss'];

function generate({ kind = 'cw', freq = 433920000, offset = 100000, seconds = 3, tone = 1000, ctcss = 177.3, amplitude = 0.7 } = {}) {
  if (!KINDS.includes(kind)) return { ok: false, error: '未知信号类型 ' + kind };
  const dur = Math.max(0.2, Math.min(60, Number(seconds) || 3));
  const off = Number(offset) || 100000;
  const n = Math.floor(FS * dur);
  fs.mkdirSync(DIR, { recursive: true });
  const name = `gen_${kind}_${new Date().toISOString().replace(/[:.]/g, '-')}.iq`;
  const file = path.join(DIR, name);
  const buf = Buffer.alloc(n * 4);
  const amp = Math.max(0.01, Math.min(1, Number(amplitude) || 0.7)) * 8000;
  const betaVoice = 5000 / (Number(tone) || 1000);
  const betaCtcss = 600 / (Number(ctcss) || 177.3);

  for (let i = 0; i < n; i++) {
    const t = i / FS;
    let ph, I, Q;
    switch (kind) {
      case 'noise': {
        // gaussian-ish via sum of uniforms
        I = (Math.random() + Math.random() + Math.random() - 1.5) * amp;
        Q = (Math.random() + Math.random() + Math.random() - 1.5) * amp;
        break;
      }
      case 'two-tone': {
        ph = 2 * Math.PI * (off * t) + 0.2 * Math.sin(2 * Math.PI * 10000 * t);
        const ph2 = 2 * Math.PI * ((off + 10000) * t);
        I = (Math.cos(ph) + Math.cos(ph2)) * amp * 0.5;
        Q = (Math.sin(ph) + Math.sin(ph2)) * amp * 0.5;
        break;
      }
      case 'chirp': {
        const span = 200000;
        ph = 2 * Math.PI * ((off + span * t / dur / 2) * t);
        I = Math.cos(ph) * amp; Q = Math.sin(ph) * amp;
        break;
      }
      case 'fm-ctcss': {
        ph = 2 * Math.PI * off * t
          + betaVoice * Math.sin(2 * Math.PI * (Number(tone) || 1000) * t)
          + betaCtcss * Math.sin(2 * Math.PI * (Number(ctcss) || 177.3) * t);
        I = Math.cos(ph) * amp; Q = Math.sin(ph) * amp;
        break;
      }
      default: { // cw
        ph = 2 * Math.PI * off * t;
        I = Math.cos(ph) * amp; Q = Math.sin(ph) * amp;
      }
    }
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(I))), i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Q))), i * 4 + 2);
  }
  fs.writeFileSync(file, buf);
  const meta = {
    file: name, freq: Math.round(Number(freq) || 433920000), rate: FS, gain: 0,
    seconds: dur, durationSec: dur, sizeBytes: buf.length, format: 's16le',
    kind, offset, createdAt: new Date().toISOString(), generated: true,
  };
  fs.writeFileSync(file.replace(/\.iq$/, '.json'), JSON.stringify(meta, null, 1));
  return { ok: true, file: name, meta };
}

module.exports = { generate, KINDS };
