// firdesign.js - windowed-sinc FIR filter designer + frequency response.
// Linear-phase FIR with rectangular / Hann / Hamming / Blackman windows.
'use strict';

const WINDOWS = {
  rectangular: (n, N) => 1,
  hann: (n, N) => 0.5 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)),
  hamming: (n, N) => 0.54 - 0.46 * Math.cos(2 * Math.PI * n / (N - 1)),
  blackman: (n, N) => 0.42 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * n / (N - 1)),
};

function sinc(x) { return Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x); }

function design(opts = {}) {
  const kind = ['lowpass', 'highpass', 'bandpass', 'notch'].includes(opts.kind) ? opts.kind : 'lowpass';
  let taps = Math.max(3, Math.min(255, Math.round(Number(opts.taps) || 64)));
  if (taps % 2 === 0) taps++; // Type-I linear phase: odd length
  const f1 = Math.max(0.001, Math.min(0.499, Number(opts.f1) || 0.2));
  const f2 = Math.max(0.002, Math.min(0.499, Number(opts.f2) || 0.35));
  const win = WINDOWS[opts.window] ? opts.window : 'hamming';
  const M = taps - 1, center = M / 2;
  const h = new Float64Array(taps);
  const wf = WINDOWS[win];
  for (let n = 0; n < taps; n++) {
    const k = n - center;
    let ideal;
    if (kind === 'lowpass') ideal = 2 * f1 * sinc(2 * f1 * k);
    else if (kind === 'highpass') ideal = sinc(k) - 2 * f1 * sinc(2 * f1 * k);
    else if (kind === 'bandpass') ideal = 2 * f2 * sinc(2 * f2 * k) - 2 * f1 * sinc(2 * f1 * k);
    else ideal = sinc(k) - (2 * f2 * sinc(2 * f2 * k) - 2 * f1 * sinc(2 * f1 * k));
    h[n] = ideal * wf(n, taps);
  }
  let sum = 0; for (const v of h) sum += v;
  if (kind === 'lowpass' || kind === 'bandpass') for (let i = 0; i < taps; i++) h[i] /= sum; // unity DC gain

  // frequency response (magnitude dB + phase) over 0..0.5 fs, 256 bins
  const bins = 256, mag = new Float64Array(bins), phase = new Float64Array(bins);
  for (let b = 0; b < bins; b++) {
    const f = b / (bins - 1) * 0.5;
    let re = 0, im = 0;
    for (let n = 0; n < taps; n++) {
      const ph = -2 * Math.PI * f * n;
      re += h[n] * Math.cos(ph); im += h[n] * Math.sin(ph);
    }
    mag[b] = 20 * Math.log10(Math.hypot(re, im) + 1e-12);
    phase[b] = Math.atan2(im, re) * 180 / Math.PI;
  }
  // transition width estimate (10%-90%)
  let tw = 0;
  if (kind === 'lowpass') {
    let a = -100, b = -100;
    for (let i = 0; i < bins; i++) {
      const f = i / (bins - 1) * 0.5;
      if (f1 > 0.1 && mag[i] >= -10 && a < 0) a = f;
      if (mag[i] <= -20 && f > f1 && b < 0) b = f;
    }
    tw = Math.max(0, b - a);
  }
  return {
    ok: true, kind, taps, window: win, f1, f2,
    coefficients: Array.from(h, (v) => +v.toFixed(8)),
    mag: Array.from(mag, (v) => +v.toFixed(2)),
    phase: Array.from(phase, (v) => +v.toFixed(1)),
    transition: +tw.toFixed(4),
    note: `${kind} · ${taps} taps · ${win} 窗`,
  };
}

function apply(coeffs, samples) {
  const out = new Float64Array(samples.length);
  const h = coeffs instanceof Float64Array ? coeffs : new Float64Array(coeffs);
  for (let i = 0; i < samples.length; i++) {
    let acc = 0;
    for (let k = 0; k < h.length; k++) if (i - k >= 0) acc += h[k] * samples[i - k];
    out[i] = acc;
  }
  return out;
}

function selftest() {
  const r = design({ kind: 'lowpass', f1: 0.2, taps: 64, window: 'hamming' });
  if (!r.ok) return r;
  const bins = r.mag.length;
  const at = (f) => r.mag[Math.round(f / 0.5 * (bins - 1))];
  const pass = at(0.05), stop = at(0.35);
  r.passDb = pass; r.stopDb = stop;
  r.ok = r.taps === 65 && pass > -3 && stop < -30;
  return r;
}

module.exports = { design, apply, selftest, WINDOWS };
