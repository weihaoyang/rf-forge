// Independent golden-vector tests: fixed external constants and hand-built
// signals that do NOT use each module's own synth() helper.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const aprs = require('../app/src/backend/aprs');
const acars = require('../app/src/backend/acars');
const ais = require('../app/src/backend/ais');
const dcs = require('../app/src/backend/dcs');
const dtmf = require('../app/src/backend/dtmf');
const morse = require('../app/src/backend/morse');
const rtty = require('../app/src/backend/rtty');
const rds = require('../app/src/backend/rds');
const firdesign = require('../app/src/backend/firdesign');
const iqconvert = require('../app/src/backend/iqconvert');
const pulse = require('../app/src/backend/pulse');
const lora = require('../app/src/backend/lora');

// CRC-16/X-25 check vector: "123456789" -> 0x906E
const check = [...Buffer.from('123456789')];

test('CRC-16/X-25 golden vector 0x906E (AX.25 & ACARS)', () => {
  assert.equal(aprs.fcs(check), 0x906E);
  assert.equal(acars.fcs(check), 0x906E);
});

test('DTMF keypad uses the standard 8-tone plan', () => {
  assert.deepEqual(dtmf.LOW, [697, 770, 852, 941]);
  assert.deepEqual(dtmf.HIGH, [1209, 1336, 1477, 1633]);
  assert.equal(dtmf.KEYS[0][2], '3');
  assert.equal(dtmf.KEYS[3][0], '*');
});

test('Morse code table matches ITU Morse', () => {
  assert.equal(morse.TABLE['...'], 'S');
  assert.equal(morse.TABLE['---'], 'O');
  assert.equal(morse.TABLE['.-'], 'A');
  assert.equal(morse.TABLE['-----'], '0');
  assert.equal(morse.TABLE['.-.-.-'], '.');
});

test('ITA2 letter table has standard values', () => {
  assert.equal(rtty.LTRS[1], 'E');
  assert.equal(rtty.LTRS[3], 'A');
  assert.equal(rtty.LTRS[12], 'N');
  assert.equal(rtty.LTRS[24], 'O');
  assert.equal(rtty.LTRS[30], 'LTRS');
});

test('RDS block offset words match the EBU standard', () => {
  assert.deepEqual(rds.OFFSET, { A: 0x0FC, B: 0x198, C: 0x168, "C'": 0x350, D: 0x1B4 });
});

test('DCS Golay codeword 023 is stable and all 512 codes are unique', () => {
  assert.equal(dcs.codeword(parseInt('023', 8)), 0x5EB);
  const seen = new Set();
  for (let o = 0; o < 512; o++) seen.add(dcs.codeword(o));
  assert.equal(seen.size, 512);
});

test('FIR rectangular lowpass equals the analytic sinc formula', () => {
  const f1 = 0.2, taps = 65, M = taps - 1, c = M / 2;
  const r = firdesign.design({ kind: 'lowpass', f1, taps, window: 'rectangular' });
  const analytic = [];
  for (let n = 0; n < taps; n++) {
    const k = n - c;
    analytic.push(2 * f1 * (Math.abs(k) < 1e-9 ? 1 : Math.sin(Math.PI * 2 * f1 * k) / (Math.PI * 2 * f1 * k)));
  }
  const sum = analytic.reduce((a, b) => a + b, 0); // design() normalises to unity DC gain
  for (let n = 0; n < taps; n++) {
    assert.ok(Math.abs(r.coefficients[n] - analytic[n] / sum) < 1e-6, `h[${n}] ${r.coefficients[n]} != ${analytic[n] / sum}`);
  }
});

test('APRS AX.25 parser handles a fixed byte frame', () => {
  const addr = (call, ssid, last) => {
    const c = (call + '      ').slice(0, 6).toUpperCase();
    const out = [];
    for (let k = 0; k < 6; k++) out.push((c.charCodeAt(k) & 0x7F) << 1);
    out.push(((ssid & 0x0F) << 1) | 0x60 | (last ? 1 : 0));
    return out;
  };
  const info = '!4903.50N/07201.75WARF Forge test';
  const payload = [0x03, 0xF0, ...[...info].map((c) => c.charCodeAt(0))];
  const withoutCrc = [...addr('APRS', 0, false), ...addr('RF4FGE', 0, true), ...payload];
  const crc = aprs.fcs(withoutCrc);
  const frame = [0x7E, ...withoutCrc, crc & 0xFF, (crc >> 8) & 0xFF, 0x7E];
  const p = aprs.parseFrame(frame.slice(1, frame.length - 1));
  assert.equal(p.ok, true);
  assert.equal(p.src, 'RF4FGE');
  assert.equal(p.dst, 'APRS');
  assert.equal(p.info, info);
  assert.ok(Math.abs(p.parsed.latitude - 49.05833) < 0.001);
});

test('AIS 6-bit field parser handles hand-packed bits', () => {
  const bits = new Array(168).fill(0);
  const put = (from, count, v) => { for (let i = 0; i < count; i++) bits[from + i] = (v >>> (count - 1 - i)) & 1; };
  put(0, 6, 1); put(8, 30, 123456789);
  put(61, 28, Math.round(121.4737 * 600000));
  put(89, 27, Math.round(31.2304 * 600000));
  const m = ais.parseMessage(bits);
  assert.equal(m.type, 1);
  assert.equal(m.mmsi, '123456789');
  assert.ok(Math.abs(m.latitude - 31.2304) < 0.001);
  assert.ok(Math.abs(m.longitude - 121.4737) < 0.001);
});

test('LoRa dechirp + FFT maps a known symbol to its bin', () => {
  const N = 128, spc = 8, k = 42;
  const buf = Buffer.alloc(N * spc * 4);
  // build up-chirp * exp(j2*pi*p*c/N) with p = N-k: after dechirp this is a
  // pure tone at bin p, and the module maps it back to symbol k
  const p = N - k;
  let idx = 0;
  for (let c = 0; c < N; c++) {
    const up = 2 * Math.PI * (-c / 2 + c * c / (2 * N));
    const ph = up + 2 * Math.PI * p * c / N;
    for (let j = 0; j < spc; j++) {
      buf.writeInt16LE(Math.round(Math.cos(ph) * 9000), idx * 4);
      buf.writeInt16LE(Math.round(Math.sin(ph) * 9000), idx * 4 + 2);
      idx++;
    }
  }
  const s = lora.symbolPeak(buf, 0, spc, N);
  assert.equal(s.bin, k);
});

test('pulse analyzer handles a hand-built pulse train', () => {
  const rate = 2600000, n = rate * 0.003;
  const buf = Buffer.alloc(n * 4);
  const pw = Math.round(rate * 20e-6), pri = Math.round(rate * 200e-6);
  for (let i = 0; i < n; i++) {
    const on = (i % pri) < pw;
    buf.writeInt16LE(on ? 9000 : 0, i * 4);
    buf.writeInt16LE(0, i * 4 + 2);
  }
  const r = pulse.analyze(buf, { rate, threshold: -12, block: 4 });
  assert.equal(r.count, 15);
  assert.ok(Math.abs(r.pri.mean - 200) < 3);
});

test('IQ converter uses exact float scaling for cs16 -> cf32', () => {
  const src = Buffer.alloc(8);
  src.writeInt16LE(16384, 0); src.writeInt16LE(-8192, 2);
  src.writeInt16LE(0, 4); src.writeInt16LE(16384, 6);
  const r = iqconvert.convert(src, 'cs16', 'cf32');
  assert.equal(r.ok, true);
  assert.equal(r.data.readFloatLE(0), 0.5);
  assert.equal(r.data.readFloatLE(4), -0.25);
});

test('Morse decoder handles a hand-built ET sequence', () => {
  const rate = 48000, freq = 600, unit = 0.08;
  const seq = [[1, unit], [0, unit * 3], [1, unit * 3], [0, unit * 3]];
  const n = Math.ceil(seq.reduce((a, b) => a + b[1], 0) * rate);
  const s = new Float32Array(n);
  let k = 0;
  for (const [on, dur] of seq) {
    for (let i = 0; i < Math.round(dur * rate) && k < n; i++, k++) s[k] = on ? Math.sin(2 * Math.PI * freq * k / rate) * 0.7 : 0;
  }
  const r = morse.analyzeSamples(s, rate, { tone: 600 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'ET');
});
