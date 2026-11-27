// selftest.js - one-click RF loopback self-test (TX -> air -> RX in one process)
//   CW:  +100 kHz tone at 1 GHz, verify FFT peak / SNR
//   NFM: 1 kHz tone + 177.3 Hz CTCSS at 445 MHz, verify demod tone / CTCSS SNR
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const FS = 2600000;
const CACHE = path.join(__dirname, '..', '..', 'cache');
const DUPLEX = path.join(__dirname, 'pluto_duplex.py');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function genCW(file) {
  const n = Math.floor(FS * 2);
  const buf = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const ph = 2 * Math.PI * 100000 * i / FS;
    buf.writeInt16LE(Math.round(Math.cos(ph) * 8000), i * 4);
    buf.writeInt16LE(Math.round(Math.sin(ph) * 8000), i * 4 + 2);
  }
  fs.writeFileSync(file, buf);
}

function genNFM(file) {
  const n = Math.floor(FS * 3);
  const buf = Buffer.alloc(n * 4);
  const betaVoice = 5000 / 1000, betaCtcss = 600 / 177.3;
  for (let i = 0; i < n; i++) {
    const ph = 2 * Math.PI * 100000 * i / FS
      + betaVoice * Math.sin(2 * Math.PI * 1000 * i / FS)
      + betaCtcss * Math.sin(2 * Math.PI * 177.3 * i / FS);
    buf.writeInt16LE(Math.round(Math.cos(ph) * 8000), i * 4);
    buf.writeInt16LE(Math.round(Math.sin(ph) * 8000), i * 4 + 2);
  }
  fs.writeFileSync(file, buf);
}

function runDuplex(txFile, rxOut, freq, seconds, att) {
  return new Promise((resolve) => {
    const p = spawn('python', [DUPLEX,
      '--tx-file', txFile, '--tx-freq', String(freq), '--rx-freq', String(freq),
      '--rx-out', rxOut, '--seconds', String(seconds), '--att', String(att), '--rx-gain', '40',
    ], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, error: e.message }));
    const t = setTimeout(() => { try { p.kill(); } catch {} }, (seconds + 20) * 1000);
    p.on('exit', (code) => {
      clearTimeout(t);
      const m = out.match(/\((\d+) bytes\)/);
      resolve({ ok: code === 0, code, bytes: m ? Number(m[1]) : 0, out: out.slice(-400) });
    });
  });
}

// ---------------- analysis ----------------
function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  return (re, im) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const c = cos[k], s = -sin[k];
          const vr = re[j + half] * c - im[j + half] * s;
          const vi = re[j + half] * s + im[j + half] * c;
          re[j + half] = re[j] - vr; im[j + half] = im[j] - vi;
          re[j] += vr; im[j] += vi;
        }
      }
    }
  };
}

function analyzeCW(file) {
  const buf = fs.readFileSync(file);
  const N = 4096, fft = makeFft(N);
  const frames = Math.min(48, Math.floor((buf.length / 4) / N));
  if (frames < 4) return { ok: false, error: 'no samples' };
  const pow = new Float64Array(N / 2);
  for (let f = 0; f < frames; f++) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const k = (f * N + i) * 4;
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
      re[i] = buf.readInt16LE(k) * w; im[i] = buf.readInt16LE(k + 2) * w;
    }
    fft(re, im);
    for (let i = 0; i < N / 2; i++) pow[i] += re[i] * re[i] + im[i] * im[i];
  }
  const db = Array.from(pow, (v) => 10 * Math.log10(v / frames / (N * N) + 1e-18));
  const sorted = Array.from(db).sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  let pi = -1, best = -1e9;
  const dc = Math.round(N * 0.03);
  for (let i = dc; i < db.length - dc; i++) if (db[i] > best) { best = db[i]; pi = i; }
  const khz = (pi / (N / 2)) * (FS / 2) / 1000;
  return { peakKHz: +khz.toFixed(1), snr: +(best - med).toFixed(1), ok: Math.abs(khz - 100) < 6 && best - med > 20 };
}

function analyzeNFM(file) {
  const buf = fs.readFileSync(file);
  const DECIM = Math.round(FS / 48000), AUD = FS / DECIM;
  const n = buf.length / 4 | 0;
  const audio = [];
  let acc = 0, cnt = 0, prevI = 0, prevQ = 0, first = true;
  for (let i = 0; i < n; i++) {
    const I = buf.readInt16LE(i * 4), Q = buf.readInt16LE(i * 4 + 2);
    if (first) { prevI = I; prevQ = Q; first = false; continue; }
    const re = I * prevI + Q * prevQ, im = Q * prevI - I * prevQ;
    prevI = I; prevQ = Q;
    acc += Math.atan2(im, re); cnt++;
    if (cnt >= DECIM) { audio.push(acc / cnt); acc = 0; cnt = 0; }
  }
  if (audio.length < 24000) return { ok: false, error: 'no audio' };
  const mean = audio.reduce((a, b) => a + b, 0) / audio.length;
  for (let i = 0; i < audio.length; i++) audio[i] -= mean;
  const goertzel = (f) => {
    const w = 2 * Math.PI * f / AUD, cw = Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < audio.length; i++) { const s0 = audio[i] + 2 * cw * s1 - s2; s2 = s1; s1 = s0; }
    return s1 * s1 + s2 * s2 - 2 * cw * s1 * s2;
  };
  const db = (x) => 10 * Math.log10(x + 1e-18);
  const p1 = db(goertzel(1000)), r1 = (db(goertzel(900)) + db(goertzel(1100))) / 2;
  const p2 = db(goertzel(177.3)), r2 = (db(goertzel(150)) + db(goertzel(210))) / 2;
  return { toneSnr: +(p1 - r1).toFixed(1), ctcssSnr: +(p2 - r2).toFixed(1), ok: (p1 - r1) > 25 && (p2 - r2) > 15 };
}

async function run(onProgress = () => {}) {
  const cwFile = path.join(CACHE, 'selftest_cw.iq');
  const nfmFile = path.join(CACHE, 'selftest_nfm.iq');
  const cwRx = path.join(CACHE, 'selftest_cw_rx.iq');
  const nfmRx = path.join(CACHE, 'selftest_nfm_rx.iq');
  fs.mkdirSync(CACHE, { recursive: true });
  const result = { cw: null, nfm: null, ok: false };

  onProgress({ stage: 'gen', text: '生成测试信号…' });
  genCW(cwFile); genNFM(nfmFile);

  onProgress({ stage: 'cw', text: '环回 1 GHz CW：TX→RX…' });
  const r1 = await runDuplex(cwFile, cwRx, 1000000000, 2, -30);
  if (!r1.ok || !r1.bytes) { result.cw = { ok: false, error: r1.out || 'no RX data' }; onProgress({ stage: 'error', text: 'CW 环回失败：' + (result.cw.error || '') }); return result; }
  result.cw = analyzeCW(cwRx);
  onProgress({ stage: 'cw-done', text: `CW: 峰值 ${result.cw.peakKHz} kHz, SNR ${result.cw.snr} dB ${result.cw.ok ? '✓' : '✗'}` });

  onProgress({ stage: 'nfm', text: '环回 445 MHz NFM：TX→RX…' });
  const r2 = await runDuplex(nfmFile, nfmRx, 445000000, 3, -30);
  if (!r2.ok || !r2.bytes) { result.nfm = { ok: false, error: r2.out || 'no RX data' }; onProgress({ stage: 'error', text: 'NFM 环回失败：' + (result.nfm.error || '') }); return result; }
  result.nfm = analyzeNFM(nfmRx);
  onProgress({ stage: 'nfm-done', text: `NFM: 音调 SNR ${result.nfm.toneSnr} dB, CTCSS SNR ${result.nfm.ctcssSnr} dB ${result.nfm.ok ? '✓' : '✗'}` });

  result.ok = !!(result.cw && result.cw.ok && result.nfm && result.nfm.ok);
  onProgress({ stage: 'done', text: result.ok ? '环回自检通过' : '环回自检未通过', result });
  return result;
}

module.exports = { run };
