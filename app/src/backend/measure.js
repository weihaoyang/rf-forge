// measure.js - spectrum-analyzer style measurements on an IQ recording:
// channel power, occupied bandwidth (99%), adjacent-channel power ratio, crest factor.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
const N = 2048;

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

function binHz(i, rate) { return i * rate / N; }

function analyze(buf, opts = {}) {
  const rate = Number(opts.rate) || 2600000;
  const chBw = Number(opts.bandwidth) || rate * 0.05;
  const n = buf.length / 4 | 0;
  if (n < N * 4) return { ok: false, error: 'IQ 数据太短' };

  // averaged PSD over up to 32 frames, centred (bin 0 = DC)
  const psd = new Float64Array(N);
  const frames = Math.min(32, Math.floor(n / N));
  for (let f = 0; f < frames; f++) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const p = (f * N + i) * 4;
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
      re[i] = buf.readInt16LE(p) * w; im[i] = buf.readInt16LE(p + 2) * w;
    }
    fft(re, im);
    for (let i = 0; i < N; i++) psd[i] += (re[i] * re[i] + im[i] * im[i]) / frames;
  }

  // reorder so index 0 is most-negative frequency
  const p = new Float64Array(N);
  for (let i = 0; i < N; i++) p[(i + N / 2) % N] = psd[i];

  let total = 0;
  for (let i = 0; i < N; i++) total += p[i];
  if (total <= 0) return { ok: false, error: '信号能量为零' };

  // channel power around DC
  const halfBins = Math.max(1, Math.round(chBw / rate * N / 2));
  let chP = 0;
  for (let i = N / 2 - halfBins; i <= N / 2 + halfBins; i++) if (i >= 0 && i < N) chP += p[i];

  // occupied bandwidth = narrowest contiguous band holding 99% of power
  const target = total * 0.99;
  let lo = N / 2, hi = N / 2, acc = p[N / 2];
  while (acc < target && (lo > 0 || hi < N - 1)) {
    const pl = lo > 0 ? p[lo - 1] : -1;
    const ph = hi < N - 1 ? p[hi + 1] : -1;
    if (pl >= ph) { lo--; acc += p[lo]; } else { hi++; acc += p[hi]; }
  }
  const obw = (hi - lo + 1) * rate / N;
  const obwLoHz = -rate / 2 + lo * rate / N;
  const obwHiHz = -rate / 2 + (hi + 1) * rate / N;

  // adjacent channel power ratio (bands immediately outside the main channel)
  let acpLowV = 0, acpHighV = 0;
  for (let i = N / 2 - halfBins * 3; i < N / 2 - halfBins; i++) if (i >= 0) acpLowV += p[i];
  for (let i = N / 2 + halfBins + 1; i <= N / 2 + halfBins * 3; i++) if (i < N) acpHighV += p[i];
  const acpr = 10 * Math.log10((acpLowV + acpHighV + 1e-12) / (chP + 1e-12));

  // crest factor / PAPR from time-domain samples
  let peak = 0, sq = 0;
  for (let i = 0; i < n; i++) {
    const mag2 = buf.readInt16LE(i * 4) ** 2 + buf.readInt16LE(i * 4 + 2) ** 2;
    if (mag2 > peak) peak = mag2;
    sq += mag2;
  }
  const rms = Math.sqrt(sq / n);
  const crest = 10 * Math.log10((peak + 1e-12) / (sq / n + 1e-12));

  return {
    ok: true, rate, bandwidth: chBw,
    channelPowerDbm: +(10 * Math.log10(chP + 1e-12) - 70).toFixed(1),
    totalPowerDbm: +(10 * Math.log10(total + 1e-12) - 70).toFixed(1),
    obwHz: Math.round(obw), obwLoHz: Math.round(obwLoHz), obwHiHz: Math.round(obwHiHz),
    acprDb: +acpr.toFixed(1),
    crestFactorDb: +crest.toFixed(1),
    peakToRms: +(Math.sqrt(peak) / (rms || 1)).toFixed(2),
    frames, bins: N,
    psd: Array.from(p, (v) => +(10 * Math.log10(v + 1e-12) - 70).toFixed(2)),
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
  // synthesize a 9-tone signal spanning -90 kHz..+90 kHz at 2.4 MSPS
  const rate = 2400000, n = 32768;
  const buf = Buffer.alloc(n * 4);
  const tones = [-90000, -67500, -45000, -22500, 0, 22500, 45000, 67500, 90000];
  for (let i = 0; i < n; i++) {
    let I = 0, Q = 0;
    for (const f of tones) { const ph = 2 * Math.PI * f * i / rate; I += Math.cos(ph); Q += Math.sin(ph); }
    buf.writeInt16LE(Math.round(I / tones.length * 9000), i * 4);
    buf.writeInt16LE(Math.round(Q / tones.length * 9000), i * 4 + 2);
  }
  const r = analyze(buf, { rate, bandwidth: 220000 });
  r.expectedObwHz = 180000;
  r.ok = r.ok && r.obwHz > 140000 && r.obwHz < 220000 && r.channelPowerDbm > r.totalPowerDbm - 30;
  return r;
}

module.exports = { analyze, analyzeFile, selftest };
