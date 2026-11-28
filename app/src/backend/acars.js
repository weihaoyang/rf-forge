// acars.js - ACARS (ARINC 618) 2400-baud FSK frame decoder for offline WAV.
// Mark 2400 Hz / Space 1200 Hz -> NRZI -> bit destuff -> HDLC frame -> CRC -> text.
'use strict';
const wav = require('./wav');

const MARK = 2400, SPACE = 1200, BAUD = 2400;

function goertzel(s, at, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const x = s[at + i] || 0; const s0 = x + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}
function fcs(buf) {
  let c = 0xFFFF;
  for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? ((c >> 1) ^ 0x8408) : (c >> 1); }
  return (c ^ 0xFFFF) & 0xFFFF;
}
function fiveBitsToBytes(bits) {
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v |= bits[i + j] << j; out.push(v); }
  return out;
}

function decodeSamples(samples, rate) {
  const spb = Math.max(4, Math.round(rate / BAUD));
  const raw = [];
  for (let at = 0; at + spb <= samples.length; at += spb) raw.push(goertzel(samples, at, spb, MARK, rate) >= goertzel(samples, at, spb, SPACE, rate) ? 1 : 0);
  const bits = [];
  let prev = 1;
  for (const r of raw) { bits.push(r === prev ? 1 : 0); prev = r; }
  const destuffed = [];
  let ones = 0;
  for (const b of bits) { if (ones === 5) { ones = 0; continue; } destuffed.push(b); ones = b ? ones + 1 : 0; }
  const bytes = fiveBitsToBytes(destuffed);

  const frames = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0x7E) { i++; continue; }
    const rest = bytes.slice(i + 1), j = rest.indexOf(0x7E);
    if (j < 0) break;
    const f = rest.slice(0, j);
    if (f.length >= 8) {
      const got = f[f.length - 2] | (f[f.length - 1] << 8);
      const crcOk = got === fcs(f.slice(0, f.length - 2));
      const payload = f.slice(0, f.length - 2);
      // first two bytes are mode/control; the rest is the ACARS text payload
      const text = payload.slice(2).map((b) => String.fromCharCode(b)).join('').replace(/[^\x20-\x7E]/g, '').trim();
      frames.push({
        crcOk, text,
        label: text.slice(0, 2),
        address: text.slice(2, 9).trim(),
        rawHex: payload.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      });
    }
    i += j + 1;
  }
  return {
    ok: true, rate, spb, bits: bits.length, bytes: bytes.length,
    frames, crcOk: frames.filter((f) => f.crcOk).length,
    duration: +(samples.length / rate).toFixed(2),
    note: frames.length ? `解出 ${frames.length} 帧（CRC 有效 ${frames.filter((f) => f.crcOk).length}）` : '未解出 ACARS 帧（检查电平/波特率）',
  };
}

function decode(name) {
  const w = wav.read(name); if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate), file: w.name };
}

function synth(payloadText) {
  const rate = 48000, spb = Math.round(rate / BAUD);
  const bytes = [0x7E];
  const payload = [0x01, 0x53]; // mode + control
  for (const ch of payloadText) payload.push(ch.charCodeAt(0) & 0x7F);
  const crc = fcs(payload);
  bytes.push(...payload, crc & 0xFF, (crc >> 8) & 0xFF, 0x7E);
  const all = [];
  for (let i = 0; i < 16; i++) all.push(i % 2); // preamble
  const stuffed = (arr) => { const o = []; let ones = 0; for (const b of arr) { o.push(b); if (b) { ones++; if (ones === 5) { o.push(0); ones = 0; } } else ones = 0; } return o; };
  const frameBits = [];
  for (const b of bytes) for (let i = 0; i < 8; i++) frameBits.push((b >> i) & 1);
  all.push(...stuffed(frameBits));
  const s = new Float32Array(all.length * spb);
  let state = 1, ph = 0, k = 0;
  for (const bit of all) {
    if (bit === 0) state ^= 1;
    const f = state ? MARK : SPACE;
    for (let j = 0; j < spb; j++) { s[k++] = Math.sin(ph) * 0.7; ph += 2 * Math.PI * f / rate; }
  }
  return { samples: s, rate };
}

function selftest() {
  const msg = 'ACARS TEST MESSAGE';
  const s = synth(msg);
  const r = decodeSamples(s.samples, s.rate);
  r.expected = msg;
  r.ok = r.ok && r.frames.length === 1 && r.frames[0].crcOk && r.frames[0].text.includes(msg);
  if (r.frames[0]) r.got = r.frames[0];
  return r;
}

module.exports = { decodeSamples, decode, selftest, synth, fcs };
