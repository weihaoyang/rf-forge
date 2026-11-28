// pocsag.js - POCSAG pager decoder (512/1200/2400 baud FSK, audit-free parse).
// Preamble + 0x7CD215D8 sync -> 32-bit codewords -> address/function/message.
// 5-bit character values use the ITA2 letter table (compatible with common pagers).
'use strict';
const wav = require('./wav');
const { LTRS } = require('./rtty');

const SYNC = 0x7CD215D8, IDLE = 0x7A89C197;
const MARK = 2200, SPACE = 1200;

function goertzel(s, at, n, freq, rate) {
  const w = 2 * Math.PI * freq / rate, coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const s0 = s[at + i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function demodBits(samples, rate, baud) {
  const spb = Math.max(2, Math.round(rate / baud));
  const bits = [];
  for (let at = 0; at + spb <= samples.length; at += spb) {
    bits.push(goertzel(samples, at, spb, MARK, rate) >= goertzel(samples, at, spb, SPACE, rate) ? 1 : 0);
  }
  return bits;
}

function bitsToWords(bits) {
  const words = [];
  for (let i = 0; i + 32 <= bits.length; i += 32) {
    let v = 0;
    for (let j = 0; j < 32; j++) v = (v << 1) | bits[i + j];
    words.push(v >>> 0);
  }
  return words;
}

function fiveToChar(v) {
  const c = LTRS[v] || '';
  return c.length === 1 && c >= ' ' && c <= '~' ? c : '?';
}

function decodeSamples(samples, rate, opts = {}) {
  const baud = Number(opts.baud) || 1200;
  const bits = demodBits(samples, rate, baud);
  // locate sync (MSB-first word)
  let syncAt = -1;
  for (let i = 0; i + 32 <= bits.length; i++) {
    let v = 0;
    for (let j = 0; j < 32; j++) v = (v << 1) | bits[i + j];
    if ((v >>> 0) === SYNC) { syncAt = i; break; }
  }
  if (syncAt < 0) return { ok: true, rate, baud, bits: bits.length, messages: [], words: 0, sync: false, note: '未找到 POCSAG 同步码字（检查 baud / 音频电平）' };

  const words = bitsToWords(bits.slice(syncAt + 32));
  const messages = [];
  let current = null, syncCount = 1, idle = 0;
  const push = () => { if (current && current.text) { current.text = current.text.trimEnd(); messages.push(current); } current = null; };
  for (const w of words) {
    if ((w >>> 0) === IDLE) { idle++; continue; }
    if ((w >>> 0) === SYNC) { syncCount++; continue; }
    const flag = (w >>> 31) & 1;
    if (!flag) {
      push();
      const address = (w >>> 12) & 0x7FFFF;
      const func = (w >>> 10) & 3;
      current = { address: String(address).padStart(6, '0'), function: func, text: '' };
    } else if (current) {
      const payload = (w >>> 11) & 0xFFFFF;
      for (let k = 4; k >= 1; k--) {
        const v = (payload >>> ((k - 1) * 5)) & 0x1F;
        current.text += fiveToChar(v);
      }
    }
  }
  push();
  return {
    ok: true, rate, baud, bits: bits.length, words: words.length,
    sync: true, syncCount, idle, messages,
    duration: +(samples.length / rate).toFixed(2),
    note: messages.length ? `解出 ${messages.length} 条寻呼（${messages.reduce((a, m) => a + m.text.length, 0)} 字符）` : '同步成功但无有效寻呼消息',
  };
}

function decode(name, opts) {
  const w = wav.read(name);
  if (!w.ok) return w;
  return { ...decodeSamples(w.samples, w.rate, opts), file: w.name };
}

function synth(address, text, baud = 1200) {
  const rate = 48000, spb = Math.round(rate / baud);
  const words = [];
  // preamble 576 alternating bits
  const bits = [];
  for (let i = 0; i < 576; i++) bits.push(i % 2);
  const wordBits = (w) => { for (let j = 31; j >= 0; j--) bits.push((w >>> j) & 1); };
  wordBits(SYNC);
  // address codeword (flag 0, 19-bit addr, 2-bit function, 11 parity bits = 0)
  wordBits(((address & 0x7FFFF) << 12) | ((2 & 3) << 10));
  // message codewords: 4 chars each, 5-bit values, flag 1
  const vals = [];
  for (const ch of text.toUpperCase()) {
    let v = 0;
    for (let i = 0; i < LTRS.length; i++) if (LTRS[i] === ch) { v = i; break; }
    vals.push(v);
  }
  for (let i = 0; i < vals.length; i += 4) {
    let payload = 0;
    // pad with the 5-bit space code (4) so trailing slots trim cleanly
    for (let k = 0; k < 4; k++) payload = (payload << 5) | (vals[i + k] != null ? vals[i + k] : 4);
    wordBits(0x80000000 | (payload << 11));
  }
  wordBits(IDLE);
  const s = new Float32Array(bits.length * spb);
  let k = 0, ph = 0;
  for (const b of bits) {
    const f = b ? MARK : SPACE;
    for (let j = 0; j < spb; j++) { s[k++] = Math.sin(ph) * 0.6; ph += 2 * Math.PI * f / rate; }
  }
  return { samples: s, rate };
}

function selftest() {
  const text = 'RFFORGEALPHA';
  const s = synth(123456, text);
  const r = decodeSamples(s.samples, s.rate, { baud: 1200 });
  r.expected = { address: '123456', text };
  r.ok = r.ok && r.sync && r.messages.length === 1 && r.messages[0].address === '123456' && r.messages[0].text === text;
  if (r.messages[0]) r.got = r.messages[0];
  return r;
}

module.exports = { decodeSamples, decode, selftest, synth };
