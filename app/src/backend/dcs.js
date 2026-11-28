// dcs.js - sub-audible tone analyzer: standard CTCSS tones + DCS (Golay 23-bit)
// code detection from a 300-baud FSK subcarrier recording.
// DCS uses a 67.25 Hz subcarrier; the detector tracks its phase rotation per bit
// (mark 67.25+dev / space 67.25-dev) and matches 23-bit codewords via Golay(23,12).
'use strict';
const wav = require('./wav');

const DCS_FC = 67.25, DCS_BAUD = 300, DEV = 4; // standard DCS: 67.25 Hz subcarrier, ±4 Hz FSK
const CTCSS = [67.0,69.3,71.9,74.4,77.0,79.7,82.5,85.4,88.5,91.5,94.8,97.4,100.0,103.5,107.2,110.9,114.8,118.8,123.0,127.3,131.8,136.5,141.3,146.2,151.4,156.7,159.8,162.2,165.5,167.9,171.3,173.8,177.3,179.9,183.5,186.2,189.9,192.8,196.6,199.5,203.5,206.5,210.7,218.1,225.7,229.1,233.6,241.8,250.3,254.1];

function golay(data12) {
  let c = data12 << 11;
  for (let i = 11; i >= 0; i--) if (c & (1 << (i + 11))) c ^= 0xAE3 << i;
  return c & 0x7FFFFF;
}
function codeword(oct) {
  let d = (oct & 0x1FF) << 3, rev = 0;
  for (let i = 0; i < 12; i++) if (d & (1 << i)) rev |= 1 << (11 - i);
  return golay(rev);
}
const TABLE = (() => { const m = new Map(); for (let o = 0; o < 512; o++) m.set(codeword(o), o.toString(8).padStart(3, '0')); return m; })();

function detectCtcss(s, rate) {
  const N = Math.min(s.length, Math.floor(rate * 0.4));
  if (N < 256) return null;
  let mean = 0; for (let i = 0; i < N; i++) mean += s[i]; mean /= N;
  const p = [];
  for (const f of CTCSS) {
    const w = 2 * Math.PI * f / rate, coeff = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < N; i++) { const s0 = (s[i] - mean) + coeff * s1 - s2; s2 = s1; s1 = s0; }
    p.push(s1 * s1 + s2 * s2 - coeff * s1 * s2);
  }
  const sorted = Array.from(p).sort((a, b) => a - b);
  let mi = 0; for (let i = 1; i < p.length; i++) if (p[i] > p[mi]) mi = i;
  const med = sorted[sorted.length >> 1] + 1e-12;
  return p[mi] > med * 6 ? { tone: CTCSS[mi], ratio: +(p[mi] / med).toFixed(1) } : null;
}

// Correlate the recording against a synthesized reference for each of the 512
// Golay codewords. A recursive phasor avoids 30M Math.sin calls.
function correlate(audio, rate, oct, maxSamples, fc = DCS_FC, baud = DCS_BAUD) {
  const spb = Math.round(rate / baud);
  const w = codeword(oct);
  const bits = [];
  for (let r = 0; r < 24; r++) for (let j = 22; j >= 0; j--) bits.push((w >> j) & 1);
  const d1 = { c: Math.cos(2 * Math.PI * (fc + DEV) / rate), s: Math.sin(2 * Math.PI * (fc + DEV) / rate) };
  const d0 = { c: Math.cos(2 * Math.PI * (fc - DEV) / rate), s: Math.sin(2 * Math.PI * (fc - DEV) / rate) };
  let si = 0, co = 1, dot = 0, ref = 0;
  const n = Math.min(audio.length, maxSamples);
  for (let i = 0; i < n; i++) {
    const d = bits[Math.floor(i / spb)] ? d1 : d0;
    const ns = si * d.c + co * d.s;
    co = co * d.c - si * d.s; si = ns;
    dot += audio[i] * si; ref += si * si;
  }
  return ref > 0 ? dot / Math.sqrt(ref) : 0;
}

function matchCode(audio, rate, fc = DCS_FC, baud = DCS_BAUD) {
  const maxSamples = Math.min(audio.length, Math.floor(rate * 1.5));
  if (maxSamples < rate * 0.3) return null;
  const scores = [];
  for (let o = 0; o < 512; o++) scores.push({ code: o.toString(8).padStart(3, '0'), score: correlate(audio, rate, o, maxSamples, fc, baud) });
  scores.sort((a, b) => b.score - a.score);
  const best = scores[0];
  if (!best || best.score <= 0) return null;
  const mean = scores.reduce((a, b) => a + Math.max(0, b.score), 0) / scores.length;
  const confidence = Math.max(0, Math.min(1, (best.score - mean) / (best.score + 1e-9)));
  return {
    code: best.code, votes: +best.score.toFixed(1),
    meanScore: +mean.toFixed(1), confidence: +confidence.toFixed(2),
  };
}

function analyzeSamples(s, rate, opts = {}) {
  const fc = Number(opts.fc) || DCS_FC;
  const baud = Number(opts.baud) || DCS_BAUD;
  const dcs = matchCode(s, rate, fc, baud);
  let ctcss = detectCtcss(s, rate);
  // a DCS subcarrier itself shows up as a strong low CTCSS tone; don't report it twice
  if (dcs && ctcss && Math.abs(ctcss.tone - fc) < 12) ctcss = null;
  return {
    ok: true, rate, fc, baud, ctcss, dcs, duration: +(s.length / rate).toFixed(2),
    note: dcs ? `检出 DCS 码 ${dcs.code}（置信度 ${(dcs.confidence * 100).toFixed(0)}%）` : (ctcss ? `仅检出 CTCSS 亚音 ${ctcss.tone} Hz` : '未检出亚音'),
  };
}

function analyze(name, opts) {
  const w = wav.read(name);
  if (!w.ok) return w;
  return { ...analyzeSamples(w.samples, w.rate, opts), file: w.name, duration: w.duration };
}

function synth(code, seconds = 1.6, opts = {}) {
  const rate = 48000, baud = Number(opts.baud) || DCS_BAUD, fc = Number(opts.fc) || DCS_FC;
  const spb = Math.round(rate / baud);
  const w = codeword(parseInt(code, 8) || 0);
  const bits = [];
  for (let rep = 0; rep < 12; rep++) for (let j = 22; j >= 0; j--) bits.push((w >> j) & 1);
  const n = Math.min(bits.length * spb, Math.floor(rate * seconds));
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const b = bits[Math.floor(i / spb)];
    const f = fc + (b ? DEV : -DEV);
    out[i] = Math.sin(ph) * 0.6;
    ph += 2 * Math.PI * f / rate;
  }
  return { samples: out, rate };
}

function queryCode(code, opts) {
  const s = synth(code, 1.6, opts);
  return { ...analyzeSamples(s.samples, s.rate, opts), queried: code };
}

function selftest() {
  const s = synth('023');
  const r = analyzeSamples(s.samples, s.rate);
  r.expected = '023';
  r.ok = r.ok && !!r.dcs && r.dcs.code === '023';
  return r;
}

module.exports = { analyze, analyzeSamples, selftest, queryCode, CTCSS, codeword, TABLE, synth };
