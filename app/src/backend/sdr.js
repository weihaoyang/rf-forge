// sdr.js - native SDR toolbox engine for the PlutoSDR (libiio + Node DSP).
//   spectrum : iio_readdev -> windowed FFT -> averaged bins + waterfall rows
//   radio    : FM (quadrature discriminator) or AM (envelope) -> 48 kHz audio
// No external software (SoapySDR / GNU Radio) required.
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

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

class SdrEngine {
  constructor({ onFft = () => {}, onAudio = () => {}, onLog = () => {} } = {}) {
    this.onFft = onFft;
    this.onAudio = onAudio;
    this.onLog = onLog;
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
    return this.proc
      ? { running: true, cfg: this.cfg, audioRate: AUDIO_RATE, fps: this._fps || 0 }
      : { running: false };
  }

  async open(cfg = {}) {
    await this.close();
    const freq = Number(cfg.freq) || 100e6;
    const rate = Number(cfg.rate) || 2.4e6;
    const gain = Number.isFinite(Number(cfg.gain)) ? Number(cfg.gain) : 40;
    const mode = cfg.mode === 'fm' || cfg.mode === 'am' ? cfg.mode : 'spec';
    if (freq < 70e6 || freq > 3800e6) {
      return { ok: false, error: `频率 ${(freq / 1e6).toFixed(3)} MHz 超出 PlutoSDR 范围（70–3800 MHz）` };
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
    this._outCount = 0;
    this._startedAt = Date.now();
    this._fps = 0;
    // spectrum: ~25 fps; radio: demod runs on every sample
    this._skip = Math.max(1, Math.round(rate / FFT_N / 25));
    this._decim = Math.max(1, Math.round(rate / AUDIO_RATE));
    // dBFS normalization: 12-bit ADC full scale (±2048) + Hann coherent gain
    this._dbOffset = 20 * Math.log10(2048 * FFT_N / 4);

    this.proc = spawn(READDEV_EXE, ['-u', 'usb:', '-b', '262144', 'cf-ad9361-lpc', 'voltage0', 'voltage1'], { windowsHide: true });
    this.proc.stdout.on('data', (b) => this._onData(b));
    this.proc.stderr.on('data', (b) => {
      const s = b.toString();
      if (/error|fail/i.test(s) && !/libxml|compiled against|Warning/i.test(s)) this.onLog('[sdr] ' + s.trim());
    });
    this.proc.on('error', (e) => this.onLog('[sdr] 启动失败: ' + e.message));
    this.proc.on('exit', (code) => {
      const wasRunning = !!this.proc;
      this.proc = null;
      if (wasRunning) this.onLog('[sdr] 接收进程退出 code=' + code);
    });
    return { ok: true, cfg: this.cfg, audioRate: AUDIO_RATE };
  }

  close() {
    return new Promise((resolve) => {
      const p = this.proc;
      this.proc = null;
      this._acc = Buffer.alloc(0);
      if (!p) return resolve({ ok: true });
      try { p.kill(); } catch {}
      setTimeout(() => resolve({ ok: true }), 300);
    });
  }

  _onData(chunk) {
    this._acc = this._acc.length ? Buffer.concat([this._acc, chunk]) : chunk;
    const frameBytes = FFT_N * 4;
    while (this._acc.length >= frameBytes) {
      const frame = this._acc.subarray(0, frameBytes);
      this._acc = this._acc.subarray(frameBytes);
      this._frame++;
      if (this.cfg.mode === 'spec') this._spectrumFrame(frame);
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
    const fm = this.cfg.mode === 'fm';
    const decim = this._decim;
    for (let i = 0; i < N; i++) {
      const I = frame.readInt16LE(i * 4);
      const Q = frame.readInt16LE(i * 4 + 2);
      let s;
      if (fm) {
        const ph = Math.atan2(Q, I);
        let d = this._prevPhase == null ? 0 : ph - this._prevPhase;
        this._prevPhase = ph;
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        s = d * 2.4; // rad/sample -> audio (broadcast FM dev ~75 kHz)
      } else {
        s = Math.sqrt(I * I + Q * Q) / 2048;
      }
      this._fmAcc += s;
      this._fmN++;
      if (this._fmN >= decim) {
        let x = this._fmAcc / decim;
        this._fmAcc = 0; this._fmN = 0;
        if (fm) {
          // 50 us de-emphasis
          this._deemph += (x - this._deemph) * 0.34;
          x = this._deemph;
        } else {
          // DC block + AGC
          this._envMean += (x - this._envMean) * 0.0008;
          x = (x - this._envMean) * Math.max(0.5, Math.min(30, 0.25 / (this._envMean + 1e-6)));
        }
        x *= this._audioGain;
        if (x > 1) x = 1; else if (x < -1) x = -1;
        this._audio.push(x);
        this._outCount++;
      }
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
