// wav.js - minimal PCM WAV reader for the offline communication decoders.
// Supports 16-bit PCM and 32-bit IEEE float, mono/stereo (first channel).
'use strict';
const fs = require('fs');
const path = require('path');

const CACHE = path.join(__dirname, '..', '..', 'cache');

function readFile(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return { ok: false, error: '无法读取: ' + e.message }; }
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { ok: false, error: '不是有效的 WAV 文件' };
  }
  let fmt = null, data = null, off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') { data = { at: body, size }; break; }
    off = body + size + (size % 2);
  }
  if (!fmt || !data) return { ok: false, error: 'WAV 缺少 fmt/data 块' };
  const bytesPer = fmt.bits / 8;
  const frames = Math.floor(data.size / (bytesPer * fmt.channels));
  if (!frames) return { ok: false, error: 'WAV 数据为空' };
  const s = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const p = data.at + i * bytesPer * fmt.channels;
    if (fmt.format === 3 && fmt.bits === 32) s[i] = buf.readFloatLE(p);
    else if (fmt.format === 1 && fmt.bits === 16) s[i] = buf.readInt16LE(p) / 32768;
    else if (fmt.format === 1 && fmt.bits === 8) s[i] = (buf.readUInt8(p) - 128) / 128;
    else return { ok: false, error: `不支持的 WAV 格式 ${fmt.format}/${fmt.bits}bit` };
  }
  return {
    ok: true, rate: fmt.rate, channels: fmt.channels, bits: fmt.bits,
    samples: s, frames, duration: +(frames / fmt.rate).toFixed(3),
    bytes: buf.length, name: path.basename(file),
  };
}

function read(name) {
  const base = path.basename(String(name || ''));
  // allow files in cache root or cache/sdr_rec
  let file = path.join(CACHE, base);
  if (!fs.existsSync(file)) file = path.join(CACHE, 'sdr_rec', base);
  return readFile(file);
}

function list() {
  const out = [];
  for (const dir of [CACHE, path.join(CACHE, 'sdr_rec')]) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.toLowerCase().endsWith('.wav')) continue;
        const st = fs.statSync(path.join(dir, f));
        if (!out.some((x) => x.name === f)) out.push({ name: f, bytes: st.size, dir: path.basename(dir) });
      }
    } catch {}
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

// Write a 16-bit mono PCM WAV (used by synthetic self-tests).
function write(name, samples, rate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

module.exports = { read, readFile, list, write };
