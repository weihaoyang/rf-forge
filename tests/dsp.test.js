// Hardware-free self-tests for the core DSP/algorithm modules.
// Run: node --test tests/*.test.js   (or: cd app && npm test)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const df = require('../app/src/backend/df');
const dmr = require('../app/src/backend/dmr');
const siggen = require('../app/src/backend/signalgen');
const iqanalyze = require('../app/src/backend/iqanalyze');
const sigmf = require('../app/src/backend/sigmf');
const constellation = require('../app/src/backend/constellation');
const measure = require('../app/src/backend/measure');
const wav = require('../app/src/backend/wav');
const ssb = require('../app/src/backend/ssb');
const dcs = require('../app/src/backend/dcs');
const aprs = require('../app/src/backend/aprs');
const rtty = require('../app/src/backend/rtty');
const dtmf = require('../app/src/backend/dtmf');
const pulse = require('../app/src/backend/pulse');
const pocsag = require('../app/src/backend/pocsag');
const morse = require('../app/src/backend/morse');
const lora = require('../app/src/backend/lora');
const iqconvert = require('../app/src/backend/iqconvert');
const acars = require('../app/src/backend/acars');
const rds = require('../app/src/backend/rds');
const firdesign = require('../app/src/backend/firdesign');
const ais = require('../app/src/backend/ais');

test('DF phase interferometry resolves synthetic 35 degrees', () => {
  const r = df.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.expectedDeg, 35);
  assert.ok(Math.abs(r.angleDeg - 35) < 2, `angle=${r.angleDeg}`);
  assert.ok(r.coherence > 0.9, `coherence=${r.coherence}`);
});

test('DMR/PDT 4FSK detector identifies synthesized four-level signal', () => {
  const r = dmr.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.detected, true);
  assert.ok(Math.abs(r.spacingHz - 1600) < 400, `spacing=${r.spacingHz}`);
  assert.equal(r.levelsHz.length, 4);
});

test('signal generator -> offline FFT roundtrip', () => {
  const r = siggen.generate({ kind: 'chirp', freq: 433920000, offset: 50000, seconds: 0.5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const dir = path.join(__dirname, '..', 'app', 'cache', 'sdr_rec');
  try {
    const a = iqanalyze.analyze(r.file);
    assert.equal(a.ok, true, JSON.stringify(a));
    // chirp: 50 kHz -> 250 kHz, mean energy peaks near the middle
    assert.ok(a.peakHz > 40000 && a.peakHz < 260000, `peakHz=${a.peakHz}`);
    assert.ok(a.maxDb > a.minDb + 5, `dynamic=${a.maxDb - a.minDb}`);
  } finally {
    try { fs.rmSync(path.join(dir, r.file), { force: true }); } catch {}
    try { fs.rmSync(path.join(dir, r.file.replace(/\.iq$/, '.json')), { force: true }); } catch {}
  }
});

test('recording library listing is an array', () => {
  assert.ok(Array.isArray(iqanalyze.list()));
});

test('SigMF export/read roundtrip preserves rate, frequency and bytes', () => {
  const r = sigmf.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.gotRate, 2400000);
  assert.equal(r.frequency, 433920000);
  assert.equal(r.gotBytes, 256);
  assert.equal(r.datatype, 'ci16_le');
});

test('constellation classifier identifies synthetic QPSK', () => {
  const r = constellation.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.modulation, 'QPSK');
  assert.ok(r.evmPercent < 15, `evm=${r.evmPercent}`);
  assert.ok(r.constellation.length > 100);
  assert.equal(r.ideal.length, 4);
});

test('spectrum measurements recover OBW of a synthetic multitone', () => {
  const r = measure.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.obwHz > 140000 && r.obwHz < 220000, `obw=${r.obwHz}`);
  assert.ok(r.crestFactorDb > 1, `crest=${r.crestFactorDb}`);
  assert.equal(r.psd.length, 2048);
});

test('WAV PCM16 write/read roundtrip', () => {
  const samples = new Float32Array(4800);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(2 * Math.PI * 440 * i / 48000) * 0.5;
  const buf = wav.write('_wav_selftest.wav', samples, 48000);
  const file = path.join(__dirname, '..', 'app', 'cache', '_wav_selftest.wav');
  try {
    fs.writeFileSync(file, buf);
    const r = wav.readFile(file);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.rate, 48000);
    assert.equal(r.frames, 4800);
    assert.ok(Math.abs(r.samples[100] - samples[100]) < 0.01);
  } finally { try { fs.rmSync(file, { force: true }); } catch {} }
});

test('SSB Weaver demod recovers synthetic 700/1900 Hz tones', () => {
  const r = ssb.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Number(r.tone700) > Number(r.other) * 5, JSON.stringify(r));
  assert.equal(r.samples, 48000);
});

test('DCS Golay correlation identifies synthesized code 023', () => {
  const r = dcs.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.dcs.code, '023');
  assert.ok(r.dcs.confidence > 0.5);
});

test('APRS AX.25 frame decode recovers callsigns, CRC and position', () => {
  const r = aprs.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.crcOk, 1);
  assert.equal(r.got.src, 'RF4FGE');
  assert.ok(Math.abs(r.got.lat - 49.05833) < 0.001);
});

test('RTTY ITA2 decode recovers synthetic text', () => {
  const r = rtty.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.text.includes('HELLO WORLD'));
  assert.equal(r.tune.length, 80);
});

test('DTMF decoder recovers synthetic dial string 1590D#', () => {
  const r = dtmf.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.string, '1590D#');
  assert.equal(r.count, 6);
  assert.equal(r.levels.length, 8);
});

test('pulse analyzer recovers 15 synthetic radar pulses', () => {
  const r = pulse.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.count, 15);
  assert.ok(Math.abs(r.pw.mean - 20) < 6, `pw=${r.pw.mean}`);
  assert.ok(Math.abs(r.pri.mean - 200) < 10, `pri=${r.pri.mean}`);
  assert.ok(r.trace.length > 100);
});

test('POCSAG decoder recovers synthetic pager address and message', () => {
  const r = pocsag.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sync, true);
  assert.equal(r.messages[0].address, '123456');
  assert.equal(r.messages[0].text, 'RFFORGEALPHA');
});

test('Morse decoder recovers synthetic SOS at 15 WPM', () => {
  const r = morse.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, 'SOS');
  assert.equal(r.wpm, 15);
  assert.equal(r.chars.length, 3);
});

test('LoRa CSS demod recovers six synthetic data symbols', () => {
  const r = lora.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.data, [12, 34, 56, 78, 90, 123]);
  assert.equal(r.preamble, 8);
});

test('IQ format converter roundtrip is lossless', () => {
  const r = iqconvert.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.maxErr, 0);
  assert.equal(r.samples, 100);
});

test('ACARS 2400-baud frame decode recovers message with valid CRC', () => {
  const r = acars.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.frames.length, 1);
  assert.equal(r.frames[0].crcOk, true);
  assert.equal(r.frames[0].text, 'ACARS TEST MESSAGE');
});

test('RDS DBPSK decode recovers PI and PS from synthetic group', () => {
  const r = rds.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.pi, '0x1234');
  assert.equal(r.ps, 'ABCD');
});

test('FIR windowed-sinc lowpass has flat passband and deep stopband', () => {
  const r = firdesign.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.taps, 65);
  assert.ok(r.passDb > -3, `pass=${r.passDb}`);
  assert.ok(r.stopDb < -30, `stop=${r.stopDb}`);
  assert.equal(r.coefficients.length, 65);
});

test('AIS FSK decode recovers MMSI and position with valid CRC', () => {
  const r = ais.selftest();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].crcOk, true);
  assert.equal(r.messages[0].mmsi, '123456789');
  assert.ok(Math.abs(r.messages[0].latitude - 31.2304) < 0.001);
});

test('APRS position decoder handles southern hemisphere', () => {
  const r = aprs.selftestSouth();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.got.lat < 0 && r.got.lon > 0);
});
