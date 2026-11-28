// rtty.js - FSK RTTY demodulator + ITA2 (Baudot) decoder for offline WAV.
// Default: 170 Hz shift, 45.45 baud, mark 2125 Hz. Self-test synthesizes its own FSK.
'use strict';
const wav = require('./wav');

const LTRS = ['\0','E','\n','A',' ','S','I','U','\r','D','R','J','N','F','C','K','T','Z','L','W','H','Y','P','Q','O','B','G','FIGS','M','X','LTRS','\0'];
const FIGS = ['\0','3','\n','-',' ','\'','8','7','\r','$','4','\0',',','!',':','(','5','"',')','2','#','6','0','1','9','?','&','FIGS','.','/','LTRS','\0'];
const LTRS_SET = (() => { const m = {}; LTRS.forEach((c, i) => { if (c && c.length === 1) m[c] = i; }); return m; })();
const FIGS_SET = (() => { const m = {}; FIGS.forEach((c, i) => { if (c && c.length === 1) m[c] = i; }); return m; })();

function goertzel(s, from, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const x = s[from + i] || 0;
    const s0 = x + coeff * s1 - s2; s2 = s1; s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function decodeSamples(samples, rate, opts = {}) {
  const baud = Number(opts.baud) || 45.45;
  const shift = Number(opts.shift) || 170;
  const mark = Number(opts.mark) || 2125;
  const invert = !!opts.invert;
  const space = mark + shift * (invert ? -1 : 1);
  const spb = Math.max(4, Math.round(rate / baud));
  const bits = [];
  let markPower = 0, spacePower = 0;
  for (let at = 0; at + spb <= samples.length; at += spb) {
    const m = goertzel(samples, at, spb, mark, rate);
    const s = goertzel(samples, at, spb, space, rate);
    markPower += m; spacePower += s;
    let bit = m >= s ? 1 : 0;
    bits.push(bit);
  }
  const nBits = bits.length;
  // group into 5-bit Baudot characters (MSB first)
  let text = '', figs = false, chars = 0, known = 0;
  for (let i = 0; i + 5 <= nBits; i += 5) {
    let v = 0;
    for (let j = 0; j < 5; j++) v = (v << 1) | bits[i + j];
    const c = (figs ? FIGS : LTRS)[v] || '';
    if (v === 27) { figs = true; continue; }
    if (v === 30) { figs = false; continue; }
    chars++;
    if (c && c !== '\0' && c.length === 1 && c.charCodeAt(0) >= 0x20) known++;
    text += c || '·';
  }
  // tuning quality: ratio of tone energy to total (approximate)
  let total = 0;
  for (let i = 0; i < samples.length; i++) total += samples[i] * samples[i];
  const quality = total > 0 ? Math.min(1, (markPower + spacePower) / (total * spb * 0.5 + 1e-9)) : 0;
  // tuning spectrum around mark/space for the instrument display
  const tune = [];
  const f0 = Math.max(0, Math.min(mark, space) - 350), f1 = Math.max(mark, space) + 350;
  const tuneLen = Math.min(samples.length, spb * 24);
  for (let k = 0; k < 80; k++) {
    const f = f0 + (f1 - f0) * k / 79;
    tune.push(+Math.log10(goertzel(samples.slice(0, tuneLen), 0, tuneLen, f, rate) + 1e-6).toFixed(2));
  }
  return {
    ok: true, text, chars, known, bits: nBits, baud, shift, mark, space, spb,
    tune, tuneF0: f0, tuneF1: f1, bitsArray: bits.slice(0, 200),
    duration: +(samples.length / rate).toFixed(2),
    quality: +quality.toFixed(3),
    note: chars ? `解出 ${chars} 个字符（可识别 ${known}）` : '未解出字符（检查音频电平 / mark 频率 / 波特率）',
  };
}

function decode(name, opts) {
  const w = wav.read(name);
  if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate, opts), file: w.name, duration: w.duration };
}

function synth(text, opts = {}) {
  const baud = opts.baud || 45.45, shift = opts.shift || 170, mark = opts.mark || 2125;
  const rate = 48000, spb = Math.round(rate / baud);
  const bits = [];
  let figs = false;
  for (const ch of text) {
    const up = ch.toUpperCase();
    if (LTRS_SET[up] !== undefined && !figs) bits.push(...five(LTRS_SET[up]));
    else if (FIGS_SET[ch] !== undefined) {
      bits.push(...five(27)); figs = true; bits.push(...five(FIGS_SET[ch]));
    } else if (LTRS_SET[up] !== undefined && figs) {
      bits.push(...five(30)); figs = false; bits.push(...five(LTRS_SET[up]));
    }
  }
  const samples = new Float32Array(bits.length * spb);
  let ph = 0, k = 0;
  for (const b of bits) {
    const f = b ? mark : mark + shift;
    for (let j = 0; j < spb; j++) { samples[k++] = Math.sin(ph) * 0.7; ph += 2 * Math.PI * f / rate; }
  }
  return { samples, rate };
}
function five(v) { const a = []; for (let i = 4; i >= 0; i--) a.push((v >> i) & 1); return a; }

function selftest() {
  const msg = 'HELLO WORLD DE RF FORGE';
  const s = synth(msg);
  const r = decodeSamples(s.samples, s.rate);
  r.expected = msg;
  r.ok = r.ok && r.text.includes('HELLO WORLD') && r.known >= 15;
  return r;
}

module.exports = { decodeSamples, decode, selftest, synth, LTRS, FIGS };
