// bds_sim.js - BDS B1I baseband signal simulator (CommonJS, self-contained).
// See PROTOCOL.md (same directory) for the protocol reference and sources.
//
// Architecture mirrors ../gps_sim.js: 30-bit nav words in a 2-frame ring
// buffer, per-sample IQ loop with code/carrier phase tables, and a
// --selftest entry point. Differences: 2046-chip code (not 1023), NH
// secondary code XOR'd per code period, BCH(15,11,1) words (not Hadamard
// parity), BDT time (epoch 2006-01-01), 2.046 Mcps / 1561.098 MHz.
'use strict';
const fs = require('fs');
const { sinTable512, cosTable512 } = require('../gps_sim_tables');

// ============================== Constants (ICD v3.0) ==============================
const SPEED_OF_LIGHT = 2.99792458e8;
const B1I_FREQ = 1561.098e6;          // carrier (ICD 4.2.1)
const LAMBDA_B1I = SPEED_OF_LIGHT / B1I_FREQ;
const CODE_RATE = 2.046e6;            // chips/s (ICD 4.3)
const CARR_TO_CODE = CODE_RATE / B1I_FREQ;  // = 1/763 exactly
const CODE_LEN = 2046;                // chips per code period (1 ms)
const CODES_PER_BIT = 20;             // code periods per nav bit (20 ms, 50 bps)
const BITS_PER_WORD = 30;
const WORDS_PER_SUBFRAME = 10;
const SUBFRAMES_PER_FRAME = 5;
const WORDS_PER_FRAME = WORDS_PER_SUBFRAME * SUBFRAMES_PER_FRAME; // 50
const N_DWRD = 2 * WORDS_PER_FRAME;   // 100-word ring = 2 frames
const SECONDS_PER_WEEK = 604800.0;
const SECONDS_PER_FRAME = 30.0;
const SECONDS_PER_SUBFRAME = 6.0;
const BDT_EPOCH = Date.UTC(2006, 0, 1); // BDT epoch 2006-01-01 00:00:00 UTC
const TAI_MINUS_UTC_AT_EPOCH = 32;    // BDT = TAI - 32 s
const MAX_CHAN = 2;
// NH secondary code, ICD 5.2.1 (20 bits, 1 kbps):
const NH_CODE = [0, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 0];
const PRE11 = 0b11100010010;          // preamble, ICD 5.2.4.1

// G2 tap assignments per PRN, ICD Table 4-1 (v3.0) / Table 4-2 (v1.0),
// already converted to the 0-based register index of the gnss-sdr convention
// used below: idx = (11 - stage) % 11. Stage numbers are in PROTOCOL.md 2.2.
const G2_TAPS = [
  [10, 8], [10, 7], [10, 6], [10, 5], [10, 3], [10, 2], [10, 1], [10, 0], [9, 4],
  [8, 7], [8, 6], [8, 5], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 6], [7, 5], [7, 3], [7, 2], [7, 1], [7, 0],
  [6, 5], [6, 3], [6, 2], [6, 1], [6, 0],
  [5, 3], [5, 2], [5, 1], [5, 0],
  [3, 2], [3, 1],
  [3, 0], [2, 1], [2, 0], [1, 0],
  [10, 9, 4], [10, 8, 7], [10, 8, 5], [10, 8, 3], [10, 8, 1], [10, 8, 0],
  [10, 7, 6], [10, 7, 2], [10, 6, 5], [10, 6, 3], [10, 6, 1], [10, 6, 0],
  [10, 5, 2], [10, 3, 2], [10, 2, 1], [10, 2, 0],
  [9, 8, 4], [9, 6, 4], [9, 4, 2],
  [8, 7, 6], [8, 7, 2], [8, 6, 5], [8, 6, 3], [8, 6, 1], [8, 6, 0],
  [8, 5, 2],
];

// ============================== BDT time ==============================
// Input = UTC wall time; returns {week, sec} on the BDT scale.
// BDT = TAI - 32 s, and TAI - UTC = `leap` (36 s current), so BDT = UTC + 4 s
// today; the physical-seconds difference since the epoch already includes the
// leap seconds, hence the explicit `leap - 32` correction.
function date2bds(y, mo, d, hh, mi, ss, leap = 36) {
  const ms = Date.UTC(y, mo - 1, d, hh, mi, ss);
  const physical = (ms - BDT_EPOCH) / 1000.0;
  let bdt = physical + leap - TAI_MINUS_UTC_AT_EPOCH;
  if (bdt < 0) bdt += SECONDS_PER_WEEK * 10000;
  const week = Math.floor(bdt / SECONDS_PER_WEEK);
  return { week, sec: bdt - week * SECONDS_PER_WEEK };
}

function incBdsTime(g0, dt) {
  const g = { week: g0.week, sec: g0.sec + dt };
  g.sec = Math.round(g.sec * 1000.0) / 1000.0;
  while (g.sec >= SECONDS_PER_WEEK) { g.sec -= SECONDS_PER_WEEK; g.week++; }
  while (g.sec < 0.0) { g.sec += SECONDS_PER_WEEK; g.week--; }
  return g;
}

// ============================== Code generation ==============================
// Primary (ICD 11-bit) generator, gnss-sdr register convention:
// reg[0] = output/oldest, shift right, reg[10] = feedback/newest.
// fb1 = reg0^reg1^reg2^reg3^reg4^reg10 (reciprocal of ICD G1),
// fb2 = reg0^reg2^reg3^reg6^reg7^reg8^reg9^reg10 (reciprocal of ICD G2).
// Returns Uint8Array(2046) of 0/1 chips. PRN 1..63.
function codegen(prn) {
  if (!Number.isInteger(prn) || prn < 1 || prn > 63)
    throw new Error('codegen: PRN must be 1..63, got ' + prn);
  const taps = G2_TAPS[prn - 1];
  const code = new Uint8Array(CODE_LEN);
  let r1 = 0b01010101010, r2 = 0b01010101010;
  for (let k = 0; k < CODE_LEN; k++) {
    let g2out = (r2 >> taps[0]) & 1;
    for (let t = 1; t < taps.length; t++) g2out ^= (r2 >> taps[t]) & 1;
    code[k] = (r1 & 1) ^ g2out;
    const fb1 = ((r1 >> 0) ^ (r1 >> 1) ^ (r1 >> 2) ^ (r1 >> 3) ^ (r1 >> 4) ^ (r1 >> 10)) & 1;
    const fb2 = ((r2 >> 0) ^ (r2 >> 2) ^ (r2 >> 3) ^ (r2 >> 6) ^ (r2 >> 7) ^ (r2 >> 8) ^ (r2 >> 9) ^ (r2 >> 10)) & 1;
    r1 = ((r1 >> 1) | (fb1 << 10)) & 0x7FF;
    r2 = ((r2 >> 1) | (fb2 << 10)) & 0x7FF;
  }
  return code;
}

// First k (1..4096) at which the (G1,G2) register pair returns to the initial
// state. For a healthy PRN this is 2047 (the full Gold period; the broadcast
// code is the 2046-chip truncation reset by the ICD control clock).
function codePeriod(prn) {
  const taps = G2_TAPS[prn - 1];
  let r1 = 0b01010101010, r2 = 0b01010101010;
  for (let k = 1; k <= 4096; k++) {
    const fb1 = ((r1 >> 0) ^ (r1 >> 1) ^ (r1 >> 2) ^ (r1 >> 3) ^ (r1 >> 4) ^ (r1 >> 10)) & 1;
    const fb2 = ((r2 >> 0) ^ (r2 >> 2) ^ (r2 >> 3) ^ (r2 >> 6) ^ (r2 >> 7) ^ (r2 >> 8) ^ (r2 >> 9) ^ (r2 >> 10)) & 1;
    r1 = ((r1 >> 1) | (fb1 << 10)) & 0x7FF;
    r2 = ((r2 >> 1) | (fb2 << 10)) & 0x7FF;
    if (r1 === 0b01010101010 && r2 === 0b01010101010) return k;
  }
  return -1;
}

// Reference: 10/12-bit formulation found in some secondary references
// (G1 = X^10+X^3+1 init all-ones, G2 = X^12+X^6+X^4+X^3+X+1 init all-ones,
// per-PRN delay D). Numerically a DIFFERENT family from the ICD 11-bit codes
// (see PROTOCOL.md 2.4) - kept for reference only.
function codegen12(prn, D) {
  if (!Number.isInteger(prn) || prn < 1 || prn > 33)
    throw new Error('codegen12: PRN must be 1..33, got ' + prn);
  if (!Number.isInteger(D) || D < 0 || D > 4094)
    throw new Error('codegen12: D must be 0..4094, got ' + D);
  const g2seq = new Uint8Array(4095), g1seq = new Uint8Array(1023);
  let r2 = 0b111111111111, r1 = 0b111111111111;
  for (let k = 0; k < 4095; k++) {
    g2seq[k] = r2 & 1;
    g1seq[k] = r1 & 1;
    const fb2 = ((r2 >> 0) ^ (r2 >> 1) ^ (r2 >> 3) ^ (r2 >> 4) ^ (r2 >> 6)) & 1;
    const fb1 = ((r1 >> 0) ^ (r1 >> 3)) & 1;
    r2 = ((r2 >> 1) | (fb2 << 11)) & 0xFFF;
    r1 = ((r1 >> 1) | (fb1 << 9)) & 0x3FF;
  }
  const code = new Uint8Array(CODE_LEN);
  for (let k = 0; k < CODE_LEN; k++) {
    code[k] = g1seq[k % 1023] ^ g2seq[((k - D) % 4095 + 4095) % 4095];
  }
  return code;
}

// ============================== BCH(15,11,1), ICD 5.1.3 ==============================
// g(X) = 1+X+X^4. Systematic encoder: 11 info bits MSB-first through the
// division circuit; final register state = parity. Verified in selftest
// against ICD ROM Table 5-2 (bchDecode15 + BCH_ROM).
function bchEncode15(m) {
  if (!Number.isInteger(m) || m < 0 || m >= 2048)
    throw new Error('bchEncode15: info must be an integer 0..2047, got ' + m);
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0; // bit i = coefficient of X^i
  for (let i = 10; i >= 0; i--) {
    const b = (m >>> i) & 1;
    const c = s3 ^ b;
    const n1 = s0 ^ c;
    s3 = s2; s2 = s1; s1 = n1; s0 = c;
  }
  return (m << 4) | (s3 * 8 + s2 * 4 + s1 * 2 + s0);
}

// Syndrome of a 15-bit codeword (bit 14 = first transmitted bit): CRC-style
// division by g(X); result is the 4-bit key D3D2D1D0 used by ROM Table 5-2.
function bchSyndrome(cw15) {
  let reg = 0;
  for (let i = 14; i >= 0; i--) {
    const b = (cw15 >>> i) & 1;
    reg = ((reg << 1) | b) & 0x1F;
    if (reg & 0x10) reg = (reg ^ 0b10011) & 0xF;
  }
  return reg;
}

// ICD ROM Table 5-2 as 15-bit correction masks (bit 14 = first transmitted
// bit). Verified entry-by-entry against X^k mod g in the selftest.
const BCH_ROM = [
  0, 1, 2, 1 << 4, 1 << 2, 1 << 8, 1 << 5, 1 << 10,
  1 << 3, 1 << 14, 1 << 9, 1 << 7, 1 << 6, 1 << 13, 1 << 11, 1 << 12,
];

// Single-error-correction decode of one 15-bit codeword (0 if syndrome clean).
function bchDecode15(cw15) {
  const syn = bchSyndrome(cw15);
  return (cw15 ^ BCH_ROM[syn]) & 0x7FFF;
}

// Interleaved 30-bit word from 22 info bits (ICD Fig 5-1 pattern):
// X1_1,X2_1,X1_2,X2_2,...,X1_11,X2_11,P1_1,P2_1,P1_2,P2_2,P1_3,P2_3,P1_4,P2_4.
// Returns a 30-bit unsigned word (bit 29 = first transmitted bit).
function interleaveWord(info22) {
  if (!Number.isInteger(info22) || info22 < 0 || info22 >= (1 << 22))
    throw new Error('interleaveWord: info must be an integer 0..2^22-1, got ' + info22);
  const c1 = bchEncode15(info22 >>> 11);   // block 1 = first 11 info bits
  const c2 = bchEncode15(info22 & 0x7FF);  // block 2 = next 11 info bits
  let w = 0;
  for (let j = 0; j < 11; j++) {
    if ((c1 >>> (14 - j)) & 1) w |= 1 << (29 - 2 * j);
    if ((c2 >>> (14 - j)) & 1) w |= 1 << (28 - 2 * j);
  }
  for (let m = 0; m < 4; m++) {
    if ((c1 >>> (3 - m)) & 1) w |= 1 << (6 - 2 * m);
    if ((c2 >>> (3 - m)) & 1) w |= 1 << (5 - 2 * m);
  }
  return w >>> 0;
}

// ============================== Navigation message ==============================
// Field placement follows ICD v3.0 Figures 5-8..5-11 and matches gnss-sdr
// Beidou_DNAV.h bit maps exactly (see PROTOCOL.md 4.3/4.4). Offsets below are
// into the 224-bit "info stream": word1 = 15 raw + 11 BCH info bits, words
// 2..10 contribute 22 info bits each (parity not included).
function setBits(arr, idx, width, value) {
  const v = value >>> 0;
  for (let i = 0; i < width; i++) arr[idx + i] = (v >>> (width - 1 - i)) & 1;
}
function twoC(value, width) {
  const m = 1 << width;
  return ((Math.round(value) % m) + m) % m;
}
const mod = (a, b) => ((a % b) + b) % b;

// One subframe (s = 1..5) -> Int32Array(10) of 30-bit words.
// nav: { week, health, urai, aodc, aode, toc, tgd1, tgd2, alpha0..3,
//        beta0..3, a0, a1, a2, page, eph: {...}, ... }
function buildSubframe(s, nav, sowSec) {
  nav = nav || {};
  sowSec = Math.floor(sowSec);
  sowSec = mod(sowSec, 604800);
  const info = new Array(224).fill(0);
  // Word 1: Pre(11) + reserved(4) unencoded; FraID(3) + SOW MSB(8) BCH-encoded.
  setBits(info, 0, 11, PRE11);
  // info[11..14] reserved = 0
  setBits(info, 15, 3, s);
  setBits(info, 18, 8, (sowSec >>> 12) & 0xFF);
  // Word 2: SOW LSB(12) in every subframe.
  setBits(info, 26, 12, sowSec & 0xFFF);
  if (s === 1) {
    setBits(info, 38, 1, nav.health ? 1 : 0);       // SatH1
    setBits(info, 39, 5, nav.aodc | 0);             // AODC
    setBits(info, 44, 4, nav.urai | 0);             // URAI
    setBits(info, 48, 13, (nav.week | 0) & 0x1FFF); // WN
    setBits(info, 61, 17, nav.toc | 0);             // toc (17 bits, LSB 8 s)
    setBits(info, 78, 10, twoC(nav.tgd1 || 0, 10)); // TGD1 (0.1 ns, signed)
    setBits(info, 88, 10, twoC(nav.tgd2 || 0, 10)); // TGD2
    setBits(info, 98, 8, twoC(nav.alpha0 || 0, 8));
    setBits(info, 106, 8, twoC(nav.alpha1 || 0, 8));
    setBits(info, 114, 8, twoC(nav.alpha2 || 0, 8));
    setBits(info, 122, 8, twoC(nav.alpha3 || 0, 8));
    setBits(info, 130, 8, twoC(nav.beta0 || 0, 8));
    setBits(info, 138, 8, twoC(nav.beta1 || 0, 8));
    setBits(info, 146, 8, twoC(nav.beta2 || 0, 8));
    setBits(info, 154, 8, twoC(nav.beta3 || 0, 8));
    setBits(info, 162, 11, twoC(nav.a2 || 0, 11));
    setBits(info, 173, 24, twoC(nav.a0 || 0, 24));
    setBits(info, 197, 22, twoC(nav.a1 || 0, 22));
    setBits(info, 219, 5, nav.aode | 0);            // AODE
  } else if (s === 2 && nav.eph) {
    const e = nav.eph;
    setBits(info, 38, 16, twoC(e.deltan | 0, 16));
    setBits(info, 54, 18, twoC(e.cuc | 0, 18));
    setBits(info, 72, 32, twoC(e.m0 | 0, 32));
    setBits(info, 104, 32, e.ecc >>> 0);
    setBits(info, 136, 18, twoC(e.cus | 0, 18));
    setBits(info, 154, 18, twoC(e.crc | 0, 18));
    setBits(info, 172, 18, twoC(e.crs | 0, 18));
    setBits(info, 190, 32, e.sqrta >>> 0);
    setBits(info, 222, 2, e.toe & 3);               // toe[16:15]
  } else if (s === 3 && nav.eph) {
    const e = nav.eph;
    setBits(info, 38, 15, (e.toe | 0) & 0x7FFF);    // toe[14:0]
    setBits(info, 53, 32, e.i0 >>> 0);
    setBits(info, 85, 18, twoC(e.cic | 0, 18));
    setBits(info, 103, 24, twoC(e.omegadot | 0, 24));
    setBits(info, 127, 18, twoC(e.cis | 0, 18));
    setBits(info, 145, 14, twoC(e.idot | 0, 14));
    setBits(info, 159, 32, e.omega0 >>> 0);
    setBits(info, 191, 32, e.omega >>> 0);
  } else if (s === 4 || s === 5) {
    setBits(info, 39, 7, (nav.page | 0) & 0x7F);    // Pnum (bits 44..50)
    // remaining info bits are placeholder zeros (almanac/UTC not simulated)
  }
  // Encode word 1: 15 raw bits + one BCH codeword.
  let m1 = 0;
  for (let i = 0; i < 11; i++) m1 = (m1 << 1) | info[15 + i];
  const words = new Int32Array(WORDS_PER_SUBFRAME);
  words[0] = (((PRE11 << 4) << 15) | bchEncode15(m1)) >>> 0;
  // Words 2..10: 22 info bits each, interleaved BCH.
  for (let w = 1; w < WORDS_PER_SUBFRAME; w++) {
    const i0 = 26 + (w - 1) * 22;
    let v = 0;
    for (let i = 0; i < 22; i++) v = (v << 1) | info[i0 + i];
    words[w] = interleaveWord(v);
  }
  return words;
}

// Subframe 1 with a given SOW (seconds of BDT week at subframe start).
function buildSubframe1(nav, sowSec) {
  return buildSubframe(1, nav, sowSec);
}

// Full 30 s frame (50 words) starting at `frameStartSec` (absolute BDT
// seconds, any multiple of 30; subframe k starts at frameStartSec + 6k and
// carries SOW = (frameStartSec + 6k) mod 604800).
function buildFrame(nav, frameStartSec) {
  const words = new Int32Array(WORDS_PER_FRAME);
  for (let s = 0; s < SUBFRAMES_PER_FRAME; s++) {
    const w = buildSubframe(s + 1, nav, frameStartSec + s * SECONDS_PER_SUBFRAME);
    for (let k = 0; k < WORDS_PER_SUBFRAME; k++) words[s * WORDS_PER_SUBFRAME + k] = w[k];
  }
  return words;
}

// ============================== Channels / IQ loop ==============================
function newChannel(prn, nav, grx, range, rate) {
  return {
    prn,
    nav,
    ca: codegen(prn),
    nh: NH_CODE,
    dwrd: new Int32Array(N_DWRD),
    frameStart: -Infinity,
    range0: range, rate, t0: { week: grx.week, sec: grx.sec },
    code_phase: 0, icode: 0, ibit: 0, iword: 0,
    chip: 1, dataBit: 1,
    f_carr: 0, f_code: CODE_RATE,
    carr_phase: 0, carr_phasestep: 0, gain: 0,
    rho0: { range }, hasRho0: false,
  };
}

// Per-0.1-s chunk update: Doppler, nav ring rebuild on frame boundary, and
// re-derivation of icode/ibit/iword/code_phase from absolute BDT (same
// drift-recovery pattern as gps_sim.js computeCodePhase).
function updateChannel(ch, grx, range, dt) {
  const rhorate = ch.hasRho0 ? (range - ch.rho0.range) / dt : ch.rate;
  ch.f_carr = -rhorate / LAMBDA_B1I;
  ch.f_code = CODE_RATE + ch.f_carr * CARR_TO_CODE;
  const tAbs = grx.week * SECONDS_PER_WEEK + grx.sec - range / SPEED_OF_LIGHT;
  const T = SECONDS_PER_FRAME * Math.floor(tAbs / SECONDS_PER_FRAME);
  if (T !== ch.frameStart) {
    for (let f = 0; f < 2; f++) {
      const words = buildFrame(ch.nav, T + f * SECONDS_PER_FRAME);
      for (let w = 0; w < WORDS_PER_FRAME; w++) ch.dwrd[f * WORDS_PER_FRAME + w] = words[w];
    }
    ch.frameStart = T;
  }
  const off = tAbs - T; // [0, 30)
  let iword = Math.floor(off / 0.6);
  let offw = off - iword * 0.6;
  let ibit = Math.floor(offw / 0.02);
  let offb = offw - ibit * 0.02;
  let icode = Math.floor(offb / 0.001);
  if (icode >= CODES_PER_BIT) { icode -= CODES_PER_BIT; ibit++; }
  if (ibit >= BITS_PER_WORD) { ibit -= BITS_PER_WORD; iword = (iword + 1) % WORDS_PER_FRAME; }
  ch.iword = iword; ch.ibit = ibit; ch.icode = icode;
  ch.code_phase = (offb - icode * 0.001) * CODE_RATE; // [0, 2046) chips
  ch.dataBit = ((ch.dwrd[iword] >>> (29 - ibit)) & 1) * 2 - 1;
  ch.chip = (ch.ca[(ch.code_phase) | 0] ^ ch.nh[icode]) * 2 - 1;
  ch.rho0 = { range };
  ch.hasRho0 = true;
}

// generateIQ: BDS B1I baseband IQ (int16 interleaved I/Q), 1-2 satellites.
// opts: {
//   sats: [prn | {prn, range=23500000, rate=0, ...navFields}, ...]  (1..2)
//   startTime: Date | 'YYYY/MM/DD,hh:mm:ss' or 'YYYY-MM-DD,hh:mm:ss' (UTC)
//   durationSec (default 30, max 300), sampleRateHz (default 2600000),
//   navDefaults: {...} merged into each sat's nav config,
//   outFile, log
// }
function generateIQ(opts) {
  const log = opts.log || (() => {});
  const fs_ = opts.sampleRateHz || 2600000;
  const satsIn = opts.sats || [1];
  if (!Array.isArray(satsIn) || satsIn.length < 1 || satsIn.length > MAX_CHAN)
    throw new Error('sats: array of 1-' + MAX_CHAN + ' PRNs (or {prn,...} objects), got ' + satsIn.length);

  let d;
  if (typeof opts.startTime === 'string') {
    const m = opts.startTime.match(/^(\d{4})[/-](\d{2})[/-](\d{2}),(\d{2}):(\d{2}):(\d{2})$/);
    if (!m) throw new Error('bad startTime format (want YYYY/MM/DD,hh:mm:ss or YYYY-MM-DD,hh:mm:ss)');
    d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  } else {
    d = opts.startTime instanceof Date ? opts.startTime : new Date();
  }
  const leap = opts.leapSeconds != null ? opts.leapSeconds : 36;
  const g0 = date2bds(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), leap);
  log(`bds_sim: start BDT ${g0.week}:${Math.round(g0.sec)} s, ${satsIn.length} sat(s)`);

  const duration = Math.min(opts.durationSec || 30, 300);
  const numd = Math.floor(duration * 10.0); // 10 Hz motion grid (0.1 s steps)
  if (numd < 2) throw new Error('duration too short');
  const iq_buff_size = Math.round(fs_ / 10); // samples per 0.1 s (100 ms chunk)
  const delt = 1.0 / fs_;
  const totalSamples = (numd - 1) * iq_buff_size;
  const out = opts.outBuffer ? opts.outBuffer : new Int16Array(totalSamples * 2);

  const navDefaults = opts.navDefaults || {};
  const chans = new Array(MAX_CHAN).fill(null);
  const satInfo = [];
  let grx = { week: g0.week, sec: g0.sec };
  satsIn.forEach((sIn, i) => {
    const s = typeof sIn === 'number' ? { prn: sIn } : sIn;
    const prn = s.prn | 0;
    const range = s.range != null ? s.range : 23500000 + i * 1500000;
    const rate = s.rate != null ? s.rate : 0;
    // Per-sat nav config: navDefaults < sat object < defaults for week.
    const nav = Object.assign({ prn, week: g0.week }, navDefaults, s);
    chans[i] = newChannel(prn, nav, grx, range, rate);
    satInfo.push({ prn, range, rate });
  });
  log(`bds_sim: ${satInfo.length} channels active: PRN ${satInfo.map((x) => x.prn).join(',')}`);

  const cosT = cosTable512, sinT = sinTable512;
  let o = 0;
  for (let iumd = 1; iumd < numd; iumd++) {
    grx = incBdsTime(grx, 0.1);
    const dtSec = 0.1;
    for (let i = 0; i < MAX_CHAN; i++) {
      const ch = chans[i];
      if (ch) {
        const tSince = (grx.week - ch.t0.week) * SECONDS_PER_WEEK + (grx.sec - ch.t0.sec);
        const range = ch.range0 + ch.rate * tSince;
        updateChannel(ch, grx, range, dtSec);
        ch.carr_phasestep = Math.round(512.0 * 65536.0 * ch.f_carr * delt);
        ch.gain = Math.trunc((20200000.0 / range) * 128.0);
      }
    }
    // IQ sample loop (mirrors gps_sim.js): chip = C ^ NH per code period,
    // 20 code periods = 1 nav bit, 30 bits = 1 word, 50 words = 1 frame.
    for (let isamp = 0; isamp < iq_buff_size; isamp++) {
      let i_acc = 0, q_acc = 0;
      for (let i = 0; i < MAX_CHAN; i++) {
        const ch = chans[i];
        if (ch) {
          const iTable = (ch.carr_phase >>> 16) & 0x1FF;
          i_acc += ch.dataBit * ch.chip * cosT[iTable] * ch.gain;
          q_acc += ch.dataBit * ch.chip * sinT[iTable] * ch.gain;

          ch.code_phase += ch.f_code * delt;
          if (ch.code_phase >= CODE_LEN) {
            ch.code_phase -= CODE_LEN;
            ch.icode++;
            if (ch.icode >= CODES_PER_BIT) {
              ch.icode = 0;
              ch.ibit++;
              if (ch.ibit >= BITS_PER_WORD) {
                ch.ibit = 0;
                ch.iword = (ch.iword + 1) % WORDS_PER_FRAME;
              }
              ch.dataBit = ((ch.dwrd[ch.iword] >>> (29 - ch.ibit)) & 1) * 2 - 1;
            }
          }
          ch.chip = (ch.ca[(ch.code_phase) | 0] ^ ch.nh[ch.icode]) * 2 - 1;
          ch.carr_phase = (ch.carr_phase + ch.carr_phasestep) >>> 0;
        }
      }
      // Scaled by 2^7 (same convention as gps_sim.js)
      out[o] = (i_acc + 64) >> 7;
      out[o + 1] = (q_acc + 64) >> 7;
      o += 2;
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
    log(`bds_sim: wrote ${res.outSize} bytes -> ${opts.outFile}`);
  }
  return res;
}

// ============================== Self-test ==============================
function selftest() {
  const results = [];
  const ok = (name, pass, detail) => {
    results.push({ name, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  };

  // (a) Code period for all PRN 1..63: LFSR pair must return to the initial
  // state exactly at 2047 (full Gold period; broadcast code = 2046-chip
  // truncation per the ICD reset control clock), and generated length is 2046.
  const tA = Date.now();
  const badPrn = [];
  for (let prn = 1; prn <= 63; prn++) {
    if (codePeriod(prn) !== 2047) badPrn.push(prn);
  }
  const lenOk = codegen(1).length === CODE_LEN && codegen(33).length === CODE_LEN;
  ok('code: period 2047 -> 2046-chip code, all PRN 1..63',
    badPrn.length === 0 && lenOk,
    badPrn.length ? 'bad PRN=' + badPrn.join(',') : `all 63 PRNs, ${Date.now() - tA} ms`);

  // (b) Autocorrelation for PRN 1,2,3: peak 2046, worst side lobe bound.
  const tB = Date.now();
  let autoOk = true, autoDetail = [];
  for (const prn of [1, 2, 3]) {
    const code = codegen(prn);
    let peak = 0, worst = 0, worstAt = 0, bal = 0;
    for (let tau = 0; tau < CODE_LEN; tau++) {
      let s = 0;
      for (let k = 0; k < CODE_LEN; k++) s += (code[k] ? 1 : -1) * (code[(k + tau) % CODE_LEN] ? 1 : -1);
      if (tau === 0) peak = s;
      else if (Math.abs(s) > worst) { worst = Math.abs(s); worstAt = tau; }
    }
    for (let k = 0; k < CODE_LEN; k++) bal += code[k] ? 1 : -1;
    const pass = peak === CODE_LEN && worst <= 150 && Math.abs(bal) <= 2;
    if (!pass) autoOk = false;
    autoDetail.push(`PRN${prn}: peak=${peak} worst=${worst}@${worstAt} bal=${bal}`);
  }
  ok('autocorr: peak=2046, side lobe <=150, |balance|<=2 (PRN 1,2,3)', autoOk,
    autoDetail.join(' | ') + `, ${Date.now() - tB} ms`);

  // (c) Cross-correlation over PRN pairs 1..6 (15 pairs): report measured max.
  const tC = Date.now();
  const codes = {};
  for (let p = 1; p <= 6; p++) codes[p] = codegen(p);
  let maxCross = 0, maxPair = [0, 0], maxTau = 0;
  for (let p = 1; p <= 6; p++) {
    for (let q = p + 1; q <= 6; q++) {
      const a = codes[p], b = codes[q];
      for (let tau = 0; tau < CODE_LEN; tau++) {
        let s = 0;
        for (let k = 0; k < CODE_LEN; k++) s += (a[k] ? 1 : -1) * (b[(k + tau) % CODE_LEN] ? 1 : -1);
        if (Math.abs(s) > maxCross) { maxCross = Math.abs(s); maxPair = [p, q]; maxTau = tau; }
      }
    }
  }
  ok('crosscorr: max <= 170 over PRN pairs 1..6', maxCross <= 170,
    `max=${maxCross} (PRN${maxPair[0]}/${maxPair[1]} tau=${maxTau}), ${Date.now() - tC} ms`);

  // (d) BCH: ROM Table 5-2 verified entry-by-entry + encode/correct roundtrip.
  let bchOk = true;
  const cw = bchEncode15(1023);
  for (let p = 0; p < 15; p++) {
    const r = cw ^ (1 << p);
    const syn = bchSyndrome(r);
    if (BCH_ROM[syn] !== (1 << p) || bchDecode15(r) !== cw) { bchOk = false; break; }
  }
  for (let i = 0; i < 64; i++) {
    const m = (Math.random() * 2048) | 0;
    const enc = bchEncode15(m);
    const pos = (Math.random() * 15) | 0;
    const dec = bchDecode15(enc ^ (1 << pos));
    if (dec !== enc) { bchOk = false; break; }
  }
  ok('bch: ROM 5-2 entries + single-bit correction (64 random)', bchOk);

  // (e) Subframe 1 sync/header: build with a fixed config and verify word 1.
  const navCfg = {
    prn: 1, week: 1024, health: 0, urai: 2, aodc: 3, aode: 5,
    toc: 302400, tgd1: -12, tgd2: 10,
    alpha0: -1, alpha1: 2, alpha2: -3, alpha3: 1,
    beta0: 4, beta1: -5, beta2: 6, beta3: -2,
    a0: -100000, a1: 0, a2: 0,
    eph: { toe: 31200, sqrta: 51539664, ecc: 0, m0: 0, deltan: 0, cuc: 0, cus: 0, crc: 0, crs: 0, i0: 0, cic: 0, omegadot: 0, cis: 0, idot: 0, omega0: 0, omega: 0 },
  };
  const frameStart = 31200; // BDT 08:40:00 (multiple of 30)
  const sf1 = buildSubframe1(navCfg, frameStart);
  const w1 = sf1[0] >>> 0;
  const w1bits = (w1 & 0x3FFFFFFF).toString(2).padStart(30, '0');
  // expected: Pre(11) + res(4)=0000 + FraID(3)=001 + SOW[19:12](8) + parity(4)
  const sowMsb = (frameStart >>> 12) & 0xFF; // 31200 >> 12 = 7
  const expHead = (PRE11.toString(2).padStart(11, '0')) + '0000' + (1).toString(2).padStart(3, '0') + sowMsb.toString(2).padStart(8, '0');
  const expParity = (bchEncode15((1 << 8) | sowMsb) & 0xF).toString(2).padStart(4, '0');
  const headOk = w1bits.startsWith(expHead);
  const parOk = w1bits.endsWith(expParity);
  // SOW continuation: decode word 2 (interleave + BCH) and check first 12 info bits.
  const w2 = sf1[1] >>> 0;
  let blk1 = 0, blk2 = 0;
  for (let j = 0; j < 11; j++) {
    blk1 = (blk1 << 1) | ((w2 >>> (29 - 2 * j)) & 1);
    blk2 = (blk2 << 1) | ((w2 >>> (28 - 2 * j)) & 1);
  }
  for (let m = 0; m < 4; m++) {
    blk1 = (blk1 << 1) | ((w2 >>> (6 - 2 * m)) & 1);
    blk2 = (blk2 << 1) | ((w2 >>> (5 - 2 * m)) & 1);
  }
  const info22 = ((bchDecode15(blk1 & 0x7FFF) >>> 4) << 11) | (bchDecode15(blk2 & 0x7FFF) >>> 4);
  const sowLsbGot = info22 >>> 10;
  const sowOk = sowLsbGot === (frameStart & 0xFFF);
  console.log(`      subframe1 word1 (30 bits): ${w1bits}`);
  console.log(`      = Pre 11100010010 | res 0000 | FraID 001 | SOWmsb ${sowMsb.toString(2).padStart(8, '0')} | BCH parity ${expParity}; SOW lsb(12) in word2 = ${sowLsbGot} (expect ${frameStart & 0xFFF})`);
  ok('subframe1: preamble+FRAID+SOW header bits + BCH parity + SOW continuation',
    headOk && parOk && sowOk,
    `head=${headOk} parity=${parOk} sowCont=${sowOk}`);

  // (f) generateIQ 1-sat, 1 s smoke test: byte count + non-zero RMS.
  const tmpOut = require('path').join(__dirname, 'bds_sim_selftest.bin');
  const tF = Date.now();
  let res = null;
  try {
    res = generateIQ({
      sats: [1],
      startTime: '2026-11-17,08:40:00',
      durationSec: 1,
      sampleRateHz: 2600000,
      outFile: tmpOut,
      log: () => {},
    });
  } catch (e) {
    ok('generateIQ: 1 sat, 1 s', false, e.message);
  }
  if (res) {
    const size = fs.statSync(tmpOut).size;
    const expect = (Math.floor(1 * 10) - 1) * 260000 * 4; // 9 x 100 ms chunks x I/Q int16
    const buf = fs.readFileSync(tmpOut);
    const iv = new Int16Array(buf.buffer, buf.byteOffset, Math.min(200000, buf.length / 2));
    let ss = 0;
    for (let i = 0; i < iv.length; i++) ss += iv[i] * iv[i];
    const rms = Math.sqrt(ss / iv.length);
    try { fs.unlinkSync(tmpOut); } catch {}
    ok('generateIQ: 1 sat, 1 s', res.sats === 1 && size === expect && rms > 50 && rms < 32000,
      `size=${size} (expect ${expect}) rms=${rms.toFixed(1)} gen=${Date.now() - tF} ms`);
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.length} checks)`);
  process.exitCode = failed === 0 ? 0 : 1;
}

if (require.main === module) {
  if (process.argv.includes('--selftest')) selftest();
  else console.log('usage: node bds_sim.js --selftest');
}

module.exports = {
  generateIQ, codegen, codegen12, codePeriod,
  bchEncode15, bchDecode15, bchSyndrome, BCH_ROM, interleaveWord,
  buildSubframe1, buildSubframe, buildFrame,
  date2bds, incBdsTime,
  B1I_FREQ, CODE_RATE, CODE_LEN, LAMBDA_B1I, NH_CODE, PRE11, G2_TAPS,
};
