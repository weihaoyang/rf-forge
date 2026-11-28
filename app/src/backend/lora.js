// lora.js - LoRa CSS (chirp-spread-spectrum) symbol demodulator on recorded IQ.
// Dechirp with the conjugate up-chirp -> FFT -> peak bin = symbol value.
// Preamble + sync + SFD are skipped; raw data symbols are reported (no FEC/whitening).
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');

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

function symbolPeak(buf, start, spc, N, withSpectrum = false) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    const p = (start + Math.round(c * spc)) * 4;
    const I = buf.readInt16LE(p), Q = buf.readInt16LE(p + 2);
    const theta = 2 * Math.PI * (c / 2 - c * c / (2 * N));
    const cos = Math.cos(theta), sin = Math.sin(theta);
    re[c] = I * cos - Q * sin;
    im[c] = I * sin + Q * cos;
  }
  fft(re, im);
  let best = 0, bp = 0, sum = 0;
  for (let k = 0; k < N; k++) { const p = re[k] * re[k] + im[k] * im[k]; sum += p; if (p > bp) { bp = p; best = k; } }
  const mean = sum / N;
  // the synthesis/dechirp convention mirrors the FFT bin: N-k is the symbol value
  const out = { bin: (N - best) % N, rawBin: best, power: bp, snr: mean > 0 ? bp / mean : 0 };
  if (withSpectrum) out.spectrum = Array.from(re, (v, i) => +(10 * Math.log10(re[i] * re[i] + im[i] * im[i] + 1e-9)).toFixed(1));
  return out;
}

function analyze(buf, opts = {}) {
  const sf = Math.max(7, Math.min(12, Math.round(Number(opts.sf) || 7)));
  const bw = Number(opts.bw) || 125000;
  const rate = Number(opts.rate) || 1000000;
  const N = 1 << sf;
  const spc = rate / bw;
  const symSamples = Math.round(N * spc);
  const total = buf.length / 4 | 0;
  if (total < symSamples * 6) return { ok: false, error: 'IQ 数据太短（需至少 6 个符号）' };
  if (spc < 2) return { ok: false, error: '采样率必须 ≥ 2×带宽' };

  const syms = [];
  const maxSym = Math.min(Math.floor(total / symSamples), 256);
  for (let i = 0; i < maxSym; i++) syms.push(symbolPeak(buf, i * symSamples, spc, N));
  // preamble: >= 6 consecutive chirps landing in bin 0/1 with strong peak
  let pre = 0, bestPre = 0, preAt = 0;
  for (let i = 0; i < syms.length; i++) {
    if (syms[i].snr > 4 && (syms[i].bin === 0 || syms[i].bin === 1 || syms[i].bin === N - 1)) {
      pre++; if (pre > bestPre) { bestPre = pre; preAt = i - pre + 1; }
    } else pre = 0;
  }
  if (bestPre < 6) return { ok: false, error: '未找到 LoRa 前导码（检查 SF/BW/采样率）', symbols: syms.map((s) => s.bin) };

  const dataStart = preAt + bestPre + 2 /* sync */ + 2 /* SFD */;
  const data = [];
  for (let i = dataStart; i < syms.length; i++) if (syms[i].snr > 3) data.push(syms[i].bin);
  return {
    ok: true, sf, bw, rate, N, spc: +spc.toFixed(2), symbolUs: +(N / bw * 1e6).toFixed(1),
    preamble: bestPre, preambleAt: preAt, data,
    symbols: syms.slice(0, 32).map((s) => s.bin),
    spectrum: dataStart < syms.length
      ? symbolPeak(buf, dataStart * symSamples, spc, N, true).spectrum : [],
    note: `前导码 ${bestPre} 符号，解出 ${data.length} 个数据符号`,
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

function synth(dataSymbols, opts = {}) {
  const sf = opts.sf || 7, bw = opts.bw || 125000, rate = opts.rate || 1000000;
  const N = 1 << sf, spc = rate / bw, M = Math.round(N * spc);
  const nSym = 8 + 2 + 2 + dataSymbols.length;
  const buf = Buffer.alloc(nSym * M * 4);
  let k = 0;
  const emit = (kind, val) => {
    for (let j = 0; j < M; j++) {
      const c = j / spc;
      let theta;
      if (kind === 'up') theta = 2 * Math.PI * (-(c - val) / 2 + (c - val) * (c - val) / (2 * N));
      else if (kind === 'down') theta = 2 * Math.PI * (c / 2 - c * c / (2 * N));
      else theta = 0;
      const amp = 9000;
      buf.writeInt16LE(Math.round(Math.cos(theta) * amp), k * 4);
      buf.writeInt16LE(Math.round(Math.sin(theta) * amp), k * 4 + 2);
      k++;
    }
  };
  for (let i = 0; i < 8; i++) emit('up', 0);
  emit('up', 50); emit('up', 51);      // sync words
  emit('down', 0); emit('down', 0);    // SFD
  for (const v of dataSymbols) emit('up', v);
  return buf;
}

function selftest() {
  const expect = [12, 34, 56, 78, 90, 123];
  const buf = synth(expect);
  const r = analyze(buf, { sf: 7, bw: 125000, rate: 1000000 });
  r.expected = expect;
  r.ok = r.ok && r.data.join(',') === expect.join(',');
  return r;
}

module.exports = { analyze, analyzeFile, selftest, synth, symbolPeak };
