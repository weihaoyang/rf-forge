// pulse.js - pulse / radar signal analyzer on recorded IQ.
// Envelope detection -> threshold crossing -> PW / PRI / PRF / duty-cycle stats.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');

function analyze(buf, opts = {}) {
  const rate = Number(opts.rate) || 2600000;
  const threshDb = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : -12;
  const block = Math.max(1, Math.round(Number(opts.block) || 8));
  const n = buf.length / 4 | 0;
  if (n < 64) return { ok: false, error: 'IQ 数据太短' };
  const nb = Math.floor(n / block);
  const raw = new Float64Array(nb);
  for (let i = 0; i < nb; i++) {
    let s = 0;
    for (let j = 0; j < block; j++) {
      const p = (i * block + j) * 4;
      const I = buf.readInt16LE(p), Q = buf.readInt16LE(p + 2);
      s += I * I + Q * Q;
    }
    raw[i] = s / block;
  }
  // 3-block moving average envelope
  const env = new Float64Array(nb);
  for (let i = 0; i < nb; i++) env[i] = (raw[Math.max(0, i - 1)] + raw[i] + raw[Math.min(nb - 1, i + 1)]) / 3;
  let max = 0; for (const v of env) if (v > max) max = v;
  if (max <= 0) return { ok: false, error: '信号能量为零' };
  const thr = max * Math.pow(10, threshDb / 10);

  const pulses = [];
  let inPulse = false, st = 0, pk = 0, sum = 0, cnt = 0;
  for (let i = 0; i < nb; i++) {
    if (env[i] >= thr) {
      if (!inPulse) { inPulse = true; st = i; pk = 0; sum = 0; cnt = 0; }
      if (env[i] > pk) pk = env[i];
      sum += env[i]; cnt++;
    } else if (inPulse) {
      inPulse = false;
      if (cnt >= 2) pulses.push({
        index: pulses.length,
        startUs: +(st * block / rate * 1e6).toFixed(2),
        widthUs: +(cnt * block / rate * 1e6).toFixed(2),
        peakDb: +(10 * Math.log10(pk / max + 1e-12)).toFixed(1),
        avgDb: +(10 * Math.log10(sum / cnt / max + 1e-12)).toFixed(1),
      });
    }
  }
  if (inPulse && cnt >= 2) pulses.push({
    index: pulses.length,
    startUs: +(st * block / rate * 1e6).toFixed(2),
    widthUs: +(cnt * block / rate * 1e6).toFixed(2),
    peakDb: +(10 * Math.log10(pk / max + 1e-12)).toFixed(1),
    avgDb: +(10 * Math.log10(sum / cnt / max + 1e-12)).toFixed(1),
  });

  const pris = [];
  for (let i = 1; i < pulses.length; i++) pris.push(+(pulses[i].startUs - pulses[i - 1].startUs).toFixed(2));
  const widths = pulses.map((p) => p.widthUs);
  const stats = (a) => a.length ? {
    mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2),
    min: +a.reduce((x, y) => Math.min(x, y), Infinity).toFixed(2),
    max: +a.reduce((x, y) => Math.max(x, y), -Infinity).toFixed(2),
  } : { mean: 0, min: 0, max: 0 };

  // envelope trace decimated to ~400 points for plotting
  const stride = Math.max(1, Math.floor(nb / 400));
  const trace = [];
  for (let i = 0; i < nb; i += stride) trace.push(+(10 * Math.log10(env[i] / max + 1e-12)).toFixed(1));

  return {
    ok: true, rate, threshold: threshDb, block, samples: n, blocks: nb,
    pulses, count: pulses.length,
    pw: stats(widths), pri: stats(pris),
    prfHz: pris.length ? +(1e6 / (pris.reduce((a, b) => a + b, 0) / pris.length)).toFixed(1) : 0,
    dutyPct: +(widths.reduce((a, b) => a + b, 0) / (n / rate * 1e6) * 100).toFixed(2),
    trace, duration: +(n / rate).toFixed(4),
    note: pulses.length ? `检出 ${pulses.length} 个脉冲，PRI ${stats(pris).mean} µs，PRF ${pris.length ? (1e6 / stats(pris).mean).toFixed(0) : 0} Hz` : '未检出脉冲（降低阈值或检查 IQ 电平）',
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
  const rate = 2600000, n = rate * 0.003; // 3 ms
  const buf = Buffer.alloc(n * 4);
  const pw = Math.round(rate * 20e-6), pri = Math.round(rate * 200e-6);
  for (let i = 0; i < n; i++) {
    const within = (i % pri) < pw;
    const a = within ? 9000 : 0;
    const noise = (Math.sin(i * 12.9898) * 43758.5453 % 1) * 120;
    buf.writeInt16LE(Math.round(a + noise), i * 4);
    buf.writeInt16LE(Math.round(noise), i * 4 + 2);
  }
  const r = analyze(buf, { rate, threshold: -12, block: 4 });
  r.expected = { count: 15, pwUs: 20, priUs: 200 };
  r.ok = r.ok && r.count === 15 && Math.abs(r.pw.mean - 20) < 6 && Math.abs(r.pri.mean - 200) < 10;
  return r;
}

module.exports = { analyze, analyzeFile, selftest };
