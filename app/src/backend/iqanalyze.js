// iqanalyze.js - offline FFT / waterfall analysis of a recorded IQ file
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
const N = 1024;
const ROWS = 220;

function fft(re, im) {
  const n = re.length, levels = Math.round(Math.log2(n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function list() {
  try {
    return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; }
    }).filter(Boolean).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  } catch { return []; }
}

function analyze(name) {
  const safe = path.basename(String(name || ''));
  const file = path.join(DIR, safe);
  if (!fs.existsSync(file)) return { ok: false, error: '文件不存在' };
  const json = file.replace(/\.iq$/, '.json');
  const meta = fs.existsSync(json) ? JSON.parse(fs.readFileSync(json, 'utf8')) : { rate: 2600000 };
  const rate = Number(meta.rate) || 2600000;
  const buf = fs.readFileSync(file);
  const total = buf.length / 4 | 0;
  if (total < N) return { ok: false, error: '文件太短' };

  // sample ROWS frames evenly across the file
  const step = Math.max(N, Math.floor(total / ROWS));
  const power = new Float32Array(N / 2);
  const rows = [];
  let maxDb = -200, minDb = 200;
  const frames = [];
  for (let k = 0; k < ROWS; k++) {
    const start = k * step;
    if (start + N > total) break;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const p = (start + i) * 4;
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
      re[i] = buf.readInt16LE(p) * w;
      im[i] = buf.readInt16LE(p + 2) * w;
    }
    fft(re, im);
    const row = new Uint8Array(N / 2);
    for (let i = 0; i < N / 2; i++) {
      const db = 10 * Math.log10(re[i] * re[i] + im[i] * im[i] + 1e-9) - 70;
      power[i] += db / ROWS;
      const v = Math.round(((db + 100) / 80) * 255);
      row[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    frames.push(Array.from(row));
  }
  for (let i = 0; i < N / 2; i++) { if (power[i] > maxDb) maxDb = power[i]; if (power[i] < minDb) minDb = power[i]; }
  let peakI = 0;
  for (let i = 1; i < N / 2; i++) if (power[i] > power[peakI]) peakI = i;
  const peakHz = (peakI / (N / 2)) * (rate / 2);
  return {
    ok: true, name: safe, meta, rate, bins: N / 2,
    spec: Array.from(power, (v) => +v.toFixed(2)),
    rows: frames,
    peakHz: Math.round(peakHz), maxDb: +maxDb.toFixed(1), minDb: +minDb.toFixed(1),
    duration: +(total / rate).toFixed(2),
  };
}

module.exports = { list, analyze };
