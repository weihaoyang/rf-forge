// iqconvert.js - IQ format converter (cs16 / cs8 / cf32 / cf64) for SDR workflows.
// Samples are normalized to [-1,1) on input and scaled on output.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
const FORMATS = {
  cs16: { bytes: 4, label: 'int16 I/Q', ext: '.iq' },
  cs8: { bytes: 2, label: 'int8 I/Q', ext: '.i8' },
  cf32: { bytes: 8, label: 'float32 I/Q', ext: '.cf32' },
  cf64: { bytes: 16, label: 'float64 I/Q', ext: '.cf64' },
};

function readSamples(buf, fmt) {
  const n = Math.floor(buf.length / FORMATS[fmt].bytes);
  const out = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = i * FORMATS[fmt].bytes;
    if (fmt === 'cs16') { out[i * 2] = buf.readInt16LE(p) / 32768; out[i * 2 + 1] = buf.readInt16LE(p + 2) / 32768; }
    else if (fmt === 'cs8') { out[i * 2] = buf.readInt8(p) / 128; out[i * 2 + 1] = buf.readInt8(p + 1) / 128; }
    else if (fmt === 'cf32') { out[i * 2] = buf.readFloatLE(p); out[i * 2 + 1] = buf.readFloatLE(p + 4); }
    else if (fmt === 'cf64') { out[i * 2] = buf.readDoubleLE(p); out[i * 2 + 1] = buf.readDoubleLE(p + 8); }
  }
  return { samples: out, count: n };
}

function writeSamples(samples, fmt) {
  const n = samples.length / 2;
  const buf = Buffer.alloc(n * FORMATS[fmt].bytes);
  const clip = (v) => Math.max(-1, Math.min(0.99997, v));
  for (let i = 0; i < n; i++) {
    const p = i * FORMATS[fmt].bytes;
    const I = clip(samples[i * 2]), Q = clip(samples[i * 2 + 1]);
    if (fmt === 'cs16') { buf.writeInt16LE(Math.round(I * 32767), p); buf.writeInt16LE(Math.round(Q * 32767), p + 2); }
    else if (fmt === 'cs8') { buf.writeInt8(Math.round(I * 127), p); buf.writeInt8(Math.round(Q * 127), p + 1); }
    else if (fmt === 'cf32') { buf.writeFloatLE(I, p); buf.writeFloatLE(Q, p + 4); }
    else if (fmt === 'cf64') { buf.writeDoubleLE(I, p); buf.writeDoubleLE(Q, p + 8); }
  }
  return buf;
}

function convert(buf, srcFmt, dstFmt) {
  if (!FORMATS[srcFmt] || !FORMATS[dstFmt]) return { ok: false, error: '未知格式' };
  const { samples, count } = readSamples(buf, srcFmt);
  return { ok: true, data: writeSamples(samples, dstFmt), count, srcFmt, dstFmt };
}

function convertFile(name, srcFmt, dstFmt) {
  const base = path.basename(String(name || ''));
  const src = path.join(DIR, base);
  if (!FORMATS[srcFmt] || !FORMATS[dstFmt]) return { ok: false, error: '未知格式' };
  if (!fs.existsSync(src)) return { ok: false, error: '文件不存在' };
  const srcBytes = FORMATS[srcFmt].bytes;
  const fileSize = fs.statSync(src).size;
  const count = Math.floor(fileSize / srcBytes);
  const stem = base.replace(/\.(iq|i8|cf32|cf64|json)$/, '');
  const outName = stem + FORMATS[dstFmt].ext;
  const outPath = path.join(DIR, outName);
  // stream in bounded chunks so multi-GB IQ files never blow up memory
  const CHUNK = 1 << 18; // 262144 complex samples
  const inFd = fs.openSync(src, 'r'), outFd = fs.openSync(outPath, 'w');
  let written = 0;
  try {
    for (let off = 0; off < count; off += CHUNK) {
      const n = Math.min(CHUNK, count - off);
      const buf = Buffer.allocUnsafe(n * srcBytes);
      fs.readSync(inFd, buf, 0, buf.length, off * srcBytes);
      const dst = writeSamples(readSamples(buf, srcFmt).samples, dstFmt);
      fs.writeSync(outFd, dst, 0, dst.length, null);
      written += dst.length;
    }
  } finally { fs.closeSync(inFd); fs.closeSync(outFd); }
  // separate sidecar so the source recording's metadata is not overwritten
  const metaSrc = path.join(DIR, stem + '.json');
  if (fs.existsSync(metaSrc)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaSrc, 'utf8'));
      meta.file = outName; meta.format = dstFmt;
      fs.writeFileSync(path.join(DIR, outName + '.json'), JSON.stringify(meta, null, 1));
    } catch {}
  }
  return {
    ok: true, file: outName, count, bytes: written,
    srcFmt, dstFmt, ratio: +(written / fileSize).toFixed(2),
  };
}

function selftest() {
  const src = Buffer.alloc(100 * 4);
  for (let i = 0; i < 100; i++) { src.writeInt16LE(Math.round(Math.sin(i * 0.1) * 12000), i * 4); src.writeInt16LE(Math.round(Math.cos(i * 0.1) * 8000), i * 4 + 2); }
  const toF32 = convert(src, 'cs16', 'cf32');
  const back = convert(toF32.data, 'cf32', 'cs16');
  let maxErr = 0;
  for (let i = 0; i < src.length / 2; i++) maxErr = Math.max(maxErr, Math.abs(src.readInt16LE(i * 2) - back.data.readInt16LE(i * 2)));
  return {
    ok: toF32.ok && back.ok && maxErr <= 1,
    samples: 100, cf32Bytes: toF32.data.length, roundtripBytes: back.data.length, maxErr,
  };
}

module.exports = { FORMATS, convert, convertFile, selftest };
