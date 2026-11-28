// devices.js - Detect connected hardware: victim GPS (serial NMEA) + PlutoSDR TX tooling.
'use strict';
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { SerialPort } = require('serialport');

// all paths are repo/sibling-relative; override individually via RF_FORGE_* env vars
const ROOT = path.join(__dirname, '..', '..', '..');
const PLUTO = path.join(ROOT, '..', 'pluto');
const TOOLS = {
  gpsSim: process.env.RF_FORGE_GPS_SIM || path.join(PLUTO, 'gps-sdr-sim', 'gps-sdr-sim.exe'),
  plutoplayer: process.env.RF_FORGE_PLUTOPLAYER || path.join(PLUTO, 'gps-sdr-sim', 'player', 'plutoplayer.exe'),
  iioInfo: process.env.RF_FORGE_IIO_INFO || path.join(ROOT, 'tools', 'libiio-win', 'Windows-VS-2022-x64', 'Release', 'iio_info.exe'),
  hackrfDir: process.env.RF_FORGE_HACKRF_DIR || path.join(ROOT, 'tools', 'hackrf'),
};

function exists(p) { try { return !!p && fs.existsSync(p); } catch { return false; } }

function findHackrf() {
  if (!exists(TOOLS.hackrfDir)) return null;
  const cands = ['hackrf_transfer.exe'];
  for (const f of cands) {
    const p = path.join(TOOLS.hackrfDir, f);
    if (exists(p)) return p;
  }
  return null;
}

/** pnputil status of the Pluto IIO interface (MI_05). Returns { present, iioOk, problem }. */
function plutoIioStatus() {
  return new Promise((resolve) => {
    // /connected: only report a device that is PHYSICALLY attached right now.
    // Without it, pnputil returns the PnP-database entry even after the cable
    // is unplugged — the UI then shows "已连接" while libiio fails with
    // "Bad URI: 'usb:'" and the whole mission is RF silence (2026-11-26 run).
    const args = ['/enum-devices', '/connected', '/deviceid', 'USB\\VID_0456&PID_B673&MI_05'];
    execFile('pnputil', args, { encoding: 'utf8', windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      const out = (stdout || '') + (stderr || '');
      // pnputil on this box is localized (Chinese); match the instance id + a "Problem"/"问题" line.
      const present = /MI_05/i.test(out);
      let iioOk = false, problem = null;
      // Status OK: no "Problem:"/"问题" with a code near the MI_05 block.
      const blocks = out.split(/(?=\\实例 ID:|Instance ID:)/i);
      for (const b of blocks) {
        if (/MI_05/i.test(b)) {
          const pm = b.match(/Problem:\s*(\d+)|问题:\s*(\d+)/i);
          if (pm) {
            problem = (pm[1] || pm[2]);
            iioOk = false;
          } else {
            // pnputil output is GBK on this localized box; matching Chinese
            // status words fails after UTF-8 decoding. Locale-proof rule:
            // device block present + no Problem code => interface is OK.
            iioOk = true;
          }
        }
      }
      resolve({ present, iioOk, problem });
    });
  });
}

/**
 * List all connected serial ports.
 */
async function listSerialPorts() {
  try {
    const ports = await SerialPort.list();
    return ports.map((p) => ({
      path: p.path,
      manufacturer: p.manufacturer || '',
      serialNumber: p.serialNumber || '',
      usbVendorId: p.usbVendorId || null,
      usbProductId: p.usbProductId || null,
    }));
  } catch (e) {
    return { error: e.message, ports: [] };
  }
}

/**
 * Probe a serial port for NMEA GPS output (victim receiver detection).
 * Opens at the given baud, reads for ~1.5s, returns { isGps, sample, sentences }.
 */
function probeVictimPort(portPath, baud = 9600) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; try { port.close(); } catch {} resolve(r); } };
    let buf = '';
    let port;
    try {
      port = new SerialPort({ path: portPath, baudRate: baud });
    } catch (e) { return done({ isGps: false, error: e.message }); }
    const timer = setTimeout(() => done({ isGps: buf.includes('$'), sample: buf.slice(0, 400), sentences: splitNmea(buf) }), 1600);
    port.on('data', (d) => { buf += d.toString('binary'); if (buf.length > 4000) { clearTimeout(timer); done({ isGps: buf.includes('$'), sample: buf.slice(0, 400), sentences: splitNmea(buf) }); } });
    port.on('error', (e) => { clearTimeout(timer); done({ isGps: false, error: e.message }); });
  });
}

function splitNmea(buf) {
  return buf.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('$') && s.length > 6);
}

/**
 * Full device scan. Returns:
 * {
 *   serialPorts: [{path, manufacturer, ...}],
 *   pluto: { present, iioOk, problem, tools: {gpsSim, plutoplayer, iioInfo, hackrf} },
 *   victimCandidate: portPath | null,
 * }
 */
async function scanDevices() {
  const serial = await listSerialPorts();
  const ports = Array.isArray(serial) ? serial : serial.ports;
  const iio = await plutoIioStatus();
  const pluto = {
    present: iio.present,
    iioOk: iio.iioOk,
    problem: iio.problem,
    tools: {
      gpsSim: exists(TOOLS.gpsSim) ? TOOLS.gpsSim : null,
      plutoplayer: exists(TOOLS.plutoplayer) ? TOOLS.plutoplayer : null,
      iioInfo: exists(TOOLS.iioInfo) ? TOOLS.iioInfo : null,
      hackrf: findHackrf(),
    },
  };
  // victim candidate: prefer a port that already emits NMEA; else a u-blox
  // adapter (VID 1546); never the Pluto console (COM6) or the Pluto USB (VID 0456).
  let victimCandidate = null;
  const isPluto = (p) => (p.path && /COM6/i.test(p.path)) || p.usbVendorId === 0x0456;
  const nonPluto = ports.filter((p) => !isPluto(p));
  for (const p of nonPluto) {
    const probe = await probeVictimPort(p.path, 9600);
    if (probe.isGps) { victimCandidate = p.path; break; }
  }
  if (!victimCandidate) {
    const ubx = nonPluto.find((p) => p.usbVendorId === 0x1546);
    if (ubx) victimCandidate = ubx.path;
  }
  return { serialPorts: ports, pluto, victimCandidate };
}

module.exports = { scanDevices, listSerialPorts, probeVictimPort, plutoIioStatus, TOOLS, findHackrf, exists };
