// dmr.js - DMR / PDT 4FSK burst detector (signal-level identification).
// Detects the four-level frequency-shift keying used by DMR/PDT (9600 baud,
// 12.5 kHz channels) in an IQ recording. Full voice codec is out of scope.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
const FS = 2600000;

function analyze(buf) {
  const n = buf.length / 4 | 0;
  if (n < 10000) return { ok: false, error: 'IQ 数据太短' };
  // instantaneous frequency -> decimate to ~48 kHz
  const DECIM = Math.max(1, Math.round(FS / 48000));
  const AUD = FS / DECIM;
  const inst = [];
  let acc = 0, cnt = 0, pi = 0, pq = 0, first = true;
  const hist = new Float64Array(1024); // -4000 .. +4000 Hz, 7.8 Hz/bin
  for (let i = 0; i < n; i++) {
    const I = buf.readInt16LE(i * 4), Q = buf.readInt16LE(i * 4 + 2);
    if (first) { pi = I; pq = Q; first = false; continue; }
    const re = I * pi + Q * pq, im = Q * pi - I * pq;
    pi = I; pq = Q;
    // phase difference per ORIGINAL sample -> deviation in Hz
    let d = Math.atan2(im, re) * FS / (2 * Math.PI);
    if (d > 4000) d = 4000; else if (d < -4000) d = -4000;
    acc += d; cnt++;
    if (cnt >= DECIM) {
      const f = acc / cnt;
      const bin = Math.round((f + 4000) / 8000 * 1023);
      if (bin >= 0 && bin < 1024) hist[bin]++;
      inst.push(f); acc = 0; cnt = 0;
    }
  }
  // find local maxima with at least 4 separated peaks
  const peaks = [];
  for (let i = 4; i < 1020; i++) {
    if (hist[i] > hist[i - 1] && hist[i] >= hist[i + 1] && hist[i] > inst.length * 0.01) {
      const hz = (i / 1023) * 8000 - 4000;
      if (!peaks.length || Math.abs(hz - peaks[peaks.length - 1].hz) > 300) peaks.push({ hz, n: hist[i] });
    }
  }
  peaks.sort((a, b) => b.n - a.n);
  const four = peaks.slice(0, 4);
  let spacing = 0;
  if (four.length >= 4) {
    const sorted = four.map((p) => p.hz).sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1]);
    spacing = gaps.reduce((a, b) => a + b, 0) / (gaps.length || 1);
  }
  const ratio = four.length >= 4 ? four.reduce((a, b) => a + b.n, 0) / inst.length : 0;
  const detected = four.length >= 4 && ratio > 0.25 && spacing > 1000 && spacing < 4000;
  return {
    ok: true, detected, levelsHz: four.map((p) => +p.hz.toFixed(0)),
    spacingHz: +spacing.toFixed(0), dutyRatio: +ratio.toFixed(3),
    samples: n, audioSamples: inst.length,
    confidence: detected ? Math.min(0.99, ratio * 1.8) : ratio,
    note: detected ? '疑似 DMR/PDT 4FSK 信号（12.5 kHz 信道 / 9600 baud）' : '未检测到 4FSK 突发特征',
  };
}

function analyzeFile(name) {
  const safe = path.basename(String(name || ''));
  const file = path.join(DIR, safe);
  if (!fs.existsSync(file)) return { ok: false, error: '文件不存在' };
  return analyze(fs.readFileSync(file));
}

function selftest() {
  // synthesize 4FSK: levels -2400,-800,+800,+2400 Hz, alternating symbols
  const dur = 0.5, n = Math.floor(FS * dur);
  const buf = Buffer.alloc(n * 4);
  const levels = [-2400, -800, 800, 2400];
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const sym = levels[Math.floor(i / (FS / 9600)) % 4];
    ph += 2 * Math.PI * sym / FS;
    buf.writeInt16LE(Math.round(Math.cos(ph) * 8000), i * 4);
    buf.writeInt16LE(Math.round(Math.sin(ph) * 8000), i * 4 + 2);
  }
  const r = analyze(buf);
  r.expected = '4FSK ±2400/±800 Hz';
  r.ok = r.ok && r.detected && Math.abs(r.spacingHz - 1600) < 400;
  return r;
}

module.exports = { analyzeFile, analyze, selftest };
