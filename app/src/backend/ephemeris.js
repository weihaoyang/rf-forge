// ephemeris.js - GPS ephemeris: RINEX 2/3 NAV parsers + NOAA/BKG/CDDIS downloaders
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CACHE_DIR = path.join(__dirname, '..', '..', 'cache');
const CACHE_FILE = path.join(CACHE_DIR, 'nav.rnx');
const CACHE_META = path.join(CACHE_DIR, 'nav.meta.json');

function doyOf(date) {
  return Math.floor((date - new Date(date.getUTCFullYear(), 0, 0)) / 86400000);
}

const BKG_BASE = 'https://igs.bkg.bund.de/root_%Y/brdc/brdc%j%3dr.rnx';
// BKG daily GPS+GLO RINEX3 nav files are ~brdcDDDEY.rnx (D=DOY, Y=year last digit)
function bkgUrlForDate(date) {
  const doy = Math.floor((date - new Date(date.getUTCFullYear(), 0, 0)) / 86400000);
  const y = date.getUTCFullYear();
  const j = String(y).slice(-1);
  const name = `brdc${String(doy).padStart(3, '0')}${j}d.rnx`;
  return { url: `https://igs.bkg.bund.de/root_${y}/brdc/${name}`, name };
}
function igsUrlForDate(date) {
  const y = date.getUTCFullYear();
  const doy = Math.floor((date - new Date(y, 0, 0)) / 86400000);
  const name = `brdc${String(doy).padStart(3, '0')}${String(y)}d.rnx`;
  // IGS mirror (CDDIS)
  return { url: `https://cddis.gsfc.nasa.gov/arch/${y}/${String(doy).padStart(3, '0')}/rnx/${name}`, name };
}

// NOAA CORS S3 — proven RINEX 2.11 rapid ephemeris (gzip), what gps-sdr-sim needs.
// Pattern: https://noaa-cors-pds.s3.amazonaws.com/rinex/{year}/{doy}/brdc{doy}0.{yy}n.gz
function noaaRinex2ForDate(date) {
  const y = date.getUTCFullYear();
  const doy = doyOf(date);
  const yy = String(y).slice(-2);
  const name = `brdc${String(doy).padStart(3, '0')}0.${yy}n`;
  return {
    url: `https://noaa-cors-pds.s3.amazonaws.com/rinex/${y}/${String(doy).padStart(3, '0')}/${name}.gz`,
    name,
    file: path.join(CACHE_DIR, name),   // decompressed RINEX 2.11
  };
}

/**
 * Ensure a cached, decompressed RINEX 2.11 NAV file suitable for gps-sdr-sim.
 * Tries NOAA CORS S3 (primary, RINEX 2). Returns { file, count, source, ageH }.
 * `date` defaults to today (UTC). Rapid ephemeris for today may not exist yet
 * late at night, so callers may pass an earlier date; we try `date` then date-1.
 */
async function getRinex2Nav(date = new Date(), { force = false, log = () => {} } = {}) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const candidates = [date, new Date(date.getTime() - 86400000)];
  for (const d of candidates) {
    const { url, name, file } = noaaRinex2ForDate(d);
    const metaFile = file + '.meta.json';
    if (!force && fs.existsSync(file) && fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const ageH = (Date.now() - meta.fetchedAt) / 3600000;
      if (ageH < 20) {
        log(`Using cached RINEX 2 nav ${name} (${ageH.toFixed(1)}h old, ${meta.count} eph)`);
        return { file, count: meta.count, source: 'NOAA-CORS', ageH, name };
      }
    }
    log(`Downloading NOAA CORS RINEX 2 ${name}...`);
    try {
      const r = await httpGet(url);
      if (r.status !== 200 || r.body.length < 200) {
        // 403/404 => rapid file for this day not published yet; try previous day
        log(`  NOAA HTTP ${r.status} for ${name}; trying previous day`);
        continue;
      }
      let data = r.body;
      if (data.slice(0, 2).toString('hex') === '1f8b') data = zlib.gunzipSync(data);
      const text = data.toString('binary');
      if (!text.includes('END OF HEADER')) { log('  Not a RINEX file (no END OF HEADER); trying previous day'); continue; }
      const count = countRinex2Epochs(text);
      if (count < 3) { log(`  Only ${count} RINEX 2 epochs; trying previous day`); continue; }
      fs.writeFileSync(file, data);
      fs.writeFileSync(metaFile, JSON.stringify({ fetchedAt: Date.now(), count, source: 'NOAA-CORS', url }, null, 2));
      log(`  Got ${count} RINEX 2 epochs from NOAA CORS -> ${path.basename(file)}`);
      return { file, count, source: 'NOAA-CORS', ageH: 0, name };
    } catch (e) {
      log(`  NOAA download error: ${e.message}; trying previous day`);
    }
  }
  // Fallback: newest local RINEX 2 file still works with the -T time shift.
  const local = newestLocalRinex2();
  if (local) {
    log(`  Falling back to local ephemeris ${local.name} (${local.count} epochs, ${local.ageH.toFixed(1)} h old; usable via -T shift)`);
    return local;
  }
  throw new Error('No RINEX 2 ephemeris available (NOAA CORS S3 failed for today and yesterday, no local cache)');
}

/** HTTP GET with a hard timeout that also covers DNS/connect (AbortSignal). */
async function httpGet(url, timeoutMs = 45000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'GNSSForge/1.0' },
    });
    const body = Buffer.from(await r.arrayBuffer());
    return { status: r.status, body };
  } catch (e) {
    throw new Error(e && e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : (e && e.message) || String(e));
  } finally {
    clearTimeout(t);
  }
}

/**
 * Download RINEX 3 NAV for a date. Tries BKG then CDDIS.
 * Returns { ephemerides, source, date }
 */
async function downloadEphemerides(date = new Date(), { force = false, log = () => {} } = {}) {
  if (!force && fs.existsSync(CACHE_FILE) && fs.existsSync(CACHE_META)) {
    const meta = JSON.parse(fs.readFileSync(CACHE_META, 'utf8'));
    const ageH = (Date.now() - meta.fetchedAt) / 3600000;
    if (ageH < 20) {
      log(`Using cached ephemeris (${ageH.toFixed(1)}h old, ${meta.count} sats)`);
      return parseRinex(fs.readFileSync(CACHE_FILE, 'binary'));
    }
  }
  const { url, name } = bkgUrlForDate(date);
  log(`Downloading ${name} from BKG...`);
  let body, source = 'BKG';
  try {
    const r = await httpGet(url);
    if (r.status !== 200 || r.body.length < 1000) throw new Error(`HTTP ${r.status}`);
    body = r.body;
  } catch (e) {
    const igs = igsUrlForDate(date);
    log(`BKG failed (${e.message}), trying CDDIS...`);
    const r = await httpGet(igs.url);
    if (r.status !== 200 || r.body.length < 1000) throw new Error(`CDDIS HTTP ${r.status}`);
    body = r.body; source = 'CDDIS';
  }
  const eph = parseRinex(body.toString('binary'));
  if (eph.length === 0) throw new Error('Parsed 0 ephemerides');
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(CACHE_FILE, body);
  fs.writeFileSync(CACHE_META, JSON.stringify({ fetchedAt: Date.now(), count: eph.length, source, name }, null, 2));
  log(`Got ${eph.length} ephemerides from ${source}`);
  return eph;
}

/**
 * Parse RINEX 3 NAV (also tolerates RINEX 2). Returns array of ephemeris objects:
 * { prn, tof, af0, af1, af2, e, crs, dn, m0, eop, cic, crc, cus, cip, eci,
 *   toe, fitInterval, valid, iode, l2, svAcc, svHealth, tgd, ura, week, daySec }
 */
function parseRinex(text) {
  const lines = text.split(/\r?\n/);
  const eph = [];
  let version = 3;
  let headerEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].slice(60, 80).includes('END OF HEADER')) { headerEnd = i + 1; break; }
    if (lines[i].slice(0, 4).includes('VERSION')) {
      version = parseFloat(lines[i].slice(3, 8));
    }
  }
  const dataLines = lines.slice(headerEnd);
  for (let li = 0; li < dataLines.length; li++) {
    const L = dataLines[li];
    if (L.length < 80) continue;
    const sys = L.slice(0, 1).trim();
    const prn = parseInt(L.slice(1, 3), 10);
    if (isNaN(prn) || prn < 1 || prn > 32) continue;
    if (sys !== 'G' && sys !== 'G' && L.slice(0,1) !== 'G') {
      // RINEX2 has no system char in col 0; assume GPS
    }
    // Read 3 continuation lines
    const L1 = L, L2 = dataLines[li + 1] || '', L3 = dataLines[li + 2] || '';
    if (L2.length < 80 || L3.length < 80) continue;
    li += 2;
    const r = (s, a, b) => parseFloat(s.slice(a, b).trim() || '0');
    const i = (s, a, b) => parseInt(s.slice(a, b).trim() || '0', 10);

    // RINEX 3 layout:
    // L1: year(3) month(2) day(2) hr(2) min(2) sec(8)  IODE(5) ...
    const year = i(L1, 4, 7);
    const month = i(L1, 7, 9);
    const day = i(L1, 9, 11);
    const hr = i(L1, 11, 13);
    const min = i(L1, 13, 15);
    const secStr = L1.slice(15, 23);
    const sec = parseFloat(secStr.trim() || '0');
    const iode = i(L1, 24, 29);
    const crs = r(L1, 30, 41);
    del = r(L1, 41, 52);
    const dn = r(L1, 52, 63);
    const m0 = r(L1, 63, 74);
    const eop = r(L1, 74, 80);

    const e = r(L2, 3, 14);
    const cic = r(L2, 14, 25);
    const toc = parseRinexTime(L2, 25, 41);
    const crc = r(L2, 41, 52);
    const cus = r(L2, 52, 63);
    const toe = parseRinexTime(L2, 63, 79);
    const cip = r(L2, 79, 80).toString() + (L3.slice(0, 3).trim());
    const cipVal = parseFloat(cip) || 0;

    const eci = r(L3, 3, 14);
    const af2 = r(L3, 14, 25);
    const af1 = r(L3, 25, 36);
    const af0 = r(L3, 36, 47);
    const tgd = r(L3, 47, 58);
    const ura = i(L3, 58, 60);
    const l2 = i(L3, 60, 62);
    const svAcc = i(L3, 62, 74) / 65536.0;
    const svHealth = i(L3, 74, 80);
    const week = i(L3, 79, 81) + 1024; // RINEX 2-digit week (needs resolution)

    // week resolution: RINEX3 gives 2-digit GPS week. Compute actual week.
    const epochDate = Date.UTC(year, month - 1, day, hr, min, sec);
    const gpWeek = gpsWeekOfDate(epochDate);
    // pick the gpWeek such that gpWeek % 1024 == week (within 2 years)
    let w = gpWeek;
    const rem = week % 1024;
    while (w % 1024 !== rem) w++;
    if (Math.abs(w - gpWeek) > 52) w = w - 1024;

    const daySec = hr * 3600 + min * 60 + sec;
    eph.push({
      prn, tof: daySec,
      af0, af1, af2,
      e, crs, dn, m0, eop,
      cic, crc, cus, cip: cipVal, eci,
      toe, toc,
      iode, l2, svAcc, svHealth, tgd, ura,
      week: w, daySec,
      valid: (svHealth & 3) === 0 && (ura <= 8),
    });
  }
  // week number: convert daySec to GPS time of week
  return eph;
}

/**
 * Count RINEX 2 NAV epoch lines. Epoch line: SV(1-2 digits) + yy + mo + d + h
 * + mi + s, space-separated; NOAA's compact layout pads minutes ("22  0"), so
 * match with flexible whitespace instead of fixed columns (fixed-column
 * slice(2,4) misreads the year and counted 0 on valid files).
 */
function countRinex2Epochs(text) {
  const lines = text.split(/\r?\n/);
  let headerEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].slice(60, 80).includes('END OF HEADER')) { headerEnd = i + 1; break; }
  }
  const re = /^\s*\d{1,2}\s+\d{2}\s+\d{2}\s+\d{2}\s+\d{2}\s+\s?\d\s+\d/;
  let count = 0;
  for (let i = headerEnd; i < lines.length; i++) {
    if (re.test(lines[i])) count++;
  }
  return count;
}

/**
 * Newest local RINEX 2 nav file in the cache dir (brdc*.n, or brdc*.n.gz which
 * is decompressed on the fly). Returns { file, count, source, ageH, name } or
 * null. A file a few days old is still usable: gps-sdr-sim -T shifts all
 * TOC/TOE to the scenario time.
 */
function newestLocalRinex2() {
  let entries = [];
  try { entries = fs.readdirSync(CACHE_DIR); } catch { return null; }
  let best = null;
  for (const f of entries) {
    const m = f.match(/^brdc\d{3}\d\.\d{2}n(\.gz)?$/);
    if (!m) continue;
    const full = path.join(CACHE_DIR, f);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!best || st.mtimeMs > best.mtimeMs) best = { full, mtimeMs: st.mtimeMs };
  }
  if (!best) return null;
  const isGz = best.full.endsWith('.gz');
  let data;
  try { data = fs.readFileSync(best.full); } catch { return null; }
  if (isGz) {
    if (data.slice(0, 2).toString('hex') !== '1f8b') return null;
    const out = best.full.slice(0, -3); // strip .gz
    data = zlib.gunzipSync(data);
    fs.writeFileSync(out, data);
    best.full = out;
  }
  const text = data.toString('binary');
  if (!text.includes('END OF HEADER')) return null;
  const count = countRinex2Epochs(text);
  if (count < 3) return null;
  const name = path.basename(best.full);
  return { file: best.full, count, source: 'local-cache', ageH: (Date.now() - best.mtimeMs) / 3600000, name };
}

function parseRinexTime(s, a, b) {
  const t = s.slice(a, b).trim();
  if (!t || t.includes('D')) return 0;
  const parts = t.split(':').map(parseFloat);
  if (parts.length !== 3 || parts.some(isNaN)) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/** GPS week number of a JS timestamp (ms since 1970-01-01 UTC) */
function gpsWeekOfDate(ms) {
  const gpsEpoch = Date.UTC(1980, 0, 6); // 1980-01-06
  const leap = 18; // GPS-UTC leap seconds (2026)
  const sec = (ms - gpsEpoch) / 1000 + leap;
  return Math.floor(sec / 604800);
}

/**
 * Pick the best ephemeris set for a GPS time (week, daySec).
 * Returns { sats: Map<prn, eph> }
 */
function selectSats(ephemerides, gpWeek, gpDaySec) {
  const sats = new Map();
  for (const e of ephemerides) {
    if (!e.valid) continue;
    // ephemeris valid if |gpT - toe| < 4h (fit interval 4h typical)
    let dt = Math.abs(gpDaySec - e.toc);
    if (dt > 43200) dt = 86400 - dt; // wrap day
    if (dt > 14400) continue; // 4h window
    // prefer most recent
    const prev = sats.get(e.prn);
    if (!prev) { sats.set(e.prn, e); continue; }
    const dtPrev = Math.abs(gpDaySec - prev.toc);
    if (dt < dtPrev) sats.set(e.prn, e);
  }
  return sats;
}

module.exports = {
  downloadEphemerides, parseRinex, selectSats, gpsWeekOfDate,
  getRinex2Nav, countRinex2Epochs, noaaRinex2ForDate, newestLocalRinex2,
  CACHE_DIR, CACHE_FILE, bkgUrlForDate,
};
