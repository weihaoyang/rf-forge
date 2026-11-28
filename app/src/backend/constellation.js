// constellation.js - digital-modulation constellation diagram + EVM analysis.
// Reads int16 I/Q from the replay library, downconverts, matched-filters and
// classifies QPSK / 16QAM / 64QAM by minimum EVM with a complexity penalty.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');

const MODS = {
  QPSK: (() => { const p = []; for (const i of [-1, 1]) for (const q of [-1, 1]) p.push([i / Math.SQRT2, q / Math.SQRT2]); return p; })(),
  '16QAM': (() => { const p = [], n = Math.sqrt(10); for (const i of [-3, -1, 1, 3]) for (const q of [-3, -1, 1, 3]) p.push([i / n, q / n]); return p; })(),
  '64QAM': (() => { const p = [], n = Math.sqrt(42); for (const i of [-7, -5, -3, -1, 1, 3, 5, 7]) for (const q of [-7, -5, -3, -1, 1, 3, 5, 7]) p.push([i / n, q / n]); return p; })(),
};

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = re[i]; re[i] = re[j]; re[j] = a; const b = im[i]; im[i] = im[j]; im[j] = b; }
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
        const nc = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nc;
      }
    }
  }
}

// Estimate residual carrier offset using the fourth-power method (QPSK-friendly).
function estimateOffset(I, Q, rate) {
  const N = Math.min(I.length, 65536);
  let sr = 0, si = 0;
  for (let i = 0; i < N; i++) {
    const re = I[i], im = Q[i];
    const r2 = re * re - im * im, i2 = 2 * re * im;
    const r4 = r2 * r2 - i2 * i2, i4 = 2 * r2 * i2;
    sr += r4; si += i4;
  }
  if (Math.hypot(sr, si) < 1e-6) return 0;
  return Math.atan2(si, sr) / 4 / (2 * Math.PI) * rate;
}

function analyze(buf, opts = {}) {
  const rate = Number(opts.rate) || 2600000;
  const sps = Math.max(2, Math.round(Number(opts.sps) || 8));
  const n = buf.length / 4 | 0;
  if (n < sps * 32) return { ok: false, error: 'IQ 数据太短' };

  let offset = Number(opts.offset) || 0;
  if (opts.autoOffset !== false) {
    const I = new Float64Array(n), Q = new Float64Array(n);
    for (let i = 0; i < n; i++) { I[i] = buf.readInt16LE(i * 4); Q[i] = buf.readInt16LE(i * 4 + 2); }
    offset += estimateOffset(I, Q, rate);
  }

  // downconvert + boxcar matched filter, sample at symbol centres
  const phaseStep = -2 * Math.PI * offset / rate;
  let ph = 0;
  const symI = [], symQ = [];
  let accI = 0, accQ = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(ph), s = Math.sin(ph);
    const di = buf.readInt16LE(i * 4) * c - buf.readInt16LE(i * 4 + 2) * s;
    const dq = buf.readInt16LE(i * 4) * s + buf.readInt16LE(i * 4 + 2) * c;
    ph += phaseStep;
    if (ph > Math.PI) ph -= 2 * Math.PI; else if (ph < -Math.PI) ph += 2 * Math.PI;
    accI += di; accQ += dq; cnt++;
    if (cnt === sps) {
      symI.push(accI / sps); symQ.push(accQ / sps);
      accI = 0; accQ = 0; cnt = 0;
    }
  }
  const syms = symI.map((v, i) => [v, symQ[i]]);
  if (syms.length < 16) return { ok: false, error: '符号数不足' };

  // normalize by RMS magnitude
  let power = 0;
  for (const [i, q] of syms) power += i * i + q * q;
  power /= syms.length;
  if (power < 1e-9) return { ok: false, error: '信号能量过低（可能未对准载波）' };
  const scale = 1 / Math.sqrt(power);
  const norm = syms.map(([i, q]) => [i * scale, q * scale]);

  // classify by EVM, with a small penalty for higher-order constellations
  let best = null;
  for (const [name, points] of Object.entries(MODS)) {
    let err = 0;
    for (const [i, q] of norm) {
      let bd = Infinity;
      for (const [pi, pq] of points) { const d = (i - pi) ** 2 + (q - pq) ** 2; if (d < bd) bd = d; }
      err += bd;
    }
    const evm = Math.sqrt(err / norm.length);
    const penalty = name === '16QAM' ? 0.03 : name === '64QAM' ? 0.08 : 0;
    const score = evm + penalty;
    if (!best || score < best.score) best = { name, evm, score, points };
  }

  // representative constellation points for the scatter plot (take a contiguous
  // run so we don't alias with a periodic training sequence)
  const cloud = [];
  for (let i = 0; i < norm.length && cloud.length < 256; i++) cloud.push([+norm[i][0].toFixed(4), +norm[i][1].toFixed(4)]);

  return {
    ok: true, modulation: best.name,
    evm: +best.evm.toFixed(4), evmPercent: +(best.evm * 100).toFixed(1),
    evmDb: +(20 * Math.log10(best.evm + 1e-9)).toFixed(1),
    snrDb: +(-20 * Math.log10(best.evm + 1e-9)).toFixed(1),
    symbols: norm.length, sps, offsetHz: Math.round(offset),
    constellation: cloud, ideal: best.points,
  };
}

function analyzeFile(name, opts) {
  const base = path.basename(String(name || ''));
  const file = path.join(DIR, base.replace(/\.(iq|json)$/, '') + '.iq');
  if (!fs.existsSync(file)) return { ok: false, error: '文件不存在' };
  let o = { ...(opts || {}) };
  const json = file.replace(/\.iq$/, '.json');
  if (fs.existsSync(json)) { try { const m = JSON.parse(fs.readFileSync(json, 'utf8')); if (m.rate) o.rate = m.rate; } catch {} }
  return analyze(fs.readFileSync(file), o);
}

function selftest() {
  const rate = 2400000, sps = 8, n = sps * 512;
  const buf = Buffer.alloc(n * 4);
  const pts = MODS.QPSK;
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (i % sps === 0) k = (k + 1) % pts.length;
    const a = pts[k][0] * 8000, b = pts[k][1] * 8000;
    buf.writeInt16LE(Math.round(a), i * 4);
    buf.writeInt16LE(Math.round(b), i * 4 + 2);
  }
  const r = analyze(buf, { rate, sps, autoOffset: false });
  r.expected = 'QPSK';
  r.ok = r.ok && r.modulation === 'QPSK' && r.evmPercent < 15;
  return r;
}

module.exports = { analyze, analyzeFile, selftest, MODS };
