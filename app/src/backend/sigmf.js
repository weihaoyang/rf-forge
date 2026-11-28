// sigmf.js - SigMF v1.0.0 read/write for the IQ replay library.
// A SigMF recording is two files: <name>.sigmf-meta (JSON) + <name>.sigmf-data (raw IQ).
// Our library stores int16 interleaved I/Q (cf32-compatible on disk as ci16_le).
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
const VERSION = '1.0.0';

function safe(name) { return path.basename(String(name || '')); }

function list() {
  try {
    return fs.readdirSync(DIR).filter((f) => f.endsWith('.sigmf-meta')).map((f) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
        const dataName = f.replace(/\.sigmf-meta$/, '.sigmf-data');
        const dataPath = path.join(DIR, dataName);
        return {
          name: f,
          datatype: m.global && m.global['core:datatype'],
          sampleRate: m.global && m.global['core:sample_rate'],
          frequency: m.captures && m.captures[0] && m.captures[0]['core:frequency'],
          description: m.global && m.global['core:description'],
          bytes: fs.existsSync(dataPath) ? fs.statSync(dataPath).size : 0,
          hasData: fs.existsSync(dataPath),
        };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  } catch { return []; }
}

// Export an existing IQ file in our library to SigMF.
function exportIQ(name) {
  const base = safe(name).replace(/\.(iq|sigmf-data|sigmf-meta)$/, '');
  const src = path.join(DIR, base + '.iq');
  if (!fs.existsSync(src)) return { ok: false, error: '源 IQ 文件不存在: ' + base + '.iq' };

  let meta = {};
  const jsonPath = path.join(DIR, base + '.json');
  if (fs.existsSync(jsonPath)) {
    try { meta = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch {}
  }
  const rate = Number(meta.rate) || 2600000;
  const freq = Number(meta.freq) || 0;

  const sigmf = {
    global: {
      'core:datatype': 'ci16_le',
      'core:sample_rate': rate,
      'core:version': VERSION,
      'core:description': meta.kind ? `RF Forge generated ${meta.kind}` : 'RF Forge IQ recording',
      'core:author': 'RF Forge',
      'rf_forge:source_file': base + '.iq',
    },
    captures: [{
      'core:sample_start': 0,
      'core:frequency': freq,
      'core:datetime': meta.createdAt || new Date().toISOString(),
    }],
    annotations: [],
  };

  const metaPath = path.join(DIR, base + '.sigmf-meta');
  const dataPath = path.join(DIR, base + '.sigmf-data');
  fs.writeFileSync(metaPath, JSON.stringify(sigmf, null, 2));
  fs.copyFileSync(src, dataPath);
  return {
    ok: true, name: base + '.sigmf-meta', data: base + '.sigmf-data',
    sampleRate: rate, frequency: freq, bytes: fs.statSync(dataPath).size,
  };
}

function readMeta(name) {
  const base = safe(name).replace(/\.sigmf-meta$/, '');
  const metaPath = path.join(DIR, base + '.sigmf-meta');
  if (!fs.existsSync(metaPath)) return { ok: false, error: 'SigMF metadata 不存在' };
  try {
    const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const dataPath = path.join(DIR, base + '.sigmf-data');
    const g = m.global || {};
    const c = (m.captures && m.captures[0]) || {};
    return {
      ok: true, name: base + '.sigmf-meta',
      datatype: g['core:datatype'], sampleRate: g['core:sample_rate'],
      version: g['core:version'], description: g['core:description'], author: g['core:author'],
      frequency: c['core:frequency'], datetime: c['core:datetime'],
      bytes: fs.existsSync(dataPath) ? fs.statSync(dataPath).size : 0,
      hasData: fs.existsSync(dataPath),
      annotations: (m.annotations || []).length,
    };
  } catch (e) { return { ok: false, error: '解析失败: ' + e.message }; }
}

// Verifies format correctness end-to-end without any SDR hardware.
function selftest() {
  const name = '_sigmf_selftest_.iq';
  const jsonName = name.replace(/\.iq$/, '.json');
  const iqPath = path.join(DIR, name);
  const jsonPath = path.join(DIR, jsonName);
  const metaPath = path.join(DIR, '_sigmf_selftest_.sigmf-meta');
  const dataPath = path.join(DIR, '_sigmf_selftest_.sigmf-data');
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const buf = Buffer.alloc(64 * 4);
    for (let i = 0; i < 64; i++) { buf.writeInt16LE(i, i * 4); buf.writeInt16LE(-i, i * 4 + 2); }
    fs.writeFileSync(iqPath, buf);
    fs.writeFileSync(jsonPath, JSON.stringify({ rate: 2400000, freq: 433920000, createdAt: '2026-01-01T00:00:00.000Z' }));
    const ex = exportIQ(name);
    if (!ex.ok) return { ok: false, error: 'export: ' + ex.error };
    const rd = readMeta(ex.name);
    if (!rd.ok) return { ok: false, error: 'read: ' + rd.error };
    const pass = rd.sampleRate === 2400000 && rd.frequency === 433920000 && rd.datatype === 'ci16_le' && rd.hasData && rd.bytes === buf.length;
    return { ok: pass, expectedRate: 2400000, gotRate: rd.sampleRate, expectedBytes: buf.length, gotBytes: rd.bytes, datatype: rd.datatype, frequency: rd.frequency };
  } finally {
    for (const f of [iqPath, jsonPath, metaPath, dataPath]) { try { fs.rmSync(f, { force: true }); } catch {} }
  }
}

module.exports = { list, exportIQ, readMeta, selftest };
