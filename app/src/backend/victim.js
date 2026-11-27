// victim.js - Monitor the victim GPS receiver (u-blox M8) over serial, parse NMEA.
'use strict';
const { SerialPort } = require('serialport');

function nmeaLat(s) {
  // NMEA lat: DDMM.mmmm (2-digit minutes + decimal)
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(\d{2})(\.\d+)?$/);
  if (!m) return null;
  return parseInt(m[1], 10) + parseFloat(m[2] + (m[3] || '')) / 60;
}
function nmeaLon(s) {
  // NMEA lon: DDDMM.mmmm (2-digit minutes + decimal)
  if (!s) return null;
  const m = s.match(/^(\d{1,3})(\d{2})(\.\d+)?$/);
  if (!m) return null;
  return parseInt(m[1], 10) + parseFloat(m[2] + (m[3] || '')) / 60;
}

class VictimMonitor {
  constructor({ onSentence = () => {}, onFix = () => {}, onState = () => {} } = {}) {
    this.onSentence = onSentence;
    this.onFix = onFix;
    this.onState = onState;
    this.port = null;
    this.open_ = false;
    this._buf = '';
  }

  _state() { this.onState({ open: this.open_, port: this.port?.path || null }); }

  open(portPath, baud = 9600) {
    return new Promise((resolve) => {
      if (this.open_) return resolve({ ok: true, already: true });
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      let port;
      try {
        port = new SerialPort({ path: portPath, baudRate: baud });
      } catch (e) { return done({ ok: false, error: e.message }); }
      port.on('open', () => {
        this.port = port; this.open_ = true; this._buf = '';
        this._state();
        done({ ok: true });
      });
      port.on('data', (d) => this._onData(d));
      // resolve on error/close too — otherwise a failed open (e.g. EBUSY race with
      // the scan probe) hangs the promise forever and the UI never gets feedback.
      port.on('error', (e) => {
        if (this.open_) { this.open_ = false; this.port = null; }
        this._state();
        done({ ok: false, error: e.message });
      });
      port.on('close', () => {
        this.open_ = false; this.port = null; this._state();
        done({ ok: false, error: 'port closed before open completed' });
      });
    });
  }

  _onData(d) {
    this._buf += d.toString('binary');
    // process complete sentences
    let idx;
    while ((idx = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, idx).replace(/\r/g, '').trim();
      this._buf = this._buf.slice(idx + 1);
      if (line.startsWith('$') && line.length > 6) this._handle(line);
    }
    if (this._buf.length > 8000) this._buf = this._buf.slice(-2000);
  }

  _handle(line) {
    this.onSentence(line);
    const star = line.lastIndexOf('*');
    const body = star > 0 ? line.slice(0, star) : line;
    const fields = body.split(',');
    const type = fields[0];
    if (type === '$GPGGA' || type === '$GLGGA' || type === '$GNGGA') {
      const lat = nmeaLat(fields[2]);
      const lon = nmeaLon(fields[4]);
      const ns = fields[3], ew = fields[5];
      const fix = parseInt(fields[6], 10) || 0;
      const sats = parseInt(fields[7], 10) || 0;
      const alt = fields[9] ? parseFloat(fields[9]) : null;
      if (lat != null && lon != null) {
        this.onFix({
          type, fix, sats, alt,
          lat: ns === 'S' ? -lat : lat,
          lon: ew === 'W' ? -lon : lon,
          hdop: fields[8] ? parseFloat(fields[8]) : null,
          time: fields[1],
        });
      }
    } else if (type === '$GPRMC' || type === '$GNRMC') {
      const status = fields[1];
      const lat = nmeaLat(fields[2]);
      const lon = nmeaLon(fields[4]);
      if (status === 'A' && lat != null && lon != null) {
        this.onFix({
          type, status,
          lat: fields[3] === 'S' ? -lat : lat,
          lon: fields[5] === 'W' ? -lon : lon,
          speedKnots: fields[6] ? parseFloat(fields[6]) : null,
          heading: fields[7] ? parseFloat(fields[7]) : null,
          date: fields[8],
        });
      }
    }
  }

  // Send a raw NMEA command (e.g. $PUBXCONFIG) to the receiver.
  // Appends CRLF; used to enable GSV/GSA output for spoof diagnosis.
  send(text) {
    return new Promise((res) => {
      if (!this.open_ || !this.port) return res({ ok: false, error: 'port not open' });
      const msg = String(text).replace(/\r?\n?$/, '') + '\r\n';
      try {
        this.port.write(msg, (err) =>
          res(err ? { ok: false, error: err.message } : { ok: true, bytes: Buffer.byteLength(msg) }));
      } catch (e) { res({ ok: false, error: e.message }); }
    });
  }

  close() {
    this.open_ = false;
    const p = this.port; this.port = null;
    this._state();
    return new Promise((res) => { if (p) { try { p.close(() => res({ ok: true })); setTimeout(() => res({ ok: true }), 1000); } catch { res({ ok: true }); } } else res({ ok: true }); });
  }
}

module.exports = { VictimMonitor, nmeaLat, nmeaLon };
