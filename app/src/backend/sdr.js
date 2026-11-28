// sdr.js - native SDR toolbox engine for the PlutoSDR (libiio + Node DSP).
//   spectrum : iio_readdev -> windowed FFT -> averaged bins + waterfall rows
//   radio    : FM (quadrature discriminator) or AM (envelope) -> 48 kHz audio
// No external software (SoapySDR / GNU Radio) required.
'use strict';
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { SsbDemod } = require('./ssb');

/** true if the PlutoSDR IIO interface is physically connected right now */
function plutoPresent() {
  return new Promise((resolve) => {
    execFile('pnputil', ['/enum-devices', '/connected', '/deviceid', 'USB\\VID_0456&PID_B673&MI_05'],
      { windowsHide: true, timeout: 8000 }, (_err, out) => resolve(/MI_05/i.test(out || '')));
  });
}

const IIO_DIR = 'F:\\pluto\\deps\\libiio\\Windows-MinGW-W64';
const ATTR_EXE = path.join(IIO_DIR, 'iio_attr.exe');
const READDEV_EXE = path.join(IIO_DIR, 'iio_readdev.exe');

const AUDIO_RATE = 48000;
const FFT_N = 2048;

const PRESETS = [
  { name: '调频广播 97.4 MHz', freq: 97.4e6, rate: 1.2e6, gain: 40, kind: 'radio' },
  { name: '调频广播 103.9 MHz', freq: 103.9e6, rate: 1.2e6, gain: 40, kind: 'radio' },
  { name: '航空 VHF 127 MHz', freq: 127e6, rate: 2.4e6, gain: 40 },
  { name: 'ADS-B 1090 MHz', freq: 1090e6, rate: 2.4e6, gain: 40 },
  { name: 'AIS 161.975 MHz', freq: 161.975e6, rate: 1.2e6, gain: 40 },
  { name: 'GPS L1 1575.42 MHz', freq: 1575.42e6, rate: 2.4e6, gain: 40 },
  { name: '北斗 B1 1561.098 MHz', freq: 1561.098e6, rate: 2.4e6, gain: 40 },
  { name: 'WiFi/图传 2.44 GHz', freq: 2440e6, rate: 4.8e6, gain: 40 },
  { name: 'WiFi/图传 2.412 GHz', freq: 2412e6, rate: 4.8e6, gain: 40 },
];

function runAttr(device, channel, attr, value) {
  return new Promise((resolve) => {
    const args = ['-u', 'usb:', '-c', device, channel, attr, String(value)];
    const p = spawn(ATTR_EXE, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, err: e.message }));
    p.on('close', (code) => resolve({ ok: code === 0, code, err }));
  });
}

// iterative radix-2 FFT with precomputed twiddles (in-place)
function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos(2 * Math.PI * i / n);
    sin[i] = Math.sin(2 * Math.PI * i / n);
  }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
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

const CTCSS_TONES = [67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4,
  100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3, 131.8, 136.5, 141.3, 146.2, 151.4,
  156.7, 159.8, 162.2, 165.5, 167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8,
  196.6, 199.5, 203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class SdrEngine {
  constructor({ onFft = () => {}, onAudio = () => {}, onLog = () => {}, onScan = () => {}, onCtcss = () => {}, onRecord = () => {}, onSignal = () => {}, onError = () => {} } = {}) {
    this.onFft = onFft;
    this.onAudio = onAudio;
    this.onLog = onLog;
    this.onScan = onScan;
    this.onCtcss = onCtcss;
    this.onRecord = onRecord;
    this.onSignal = onSignal;
    this.onError = onError;
    this._scan = null;
    this._ctcssRing = new Float32Array(24000);
    this._ctcssPos = 0;
    this._ctcssNext = 0;
    this._rec = null;
    this.proc = null;
    this.cfg = null;
    this._acc = Buffer.alloc(0);
    this._fft = null;
    this._frame = 0;
    this._skip = 1;
    this._re = null; this._im = null;
    this._specAvg = null;
    this._peak = -40;
    this._prevPhase = null;
    this._fmAcc = 0; this._fmN = 0;
    this._audio = [];
    this._audioGain = 1;
    this._envMean = 0;
    this._deemph = 0;
    this._outCount = 0;
    this._startedAt = 0;
  }

  status() {
    return {
      running: !!this.proc,
      cfg: this.proc ? this.cfg : null,
      audioRate: AUDIO_RATE,
      fps: this._fps || 0,
      tx: !!this._tx,
      rec: !!this._rec,
      scan: !!this._scan,
    };
  }

  async open(cfg = {}) {
    await this.close();
    const freq = Number(cfg.freq) || 100e6;
    const rate = Number(cfg.rate) || 2.4e6;
    const gain = Number.isFinite(Number(cfg.gain)) ? Number(cfg.gain) : 40;
    const mode = ['fm', 'nfm', 'am', 'scan', 'usb', 'lsb'].includes(cfg.mode) ? cfg.mode : 'spec';
    if (freq < 70e6 || freq > 3800e6) {
      return { ok: false, error: `频率 ${(freq / 1e6).toFixed(3)} MHz 超出 PlutoSDR 范围（70–3800 MHz）` };
    }
    if (!(await plutoPresent())) {
      return { ok: false, error: 'PlutoSDR 未连接（USB 掉线）— 请重新插拔 USB 后再试' };
    }
    const bw = Math.min(rate, 20e6);
    this.onLog(`[sdr] 配置: ${(freq / 1e6).toFixed(3)} MHz, ${(rate / 1e6).toFixed(2)} MSPS, 增益 ${gain} dB, 模式 ${mode}`);
    await runAttr('ad9361-phy', 'altvoltage0', 'frequency', Math.round(freq));
    await runAttr('ad9361-phy', 'voltage0', 'sampling_frequency', Math.round(rate));
    await runAttr('ad9361-phy', 'voltage0', 'rf_bandwidth', Math.round(bw));
    await runAttr('ad9361-phy', 'voltage0', 'gain_control_mode', 'manual');
    await runAttr('ad9361-phy', 'voltage0', 'hardwaregain', Math.round(gain));

    this.cfg = { freq, rate, gain, mode };
    this._fft = makeFft(FFT_N);
    this._re = new Float64Array(FFT_N);
    this._im = new Float64Array(FFT_N);
    this._specAvg = new Float32Array(FFT_N / 4);
    this._frame = 0;
    this._acc = Buffer.alloc(0);
    this._peak = -40;
    this._floorDb = null;
    this._peakDb = null;
    this._prevPhase = null;
    this._fmAcc = 0; this._fmN = 0;
    this._audio = [];
    this._audioGain = 1;
    this._envMean = 0;
    this._deemph = 0;
    this._ssb = (mode === 'usb' || mode === 'lsb')
      ? new SsbDemod({ rate, sideband: mode, bfo: Number(cfg.bfo) || 0, bandwidth: Number(cfg.bandwidth) || 2800, agc: false })
      : null;
    this._sigNext = 0;
    this._nfmLP = 0;
    this._outCount = 0;
    this._startedAt = Date.now();
    this._fps = 0;
    // spectrum: ~25 fps; radio: demod runs on every sample
    this._skip = Math.max(1, Math.round(rate / FFT_N / 25));
    this._decim = Math.max(1, Math.round(rate / AUDIO_RATE));
    // dBFS normalization: 12-bit ADC full scale (±2048) + Hann coherent gain
    this._dbOffset = 20 * Math.log10(2048 * FFT_N / 4);

    this.proc = spawn(READDEV_EXE, ['-u', 'usb:', '-b', '262144', 'cf-ad9361-lpc', 'voltage0', 'voltage1'], { windowsHide: true });
    this._dataSeen = false;
    clearTimeout(this._openWatch);
    this._openWatch = setTimeout(() => {
      if (!this._dataSeen && this.proc) {
        this.onLog('[sdr] RX 无数据：Pluto 接收通道被占用或发射后未复位（需重新插拔 USB）');
        this.onError('接收无数据 — Pluto 可能刚发射过，请重新插拔 USB 后重试');
        try { this.proc.kill(); } catch {}
        this.proc = null;
      }
    }, 3000);
    this.proc.stdout.on('data', (b) => this._onData(b));
    this.proc.stderr.on('data', (b) => {
      const s = b.toString();
      if (/error|fail/i.test(s) && !/libxml|compiled against|Warning/i.test(s)) this.onLog('[sdr] ' + s.trim());
    });
    this.proc.on('error', (e) => this.onLog('[sdr] 启动失败: ' + e.message));
    this.proc.on('exit', (code) => {
      const wasRunning = !!this.proc;
      const hadData = this._dataSeen;
      this.proc = null;
      if (wasRunning) this.onLog('[sdr] 接收进程退出 code=' + code);
      if (wasRunning && !hadData) {
        this.onError('接收失败：Pluto 无数据（可能已从 USB 掉线，请重新插拔后重试）');
      }
    });
    return { ok: true, cfg: this.cfg, audioRate: AUDIO_RATE };
  }

  close() {
    return new Promise((resolve) => {
      if (this._rec) this.recordStop();
      const p = this.proc;
      this.proc = null;
      clearTimeout(this._openWatch);
      this._acc = Buffer.alloc(0);
      if (!p) return resolve({ ok: true });
      try { p.kill(); } catch {}
      setTimeout(() => resolve({ ok: true }), 300);
    });
  }

  _onData(chunk) {
    if (!this._dataSeen) { this._dataSeen = true; clearTimeout(this._openWatch); }
    this._acc = this._acc.length ? Buffer.concat([this._acc, chunk]) : chunk;
    const frameBytes = FFT_N * 4;
    while (this._acc.length >= frameBytes) {
      const frame = this._acc.subarray(0, frameBytes);
      this._acc = this._acc.subarray(frameBytes);
      this._frame++;
      if (this.cfg.mode === 'spec' || this.cfg.mode === 'scan') this._spectrumFrame(frame);
      else this._radioFrame(frame);
    }
    if (this._acc.length > frameBytes * 8) this._acc = this._acc.subarray(this._acc.length - frameBytes);
  }

  // ---------- spectrum ----------
  _spectrumFrame(frame) {
    if (this._frame % this._skip !== 0) return;
    const N = FFT_N, re = this._re, im = this._im;
    let sI = 0, sQ = 0;
    for (let i = 0; i < N; i++) { sI += frame.readInt16LE(i * 4); sQ += frame.readInt16LE(i * 4 + 2); }
    const mI = sI / N, mQ = sQ / N;
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
      re[i] = (frame.readInt16LE(i * 4) - mI) * w;
      im[i] = (frame.readInt16LE(i * 4 + 2) - mQ) * w;
    }
    this._fft(re, im);
    // display bins: -fs/2 .. +fs/2, 512 bins (avg 4 FFT bins each)
    const out = new Float32Array(N / 4);
    let maxDb = -200;
    for (let k = 0; k < N / 4; k++) {
      let p = 0;
      for (let j = 0; j < 4; j++) {
        const bi = (k * 4 + j + N / 2) % N;
        p += re[bi] * re[bi] + im[bi] * im[bi];
      }
      const db = 10 * Math.log10(p / 4 + 1e-9) - this._dbOffset;
      out[k] = db;
      if (db > maxDb) maxDb = db;
    }
    // band scan: keep the per-bin max over the current dwell, no emit
    if (this.cfg.mode === 'scan') {
      const sc = this._scan;
      if (sc) {
        for (let k = 0; k < out.length; k++) if (out[k] > sc.acc[k]) sc.acc[k] = out[k];
        sc.n++;
      }
      return;
    }
    // exponential average
    const avg = this._specAvg;
    for (let k = 0; k < out.length; k++) avg[k] = avg[k] === 0 ? out[k] : avg[k] * 0.72 + out[k] * 0.28;
    // robust auto-scale: p10 drives the floor, p95 drives the top (slow-moving,
    // so the trace doesn't jump). The DC/LO-leakage region (center ±2.5%) is
    // excluded from the percentile so one huge spur can't squash the noise.
    const nBins = avg.length;
    const dcLo = Math.floor(nBins * 0.475), dcHi = Math.ceil(nBins * 0.525);
    const vals = [];
    for (let k = 0; k < nBins; k++) if (k < dcLo || k > dcHi) vals.push(avg[k]);
    vals.sort((a, b) => a - b);
    const p10 = vals[Math.floor(vals.length * 0.10)];
    const p95 = vals[Math.floor(vals.length * 0.95)];
    if (this._floorDb == null) this._floorDb = p10 - 7;
    if (this._peakDb == null) this._peakDb = p95 + 11;
    this._floorDb = this._floorDb * 0.99 + (p10 - 7) * 0.01;
    this._peakDb = Math.max(this._peakDb * 0.995, p95 + 11);
    if (this._peakDb - this._floorDb < 24) this._floorDb = this._peakDb - 24;
    this._peak = this._peakDb;
    const floor = this._floorDb;
    const water = Buffer.alloc(out.length);
    for (let k = 0; k < out.length; k++) {
      const v = Math.round(((avg[k] - floor) / (this._peak - floor)) * 255);
      water[k] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    this._outCount++;
    const now = Date.now();
    this._fps = Math.round(this._outCount / ((now - this._startedAt) / 1000));
    const specBuf = Buffer.from(avg.map((v) => Math.max(-140, Math.min(0, v))).buffer);
    this.onFft({
      spec: specBuf,
      water,
      floor,
      peak: this._peak,
      freq: this.cfg.freq,
      rate: this.cfg.rate,
      fps: this._fps,
    });
  }

  // ---------- radio ----------
  _radioFrame(frame) {
    const N = FFT_N;
    const rate = this.cfg.rate;
    const mode = this.cfg.mode;
    const fm = mode === 'fm' || mode === 'nfm';
    const nfm = mode === 'nfm';
    const ssb = mode === 'usb' || mode === 'lsb';
    const decim = this._decim;
    // NFM: ±5 kHz deviation; WBFM: ±75 kHz
    const devScale = nfm ? (rate / (2 * Math.PI * 5000)) : 2.4;
    let sigSum = 0;
    for (let i = 0; i < N; i++) {
      const I = frame.readInt16LE(i * 4);
      const Q = frame.readInt16LE(i * 4 + 2);
      sigSum += I * I + Q * Q;
      let s;
      if (ssb) {
        s = this._ssb.push(I / 2048, Q / 2048);
      } else if (fm) {
        const ph = Math.atan2(Q, I);
        let d = this._prevPhase == null ? 0 : ph - this._prevPhase;
        this._prevPhase = ph;
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        s = d * devScale;
      } else if (!ssb) {
        s = Math.sqrt(I * I + Q * Q) / 2048;
      }
      this._fmAcc += s;
      this._fmN++;
      if (this._fmN >= decim) {
        let x = this._fmAcc / decim;
        this._fmAcc = 0; this._fmN = 0;
        if (fm) {
          // CTCSS: feed the pre-filter discriminator output into the ring
          if (nfm) {
            this._ctcssRing[this._ctcssPos] = x;
            this._ctcssPos = (this._ctcssPos + 1) % this._ctcssRing.length;
          }
          if (nfm) {
            // mild de-emphasis + 3 kHz one-pole low-pass for voice
            this._deemph += (x - this._deemph) * 0.30;
            x = this._deemph;
            this._nfmLP += (x - this._nfmLP) * 0.28;
            x = this._nfmLP;
          } else {
            // 50 us de-emphasis
            this._deemph += (x - this._deemph) * 0.34;
            x = this._deemph;
          }
        } else if (!ssb) {
          // DC block + AGC (AM only; SSB handles its own DC/AGC)
          this._envMean += (x - this._envMean) * 0.0008;
          x = (x - this._envMean) * Math.max(0.5, Math.min(30, 0.25 / (this._envMean + 1e-6)));
        }
        x *= this._audioGain;
        if (x > 1) x = 1; else if (x < -1) x = -1;
        this._audio.push(x);
        this._outCount++;
      }
    }
    // CTCSS detection twice a second (Goertzel over the last ~0.4 s)
    if (nfm && Date.now() >= this._ctcssNext) {
      this._ctcssNext = Date.now() + 600;
      this._detectCtcss();
    }
    // signal strength / instrument telemetry (~8 Hz)
    if (Date.now() >= this._sigNext) {
      this._sigNext = Date.now() + 120;
      this.onSignal({
        mode,
        db: +(10 * Math.log10(sigSum / (N * 2048 * 2048) + 1e-12)).toFixed(1),
        ssb: ssb ? { bfo: this._ssb.bfo, bandwidth: this._ssb.bandwidth, gain: +this._ssb.gain.toFixed(2), sideband: this._ssb.sideband } : null,
      });
    }
    // slow audio AGC (removes residual level drift)
    if (this._frame % 50 === 0 && this._audio.length) {
      let s2 = 0;
      for (const v of this._audio) s2 += v * v;
      const rms = Math.sqrt(s2 / this._audio.length);
      const target = 0.22;
      const want = rms > 1e-4 ? Math.max(0.2, Math.min(4, target / rms)) : this._audioGain;
      this._audioGain = this._audioGain * 0.9 + want * 0.1;
    }
    // emit 20 ms chunks (960 samples @48k)
    while (this._audio.length >= 960) {
      const chunk = Float32Array.from(this._audio.splice(0, 960));
      this.onAudio(Buffer.from(chunk.buffer));
      this._outCount++;
    }
  }

  // ---------- CTCSS (sub-audible tone) detection ----------
  _detectCtcss() {
    const buf = this._ctcssRing;
    const N = buf.length; // 0.5 s @ 48 kHz
    let mean = 0;
    for (let i = 0; i < N; i++) mean += buf[i];
    mean /= N;
    const power = new Float64Array(CTCSS_TONES.length);
    for (let t = 0; t < CTCSS_TONES.length; t++) {
      const w = 2 * Math.PI * CTCSS_TONES[t] / AUDIO_RATE;
      const cw = Math.cos(w);
      let s1 = 0, s2 = 0;
      for (let i = 0; i < N; i++) {
        const s0 = (buf[i] - mean) + 2 * cw * s1 - s2;
        s2 = s1; s1 = s0;
      }
      power[t] = s1 * s1 + s2 * s2 - 2 * cw * s1 * s2;
    }
    let maxI = 0;
    for (let t = 1; t < power.length; t++) if (power[t] > power[maxI]) maxI = t;
    const sorted = Array.from(power).sort((a, b) => a - b);
    const med = (sorted[sorted.length >> 1] || 0) + 1e-12;
    if (power[maxI] > med * 6 && power[maxI] > 1e-2) {
      this.onCtcss({ tone: CTCSS_TONES[maxI], ratio: +(power[maxI] / med).toFixed(1) });
    } else {
      this.onCtcss({ tone: null });
    }
  }

  // ---------- band scan ----------
  async startScan(cfg = {}) {
    if (this._scan) return { ok: false, error: '扫描进行中' };
    await this.close();
    if (!(await plutoPresent())) {
      return { ok: false, error: 'PlutoSDR 未连接（USB 掉线）— 请重新插拔 USB 后再试' };
    }
    const start = Math.round(Number(cfg.start) || 2400e6);
    const stop = Math.round(Number(cfg.stop) || 2500e6);
    const step = Math.max(1e5, Math.round(Number(cfg.step) || 5e6));
    const rate = Number(cfg.rate) || 2.4e6;
    const gain = Number.isFinite(Number(cfg.gain)) ? Number(cfg.gain) : 40;
    const dwell = Math.max(60, Math.min(1000, Number(cfg.dwell) || 140));
    const threshold = Number(cfg.threshold) || -60;
    if (stop <= start) return { ok: false, error: '终止频率必须大于起始频率' };
    this._scan = { acc: new Float32Array(FFT_N / 4).fill(-200), n: 0, start, stop, step, dwell, threshold, results: [], active: true };
    const r = await this.open({ freq: start, rate, gain, mode: 'scan' });
    if (!r.ok) { this._scan = null; return r; }
    this.onLog(`[sdr] 频段扫描 ${(start / 1e6).toFixed(1)}–${(stop / 1e6).toFixed(1)} MHz, 步进 ${(step / 1e6).toFixed(2)} MHz`);
    this._scanLoop();
    return { ok: true, start, stop, step, dwell };
  }

  async _scanLoop() {
    const sc = this._scan;
    if (!sc) return;
    const total = Math.floor((sc.stop - sc.start) / sc.step) + 1;
    let idx = 0;
    let emptySteps = 0;
    for (let f = sc.start; f <= sc.stop && this._scan === sc && sc.active; f += sc.step) {
      await runAttr('ad9361-phy', 'altvoltage0', 'frequency', Math.round(f));
      sc.acc.fill(-200); sc.n = 0;
      await sleep(sc.dwell);
      if (sc.n === 0) {
        if (++emptySteps > 4) {
          this.onScan({ done: true, results: sc.results, threshold: sc.threshold, error: '扫描中止：无数据（Pluto 可能已从 USB 掉线）' });
          this._scan = null;
          await this.close();
          return;
        }
      } else {
        emptySteps = 0;
      }
      const nBins = sc.acc.length;
      const dcLo = Math.floor(nBins * 0.475), dcHi = Math.ceil(nBins * 0.525);
      let peak = -200, sum = 0, cnt = 0;
      for (let k = 0; k < nBins; k++) {
        if (k >= dcLo && k <= dcHi) continue;
        if (sc.acc[k] > peak) peak = sc.acc[k];
        sum += sc.acc[k]; cnt++;
      }
      const avg = cnt ? sum / cnt : -140;
      sc.results.push({ freq: f, db: +peak.toFixed(1), avg: +avg.toFixed(1) });
      idx++;
      this.onScan({ done: false, idx, total, freq: f, db: +peak.toFixed(1), avg: +avg.toFixed(1), threshold: sc.threshold });
    }
    if (this._scan === sc) {
      this.onScan({ done: true, results: sc.results, threshold: sc.threshold });
      this._scan = null;
      await this.close();
    }
  }

  stopScan() {
    if (this._scan) { this._scan.active = false; this._scan = null; }
    this.close();
    return { ok: true };
  }

  // ---------- IQ record / replay ----------
  async recordStart(cfg = {}) {
    if (this._rec) return { ok: false, error: '已在录制' };
    await this.close();
    if (!(await plutoPresent())) {
      return { ok: false, error: 'PlutoSDR 未连接（USB 掉线）— 请重新插拔 USB 后再试' };
    }
    const freq = Math.round(Number(cfg.freq) || 100e6);
    const rate = 2.6e6; // must match pluto_tx.py playback rate
    const gain = Number.isFinite(Number(cfg.gain)) ? Number(cfg.gain) : 40;
    const seconds = Math.max(1, Math.min(600, Number(cfg.seconds) || 10));
    await runAttr('ad9361-phy', 'altvoltage0', 'frequency', freq);
    await runAttr('ad9361-phy', 'voltage0', 'sampling_frequency', Math.round(rate));
    await runAttr('ad9361-phy', 'voltage0', 'rf_bandwidth', 2600000);
    await runAttr('ad9361-phy', 'voltage0', 'gain_control_mode', 'manual');
    await runAttr('ad9361-phy', 'voltage0', 'hardwaregain', Math.round(gain));
    const dir = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `rec_${stamp}.iq`;
    const file = path.join(dir, name);
    this._recMeta = { file: name, freq, rate, gain, seconds, format: 's16le', createdAt: new Date().toISOString() };
    const ws = fs.createWriteStream(file);
    const proc = spawn(READDEV_EXE, ['-u', 'usb:', '-b', '262144', 'cf-ad9361-lpc', 'voltage0', 'voltage1'], { windowsHide: true });
    proc.stdout.pipe(ws);
    this._rec = { proc, ws, file, timer: setTimeout(() => this.recordStop(), seconds * 1000) };
    this.onRecord({ state: 'recording', file: name, seconds });
    this.onLog(`[sdr] 录制 ${(freq / 1e6).toFixed(3)} MHz, ${seconds}s → ${name}`);
    return { ok: true, file: name, seconds };
  }

  recordStop() {
    const r = this._rec;
    if (!r) return { ok: true };
    this._rec = null;
    clearTimeout(r.timer);
    try { r.proc.kill(); } catch {}
    try { r.proc.stdout.unpipe(r.ws); r.ws.end(); } catch {}
    const meta = this._recMeta || {};
    const jsonPath = r.file.replace(/\.iq$/, '.json');
    setTimeout(() => {
      try {
        const size = fs.statSync(r.file).size;
        fs.writeFileSync(jsonPath, JSON.stringify({ ...meta, sizeBytes: size, durationSec: +(size / 4 / (meta.rate || 2.6e6)).toFixed(2) }, null, 1));
      } catch {}
      this.onRecord({ state: 'stopped', file: path.basename(r.file) });
    }, 500);
    return { ok: true, file: path.basename(r.file) };
  }

  listRecordings() {
    const dir = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
        try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; }
      }).filter(Boolean).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    } catch { return []; }
  }

  async replay({ file, freq, loop, att } = {}) {
    if (this._tx) return { ok: false, error: '已有重放在进行' };
    await this.close(); // free the RX stream: the Pluto cannot RX and TX comfortably at once
    const dir = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
    const full = path.join(dir, path.basename(String(file || '')));
    if (!fs.existsSync(full)) return { ok: false, error: '文件不存在' };
    const args = [
      path.join(__dirname, 'pluto_tx.py'),
      '--file', full,
      '--freq', String(Math.round(Number(freq) || 100e6)),
      '--att', String(Number.isFinite(Number(att)) ? Number(att) : -40),
      '--bw', '3.0',
    ];
    if (loop) args.push('--loop');
    const p = spawn('python', args, { windowsHide: true });
    this._tx = p;
    p.stdout.on('data', (d) => this.onLog('[tx] ' + String(d).trim().slice(0, 300)));
    p.stderr.on('data', (d) => this.onLog('[tx!] ' + String(d).trim().slice(0, 300)));
    p.on('exit', (code) => { this._tx = null; this.onLog('[tx] 重放结束 code=' + code); });
    this.onLog(`[sdr] 重放 ${path.basename(full)} @ ${(Number(freq) / 1e6).toFixed(3)} MHz`);
    return { ok: true };
  }

  replayStop() {
    if (this._tx) { try { this._tx.kill(); } catch {} this._tx = null; }
    return { ok: true };
  }

  static presets() { return PRESETS; }
}

// ---------- external tool detection (open-source SDR suite) ----------
const TOOL_LIST = [
  {
    id: 'satdump', name: 'SatDump', exe: ['satdump.exe', 'satdump'],
    desc: '气象卫星解码：NOAA APT、Meteor LRPT、HRPT、GK-2A 等（原生支持 PlutoSDR）',
    url: 'https://github.com/SatDump/SatDump/releases',
  },
  {
    id: 'aiscatcher', name: 'AIS-catcher', exe: ['AIS-catcher.exe', 'AIS-catcher', 'aiscatcher.exe'],
    desc: '船舶 AIS 接收（161.975/162.025 MHz），支持 SoapySDR/Pluto，可输出 Web 地图',
    url: 'https://github.com/jvde-github/AIS-catcher/releases',
  },
  {
    id: 'readsb', name: 'readsb / dump1090', exe: ['readsb.exe', 'readsb', 'dump1090.exe', 'dump1090'],
    desc: 'ADS-B 1090 MHz 飞机航迹，配合 SoapySDR 输入',
    url: 'https://github.com/wiedehopf/readsb/releases',
  },
  {
    id: 'multimon', name: 'multimon-ng', exe: ['multimon-ng.exe', 'multimon-ng'],
    desc: 'POCSAG/FLEX 寻呼、AIS、EAS 等数字解调（需音频源）',
    url: 'https://github.com/EliasOenal/multimon-ng/releases',
  },
  {
    id: 'sdrangel', name: 'SDRangel', exe: ['sdrangel.exe', 'SDRangel.exe'],
    desc: '综合 SDR 工作台：频谱、模拟/数字解调、ADS-B/AIS/APRS、DVB-S 等',
    url: 'https://github.com/f4exb/sdrangel/releases',
  },
  {
    id: 'pocketsdr', name: 'PocketSDR (Python)', exe: [],
    desc: 'GNSS L1/L2/L5/L6 实时接收与信号分析，可把 PlutoSDR 当 GNSS 前端',
    url: 'https://github.com/tomojitakasu/PocketSDR',
  },
];

function findExe(names) {
  if (!names || !names.length) return null;
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const n of names) {
      try { const p = path.join(d, n); if (fs.existsSync(p)) return p; } catch {}
    }
  }
  return null;
}

function detectTools() {
  return TOOL_LIST.map((t) => {
    const p = findExe(t.exe);
    let installed = !!p;
    if (!installed && t.id === 'pocketsdr') {
      // check python module presence
      try {
        const { execSync } = require('child_process');
        execSync('python -c "import pocketsdr"', { stdio: 'ignore', timeout: 5000, windowsHide: true });
        installed = true;
      } catch {}
    }
    return { ...t, path: p, installed };
  });
}

module.exports = { SdrEngine, detectTools };
