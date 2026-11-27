// orchestrator.js - One-click GNSS spoof state machine:
//   idle -> ephemeris -> generating -> transmitting -> (loop) -> stopping -> idle
'use strict';
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const ephemeris = require('./ephemeris');
const geodesy = require('./geodesy');
const { Transmitter } = require('./transmitter');
const { TOOLS } = require('./devices');

const CACHE = path.join(__dirname, '..', '..', 'cache');
const DYNAMIC_MAX_SEC = 300;   // gps-sdr-sim dynamic mode limit
const STATIC_MAX_SEC = 86400;

function nowUtcStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())},${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

class Orchestrator {
  constructor({ log = () => {}, emit = () => {} } = {}) {
    this.log = log;
    this.emit = emit;
    this.state = 'idle';
    this.tx = new Transmitter({ log: this.log.bind(this), onState: (s) => this.emit('tx-state', s) });
    this.current = null;   // { iqFile, motionFile, params, startedAt }
  }

  _setState(s) {
    this.state = s;
    this.emit('state', { state: s, at: Date.now() });
  }

  status() {
    return {
      state: this.state,
      running: this.state === 'transmitting',
      current: this.current && {
        iqFile: this.current.iqFile,
        iqSize: fs.existsSync(this.current.iqFile) ? fs.statSync(this.current.iqFile).size : 0,
        mode: this.current.params.mode,
        startedAt: this.current.startedAt,
        restarts: this.tx.restartCount,
      },
    };
  }

  /**
   * params:
   * { mode:'static'|'track', lat, lon, alt,
   *   waypoints:[{lat,lon,alt,speedKmh}],
   *   durationSec=120, attenuation=-60, bandwidthMhz=3.0, loop=true,
   *   tool='pluto', sampleRateHz=2600000, keepIq=false,
   *   simTimeUtc='YYYY/MM/DD,hh:mm:ss' (optional; pins the simulated GPS time,
   *   needed when the ephemeris file's valid window is not "now") }
   */
  _abortIfStopRequested() {
    // stop() was called while start() was suspended inside an await
    // (ephemeris download / IQ generation). TX must not start; clean up
    // and hand the final 'idle' transition back to the UI.
    if (!this._stopRequested) return false;
    this._stopRequested = false;
    this.log('[orch] stopped before TX started — aborting mission');
    this._setState('idle');
    return true;
  }

  async start(params = {}) {
    if (this.state !== 'idle' && this.state !== 'error') {
      return { ok: false, error: `cannot start in state ${this.state}` };
    }
    const p = {
      mode: 'static',
      durationSec: 120,
      attenuation: -60,
      bandwidthMhz: 3.0,
      loop: true,
      tool: 'pluto',
      sampleRateHz: 2600000,
      keepIq: false,
      simTimeUtc: null,
      ...params,
    };
    try {
      fs.mkdirSync(CACHE, { recursive: true });

      // ---- 1. ephemeris (RINEX 2 for gps-sdr-sim) ----
      this._setState('ephemeris');
      const nav = await ephemeris.getRinex2Nav(new Date(), { log: this.log.bind(this) });
      this.log(`[orch] ephemeris ready: ${path.basename(nav.file)} (${nav.count} epochs, ${nav.source})`);
      if (this._abortIfStopRequested()) return { ok: false, stopped: true };

      // ---- 2. generate IQ ----
      this._setState('generating');
      const startTs = Date.now();
      const tStr = p.simTimeUtc || nowUtcStr();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const iqFile = path.join(CACHE, `forge_${stamp}.bin`);
      let motionFile = null;
      let duration = p.durationSec;

      const baseArgs = ['-e', nav.file, '-t', tStr, '-T', tStr, '-o', iqFile, '-s', String(p.sampleRateHz), '-b', '16', '-v'];
      let locDesc;
      if (p.mode === 'track') {
        if (!p.waypoints || p.waypoints.length < 2) throw new Error('track mode needs >= 2 waypoints');
        const cap = Math.min(p.durationSec > 0 ? p.durationSec : DYNAMIC_MAX_SEC, DYNAMIC_MAX_SEC);
        const { lines, durationSec } = geodesy.buildMotionLines(p.waypoints, 10);
        duration = Math.min(durationSec, DYNAMIC_MAX_SEC);
        // truncate lines to 10 Hz * duration
        const maxLines = Math.floor(duration * 10);
        const used = lines.slice(0, maxLines + 1);
        motionFile = path.join(CACHE, `forge_${stamp}.motion`);
        fs.writeFileSync(motionFile, used.join('\n') + '\n');
        this.log(`[orch] motion file: ${used.length} pts, ${duration.toFixed(1)}s`);
        locDesc = `track(${p.waypoints.length} wps, ${duration.toFixed(0)}s)`;
        await this._runGpsSim(baseArgs.concat(['-x', motionFile, '-d', String(duration)]));
      } else {
        if (p.lat == null || p.lon == null) throw new Error('static mode needs lat/lon');
        duration = Math.min(p.durationSec, STATIC_MAX_SEC);
        locDesc = `static ${p.lat.toFixed(5)},${p.lon.toFixed(5)},${p.alt ?? 0}m`;
        await this._runGpsSim(baseArgs.concat(['-l', `${p.lat},${p.lon},${p.alt ?? 0}`, '-d', String(duration)]));
      }

      if (!fs.existsSync(iqFile)) throw new Error('gps-sdr-sim produced no output file');
      const iqSize = fs.statSync(iqFile).size;
      const genMs = Date.now() - startTs;
      const sats = this._lastSatCount; // filled by _runGpsSim via -v parsing
      this.log(`[orch] IQ ready: ${path.basename(iqFile)} ${(iqSize / 1e6).toFixed(1)} MB, ${locDesc}, gen ${genMs} ms`);
      this.emit('generated', { iqFile, size: iqSize, durationSec: duration, sats });

      // stop() may have landed while we were inside the await above:
      // drop the generated file and abort before touching the transmitter.
      if (this._abortIfStopRequested()) {
        for (const f of [iqFile, motionFile]) {
          if (f && fs.existsSync(f)) { try { fs.unlinkSync(f); } catch {} }
        }
        return { ok: false, stopped: true };
      }

      // ---- 3. transmit ----
      this._setState('transmitting');
      this.current = { iqFile, motionFile, params: p, startedAt: Date.now(), duration };
      const r = this.tx.start({
        tool: p.tool,
        iqFile,
        attenuation: p.attenuation,
        bandwidthMhz: p.bandwidthMhz,
        loop: p.loop,
        uri: 'usb:',
        plutoplayerExe: TOOLS.plutoplayer,
        hackrfExe: p.hackrfExe || null,
      });
      if (!r.ok) { this._setState('error'); return { ok: false, error: r.error }; }
      this.emit('started', { ...this.status().current });
      return { ok: true, state: 'transmitting' };
    } catch (e) {
      this._setState('error');
      this.log(`[orch] ERROR: ${e.message}`);
      this._cleanup();
      return { ok: false, error: e.message };
    }
  }

  _runGpsSim(args) {
    const log = this.log.bind(this);
    return new Promise((resolve, reject) => {
      log(`[orch] gps-sdr-sim ${args.join(' ')}`);
      execFile(TOOLS.gpsSim, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60 * 1000 }, (err, stdout, stderr) => {
        const out = (stdout || '') + '\n' + (stderr || '');
        const lines = out.split('\n');
        // parse sat count from -v table: lines like "PRN  el  az  range  doppler"
        const satSet = new Set();
        for (const l of lines) {
          const m = l.match(/^\s*(\d{2})\s+[\d.]+\s+[\d.]+\s+[\d.]+\s+[-\d.]+/);
          if (m) satSet.add(m[1]);
        }
        this._lastSatCount = satSet.size || null;
        // keep a few informative lines
        const head = lines.filter((l) => l.trim()).slice(0, 6).join(' | ');
        log(`[orch] gps-sdr-sim done: ${head.slice(0, 300)}`);
        if (err) reject(new Error(`gps-sdr-sim failed: ${err.message}`));
        else resolve();
      });
    });
  }

  async stop({ keepIq = false } = {}) {
    if (this.state === 'idle') return { ok: true, already: true };
    if (this.state === 'stopping') return { ok: true, already: true };
    if (this.state === 'ephemeris' || this.state === 'generating') {
      // TX not started yet: start() is suspended inside an await and will
      // finish the transition to 'idle' itself (see _abortIfStopRequested).
      this._stopRequested = true;
      this._setState('stopping');
      return { ok: true, deferred: true };
    }
    this._setState('stopping');
    this.tx.stop();
    await new Promise((r) => setTimeout(r, 600));
    if (!keepIq && this.current) this._cleanup();
    this._setState('idle');
    return { ok: true };
  }

  _cleanup() {
    if (!this.current) return;
    for (const f of [this.current.iqFile, this.current.motionFile]) {
      if (f && fs.existsSync(f)) { try { fs.unlinkSync(f); } catch {} }
    }
    this.current = null;
  }
}

module.exports = { Orchestrator, nowUtcStr };
