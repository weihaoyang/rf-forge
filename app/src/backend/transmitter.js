// transmitter.js - Manage the IQ -> RF process (plutoplayer primary, hackrf_transfer fallback).
// plutoplayer does NOT loop the file (runs to EOF), so for continuous TX we restart it.
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

class Transmitter {
  constructor({ log = () => {}, onState = () => {} } = {}) {
    this.log = log;
    this.onState = onState;
    this.proc = null;
    this.running = false;
    this.stopping = false;
    this.loop = true;
    this.cfg = null;
    this.restartCount = 0;
    this._restartTimer = null;
  }

  _emitState() { this.onState({ running: this.running, stopping: this.stopping, tool: this.cfg?.tool, restartCount: this.restartCount }); }

  _spawn() {
    const c = this.cfg;
    let args, cwd, exe;
    if (c.tool === 'hackrf') {
      exe = c.hackrfExe;
      args = [
        '-t', c.iqFile,
        '-f', String(c.freqHz || 1575420000),
        '-r', String(c.sampleRateHz || 2600000),
        '-g', String(c.hackrfGain ?? 8),
        '-a', String(c.hackrfAmp ?? 17),
        '-d', c.hackrfDevice || '',
      ];
      if (c.loop) args.push('--loop');
      cwd = path.dirname(exe);
    } else {
      // plutoplayer
      exe = c.plutoplayerExe;
      args = [
        '-t', c.iqFile,
        '-u', c.uri || 'usb:',
        '-a', String(c.attenuation ?? -60),
        '-b', String(c.bandwidthMhz ?? 3.0),
      ];
      cwd = path.dirname(exe);
    }
    this.log(`[tx] spawn: ${path.basename(exe)} ${args.join(' ')}`);
    this.proc = spawn(exe, args, { cwd, windowsHide: true });
    this.proc.stdout.on('data', (d) => this.log('[tx] ' + d.toString().trimEnd()));
    this.proc.stderr.on('data', (d) => this.log('[tx!] ' + d.toString().trimEnd()));
    this.proc.on('error', (e) => { this.log(`[tx] spawn error: ${e.message}`); this._maybeRestart(); });
    this.proc.on('close', (code) => {
      this.proc = null;
      this.log(`[tx] process exited (code=${code})`);
      this._maybeRestart();
    });
  }

  _maybeRestart() {
    if (this.stopping || !this.running) return;
    if (!this.cfg?.loop) {
      this.running = false;
      this._emitState();
      return;
    }
    this.restartCount++;
    this._emitState();
    this.log(`[tx] looping: restarting in 400ms (restart #${this.restartCount})`);
    this._restartTimer = setTimeout(() => { if (this.running && !this.stopping) this._spawn(); }, 400);
  }

  /**
   * Start transmitting. cfg:
   * { tool:'pluto'|'hackrf', iqFile, attenuation, bandwidthMhz, uri, loop,
   *   plutoplayerExe, hackrfExe, hackrfGain, hackrfAmp, hackrfDevice, freqHz, sampleRateHz }
   */
  start(cfg) {
    if (this.running) return { ok: false, error: 'already running' };
    if (!fs.existsSync(cfg.iqFile)) return { ok: false, error: `IQ file not found: ${cfg.iqFile}` };
    const exe = cfg.tool === 'hackrf' ? cfg.hackrfExe : cfg.plutoplayerExe;
    if (!exe || !fs.existsSync(exe)) return { ok: false, error: `transmitter exe not found: ${exe}` };
    this.cfg = { ...cfg };
    this.loop = cfg.loop !== false;
    this.stopping = false;
    this.running = true;
    this.restartCount = 0;
    this._emitState();
    this._spawn();
    return { ok: true };
  }

  stop() {
    if (!this.running && !this.stopping) return { ok: false, error: 'not running' };
    this.stopping = true;
    this.running = false;
    this._emitState();
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = null; }
    const p = this.proc;
    if (p) {
      this.log('[tx] stopping...');
      // plutoplayer/hackrf respond to SIGINT; on Windows spawn kill() is TerminateProcess.
      try { p.kill(); } catch {}
      // safety net
      setTimeout(() => { if (this.proc === p) { try { p.kill('SIGKILL'); } catch {} } }, 2500);
    } else {
      this.log('[tx] stop requested (no active process between restarts)');
    }
    return { ok: true };
  }
}

module.exports = { Transmitter };
