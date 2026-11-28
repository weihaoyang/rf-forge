// ais.js - AIS (Automatic Identification System) message decoder for WAV.
// Simplified 9600-baud NRZI baseband: preamble + flag -> bit destuff -> HDLC
// -> CRC-16 -> 6-bit payload fields (type 1/2/3 position, type 5 static).
'use strict';
const wav = require('./wav');

const BAUD = 9600, MARK = 9600, SPACE = 19200;

function goertzel(s, at, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const x = s[at + i] || 0; const s0 = x + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function fcs(buf) {
  let c = 0xFFFF;
  for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? ((c >> 1) ^ 0x8408) : (c >> 1); }
  return (c ^ 0xFFFF) & 0xFFFF;
}
function bitsToBytes(bits) {
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v |= bits[i + j] << j; out.push(v); }
  return out;
}
function sixBit(v) {
  // AIS 6-bit ASCII: 0-9 -> digits, 32-63 -> printable space..'?'
  return v < 32 ? String(v) : String.fromCharCode(v);
}
function field(bits, from, count) {
  let v = 0;
  for (let i = 0; i < count; i++) v = (v << 1) | (bits[from + i] || 0);
  return v >>> 0;
}

function decodeSamples(samples, rate) {
  if (rate < 96000) return { ok: false, error: `采样率 ${(rate / 1000).toFixed(0)} kHz 不足（AIS FSK 需 ≥96 kHz）` };
  const spb = Math.max(4, Math.round(rate / BAUD));
  const raw = [];
  for (let at = 0; at + spb <= samples.length; at += spb) {
    raw.push(goertzel(samples, at, spb, MARK, rate) >= goertzel(samples, at, spb, SPACE, rate) ? 1 : 0);
  }
  // NRZI decode
  const bits = [];
  let prev = 1;
  for (const r of raw) { bits.push(r === prev ? 1 : 0); prev = r; }
  // destuff
  const data = [];
  let ones = 0;
  for (const b of bits) { if (ones === 5) { ones = 0; continue; } data.push(b); ones = b ? ones + 1 : 0; }
  const bytes = bitsToBytes(data);
  const msgs = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0x7E) { i++; continue; }
    const rest = bytes.slice(i + 1), j = rest.indexOf(0x7E);
    if (j < 0) break;
    const f = rest.slice(0, j);
    if (f.length >= 20) {
      const got = f[f.length - 2] | (f[f.length - 1] << 8);
      const payload = f.slice(0, f.length - 2);
      const crcOk = got === fcs(payload);
      // reassemble payload bits (LSB-first bytes)
      const pbits = [];
      for (const b of payload) for (let k = 0; k < 8; k++) pbits.push((b >> k) & 1);
      const msg = parseMessage(pbits);
      if (msg) msgs.push({ ...msg, crcOk });
    }
    i += j + 1;
  }
  return {
    ok: true, rate, spb, bits: bits.length, bytes: bytes.length,
    messages: msgs, crcOk: msgs.filter((m) => m.crcOk).length,
    duration: +(samples.length / rate).toFixed(3),
    note: msgs.length ? `解出 ${msgs.length} 条 AIS 消息（CRC 有效 ${msgs.filter((m) => m.crcOk).length}）` : '未解出 AIS 消息（检查电平/采样率）',
  };
}

function parseMessage(b) {
  if (b.length < 168) return null;
  const type = field(b, 0, 6), mmsi = field(b, 8, 30);
  if (!type || type > 27) return null;
  const out = { type, mmsi: String(mmsi).padStart(9, '0') };
  if (type === 1 || type === 2 || type === 3) {
    out.status = field(b, 38, 4);
    out.sog = +(field(b, 42, 10) / 10).toFixed(1);
    const lon = field(b, 61, 28) / 600000, lat = field(b, 89, 27) / 600000;
    if (lon <= 180 && lat <= 90) { out.longitude = +lon.toFixed(5); out.latitude = +lat.toFixed(5); }
    out.cog = +(field(b, 116, 12) / 10).toFixed(1);
    out.heading = field(b, 128, 9);
    out.position = out.latitude != null ? `${out.latitude.toFixed(4)}, ${out.longitude.toFixed(4)}` : '—';
  } else if (type === 5) {
    let name = ''; for (let k = 0; k < 20; k++) name += sixBit(field(b, 40 + k * 6, 6));
    out.name = name.trim();
    let call = ''; for (let k = 0; k < 7; k++) call += sixBit(field(b, 160 + k * 6, 6));
    out.callSign = call.trim();
    out.dest = '静态信息';
  }
  return out;
}

function decode(name) {
  const w = wav.read(name); if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate), file: w.name };
}

function synth(type, mmsi, lat, lon) {
  const rate = 192000, spb = Math.round(rate / BAUD);
  const bits = new Array(168).fill(0);
  const put = (from, count, v) => { for (let i = 0; i < count; i++) bits[from + i] = (v >>> (count - 1 - i)) & 1; };
  put(0, 6, type); put(8, 30, mmsi);
  if (type === 1) {
    put(38, 4, 0); put(42, 10, 125);
    put(61, 28, Math.round(lon * 600000)); put(89, 27, Math.round(lat * 600000));
    put(116, 12, 900); put(128, 9, 90);
  }
  const payload = [];
  for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v |= bits[i + j] << j; payload.push(v); }
  const crc = fcs(payload);
  const bytes = [0x7E, ...payload, crc & 0xFF, (crc >> 8) & 0xFF, 0x7E];
  const all = [];
  for (let i = 0; i < 16; i++) all.push(i % 2);
  const stuffed = []; let ones = 0;
  const frameBits = [];
  for (const b of bytes) for (let k = 0; k < 8; k++) frameBits.push((b >> k) & 1);
  for (const b of frameBits) { stuffed.push(b); if (b) { ones++; if (ones === 5) { stuffed.push(0); ones = 0; } } else ones = 0; }
  all.push(...stuffed);
  const s = new Float32Array(all.length * spb);
  let state = 1, ph = 0, k = 0;
  for (const b of all) {
    if (b === 0) state ^= 1;
    const f = state ? MARK : SPACE;
    for (let j = 0; j < spb; j++) { s[k++] = Math.sin(ph) * 0.7; ph += 2 * Math.PI * f / rate; }
  }
  return { samples: s, rate };
}

function selftest() {
  const s = synth(1, 123456789, 31.2304, 121.4737);
  const r = decodeSamples(s.samples, s.rate);
  r.expected = { type: 1, mmsi: '123456789', lat: 31.2304, lon: 121.4737 };
  r.ok = r.ok && r.messages.length === 1 && r.messages[0].crcOk && r.messages[0].mmsi === '123456789' && Math.abs(r.messages[0].latitude - 31.2304) < 0.001;
  if (r.messages[0]) r.got = r.messages[0];
  return r;
}

module.exports = { decodeSamples, decode, selftest, synth, parseMessage };
