// gps_sim.js - Pure Node.js port of gps-sdr-sim (GPS L1 C/A baseband simulator).
// Ported line-by-line from F:/pluto/gps-sdr-sim/gpssim.c so the app has a
// self-contained IQ engine (the exe path remains the primary one).
'use strict';
const fs = require('fs');
const { sinTable512, cosTable512, antPatDb } = require('./gps_sim_tables');

// ============================== Constants (gpssim.h) ==============================
const PI = Math.PI;
const D2R = PI / 180.0;
const R2D = 180.0 / PI;
const MAX_SAT = 32;
const MAX_CHAN = 16;
const N_SBF = 5;
const N_DWRD_SBF = 10;
const N_DWRD = (N_SBF + 1) * N_DWRD_SBF; // 60-word ring buffer
const CA_SEQ_LEN = 1023;
const SECONDS_IN_WEEK = 604800.0;
const SECONDS_IN_HALF_WEEK = 302400.0;
const SECONDS_IN_DAY = 86400.0;
const SECONDS_IN_HOUR = 3600.0;
const POW2_M5 = 0.03125;
const POW2_M19 = 1.907348632812500e-6;
const POW2_M29 = 1.862645149230957e-9;
const POW2_M31 = 4.656612873077393e-10;
const POW2_M33 = 1.164153218269348e-10;
const POW2_M43 = 1.136868377216160e-13;
const POW2_M55 = 2.775557561562891e-17;
const POW2_M50 = 8.881784197001252e-016;
const POW2_M30 = 9.313225746154785e-010;
const POW2_M27 = 7.450580596923828e-009;
const POW2_M24 = 5.960464477539063e-008;
const OMEGA_EARTH = 7.2921151467e-5;
const SPEED_OF_LIGHT = 2.99792458e8;
const LAMBDA_L1 = 0.190293672798365;
const CODE_FREQ = 1.023e6;
const CARR_TO_CODE = 1.0 / 1540.0;
const WGS84_RADIUS = 6378137.0;
const WGS84_ECCENTRICITY = 0.08181919084262149; // sqrt of first-eccentricity-squared
const GM_EARTH = 3.986005e14;

// ============================== GPS time ==============================
// Port of date2gps (gpssim.c:179). Input = UTC wall time; returns {week, sec}.
function date2gps(y, mo, d, hh, mi, ss) {
  const doy = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const ye = y - 1980;
  let lpdays = Math.floor(ye / 4) + 1;
  if ((ye % 4) === 0 && mo <= 2) lpdays--;
  const de = ye * 365 + doy[mo - 1] + d + lpdays - 6;
  return { week: Math.floor(de / 7), sec: (de % 7) * SECONDS_IN_DAY + hh * 3600 + mi * 60 + ss };
}

// Port of subGpsTime (gpssim.c:789).
function subGpsTime(g1, g0) {
  let dt = g1.sec - g0.sec;
  dt += (g1.week - g0.week) * SECONDS_IN_WEEK;
  return dt;
}

// Port of incGpsTime (gpssim.c:800).
function incGpsTime(g0, dt) {
  const g = { week: g0.week, sec: g0.sec + dt };
  g.sec = Math.round(g.sec * 1000.0) / 1000.0;
  while (g.sec >= SECONDS_IN_WEEK) { g.sec -= SECONDS_IN_WEEK; g.week++; }
  while (g.sec < 0.0) { g.sec += SECONDS_IN_WEEK; g.week--; }
  return g;
}

// ============================== Geodesy (gpssim.c:227-372) ==============================
function xyz2llh(xyz) {
  const a = WGS84_RADIUS, e = WGS84_ECCENTRICITY;
  const eps = 1.0e-3;
  const e2 = e * e;
  if (Math.sqrt(xyz[0] * xyz[0] + xyz[1] * xyz[1] + xyz[2] * xyz[2]) < eps)
    return [0.0, 0.0, -a];
  const x = xyz[0], y = xyz[1], z = xyz[2];
  const rho2 = x * x + y * y;
  let dz = e2 * z;
  for (;;) {
    const zdz = z + dz;
    const nh = Math.sqrt(rho2 + zdz * zdz);
    const slat = zdz / nh;
    const n = a / Math.sqrt(1.0 - e2 * slat * slat);
    const dz_new = n * e2 * slat;
    if (Math.abs(dz - dz_new) < eps) { dz = dz_new; break; }
    dz = dz_new;
  }
  const zdz = z + dz;
  const nh = Math.sqrt(rho2 + zdz * zdz);
  const slat = zdz / nh;
  const n = a / Math.sqrt(1.0 - e2 * slat * slat);
  return [Math.atan2(zdz, Math.sqrt(rho2)), Math.atan2(y, x), nh - n];
}

function llh2xyz(llh) {
  const a = WGS84_RADIUS, e = WGS84_ECCENTRICITY;
  const e2 = e * e;
  const clat = Math.cos(llh[0]), slat = Math.sin(llh[0]);
  const clon = Math.cos(llh[1]), slon = Math.sin(llh[1]);
  const d = e * slat;
  const n = a / Math.sqrt(1.0 - d * d);
  const nph = n + llh[2];
  const tmp = nph * clat;
  return [tmp * clon, tmp * slon, ((1.0 - e2) * n + llh[2]) * slat];
}

function ltcmat(llh) {
  const slat = Math.sin(llh[0]), clat = Math.cos(llh[0]);
  const slon = Math.sin(llh[1]), clon = Math.cos(llh[1]);
  return [
    [-slat * clon, -slat * slon, clat],
    [-slon, clon, 0.0],
    [clat * clon, clat * slon, slat],
  ];
}

function ecef2neu(xyz, t) {
  return [
    t[0][0] * xyz[0] + t[0][1] * xyz[1] + t[0][2] * xyz[2],
    t[1][0] * xyz[0] + t[1][1] * xyz[1] + t[1][2] * xyz[2],
    t[2][0] * xyz[0] + t[2][1] * xyz[1] + t[2][2] * xyz[2],
  ];
}

function neu2azel(neu) {
  let az = Math.atan2(neu[1], neu[0]);
  if (az < 0.0) az += 2.0 * PI;
  const ne = Math.sqrt(neu[0] * neu[0] + neu[1] * neu[1]);
  return [az, Math.atan2(neu[2], ne)];
}

// ============================== C/A code (gpssim.c:134) ==============================
const CA_DELAY = [
  5, 6, 7, 8, 17, 18, 139, 140, 141, 251,
  252, 254, 255, 256, 257, 258, 469, 470, 471, 472,
  473, 474, 509, 512, 513, 514, 515, 516, 859, 860,
  861, 862];

// Returns Int8Array(1023) of 0/1, exactly as codegen() in gpssim.c.
function codegen(prn) {
  const ca = new Int8Array(CA_SEQ_LEN);
  const g1 = new Int8Array(CA_SEQ_LEN), g2 = new Int8Array(CA_SEQ_LEN);
  const r1 = new Int8Array(10), r2 = new Int8Array(10);
  for (let i = 0; i < 10; i++) { r1[i] = -1; r2[i] = -1; }
  for (let i = 0; i < CA_SEQ_LEN; i++) {
    g1[i] = r1[9];
    g2[i] = r2[9];
    const c1 = r1[2] * r1[9];
    const c2 = r2[1] * r2[2] * r2[5] * r2[7] * r2[8] * r2[9];
    for (let j = 9; j > 0; j--) { r1[j] = r1[j - 1]; r2[j] = r2[j - 1]; }
    r1[0] = c1;
    r2[0] = c2;
  }
  let j = CA_SEQ_LEN - CA_DELAY[prn - 1];
  for (let i = 0; i < CA_SEQ_LEN; i++, j++)
    ca[i] = (1 - g1[i] * g2[j % CA_SEQ_LEN]) / 2;
  return ca;
}

// ============================== RINEX 2 NAV parser ==============================
// Port of readRinexNavAll (gpssim.c:828). NOAA CORS S3 brdc files are RINEX 2.11
// with 8 data lines per SV epoch (layout confirmed against brdc3180.26n):
//  L1: sv[0:2] yr[3:5] mo[6:8] d[9:11] h[12:14] mi[15:17] s[18:22] af0[22:41] af1[41:60] af2[60:79]
//  L2: iode[3:22] crs[22:41] deltan[41:60] m0[60:79]
//  L3: cuc[3:22] ecc[22:41] cus[41:60] sqrta[60:79]
//  L4: toe.sec[3:22] cic[22:41] omg0[41:60] cis[60:79]
//  L5: inc0[3:22] crc[22:41] aop[41:60] omgdot[60:79]
//  L6: idot[3:22] codeL2[22:41] toe.week[41:60]
//  L7: svhlth[22:41] tgd[41:60] iodc[60:79]
//  L8: (skip)
function rf(L, a, b) {
  const s = L.slice(a, b).trim().replace(/D/gi, 'E');
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : 0.0;
}
function ri(L, a, b) {
  const v = parseInt(L.slice(a, b).trim(), 10);
  return Number.isFinite(v) ? v : 0;
}

function parseRinex2(text) {
  const lines = text.split(/\r?\n/);
  const iono = {
    alpha0: 0, alpha1: 0, alpha2: 0, alpha3: 0,
    beta0: 0, beta1: 0, beta2: 0, beta3: 0,
    A0: 0, A1: 0, tot: 0, wnt: 0, dtls: 0,
    wnlsf: 1929 % 256, dn: 7, dtlsf: 18, leapen: false,
    vflg: false, enable: true,
  };
  let flags = 0, headerEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (L.length < 73) continue;
    const label = L.slice(60);
    if (label.indexOf('END OF HEADER') >= 0) { headerEnd = i + 1; break; }
    if (label.indexOf('ION ALPHA') === 0) {
      iono.alpha0 = rf(L, 2, 14); iono.alpha1 = rf(L, 14, 26);
      iono.alpha2 = rf(L, 26, 38); iono.alpha3 = rf(L, 38, 50);
      flags |= 0x1;
    } else if (label.indexOf('ION BETA') === 0) {
      iono.beta0 = rf(L, 2, 14); iono.beta1 = rf(L, 14, 26);
      iono.beta2 = rf(L, 26, 38); iono.beta3 = rf(L, 38, 50);
      flags |= 0x2;
    } else if (label.indexOf('DELTA-UTC') === 0) {
      iono.A0 = rf(L, 3, 22); iono.A1 = rf(L, 22, 41);
      iono.tot = ri(L, 41, 50); iono.wnt = ri(L, 50, 59);
      if (iono.tot % 4096 === 0) flags |= 0x4;
    } else if (label.indexOf('LEAP SECONDS') === 0) {
      iono.dtls = ri(L, 0, 6);
      flags |= 0x8;
    }
  }
  iono.vflg = (flags === 0xF);

  // Ephemeris blocks: 8 lines each, grouped into hourly sets like the C code.
  const sets = [];
  let cur = null, g0 = { week: -1, sec: 0 };
  let i = headerEnd;
  // NOTE: minutes can be space-padded (e.g. "22  0") so use \s?\d for the minute tens.
  const recRE = /^\s*\d{1,2}\s+\d{2}\s+\d{2}\s+\d{2}\s+\d{2}\s+\s?\d\s+\d/;
  while (i + 8 <= lines.length) {
    const L1 = lines[i];
    if (!recRE.test(L1)) { i++; continue; }
    const sv = ri(L1, 0, 2);
    if (sv < 1 || sv > 32) { i++; continue; }
    const yr = ri(L1, 3, 5) + 2000, mo = ri(L1, 6, 8), d = ri(L1, 9, 11);
    const hh = ri(L1, 12, 14), mi = ri(L1, 15, 17);
    const eph = {
      sv, vflg: 0,
      af0: rf(L1, 22, 41), af1: rf(L1, 41, 60), af2: rf(L1, 60, 79),
    };
    eph.toc = date2gps(yr, mo, d, hh, mi, rf(L1, 18, 22));
    const L2 = lines[i + 1], L3 = lines[i + 2], L4 = lines[i + 3];
    const L5 = lines[i + 4], L6 = lines[i + 5], L7 = lines[i + 6];
    eph.iode = Math.trunc(rf(L2, 3, 22));
    eph.crs = rf(L2, 22, 41);
    eph.deltan = rf(L2, 41, 60);
    eph.m0 = rf(L2, 60, 79);
    eph.cuc = rf(L3, 3, 22);
    eph.ecc = rf(L3, 22, 41);
    eph.cus = rf(L3, 41, 60);
    eph.sqrta = rf(L3, 60, 79);
    eph.toe = { week: 0, sec: rf(L4, 3, 22) };
    eph.cic = rf(L4, 22, 41);
    eph.omg0 = rf(L4, 41, 60);
    eph.cis = rf(L4, 60, 79);
    eph.inc0 = rf(L5, 3, 22);
    eph.crc = rf(L5, 22, 41);
    eph.aop = rf(L5, 41, 60);
    eph.omgdot = rf(L5, 60, 79);
    eph.idot = rf(L6, 3, 22);
    eph.codeL2 = Math.trunc(rf(L6, 22, 41));
    eph.toe.week = Math.trunc(rf(L6, 41, 60));
    eph.svhlth = Math.trunc(rf(L7, 22, 41));
    if (eph.svhlth > 0 && eph.svhlth < 32) eph.svhlth += 32; // Set MSB to 1
    eph.tgd = rf(L7, 41, 60);
    eph.iodc = Math.trunc(rf(L7, 60, 79));
    i += 8;

    // Grouping into sets (port of the dt>1h logic in readRinexNavAll)
    if (!cur) {
      cur = new Array(MAX_SAT).fill(null);
      g0 = eph.toc;
      sets.push(cur);
    }
    if (subGpsTime(eph.toc, g0) > SECONDS_IN_HOUR) {
      cur = new Array(MAX_SAT).fill(null);
      g0 = eph.toc;
      sets.push(cur);
    }
    cur[sv - 1] = eph;

    // Working variables (gpssim.c:1165-1171)
    eph.A = eph.sqrta * eph.sqrta;
    eph.n = Math.sqrt(GM_EARTH / (eph.A * eph.A * eph.A)) + eph.deltan;
    eph.sq1e2 = Math.sqrt(1.0 - eph.ecc * eph.ecc);
    eph.omgkdot = eph.omgdot - OMEGA_EARTH;
    eph.vflg = 1;
  }
  return { sets, iono };
}

// ============================== Satellite position (gpssim.c:381) ==============================
function satpos(eph, g, pos, vel, clk) {
  let tk = g.sec - eph.toe.sec;
  if (tk > SECONDS_IN_HALF_WEEK) tk -= SECONDS_IN_WEEK;
  else if (tk < -SECONDS_IN_HALF_WEEK) tk += SECONDS_IN_WEEK;

  const mk = eph.m0 + eph.n * tk;
  let ek = mk, ekold = ek + 1.0;
  let OneMinusecosE = 0;
  while (Math.abs(ek - ekold) > 1.0E-14) {
    ekold = ek;
    OneMinusecosE = 1.0 - eph.ecc * Math.cos(ekold);
    ek = ek + (mk - ekold + eph.ecc * Math.sin(ekold)) / OneMinusecosE;
  }

  const sek = Math.sin(ek), cek = Math.cos(ek);
  const ekdot = eph.n / OneMinusecosE;
  const relativistic = -4.442807633E-10 * eph.ecc * eph.sqrta * sek;
  const pk = Math.atan2(eph.sq1e2 * sek, cek - eph.ecc) + eph.aop;
  const pkdot = eph.sq1e2 * ekdot / OneMinusecosE;
  const s2pk = Math.sin(2.0 * pk), c2pk = Math.cos(2.0 * pk);
  const uk = pk + eph.cus * s2pk + eph.cuc * c2pk;
  const suk = Math.sin(uk), cuk = Math.cos(uk);
  const ukdot = pkdot * (1.0 + 2.0 * (eph.cus * c2pk - eph.cuc * s2pk));
  const rk = eph.A * OneMinusecosE + eph.crc * c2pk + eph.crs * s2pk;
  const rkdot = eph.A * eph.ecc * sek * ekdot + 2.0 * pkdot * (eph.crs * c2pk - eph.crc * s2pk);
  const ik = eph.inc0 + eph.idot * tk + eph.cic * c2pk + eph.cis * s2pk;
  const sik = Math.sin(ik), cik = Math.cos(ik);
  const ikdot = eph.idot + 2.0 * pkdot * (eph.cis * c2pk - eph.cic * s2pk);
  const xpk = rk * cuk, ypk = rk * suk;
  const xpkdot = rkdot * cuk - ypk * ukdot;
  const ypkdot = rkdot * suk + xpk * ukdot;
  const ok = eph.omg0 + tk * eph.omgkdot - OMEGA_EARTH * eph.toe.sec;
  const sok = Math.sin(ok), cok = Math.cos(ok);

  pos[0] = xpk * cok - ypk * cik * sok;
  pos[1] = xpk * sok + ypk * cik * cok;
  pos[2] = ypk * sik;

  const tmp = ypkdot * cik - ypk * sik * ikdot;
  vel[0] = -eph.omgkdot * pos[1] + xpkdot * cok - tmp * sok;
  vel[1] = eph.omgkdot * pos[0] + xpkdot * sok + tmp * cok;
  vel[2] = ypk * cik * ikdot + ypkdot * sik;

  tk = g.sec - eph.toc.sec;
  if (tk > SECONDS_IN_HALF_WEEK) tk -= SECONDS_IN_WEEK;
  else if (tk < -SECONDS_IN_HALF_WEEK) tk += SECONDS_IN_WEEK;
  clk[0] = eph.af0 + tk * (eph.af1 + tk * eph.af2) + relativistic - eph.tgd;
  clk[1] = eph.af1 + 2.0 * tk * eph.af2;
}

// ============================== Ionosphere (gpssim.c:1182) ==============================
function ionosphericDelay(ionoutc, g, llh, azel) {
  if (!ionoutc.enable) return 0.0;
  const E = azel[1] / PI;
  const phi_u = llh[0] / PI, lam_u = llh[1] / PI;
  const F = 1.0 + 16.0 * Math.pow(0.53 - E, 3.0);
  if (!ionoutc.vflg) return F * 5.0e-9 * SPEED_OF_LIGHT;

  let psi = 0.0137 / (E + 0.11) - 0.022;
  let phi_i = phi_u + psi * Math.cos(azel[0]);
  if (phi_i > 0.416) phi_i = 0.416;
  else if (phi_i < -0.416) phi_i = -0.416;
  const lam_i = lam_u + psi * Math.sin(azel[0]) / Math.cos(phi_i * PI);
  const phi_m = phi_i + 0.064 * Math.cos((lam_i - 1.617) * PI);
  const phi_m2 = phi_m * phi_m, phi_m3 = phi_m2 * phi_m;
  let AMP = ionoutc.alpha0 + ionoutc.alpha1 * phi_m + ionoutc.alpha2 * phi_m2 + ionoutc.alpha3 * phi_m3;
  if (AMP < 0.0) AMP = 0.0;
  let PER = ionoutc.beta0 + ionoutc.beta1 * phi_m + ionoutc.beta2 * phi_m2 + ionoutc.beta3 * phi_m3;
  if (PER < 72000.0) PER = 72000.0;
  let t = SECONDS_IN_DAY / 2.0 * lam_i + g.sec;
  while (t >= SECONDS_IN_DAY) t -= SECONDS_IN_DAY;
  while (t < 0) t += SECONDS_IN_DAY;
  const X = 2.0 * PI * (t - 50400.0) / PER;
  if (Math.abs(X) < 1.57) {
    const X2 = X * X, X4 = X2 * X2;
    return F * (5.0e-9 + AMP * (1.0 - X2 / 2.0 + X4 / 24.0)) * SPEED_OF_LIGHT;
  }
  return F * 5.0e-9 * SPEED_OF_LIGHT;
}

// ============================== Range (gpssim.c:1265) ==============================
function computeRange(eph, ionoutc, g, xyz) {
  const pos = [0, 0, 0], vel = [0, 0, 0], clk = [0, 0];
  satpos(eph, g, pos, vel, clk);
  let los = [pos[0] - xyz[0], pos[1] - xyz[1], pos[2] - xyz[2]];
  let tau = Math.sqrt(los[0] * los[0] + los[1] * los[1] + los[2] * los[2]) / SPEED_OF_LIGHT;
  pos[0] -= vel[0] * tau;
  pos[1] -= vel[1] * tau;
  pos[2] -= vel[2] * tau;
  const xrot = pos[0] + pos[1] * OMEGA_EARTH * tau;
  const yrot = pos[1] - pos[0] * OMEGA_EARTH * tau;
  pos[0] = xrot;
  pos[1] = yrot;
  los = [pos[0] - xyz[0], pos[1] - xyz[1], pos[2] - xyz[2]];
  const range = Math.sqrt(los[0] * los[0] + los[1] * los[1] + los[2] * los[2]);
  const rho = { d: range, range: range - SPEED_OF_LIGHT * clk[0], rate: 0, g, azel: [0, 0], iono_delay: 0 };
  rho.rate = (vel[0] * los[0] + vel[1] * los[1] + vel[2] * los[2]) / range;
  const llh = xyz2llh(xyz);
  const tmat = ltcmat(llh);
  const neu = ecef2neu(los, tmat);
  rho.azel = neu2azel(neu);
  rho.iono_delay = ionosphericDelay(ionoutc, g, llh, rho.azel);
  rho.range += rho.iono_delay;
  return rho;
}

// ============================== Navigation message ==============================
// Port of countBits (gpssim.c:681).
function countBits(v) {
  let c = v >>> 0;
  const S = [1, 2, 4, 8, 16];
  const B = [0x55555555, 0x33333333, 0x0F0F0F0F, 0x00FF00FF, 0x0000FFFF];
  c = (((c >>> S[0]) & B[0]) + (c & B[0])) >>> 0;
  c = (((c >>> S[1]) & B[1]) + (c & B[1])) >>> 0;
  c = (((c >>> S[2]) & B[2]) + (c & B[2])) >>> 0;
  c = (((c >>> S[3]) & B[3]) + (c & B[3])) >>> 0;
  c = (((c >>> S[4]) & B[4]) + (c & B[4])) >>> 0;
  return c;
}

// Port of computeChecksum (gpssim.c:703).
// source: bits 31-30 = prev word D29*,D30*; bits 29-6 = d1..d24; bits 5-0 empty.
// returns 30-bit word with D25..D30 parity in bits 5..0.
function computeChecksum(source, nib) {
  const bmask = [0x3B1F3480, 0x1D8F9A40, 0x2EC7CD00, 0x1763E680, 0x2BB1F340, 0x0B7A89C0];
  let d = (source >>> 0) & 0x3FFFFFC0;
  const D29 = (source >>> 31) & 1;
  const D30 = (source >>> 30) & 1;
  if (nib) { // Non-information bearing bits for word 2 and 10
    if ((D30 + countBits(bmask[4] & d)) % 2) d ^= (1 << 6);
    if ((D29 + countBits(bmask[5] & d)) % 2) d ^= (1 << 7);
  }
  let D = d;
  if (D30) D ^= 0x3FFFFFC0;
  D |= ((D29 + countBits(bmask[0] & d)) % 2) << 5;
  D |= ((D30 + countBits(bmask[1] & d)) % 2) << 4;
  D |= ((D29 + countBits(bmask[2] & d)) % 2) << 3;
  D |= ((D30 + countBits(bmask[3] & d)) % 2) << 2;
  D |= ((D30 + countBits(bmask[4] & d)) % 2) << 1;
  D |= ((D29 + countBits(bmask[5] & d)) % 2);
  D &= 0x3FFFFFFF;
  return D;
}

// Port of eph2sbf (gpssim.c:492). sbf = [5][10] 30-bit subframe words.
function eph2sbf(eph, ionoutc, sbf) {
  let urn;
  // The C code computes ura from svhlth via a lookup (0/1/2/4/8/16/32/64 bits);
  // gpssim uses ura = 0UL when svhlth has MSB... actually: ura is set from svhlth:
  //   if svhlth (MSB set) -> unhealthy -> ura bits; here the C code sets ura=0 unless
  //   the health flag indicates otherwise. We mirror the C default (ura = 0) plus the
  //   documented mapping for the 6 health bits.
  const svhlth = eph.svhlth;
  urn = 0; // reserved bits
  // ura: derived from svhlth per ICD (health bits 1-4 -> URA index)
  let ura = 0;
  if (svhlth & 0x20) ura = 0b0000;
  else if (svhlth & 0x10) ura = 0b0001;
  else if (svhlth & 0x08) ura = 0b0010;
  else if (svhlth & 0x04) ura = 0b0100;
  // (gpssim default: ura stays 0 for healthy; keep simple + matches C which sets ura=0UL)
  ura = 0;

  const dataId = 1;
  const sbf4_page25_svId = 63;
  const sbf5_page25_svId = 51;
  const sbf4_page18_svId = 56;

  // "Transmission" week number (not ephemeris reference) - C sets wn = 0UL here.
  const wn = 0;
  const toe = Math.trunc(eph.toe.sec / 16.0) >>> 0;
  const toc = Math.trunc(eph.toc.sec / 16.0) >>> 0;
  const iode = eph.iode & 0xFF;
  const iodc = eph.iodc & 0xFF;
  const deltan = Math.trunc(eph.deltan / POW2_M43 / PI);
  const cuc = Math.trunc(eph.cuc / POW2_M29);
  const cus = Math.trunc(eph.cus / POW2_M29);
  const cic = Math.trunc(eph.cic / POW2_M29);
  const cis = Math.trunc(eph.cis / POW2_M29);
  const crc = Math.trunc(eph.crc / POW2_M5);
  const crs = Math.trunc(eph.crs / POW2_M5);
  const ecc = Math.trunc(eph.ecc / POW2_M33) >>> 0;
  const sqrta = Math.trunc(eph.sqrta / POW2_M19) >>> 0;
  const m0 = Math.trunc(eph.m0 / POW2_M31 / PI);
  const omg0 = Math.trunc(eph.omg0 / POW2_M31 / PI);
  const inc0 = Math.trunc(eph.inc0 / POW2_M31 / PI);
  const aop = Math.trunc(eph.aop / POW2_M31 / PI);
  const omgdot = Math.trunc(eph.omgdot / POW2_M43 / PI);
  const idot = Math.trunc(eph.idot / POW2_M43 / PI);
  const af0 = Math.trunc(eph.af0 / POW2_M31);
  const af1 = Math.trunc(eph.af1 / POW2_M43);
  const af2 = Math.trunc(eph.af2 / POW2_M55);
  const tgd = Math.trunc(eph.tgd / POW2_M31);

  const wna = (eph.toe.week % 256 + 256) % 256;
  const toa = Math.trunc(eph.toe.sec / 4096.0) >>> 0;

  const alpha0 = Math.round(ionoutc.alpha0 / POW2_M30);
  const alpha1 = Math.round(ionoutc.alpha1 / POW2_M27);
  const alpha2 = Math.round(ionoutc.alpha2 / POW2_M24);
  const alpha3 = Math.round(ionoutc.alpha3 / POW2_M24);
  const beta0 = Math.round(ionoutc.beta0 / 2048.0);
  const beta1 = Math.round(ionoutc.beta1 / 16384.0);
  const beta2 = Math.round(ionoutc.beta2 / 65536.0);
  const beta3 = Math.round(ionoutc.beta3 / 65536.0);
  const A0 = Math.round(ionoutc.A0 / POW2_M30);
  const A1 = Math.round(ionoutc.A1 / POW2_M50);
  const dtls = Math.trunc(ionoutc.dtls);
  const tot = (Math.trunc(ionoutc.tot / 4096)) >>> 0;
  const wnt = ((ionoutc.wnt % 256) + 256) % 256;

  let wnlsf, dn, dtlsf;
  if (ionoutc.leapen) {
    wnlsf = (ionoutc.wnlsf % 256) >>> 0;
    dn = ionoutc.dn;
    dtlsf = ionoutc.dtlsf;
  } else {
    wnlsf = 1929 % 256;
    dn = 7;
    dtlsf = 18;
  }

  // Subframe 1
  sbf[0][0] = (0x8B0000 << 6) >>> 0;
  sbf[0][1] = (0x1 << 8) >>> 0;
  sbf[0][2] = (((wn & 0x3FF) << 20) | ((eph.codeL2 & 0x3) << 18) | ((ura & 0xF) << 14) | ((eph.svhlth & 0x3F) << 8) | (((iodc >> 8) & 0x3) << 6)) >>> 0;
  sbf[0][3] = 0;
  sbf[0][4] = 0;
  sbf[0][5] = 0;
  sbf[0][6] = ((tgd & 0xFF) << 6) >>> 0;
  sbf[0][7] = (((iodc & 0xFF) << 22) | ((toc & 0xFFFF) << 6)) >>> 0;
  sbf[0][8] = (((af2 & 0xFF) << 22) | ((af1 & 0xFFFF) << 6)) >>> 0;
  sbf[0][9] = ((af0 & 0x3FFFFFF) << 8) >>> 0;

  // Subframe 2
  sbf[1][0] = (0x8B0000 << 6) >>> 0;
  sbf[1][1] = (0x2 << 8) >>> 0;
  sbf[1][2] = (((iode & 0xFF) << 22) | ((crs & 0xFFFF) << 6)) >>> 0;
  sbf[1][3] = (((deltan & 0xFFFF) << 14) | (((m0 >> 24) & 0xFF) << 6)) >>> 0;
  sbf[1][4] = ((m0 & 0xFFFFFF) << 6) >>> 0;
  sbf[1][5] = (((cuc & 0xFFFF) << 14) | (((ecc >> 24) & 0xFF) << 6)) >>> 0;
  sbf[1][6] = ((ecc & 0xFFFFFF) << 6) >>> 0;
  sbf[1][7] = (((cus & 0xFFFF) << 14) | (((sqrta >> 24) & 0xFF) << 6)) >>> 0;
  sbf[1][8] = ((sqrta & 0xFFFFFF) << 6) >>> 0;
  sbf[1][9] = ((toe & 0xFFFF) << 14) >>> 0;

  // Subframe 3
  sbf[2][0] = (0x8B0000 << 6) >>> 0;
  sbf[2][1] = (0x3 << 8) >>> 0;
  sbf[2][2] = (((cic & 0xFFFF) << 14) | (((omg0 >> 24) & 0xFF) << 6)) >>> 0;
  sbf[2][3] = ((omg0 & 0xFFFFFF) << 6) >>> 0;
  sbf[2][4] = (((cis & 0xFFFF) << 14) | (((inc0 >> 24) & 0xFF) << 6)) >>> 0;
  sbf[2][5] = ((inc0 & 0xFFFFFF) << 6) >>> 0;
  sbf[2][6] = (((crc & 0xFFFF) << 14) | (((aop >> 24) & 0xFF) << 6)) >>> 0;
  sbf[2][7] = ((aop & 0xFFFFFF) << 6) >>> 0;
  sbf[2][8] = ((omgdot & 0xFFFFFF) << 6) >>> 0;
  sbf[2][9] = (((iode & 0xFF) << 22) | ((idot & 0x3FFF) << 8)) >>> 0;

  // Subframe 4 (page 18 if iono valid, else page 25)
  sbf[3][0] = (0x8B0000 << 6) >>> 0;
  sbf[3][1] = (0x4 << 8) >>> 0;
  if (ionoutc.vflg) {
    sbf[3][2] = ((dataId << 28) | (sbf4_page18_svId << 22) | ((alpha0 & 0xFF) << 14) | ((alpha1 & 0xFF) << 6)) >>> 0;
    sbf[3][3] = (((alpha2 & 0xFF) << 22) | ((alpha3 & 0xFF) << 14) | ((beta0 & 0xFF) << 6)) >>> 0;
    sbf[3][4] = (((beta1 & 0xFF) << 22) | ((beta2 & 0xFF) << 14) | ((beta3 & 0xFF) << 6)) >>> 0;
    sbf[3][5] = ((A1 & 0xFFFFFF) << 6) >>> 0;
    sbf[3][6] = (((A0 >> 8) & 0xFFFFFF) << 6) >>> 0;
    sbf[3][7] = (((A0 & 0xFF) << 22) | ((tot & 0xFF) << 14) | ((wnt & 0xFF) << 6)) >>> 0;
    sbf[3][8] = (((dtls & 0xFF) << 22) | ((wnlsf & 0xFF) << 14) | ((dn & 0xFF) << 6)) >>> 0;
    sbf[3][9] = ((dtlsf & 0xFF) << 22) >>> 0;
  } else {
    sbf[3][2] = ((dataId << 28) | (sbf4_page25_svId << 22)) >>> 0;
    for (let k = 3; k < 10; k++) sbf[3][k] = 0;
  }

  // Subframe 5, page 25
  sbf[4][0] = (0x8B0000 << 6) >>> 0;
  sbf[4][1] = (0x5 << 8) >>> 0;
  sbf[4][2] = ((dataId << 28) | (sbf5_page25_svId << 22) | ((toa & 0xFF) << 14) | ((wna & 0xFF) << 6)) >>> 0;
  for (let k = 3; k < 10; k++) sbf[4][k] = 0;
}

// Port of generateNavMsg (gpssim.c:1522).
// Fills the 60-word ring: dwrd[0..9]=sf5(current), dwrd[10..59]=sf1..sf5(next block).
function generateNavMsg(g, ch, init) {
  const g0 = { week: g.week, sec: (Math.trunc(g.sec + 0.5) / 30) * 30.0 };
  ch.g0 = g0; // Data bit reference time
  const wn = ((g0.week % 1024) + 1024) % 1024;
  let tow = Math.trunc(g0.sec) / 6;
  let prevwrd;
  if (init) { // Initialize subframe 5
    prevwrd = 0;
    for (let iwrd = 0; iwrd < N_DWRD_SBF; iwrd++) {
      let sbfwrd = ch.sbf[4][iwrd] >>> 0;
      if (iwrd === 1) sbfwrd |= (tow & 0x1FFFF) << 13; // TOW into HOW
      sbfwrd |= (prevwrd << 30) & 0xC0000000; // 2 LSBs of previous transmitted word
      const nib = (iwrd === 1 || iwrd === 9) ? 1 : 0;
      ch.dwrd[iwrd] = computeChecksum(sbfwrd, nib);
      prevwrd = ch.dwrd[iwrd];
    }
  } else { // Save subframe 5
    for (let iwrd = 0; iwrd < N_DWRD_SBF; iwrd++) {
      ch.dwrd[iwrd] = ch.dwrd[N_DWRD_SBF * N_SBF + iwrd];
      prevwrd = ch.dwrd[iwrd];
    }
  }
  for (let isbf = 0; isbf < N_SBF; isbf++) {
    tow++;
    for (let iwrd = 0; iwrd < N_DWRD_SBF; iwrd++) {
      let sbfwrd = ch.sbf[isbf][iwrd] >>> 0;
      if (isbf === 0 && iwrd === 2) sbfwrd |= (wn & 0x3FF) << 20; // week into sf1
      if (iwrd === 1) sbfwrd |= (tow & 0x1FFFF) << 13; // TOW into HOW
      sbfwrd |= (prevwrd << 30) & 0xC0000000;
      const nib = (iwrd === 1 || iwrd === 9) ? 1 : 0;
      ch.dwrd[(isbf + 1) * N_DWRD_SBF + iwrd] = computeChecksum(sbfwrd, nib);
      prevwrd = ch.dwrd[(isbf + 1) * N_DWRD_SBF + iwrd];
    }
  }
  return 1;
}

// ============================== Channel allocation ==============================
function newChannel(prn, eph, iono, grx, xyz, elvMask) {
  const ch = {
    prn,
    ca: codegen(prn),
    azel: [0, 0],
    sbf: [[], [], [], [], []],
    dwrd: new Array(N_DWRD).fill(0),
    g0: null,
    rho0: null,
    code_phase: 0, icode: 0, ibit: 0, iword: 0,
    codeCA: 1, dataBit: 1,
    f_carr: 0, f_code: 0,
    carr_phase: 0, carr_phasestep: 0,
    gain: 0,
  };
  for (let s = 0; s < 5; s++) for (let w = 0; w < 10; w++) ch.sbf[s][w] = 0;
  eph2sbf(eph, iono, ch.sbf);
  generateNavMsg(grx, ch, 1);
  ch.rho0 = computeRange(eph, iono, grx, xyz);
  ch.carr_phase = 0; // phase_ini = 0.0 (C: TODO initialize properly)
  return ch;
}

// Port of checkSatVisibility + allocateChannel (gpssim.c:1604/1627).
function allocateChannels(chans, sets, ieph, iono, grx, xyz, allocatedSat) {
  const set = sets[ieph];
  for (let sv = 0; sv < MAX_SAT; sv++) {
    const eph = set[sv];
    if (!eph || eph.vflg !== 1) continue;
    const azel = [0, 0];
    // visibility (elevation > mask)
    const pos = [0, 0, 0], vel = [0, 0, 0], clk = [0, 0];
    satpos(eph, grx, pos, vel, clk);
    const los = [pos[0] - xyz[0], pos[1] - xyz[1], pos[2] - xyz[2]];
    const llh = xyz2llh(xyz);
    const neu = ecef2neu(los, ltcmat(llh));
    const az = neu2azel(neu);
    if (az[1] * R2D <= 0.0) continue; // invisible
    if (allocatedSat[sv] !== -1) continue; // already allocated
    for (let i = 0; i < MAX_CHAN; i++) {
      if (!chans[i]) {
        chans[i] = newChannel(sv + 1, eph, iono, grx, xyz, 0.0);
        allocatedSat[sv] = i;
        break;
      }
    }
  }
}

// ============================== IQ generation (main loop) ==============================
// Port of the baseband signal generation in gpssim.c main() (lines 2224-2459).
// opts: { ephemerisFile, lat, lon, alt, startTime (Date | 'YYYY/MM/DD,hh:mm:ss'),
//         durationSec, sampleRateHz=2600000, outFile, ionospheric=true, log=fn }
function generateIQ(opts) {
  const log = opts.log || (() => {});
  const fs_ = opts.sampleRateHz || 2600000;
  const text = fs.readFileSync(opts.ephemerisFile, 'latin1');
  const { sets, iono } = parseRinex2(text);
  iono.enable = opts.ionospheric !== false;
  if (sets.length === 0) throw new Error('no ephemerides parsed from RINEX file');

  // Start time
  let d;
  if (typeof opts.startTime === 'string') {
    const m = opts.startTime.match(/^(\d{4})\/(\d{2})\/(\d{2}),(\d{2}):(\d{2}):(\d{2})$/);
    if (!m) throw new Error('bad startTime format (want YYYY/MM/DD,hh:mm:ss)');
    d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  } else {
    d = opts.startTime instanceof Date ? opts.startTime : new Date();
  }
  const g0 = date2gps(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
  log(`gps_sim: start ${g0.week}:${Math.round(g0.sec)} sats-in-eph=${countSats(sets[sets.length - 1])}`);

  // User position
  const xyz = llh2xyz([opts.lat * D2R, opts.lon * D2R, opts.alt || 0]);

  // -T equivalent: overwrite TOC/TOE toward scenario start time (port of gpssim.c:2089-2126).
  // gtmp = start time floored to the hour; every valid ephemeris is shifted by
  // dsec = gtmp - (first valid SV of set 0). Ion/UTC week/time-of-week overwritten.
  const gtmp0 = { week: g0.week, sec: Math.floor(g0.sec / 7200) * 7200 };
  let gmin = null;
  for (let sv = 0; sv < MAX_SAT; sv++) {
    const e = sets[0][sv];
    if (e && e.vflg === 1) { gmin = e.toc; break; }
  }
  if (gmin) {
    const dsec = subGpsTime(gtmp0, gmin);
    iono.wnt = gtmp0.week;
    iono.tot = Math.trunc(gtmp0.sec);
    for (let i = 0; i < sets.length; i++) {
      for (let sv = 0; sv < MAX_SAT; sv++) {
        const e = sets[i][sv];
        if (e && e.vflg === 1) {
          e.toc = incGpsTime(e.toc, dsec);
          e.toe = incGpsTime(e.toe, dsec);
        }
      }
    }
    log(`gps_sim: -T shift dsec=${dsec.toFixed(0)} s (TOC/TOE -> start time)`);
  }

  // Select current ephemeris set (port of gpssim.c:2152-2178).
  // The exe's uninitialized eph[] slots make its pick file-layout dependent in
  // out-of-window cases; the clean deterministic equivalent is: first set with a
  // TOC within [-1h,+1h), else the closest set (the exe still succeeds there).
  let ieph = -1, bestAbs = Infinity, bestI = -1;
  for (let i = 0; i < sets.length; i++) {
    for (let sv = 0; sv < MAX_SAT; sv++) {
      const e = sets[i][sv];
      if (e && e.vflg === 1) {
        const dt = subGpsTime(g0, e.toc);
        if (dt >= -SECONDS_IN_HOUR && dt < SECONDS_IN_HOUR) { ieph = i; break; }
        const adt = Math.abs(dt);
        if (adt < bestAbs) { bestAbs = adt; bestI = i; }
      }
    }
    if (ieph >= 0) break;
  }
  if (ieph < 0 && bestI >= 0) {
    ieph = bestI;
    log(`gps_sim: no TOC within +/-1h; using closest set (|dt|=${bestAbs.toFixed(0)} s)`);
  }
  if (ieph < 0) throw new Error('no ephemeris sets available');

  // Channels
  const chans = new Array(MAX_CHAN).fill(null);
  const allocatedSat = new Array(MAX_SAT).fill(-1);
  let grx = { week: g0.week, sec: g0.sec };
  allocateChannels(chans, sets, ieph, iono, grx, xyz, allocatedSat);
  const satInfo = chans.filter((c) => c && c.prn > 0).map((c) => {
    const rho = computeRange(sets[ieph][c.prn - 1], iono, grx, xyz);
    return { prn: c.prn, az: rho.azel[0] * R2D, el: rho.azel[1] * R2D, range: rho.d };
  });
  log(`gps_sim: ${satInfo.length} channels active: ${satInfo.map((s) => s.prn).join(',')}`);
  if (satInfo.length === 0) throw new Error('no visible satellites at scenario start');

  // Receiver antenna pattern
  const ant_pat = new Array(37);
  for (let i = 0; i < 37; i++) ant_pat[i] = Math.pow(10.0, -antPatDb[i] / 20.0);

  const duration = Math.min(opts.durationSec || 30, 300);
  const numd = Math.floor(duration * 10.0); // 10 Hz motion grid (port: iduration)
  if (numd < 2) throw new Error('duration too short');
  const iq_buff_size = fs_; // samples per 0.1 s (port: samp_freq)
  const delt = 1.0 / fs_;
  const totalSamples = (numd - 1) * iq_buff_size;

  const out = opts.outBuffer ? opts.outBuffer : new Int16Array(totalSamples * 2);
  let o = 0;

  for (let iumd = 1; iumd < numd; iumd++) {
    grx = incGpsTime(grx, 0.1);

    // Per-channel update (port of gpssim.c:2267-2302)
    for (let i = 0; i < MAX_CHAN; i++) {
      const ch = chans[i];
      if (ch && ch.prn > 0) {
        const rho = computeRange(sets[ieph][ch.prn - 1], iono, grx, xyz);
        ch.azel[0] = rho.azel[0];
        ch.azel[1] = rho.azel[1];
        computeCodePhase(ch, rho, 0.1);
        ch.carr_phasestep = Math.round(512.0 * 65536.0 * ch.f_carr * delt);
        const path_loss = 20200000.0 / rho.d;
        const ibs = Math.trunc((90.0 - rho.azel[1] * R2D) / 5.0);
        const ant_gain = ant_pat[ibs];
        ch.gain = Math.trunc(path_loss * ant_gain * 128.0);
      }
    }

    // IQ sample loop (port of gpssim.c:2304-2378), inlined for speed
    const cosT = cosTable512, sinT = sinTable512;
    for (let isamp = 0; isamp < iq_buff_size; isamp++) {
      let i_acc = 0, q_acc = 0;
      for (let i = 0; i < MAX_CHAN; i++) {
        const ch = chans[i];
        if (ch && ch.prn > 0) {
          const iTable = (ch.carr_phase >>> 16) & 0x1ff;
          i_acc += ch.dataBit * ch.codeCA * cosT[iTable] * ch.gain;
          q_acc += ch.dataBit * ch.codeCA * sinT[iTable] * ch.gain;

          // Update code phase
          ch.code_phase += ch.f_code * delt;
          if (ch.code_phase >= CA_SEQ_LEN) {
            ch.code_phase -= CA_SEQ_LEN;
            ch.icode++;
            if (ch.icode >= 20) { // 20 C/A codes = 1 navigation data bit
              ch.icode = 0;
              ch.ibit++;
              if (ch.ibit >= 30) { // 30 bits = 1 word
                ch.ibit = 0;
                ch.iword++;
              }
              // iword is in [9,59] (computeCodePhase derives it from absolute time
              // each 0.1 s chunk); C indexes dwrd[iword] directly, modulo is the safe JS equivalent.
              ch.dataBit = ((ch.dwrd[ch.iword % N_DWRD] >>> (29 - ch.ibit)) & 1) * 2 - 1;
            }
          }
          ch.codeCA = ch.ca[(ch.code_phase) | 0] * 2 - 1;

          // Update carrier phase (32-bit wrap, as C unsigned int)
          ch.carr_phase = (ch.carr_phase + ch.carr_phasestep) >>> 0;
        }
      }
      // Scaled by 2^7
      out[o] = (i_acc + 64) >> 7;
      out[o + 1] = (q_acc + 64) >> 7;
      o += 2;
    }

    // Every 30 s: update nav message + channel allocation (port: 2407-2449)
    const igrx = Math.trunc(grx.sec * 10.0 + 0.5);
    if (igrx % 300 === 0) {
      for (let i = 0; i < MAX_CHAN; i++) {
        if (chans[i] && chans[i].prn > 0) generateNavMsg(grx, chans[i], 0);
      }
      // Ephemeris set refresh
      if (ieph + 1 < sets.length) {
        const next = sets[ieph + 1];
        for (let sv = 0; sv < MAX_SAT; sv++) {
          if (next[sv] && next[sv].vflg === 1) {
            const dt = subGpsTime(next[sv].toc, grx);
            if (dt < SECONDS_IN_HOUR) {
              ieph++;
              for (let i = 0; i < MAX_CHAN; i++) {
                if (chans[i] && chans[i].prn !== 0) {
                  eph2sbf(sets[ieph][chans[i].prn - 1], iono, chans[i].sbf);
                }
              }
            }
            break;
          }
        }
      }
      allocateChannels(chans, sets, ieph, iono, grx, xyz, allocatedSat);
    }
  }

  const res = {
    numSamples: o / 2,
    sats: satInfo.length,
    satInfo,
    durationSec: (numd - 1) * 0.1,
    sampleRateHz: fs_,
    outFile: opts.outFile ? opts.outFile : null,
  };
  if (opts.outFile) {
    fs.writeFileSync(opts.outFile, Buffer.from(out.buffer, out.byteOffset, o * 2));
    res.outSize = o * 2;
    log(`gps_sim: wrote ${res.outSize} bytes -> ${opts.outFile}`);
  }
  return res;
}

// Port of computeCodePhase (gpssim.c:1329).
function computeCodePhase(ch, rho1, dt) {
  const rhorate = (rho1.range - ch.rho0.range) / dt;
  ch.f_carr = -rhorate / LAMBDA_L1;
  ch.f_code = CODE_FREQ + ch.f_carr * CARR_TO_CODE;
  const ms = ((subGpsTime(ch.rho0.g, ch.g0) + 6.0) - ch.rho0.range / SPEED_OF_LIGHT) * 1000.0;
  let ims = Math.trunc(ms);
  ch.code_phase = (ms - ims) * CA_SEQ_LEN; // in chips
  ch.iword = Math.trunc(ims / 600); // 1 word = 30 bits = 600 ms
  ims -= ch.iword * 600;
  ch.ibit = Math.trunc(ims / 20); // 1 bit = 20 ms
  ims -= ch.ibit * 20;
  ch.icode = ims; // 1 code = 1 ms
  ch.codeCA = ch.ca[(ch.code_phase) | 0] * 2 - 1;
  ch.dataBit = ((ch.dwrd[ch.iword % N_DWRD] >>> (29 - ch.ibit)) & 1) * 2 - 1;
  ch.rho0 = rho1;
}

function countSats(set) {
  let n = 0;
  for (let i = 0; i < MAX_SAT; i++) if (set[i] && set[i].vflg) n++;
  return n;
}

// ============================== Self-test ==============================
function selftest() {
  const results = [];
  const ok = (name, pass, detail) => {
    results.push({ name, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  };
  const ephFile = path.join(__dirname, '..', '..', 'cache', 'brdc3180.26n');

  // (a) parse RINEX 2.11
  const text = fs.readFileSync(ephFile, 'latin1');
  const { sets, iono } = parseRinex2(text);
  const lastSet = sets[sets.length - 1] || [];
  let n = 0, sane = true;
  for (let i = 0; i < MAX_SAT; i++) {
    const e = lastSet[i];
    if (!e || !e.vflg) continue;
    n++;
    // af0 is the raw broadcast clock bias at TOC: up to ~1e-3 s is normal
    if (Math.abs(e.af0) > 0.01 || e.ecc < 0 || e.ecc > 0.2 || e.toe.sec < 0 || e.toe.sec >= 604800 || e.toe.week < 2300 || e.toe.week > 2600) sane = false;
  }
  // NOTE: this brdc file has no LEAP SECONDS header line, so ionoVflg=false is the
  // faithful result (C readRinexNavAll requires all 4 lines for vflg=TRUE).
  ok('rinex2: >=5 eph parsed sane', n >= 5 && sane && sets.length > 0,
    `sets=${sets.length} lastSetSats=${n} ionoVflg=${iono.vflg} (no LEAP SECONDS line in file)`);

  // (b) 3 s @ 2.6 MHz static Beijing
  const tmpOut = path.join(__dirname, '..', '..', 'cache', 'gps_sim_selftest.bin');
  const t0 = Date.now();
  let res;
  try {
    res = generateIQ({
      ephemerisFile: ephFile,
      lat: 39.9042, lon: 116.4074, alt: 50,
      startTime: '2026/11/15,02:00:00',
      durationSec: 3,
      sampleRateHz: 2600000,
      outFile: tmpOut,
      log: () => {},
    });
  } catch (e) {
    ok('generateIQ: 3s signal', false, e.message);
  }
  if (res) {
    const ms = Date.now() - t0;
    const size = fs.statSync(tmpOut).size;
    // File layout: (duration*10 - 1) chunks x 260000 samples x 4 bytes (int16 I/Q)
    const expect = (Math.floor(3 * 10) - 1) * 2600000 * 4;
    const sizeOk = Math.abs(size - expect) <= 4096;
    // RMS
    const buf = fs.readFileSync(tmpOut);
    const iv = new Int16Array(buf.buffer, buf.byteOffset, Math.min(200000, buf.length / 2));
    let ss = 0;
    for (let i = 0; i < iv.length; i++) ss += iv[i] * iv[i];
    const rms = Math.sqrt(ss / iv.length);
    ok('generateIQ: 3s signal', res.sats >= 3 && sizeOk && rms > 0 && rms < 32000,
      `sats=${res.sats} size=${size} (expect~${expect}) rms=${rms.toFixed(1)} gen=${ms}ms`);
    try { fs.unlinkSync(tmpOut); } catch {}
  }

  // (c) C/A code properties, +/-1 domain. codegen is byte-identical to gpssim.c,
  // and all 32 PRN codes are cyclic shifts of one Gold code, so the family
  // properties (measured against the ported generator) are: peak 1023,
  // side lobes in {-1, 63, -65}, cross-correlation between any pair <= 65.
  const ca1 = codegen(1);
  // Gold code balance: |sum of +/-1 chips| must be <= 1 (R(0) = 1023 by construction)
  let balance = 0;
  for (let i = 0; i < 1023; i++) balance += ca1[i] * 2 - 1;
  let maxOff = -1, maxOffAt = 0, loOk = true;
  for (let off = 1; off < 1023; off++) {
    let r = 0;
    for (let i = 0; i < 1023; i++) r += (ca1[i] * 2 - 1) * (ca1[(i + off) % 1023] * 2 - 1);
    if (r !== -1 && r !== 63 && r !== -65) loOk = false;
    if (Math.abs(r) > maxOff) { maxOff = Math.abs(r); maxOffAt = off; }
  }
  const ca2 = codegen(2);
  let maxCross = 0;
  for (let off = 0; off < 1023; off++) {
    let r = 0;
    for (let i = 0; i < 1023; i++) r += (ca1[i] * 2 - 1) * (ca2[(i + off) % 1023] * 2 - 1);
    if (Math.abs(r) > maxCross) maxCross = Math.abs(r);
  }
  ok('ca_code: |balance|<=1, lobes in {-1,63,-65}, cross<=65',
    Math.abs(balance) <= 1 && loOk && maxCross <= 65,
    `balance=${balance} maxOff=${maxOff} (off=${maxOffAt}) maxCross=${maxCross}`);

  // subframe 1 first word: gps-sdr-sim sets sbf[0][0] = 0x8B0000UL<<6, so the first
  // 8 transmitted bits (MSB first, bits 29..22) are the TLM 10001011 (not 10111001).
  const e = lastSet.find((x) => x && x.vflg);
  const sbf = [[], [], [], [], []];
  for (let s = 0; s < 5; s++) for (let w = 0; w < 10; w++) sbf[s][w] = 0;
  if (e) {
    eph2sbf(e, iono, sbf);
    const w0 = sbf[0][0];
    let bits = '';
    for (let b = 29; b >= 22; b--) bits += (w0 >>> b) & 1;
    ok('subframe1: TLM+SFID1 bits 10001011', bits === '10001011', `bits=${bits} word=0x${(w0 >>> 0).toString(16)}`);
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.length} checks)`);
  process.exitCode = failed === 0 ? 0 : 1;
}

const path = require('path');
if (require.main === module) {
  if (process.argv.includes('--selftest')) selftest();
  else console.log('usage: node gps_sim.js --selftest');
}

module.exports = {
  generateIQ, parseRinex2, satpos, codegen, computeChecksum, eph2sbf, generateNavMsg,
  date2gps, subGpsTime, incGpsTime, llh2xyz, xyz2llh, computeRange, ionosphericDelay,
  L1_FREQ: 1575420000, CA_SEQ_LEN,
};
