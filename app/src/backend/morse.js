// morse.js - CW Morse code decoder from WAV audio.
// Tone envelope -> mark/space runs -> dot/dash & gap classification -> text.
'use strict';
const wav = require('./wav');

const TABLE = {
  '.-':'A','-...':'B','-.-.':'C','-..':'D','.':'E','..-.':'F','--.':'G','....':'H','..':'I','.---':'J',
  '-.-':'K','.-..':'L','--':'M','-.':'N','---':'O','.--.':'P','--.-':'Q','.-.':'R','...':'S','-':'T',
  '..-':'U','...-':'V','.--':'W','-..-':'X','-.--':'Y','--..':'Z',
  '.----':'1','..---':'2','...--':'3','....-':'4','.....':'5','-....':'6','--...':'7','---..':'8','----.':'9','-----':'0',
  '.-.-.-':'.','--..--':',','..--..':'?','-..-.':'/','-....-':'-','-.-.--':'!','.----.':"'",'.-..-.':'"','-.-.-.':';',
  '...-.-':'...','-...-':'=', '.-.-.':'+','..--.-':'_','-.--.':'(','-.--.-':')','.--.-.':'@',
};
const REV = Object.fromEntries(Object.entries(TABLE).map(([k, v]) => [v, k]));

function goertzel(s, from, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const s0 = s[from + i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
}

function detectTone(samples, rate) {
  let best = { f: 0, v: 0 };
  for (let f = 350; f <= 1300; f += 25) {
    let acc = 0, cnt = 0;
    for (let at = 0; at + 256 <= samples.length; at += 4096) { acc += goertzel(samples, at, 256, f, rate); cnt++; }
    const v = acc / Math.max(1, cnt);
    if (!best || v > best.v) best = { f, v };
  }
  return best;
}

function analyzeSamples(samples, rate, opts = {}) {
  if (!samples || samples.length < 256) return { ok: false, error: '音频太短（需至少 256 样本）' };
  const tone = Number(opts.tone) || detectTone(samples, rate).f;
  if (tone <= 0) return { ok: false, error: '未检出 Morse 音调' };
  const win = Math.max(32, Math.round(rate * 0.005)); // 5 ms windows
  const env = [];
  for (let at = 0; at + win <= samples.length; at += win) env.push(goertzel(samples, at, win, tone, rate));
  if (!env.length) return { ok: false, error: '音频太短' };
  const sorted = [...env].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const peak = sorted[Math.floor(sorted.length * 0.95)] || 1;
  const thr = floor + (peak - floor) * 0.4;
  const on = env.map((v) => v >= thr);

  // runs of mark/space in units of 5 ms
  const runs = [];
  let cur = on[0], len = 0;
  for (const v of on) { if (v === cur) len++; else { runs.push({ mark: cur, ms: +(len * 5).toFixed(0) }); cur = v; len = 1; } }
  runs.push({ mark: cur, ms: +(len * 5).toFixed(0) });
  const marks = runs.filter((r) => r.mark).map((r) => r.ms);
  if (!marks.length) return { ok: false, error: '未检出 Morse 音（检查频率/电平）' };
  const unit = Number(opts.unitMs) || Math.max(20, marks.reduce((x, y) => Math.min(x, y), Infinity));

  let text = '', code = '', words = [], chars = [];
  for (const r of runs) {
    if (r.mark) code += r.ms >= unit * 2 ? '-' : '.';
    else if (r.ms >= unit * 5) {
      if (code) { const c = TABLE[code] || '?'; text += c; chars.push({ code, char: c }); code = ''; }
      text += ' ';
      if (r.ms >= unit * 9) text += ' ';
    } else if (r.ms >= unit * 2) {
      if (code) { const c = TABLE[code] || '?'; text += c; chars.push({ code, char: c }); code = ''; }
    }
  }
  if (code) { const c = TABLE[code] || '?'; text += c; chars.push({ code, char: c }); }
  text = text.trim();
  const wpm = Math.round(1200 / unit);
  return {
    ok: true, rate, tone, unitMs: unit, wpm, text: text || '—', chars,
    marks: marks.length, runs: runs.length, threshold: +thr.toFixed(1),
    duration: +(samples.length / rate).toFixed(2),
    trace: env.map((v) => Math.round(Math.min(1, v / (peak + 1e-9)) * 100)),
    note: text ? `译出 ${chars.length} 字符 · ${wpm} WPM` : '未译出字符',
  };
}

function decode(name, opts) {
  const w = wav.read(name); if (!w.ok) return w;
  return { ...analyzeSamples(w.samples, w.rate, opts), file: w.name };
}

function synth(text, opts = {}) {
  const rate = opts.rate || 48000, freq = opts.freq || 600, wpm = opts.wpm || 15;
  const unit = 1200 / wpm / 1000; // seconds per dot
  const seq = [];
  for (let ci = 0; ci < text.length; ci++) {
    const ch = text[ci].toUpperCase();
    if (ch === ' ') { seq.push([0, unit * 7]); continue; }
    const code = REV[ch] || REV['?'];
    for (let i = 0; i < code.length; i++) {
      seq.push([1, unit * (code[i] === '.' ? 1 : 3)]);
      if (i < code.length - 1) seq.push([0, unit]);
    }
    seq.push([0, unit * 3]);
  }
  const n = Math.ceil(seq.reduce((a, b) => a + b[1], 0) * rate);
  const s = new Float32Array(n);
  let k = 0;
  for (const [on, dur] of seq) {
    const len = Math.round(dur * rate);
    for (let i = 0; i < len && k < n; i++, k++) s[k] = on ? Math.sin(2 * Math.PI * freq * (k / rate)) * 0.7 : 0;
  }
  return { samples: s, rate };
}

function selftest() {
  const msg = 'SOS';
  const s = synth(msg);
  const r = analyzeSamples(s.samples, s.rate, { tone: 600 });
  r.expected = msg;
  r.ok = r.ok && r.text === msg;
  return r;
}

module.exports = { analyzeSamples, decode, selftest, synth, TABLE, REV };
