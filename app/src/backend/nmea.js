// nmea.js - NMEA 0183 generator for a spoofed receiver position
// Emits the standard u-blox M8 sentence set at the chosen rate.
'use strict';

function pad2(n) { return String(n).padStart(2, '0'); }
function pad3(n) { return String(n).padStart(3, '0'); }

function latToNMEA(lat) {
  const hemi = lat >= 0 ? 'N' : 'S';
  const d = Math.abs(lat);
  const deg = Math.floor(d);
  const min = (d - deg) * 60;
  return { val: `${pad2(deg)}${min.toFixed(5).padStart(7, '0')}`, hemi };
}
function lonToNMEA(lon) {
  const hemi = lon >= 0 ? 'E' : 'W';
  const d = Math.abs(lon);
  const deg = Math.floor(d);
  const min = (d - deg) * 60;
  return { val: `${pad3(deg)}${min.toFixed(5).padStart(7, '0')}`, hemi };
}
function utcToTime(date) {
  return `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}`;
}
function checksum(sentence) {
  let cs = 0;
  for (let i = 1; i < sentence.length - 1; i++) cs ^= sentence.charCodeAt(i);
  return cs.toString(16).toUpperCase().padStart(2, '0');
}
function frame(body) {
  return `$${body}*.${checksum(body)}`.replace('.*.', '*');
}
// frame: build $BODY*XX
function make(body) {
  let cs = 0;
  for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i);
  return `$${body}*${cs.toString(16).toUpperCase().padStart(2, '0')}`;
}

/**
 * Generate one NMEA frame-set for a spoofed position.
 * @param {object} p { lat, lon, alt, heading, speedKmh, time (Date), fix, sats }
 * @param {object} cfg { hz, pdop, hdop, vdop, hdop2, numSats }
 */
function generateFrameSet(p, cfg) {
  const hz = cfg.hz || 1;
  const out = [];
  const t = utcToTime(p.time);
  const dateStr = `${pad2(p.time.getUTCDate())}${pad2(p.time.getUTCMonth() + 1)}${String(p.time.getUTCFullYear()).slice(2)}`;
  const lat = latToNMEA(p.lat), lon = lonToNMEA(p.lon);
  const fix = p.fix ?? 3;
  const numSats = cfg.numSats ?? 8;
  const pdop = (cfg.pdop ?? 1.2).toFixed(1);
  const hdop = (cfg.hdop ?? 0.8).toFixed(1);
  const vdop = (cfg.vdop ?? 1.4).toFixed(1);
  const alt = (p.alt ?? 0).toFixed(1);
  const speedKnots = ((p.speedKmh ?? 0) / 1.852).toFixed(1);
  const headingStr = ((p.heading ?? 0) % 360).toFixed(1).padStart(4, '0');

  // GGA
  {
    const body = `GPGGA,${t},${lat.val},${lat.hemi},${lon.val},${lon.hemi},${fix},${pad2(numSats)},${pdop},${alt},M,46.1,M,,`;
    out.push(make(body));
  }
  // RMC
  {
    const status = fix > 0 ? 'A' : 'V';
    const body = `GPRMC,${t},${status},${lat.val},${lat.hemi},${lon.val},${lon.hemi},${speedKnots},${headingStr},${dateStr},,A`;
    out.push(make(body));
  }
  // GSA
  {
    const sats = [];
    for (let i = 1; i <= numSats && i <= 12; i++) sats.push(pad2(i));
    const body = `GPGSA,A,3,${sats.join(',')},,,,,${pdop},${hdop},${vdop}`;
    out.push(make(body));
  }
  // VTG
  {
    const body = `GPVTG,${headingStr},T,,M,${speedKnots},N,${((p.speedKmh ?? 0) * 0.514444).toFixed(1)},K,A`;
    out.push(make(body));
  }
  // ZDA
  {
    const body = `GPZDA,${t},${pad2(p.time.getUTCDate())},${pad2(p.time.getUTCMonth() + 1)},${String(p.time.getUTCFullYear()).slice(2)},00,00`;
    out.push(make(body));
  }
  // GNS (multi-GNSS)
  {
    const body = `PGNNS,${t},${lat.val},${lat.hemi},${lon.val},${lon.hemi},${fix},${pad2(numSats)},${pdop},${alt},M,46.1,M,,A`;
    out.push(make(body));
  }
  return out;
}

module.exports = { generateFrameSet, make, latToNMEA, lonToNMEA, utcToTime };
