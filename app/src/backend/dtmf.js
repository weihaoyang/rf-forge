// dtmf.js - dual-tone multi-frequency (telephone keypad) decoder for offline WAV.
// 8 tones (4 low + 4 high), Goertzel decision, debounce and timing capture.
'use strict';
const wav = require('./wav');

const LOW = [697, 770, 852, 941], HIGH = [1209, 1336, 1477, 1633];
const KEYS = [
  ['1', '2', '3', 'A'],
  ['4', '5', '6', 'B'],
  ['7', '8', '9', 'C'],
  ['*', '0', '#', 'D'],
];

function goertzel(s, from, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const s0 = s[from + i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function analyzeSamples(samples, rate) {
  const win = Math.max(128, Math.round(rate * 0.04));   // 40 ms analysis window
  const hop = Math.max(64, Math.round(rate * 0.01));    // 10 ms hop
  const events = [];
  let last = null, startTone = 0;
  const toneLevels = new Float64Array(8);
  let frames = 0;

  for (let at = 0; at + win <= samples.length; at += hop) {
    let sum = 0; for (let i = 0; i < win; i++) sum += samples[at + i] * samples[at + i];
    const rms = Math.sqrt(sum / win);
    if (rms < 0.008) { // silence
      if (last) { events.push({ key: last, start: +startTone.toFixed(3), dur: +((at / rate) - startTone).toFixed(3) }); last = null; }
      continue;
    }
    const lp = LOW.map((f) => goertzel(samples, at, win, f, rate));
    const hp = HIGH.map((f) => goertzel(samples, at, win, f, rate));
    for (let i = 0; i < 4; i++) { toneLevels[i] += lp[i]; toneLevels[4 + i] += hp[i]; }
    frames++;
    let li = 0, hi = 0;
    for (let i = 1; i < 4; i++) { if (lp[i] > lp[li]) li = i; if (hp[i] > hp[hi]) hi = i; }
    const lMax = lp[li], hMax = hp[hi];
    const lMed = Array.from(lp).sort((a, b) => a - b)[1] + 1e-9;
    const hMed = Array.from(hp).sort((a, b) => a - b)[1] + 1e-9;
    if (lMax < lMed * 4 || hMax < hMed * 4) continue; // not a valid DTMF pair
    const key = KEYS[li][hi];
    if (key !== last) {
      if (last) events.push({ key: last, start: +startTone.toFixed(3), dur: +((at / rate) - startTone).toFixed(3) });
      last = key; startTone = at / rate;
    }
  }
  if (last) events.push({ key: last, start: +startTone.toFixed(3), dur: +((samples.length / rate) - startTone).toFixed(3) });

  // collapse consecutive identical detections (debounce)
  const digits = [];
  for (const e of events) {
    if (e.dur < 0.02) continue;
    const prev = digits[digits.length - 1];
    if (prev && prev.key === e.key && e.start - (prev.start + prev.dur) < 0.04) {
      prev.dur = +(prev.dur + e.dur).toFixed(3);
    } else digits.push({ ...e });
  }
  const levels = Array.from(toneLevels, (v) => +(10 * Math.log10(v / Math.max(1, frames) + 1e-9)).toFixed(1));
  const durs = digits.map((d) => d.dur);
  return {
    ok: true, rate, digits, string: digits.map((d) => d.key).join(''),
    levels, freqs: [...LOW, ...HIGH], frames,
    count: digits.length,
    avgDur: durs.length ? +(durs.reduce((a, b) => a + b, 0) / durs.length).toFixed(3) : 0,
    duration: +(samples.length / rate).toFixed(2),
    note: digits.length ? `解出 ${digits.length} 位：${digits.map((d) => d.key).join('')}` : '未检出 DTMF 双音（检查电平/时长）',
  };
}

function decode(name) {
  const w = wav.read(name);
  if (!w.ok) return w;
  return { ...analyzeSamples(w.samples, w.rate), file: w.name };
}

function synth(text, opts = {}) {
  const rate = opts.rate || 48000, tone = 0.08, gap = 0.04;
  const n = Math.floor(rate * (tone + gap) * text.length);
  const s = new Float32Array(n);
  let k = 0;
  for (const ch of text) {
    let li = -1, hi = -1;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (KEYS[i][j] === ch) { li = i; hi = j; }
    if (li < 0) continue;
    const f1 = LOW[li], f2 = HIGH[hi];
    for (let i = 0; i < Math.floor(rate * tone); i++) {
      const t = i / rate;
      s[k++] = (Math.sin(2 * Math.PI * f1 * t) + Math.sin(2 * Math.PI * f2 * t)) * 0.4;
    }
    for (let i = 0; i < Math.floor(rate * gap); i++) s[k++] = 0;
  }
  return { samples: s.subarray(0, k), rate };
}

function selftest() {
  const msg = '1590D#';
  const s = synth(msg);
  const r = analyzeSamples(s.samples, s.rate);
  r.expected = msg;
  r.ok = r.ok && r.string === msg;
  return r;
}

module.exports = { analyzeSamples, decode, selftest, synth, LOW, HIGH, KEYS };
