// df.js - phase-interferometry direction finding on dual-channel IQ recordings
// dual-channel format: 4 int16 per sample => [A_I, A_Q, B_I, B_Q]
// For antenna spacing d = k * lambda/2: sin(theta) = phase / (k * PI)
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');

function fft(re, im) {
  const n = re.length, levels = Math.round(Math.log2(n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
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

function analyze(buf, spacing = 1.0) {
  const N = 1024;
  const total = buf.length / 8 | 0; // 8 bytes per dual-channel complex sample
  if (total < N) return { ok: false, error: '数据太短（需双通道 IQ）' };
  const frames = Math.min(40, Math.floor(total / N));
  const cr = new Float64Array(N), ci = new Float64Array(N), pw = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const ar = new Float64Array(N), ai = new Float64Array(N);
    const br = new Float64Array(N), bi = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const k = (f * N + i) * 8;
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
      ar[i] = buf.readInt16LE(k) * w; ai[i] = buf.readInt16LE(k + 2) * w;
      br[i] = buf.readInt16LE(k + 4) * w; bi[i] = buf.readInt16LE(k + 6) * w;
    }
    fft(ar, ai); fft(br, bi);
    for (let i = 0; i < N; i++) {
      cr[i] += ar[i] * br[i] + ai[i] * bi[i];
      ci[i] += ai[i] * br[i] - ar[i] * bi[i];
      pw[i] += ar[i] * ar[i] + ai[i] * ai[i];
    }
  }
  let peak = 0;
  for (let i = 2; i < N / 2; i++) if (pw[i] > pw[peak]) peak = i;
  // conj(A)*B convention: B leading A yields a positive angle
  const phase = -Math.atan2(ci[peak], cr[peak]);
  const sinTheta = phase / (Math.PI * spacing);
  const angle = Math.asin(Math.max(-1, Math.min(1, sinTheta))) * 180 / Math.PI;
  const coherence = Math.hypot(cr[peak], ci[peak]) / (pw[peak] + 1e-9);
  return {
    ok: true, angleDeg: +angle.toFixed(1), phaseDeg: +(phase * 180 / Math.PI).toFixed(1),
    coherence: +coherence.toFixed(3), peakBin: peak, frames, samples: total,
  };
}

function analyzeFile(name, spacing) {
  const safe = path.basename(String(name || ''));
  const file = path.join(DIR, safe);
  if (!fs.existsSync(file)) return { ok: false, error: '文件不存在' };
  return analyze(fs.readFileSync(file), Number(spacing) || 1);
}

function selftest() {
  // synthesize 0.4 s of dual-channel IQ at FS=2.4M with a known offset angle 35°
  const FS = 2400000, N = Math.floor(FS * 0.4);
  const buf = Buffer.alloc(N * 8);
  const phase = Math.PI * Math.sin(35 * Math.PI / 180); // d = lambda/2
  for (let i = 0; i < N; i++) {
    const p = 2 * Math.PI * 400000 * i / FS;
    const ai = Math.round(Math.cos(p) * 8000), aq = Math.round(Math.sin(p) * 8000);
    const bi = Math.round(Math.cos(p + phase) * 8000), bq = Math.round(Math.sin(p + phase) * 8000);
    buf.writeInt16LE(ai, i * 8); buf.writeInt16LE(aq, i * 8 + 2);
    buf.writeInt16LE(bi, i * 8 + 4); buf.writeInt16LE(bq, i * 8 + 6);
  }
  const r = analyze(buf, 1);
  r.expectedDeg = 35;
  r.ok = r.ok && Math.abs(r.angleDeg - 35) < 2;
  return r;
}

module.exports = { analyzeFile, analyze, selftest };
