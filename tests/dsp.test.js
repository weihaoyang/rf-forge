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
