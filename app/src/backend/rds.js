// rds.js - FM Radio Data System (RDS) decoder for high-rate WAV recordings.
// Requires fs >= 120 kHz (57 kHz subcarrier). DBPSK at 1187.5 baud,
// 26-bit blocks (16 data + 10 offset word), group 0A PS / 2A RadioText.
'use strict';
const wav = require('./wav');

const SUB = 57000, BAUD = 1187.5;
const OFFSET = { A: 0x0FC, B: 0x198, C: 0x168, "C'": 0x350, D: 0x1B4 };

function extract(samples, rate) {
  const spb = rate / BAUD;
  let I = 0, Q = 0;
  const alpha = 0.05;
  const ph = new Float64Array(Math.floor(samples.length / spb));
  // recursive 57 kHz phasor: avoids two trig calls per sample
  const step = 2 * Math.PI * SUB / rate;
  const dr = Math.cos(step), di = Math.sin(step);
  let cr = 1, ci = 0;
  for (let i = 0; i < samples.length; i++) {
    I += (samples[i] * cr - I) * alpha;
    Q += (samples[i] * ci - Q) * alpha;
    const ncr = cr * dr - ci * di; ci = cr * di + ci * dr; cr = ncr;
    // assign every sample to its nearest bit centre; the final value in each
    // slot is taken near the end of the bit, safely away from the phase jump
    const idx = Math.floor((i + spb / 2) / spb);
    if (idx >= 0 && idx < ph.length) ph[idx] = Math.atan2(Q, I);
  }
  return ph;
}

function bitsFromPhase(ph) {
  // the carrier starts at phase 0, so the first bit is the change from 0
  const bits = [Math.abs(ph[0] || 0) > Math.PI / 2 ? 1 : 0];
  for (let i = 1; i < ph.length; i++) {
    let d = ph[i] - ph[i - 1];
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    bits.push(Math.abs(d) > Math.PI / 2 ? 1 : 0);
  }
  return bits;
}

function parseGroups(bits) {
  const groups = [];
  for (let i = 0; i + 26 <= bits.length; i++) {
    let v = 0;
    for (let j = 0; j < 26; j++) v = (v << 1) | bits[i + j];
    const chk = v & 0x3FF, data = (v >>> 10) & 0xFFFF;
    if (chk !== OFFSET.A) continue;
    // find B, C, D after A
    const blocks = [];
    for (let b = 0; b < 3; b++) {
      const at = i + 26 * (b + 1);
      if (at + 26 > bits.length) break;
      let w = 0; for (let j = 0; j < 26; j++) w = (w << 1) | bits[at + j];
      const c = w & 0x3FF, d = (w >>> 10) & 0xFFFF;
      const name = Object.keys(OFFSET).find((k) => OFFSET[k] === c);
      if (!name) break;
      blocks.push({ name, data: d });
    }
    if (blocks.length < 3) continue;
    const B = blocks[0].data, C = blocks[1].data, D = blocks[2].data;
    // block B: type(15-12) version(11) TP(10) PTY(9-5) GP(4-0)
    const type = (B >>> 12) & 0xF, version = (B >>> 11) & 1;
    const pty = (B >>> 5) & 0x1F, gp = B & 0x1F;
    const g = { pi: '0x' + data.toString(16).toUpperCase().padStart(4, '0'), type, version: version ? 'B' : 'A', pty, chars: '' };
    if (type === 0 && !version) {
      g.ps = String.fromCharCode((C >>> 8) & 0x7F, C & 0x7F, (D >>> 8) & 0x7F, D & 0x7F);
      g.psSeg = gp & 0x3; // 4 segments x 2 chars
      g.chars = g.ps;
    } else if (type === 2 && !version) {
      g.radioText = String.fromCharCode((C >>> 8) & 0x7F, C & 0x7F, (D >>> 8) & 0x7F, D & 0x7F);
      g.segment = gp & 0xF; // 16 segments x 4 chars
      g.chars = g.radioText;
    }
    groups.push(g);
    i += 26 * 4 - 1;
  }
  return groups;
}

function decodeSamples(samples, rate) {
  if (rate < 120000) return { ok: false, error: `采样率 ${(rate / 1000).toFixed(0)} kHz 不足以承载 57 kHz RDS 子载波（需 ≥120 kHz）` };
  const ph = extract(samples, rate);
  const bits = bitsFromPhase(ph);
  const groups = parseGroups(bits);
  // assemble by segment number, not arrival order
  const psBuf = Array(8).fill(' '), rtBuf = Array(64).fill(' ');
  for (const g of groups) {
    if (g.ps && g.psSeg != null) {
      psBuf[g.psSeg * 2] = g.ps[0]; psBuf[g.psSeg * 2 + 1] = g.ps[1];
    }
    if (g.radioText && g.segment != null) {
      for (let k = 0; k < 4; k++) rtBuf[g.segment * 4 + k] = g.radioText[k] || ' ';
    }
  }
  const ps = psBuf.join('').replace(/\r/g, ' ').trim();
  const rt = rtBuf.join('').replace(/\r/g, ' ').trim();
  return {
    ok: true, rate, bits: bits.length, groups,
    pi: groups[0] ? groups[0].pi : '—',
    ps: ps || '—', radioText: rt || '—',
    duration: +(samples.length / rate).toFixed(3),
    note: groups.length ? `解出 ${groups.length} 组（PI ${groups[0].pi}）` : '未解出 RDS 组（检查采样率/电平）',
  };
}

function decode(name) {
  const w = wav.read(name); if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate), file: w.name };
}

function synthGroup(pi, opts = {}) {
  const rate = Number(opts.rate) || 190000;
  const spb = Math.round(rate / BAUD);
  const type = opts.type || 0;
  // 0A groups carry 2 PS characters each; 2A groups carry 4 RadioText chars
  const text = type === 0 ? (opts.ps || 'ABCD') : (opts.text || 'RF');
  const perGroup = type === 0 ? 2 : 4;
  const chunks = [];
  for (let i = 0; i < text.length; i += perGroup) chunks.push(text.slice(i, i + perGroup));
  const bits = [];
  chunks.forEach((chunk, seg) => {
    const ch = (i) => (chunk.charCodeAt(i) || 32) & 0x7F;
    const C = (ch(0) << 8) | ch(1);
    const D = (ch(2) << 8) | ch(3);
    // type(15-12) version(11)=0A TP(10) PTY(9-5) GP/segment(4-0)
    const B = (type << 12) | (seg & (type === 0 ? 3 : 0xF));
    const blocks = [
      { data: pi, offset: OFFSET.A },
      { data: B, offset: OFFSET.B },
      { data: C, offset: OFFSET.C },
      { data: D, offset: OFFSET.D },
    ];
    for (const b of blocks) {
      for (let j = 15; j >= 0; j--) bits.push((b.data >>> j) & 1);
      for (let j = 9; j >= 0; j--) bits.push((b.offset >>> j) & 1);
    }
  });
  const s = new Float32Array(bits.length * spb);
  let phase = 0, k = 0;
  for (const bit of bits) {
    if (bit) phase += Math.PI;
    for (let j = 0; j < spb; j++) { s[k++] = Math.sin(2 * Math.PI * SUB * (k / rate) + phase) * 0.6; }
  }
  return { samples: s, rate };
}

function selftest() {
  const s = synthGroup(0x1234, { ps: 'ABCD', type: 0 });
  const r = decodeSamples(s.samples, s.rate);
  r.expected = { pi: '0x1234', ps: 'ABCD' };
  r.ok = r.ok && r.pi === '0x1234' && r.ps === 'ABCD';
  return r;
}

module.exports = { decodeSamples, decode, selftest, synthGroup, OFFSET };
