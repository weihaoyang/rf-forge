// aprs.js - Bell 202 AFSK 1200 / AX.25 UI-frame APRS decoder (offline WAV).
// Fully self-contained: tone decision -> NRZI -> destuff -> AX.25 -> FCS -> APRS.
'use strict';
const wav = require('./wav');

const MARK = 1200, SPACE = 2200, BAUD = 1200;

function goertzel(s, from, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, cw = Math.cos(w), coeff = 2 * cw;
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const x = s[from + i] || 0;
    const s0 = x + coeff * s1 - s2;
    s2 = s1; s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function fcs(buf) {
  let crc = 0xFFFF;
  for (const b of buf) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc & 1) ? ((crc >> 1) ^ 0x8408) : (crc >> 1);
  }
  return (crc ^ 0xFFFF) & 0xFFFF;
}

function demodBits(samples, rate) {
  const spb = Math.max(4, Math.round(rate / BAUD));
  const raw = [];
  for (let at = 0; at + spb <= samples.length; at += spb) {
    const m = goertzel(samples, at, spb, MARK, rate);
    const sp = goertzel(samples, at, spb, SPACE, rate);
    raw.push(m >= sp ? 1 : 0);
  }
  // NRZI: equal consecutive tone states => data 1, transition => data 0
  const bits = [];
  let prev = 1; // AX.25 idle is mark (NRZI state 1)
  for (let i = 0; i < raw.length; i++) { bits.push(raw[i] === prev ? 1 : 0); prev = raw[i]; }
  return { bits, raw, spb };
}

function destuff(bits) {
  const out = [];
  let ones = 0;
  for (const b of bits) {
    if (ones === 5) { ones = 0; continue; } // drop stuffed 0
    out.push(b);
    ones = b ? ones + 1 : 0;
  }
  return out;
}

function bitsToBytes(bits) {
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v |= bits[i + j] << j; // LSB first
    out.push(v);
  }
  return out;
}

function parseAprs(info) {
  if (!info.length) return null;
  const t = String.fromCharCode(info[0]);
  const out = { type: t, comment: '' };
  if ((t === '!' || t === '/' || t === '=') && info.length >= 16) {
    const text = String.fromCharCode(...info.slice(1));
    // APRS position: DDMM.MMN (8) + symbol table (1) + DDDMM.MMW (9) + symbol code (1)
    const latS = text.slice(0, 8), symTable = text[8], lonS = text.slice(9, 18), sym = text[18];
    // APRS position: DDMM.MM + hemisphere is text[7] for latitude (8 chars)
    const latDir = text[7], lonDir = lonS[8];
    const latDeg = parseFloat(latS.slice(0, 2)) + parseFloat(latS.slice(2, 8)) / 60;
    const lonDeg = parseFloat(lonS.slice(0, 3)) + parseFloat(lonS.slice(3, 9)) / 60;
    if (Number.isFinite(latDeg) && Number.isFinite(lonDeg)) {
      out.latitude = +(latDir === 'S' ? -latDeg : latDeg).toFixed(5);
      out.longitude = +(lonDir === 'W' ? -lonDeg : lonDeg).toFixed(5);
      out.symbol = (symTable || '') + (sym || '');
      out.comment = text.slice(19) || '';
      out.position = `${out.latitude.toFixed(4)}, ${out.longitude.toFixed(4)}`;
    }
  } else if (t === '>' || t === 'T' || t === '#') {
    out.comment = String.fromCharCode(...info.slice(1));
  } else {
    out.comment = String.fromCharCode(...info.slice(1));
  }
  return out;
}

function parseFrame(bytes) {
  // bytes start after the leading flag, may include the trailing flag
  if (bytes.length < 18) return null;
  let end = bytes.indexOf(0x7E);
  if (end < 0) end = bytes.length;
  const f = bytes.slice(0, end);
  if (f.length < 18) return null;
  // address field: read until byte with bit0 set
  let ai = 0, last = 0;
  while (ai < f.length) { last = f[ai]; ai++; if (last & 1) break; }
  if (ai < 7 || ai > 70) return null;
  const addrs = [];
  for (let p = 0; p < ai; p += 7) {
    const chunk = f.slice(p, p + 7);
    if (chunk.length < 7) break;
    let call = '';
    for (let k = 0; k < 6; k++) { const c = (chunk[k] >> 1) & 0x7F; if (c >= 0x20 && c <= 0x7E) call += String.fromCharCode(c); }
    addrs.push({ call: call.trim(), ssid: (chunk[6] >> 1) & 0x0F });
  }
  const ctrl = f[ai], pid = f[ai + 1];
  const infoBytes = f.slice(ai + 2, f.length - 2);
  const gotFcs = f[f.length - 2] | (f[f.length - 1] << 8);
  const want = fcs(f.slice(0, f.length - 2));
  if (gotFcs !== want) return { ok: false, crc: false, addrs, raw: infoBytes };
  const info = infoBytes.map((b) => String.fromCharCode(b)).join('');
  return {
    ok: true, crc: true,
    // AX.25 address order: destination first, then source
    dst: addrs[0] ? `${addrs[0].call}${addrs[0].ssid ? '-' + addrs[0].ssid : ''}` : '',
    src: addrs[1] ? `${addrs[1].call}${addrs[1].ssid ? '-' + addrs[1].ssid : ''}` : '',
    path: addrs.slice(2).map((a) => `${a.call}${a.ssid ? '-' + a.ssid : ''}`),
    ctrl, pid, info, parsed: parseAprs(infoBytes),
  };
}

function decodeSamples(samples, rate) {
  const { bits, raw, spb } = demodBits(samples, rate);
  const data = destuff(bits);
  const bytes = bitsToBytes(data);
  const packets = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0x7E) { i++; continue; }
    const rest = bytes.slice(i + 1);
    const j = rest.indexOf(0x7E);
    if (j < 0) break;
    const p = parseFrame(rest.slice(0, j));
    if (p) packets.push(p);
    i += j + 1;
  }
  return {
    ok: true, packets, bits: bits.length, bytes: bytes.length, spb, rate,
    rawBits: raw.slice(0, 256), eyeBits: bits.slice(0, 128),
    duration: +(samples.length / rate).toFixed(2),
    crcOk: packets.filter((p) => p.ok).length,
    crcFail: packets.filter((p) => p.crc === false).length,
    note: packets.length ? `解出 ${packets.length} 帧（CRC 有效 ${packets.filter((p) => p.ok).length}）` : '未解出 AX.25 帧（检查音频电平/静噪/ baud 率）',
  };
}

function decode(name) {
  const w = wav.read(name);
  if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate), file: w.name, duration: w.duration };
}

// ---- synthesize a real AX.25 UI frame with AFSK audio for self-test ----
function synthAprs(src, dst, infoText) {
  const bytes = [];
  const addr = (call, ssid, last) => {
    const c = (call + '      ').slice(0, 6).toUpperCase();
    for (let k = 0; k < 6; k++) bytes.push((c.charCodeAt(k) & 0x7F) << 1);
    bytes.push(((ssid & 0x0F) << 1) | 0x60 | (last ? 1 : 0));
  };
  addr(dst, 0, false); addr(src, 0, true);
  bytes.push(0x03, 0xF0);
  for (const ch of infoText) bytes.push(ch.charCodeAt(0) & 0x7F);
  let crc = 0xFFFF;
  for (const b of bytes) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc & 1) ? ((crc >> 1) ^ 0x8408) : (crc >> 1); }
  crc = (crc ^ 0xFFFF) & 0xFFFF;
  bytes.push(crc & 0xFF, (crc >> 8) & 0xFF);

  // bits: flag + bytes (LSB first) + flag, with bit stuffing
  const stream = [];
  const push = (bit) => { stream.push(bit); };
  const byteBits = (b) => { for (let i = 0; i < 8; i++) push((b >> i) & 1); };
  const stuffed = (bits) => { const o = []; let ones = 0; for (const b of bits) { o.push(b); if (b) { ones++; if (ones === 5) { o.push(0); ones = 0; } } else ones = 0; } return o; };
  function byteBits2(b) { const a = []; for (let i = 0; i < 8; i++) a.push((b >> i) & 1); return a; }
  const rawFrame = [];
  for (const b of [0x7E, ...bytes, 0x7E]) rawFrame.push(...byteBits2(b));
  const frameBits = stuffed(rawFrame); // stuffing must span the whole continuous stream
  // preamble (alternating) + frame
  const all = [];
  for (let i = 0; i < 16; i++) all.push(i % 2);
  all.push(...frameBits);

  // NRZI encode: 0 => toggle tone, 1 => keep
  const rate = 48000, spb = Math.round(rate / BAUD);
  const samples = new Float32Array(all.length * spb);
  let state = 1, ph = 0;
  let k = 0;
  for (const bit of all) {
    if (bit === 0) state ^= 1;
    const f = state ? MARK : SPACE;
    for (let j = 0; j < spb; j++) { samples[k++] = Math.sin(ph) * 0.8; ph += 2 * Math.PI * f / rate; }
  }
  return { samples, rate };
}

function selftest() {
  const info = '!4903.50N/07201.75WARF Forge test';
  const s = synthAprs('RF4FGE', 'APRS', info);
  const r = decodeSamples(s.samples, s.rate);
  const p = r.packets.find((x) => x.ok);
  r.expectedInfo = info;
  r.expectedLat = 49.05833;
  r.ok = r.ok && !!p && p.info === info && !!p.parsed && Math.abs(p.parsed.latitude - 49.05833) < 0.001;
  if (p) r.got = { src: p.src, dst: p.dst, info: p.info, lat: p.parsed.latitude, lon: p.parsed.longitude, symbol: p.parsed.symbol };
  return r;
}

function selftestSouth() {
  const info = '!4903.50S/07201.75EASouth';
  const s = synthAprs('RF4FGE', 'APRS', info);
  const r = decodeSamples(s.samples, s.rate);
  const p = r.packets.find((x) => x.ok);
  r.ok = r.ok && !!p && p.parsed.latitude < 0 && p.parsed.longitude > 0;
  r.got = p ? { lat: p.parsed.latitude, lon: p.parsed.longitude } : null;
  return r;
}

module.exports = { readWav: decode, decodeSamples, selftest, selftestSouth, fcs, parseFrame };
