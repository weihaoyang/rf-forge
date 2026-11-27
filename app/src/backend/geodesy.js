// geodesy.js - WGS-84 geodesy: geodetic <-> ECEF conversions
'use strict';

const A = 6378137.0;            // WGS-84 semi-major axis (m)
const F = 1 / 298.257223563;    // flattening
const B = A * (1 - F);          // semi-minor axis
const E2 = (A * A - B * B) / (A * A);   // first eccentricity squared
const EP2 = (A * A - B * B) / (B * B);  // second eccentricity squared

function deg2rad(d) { return d * Math.PI / 180; }
function rad2deg(r) { return r * 180 / Math.PI; }

/**
 * Geodetic (lat, lon, alt) in degrees/meters -> ECEF (x, y, z) meters
 */
function geodeticToECEF(latDeg, lonDeg, altM) {
  const lat = deg2rad(latDeg);
  const lon = deg2rad(lonDeg);
  const sinLat = Math.sin(lat), cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon), cosLon = Math.cos(lon);
  const N = A / Math.sqrt(1 - E2 * sinLat * sinLat);
  return {
    x: (N + altM) * cosLat * cosLon,
    y: (N + altM) * cosLat * sinLon,
    z: (N * (1 - E2) + altM) * sinLat,
  };
}

/**
 * ECEF (x, y, z) meters -> geodetic { lat, lon, alt } in degrees/meters
 * (iterative method)
 */
function ecefToGeodetic(x, y, z) {
  const lon = Math.atan2(y, x);
  const sinLon = Math.sin(lon), cosLon = Math.cos(lon);
  const m = Math.sqrt(x * x + y * y + z * z);
  let lat = Math.atan2(z, (x * cosLon + y * sinLon) * (1 - E2));
  for (let i = 0; i < 20; i++) {
    const sinLat = Math.sin(lat);
    const N = A / Math.sqrt(1 - E2 * sinLat * sinLat);
    const alt = m - N;
    const newLat = Math.atan2(z, (1 - E2 * N / (N + alt)) * Math.sqrt(x * x + y * y));
    if (Math.abs(newLat - lat) < 1e-12) { lat = newLat; break; }
    lat = newLat;
  }
  const sinLat = Math.sin(lat);
  const N = A / Math.sqrt(1 - E2 * sinLat * sinLat);
  let alt;
  if (Math.abs(sinLat) < 0.99) {
    alt = Math.sqrt(x * x + y * y) / cosLat() - N;
  } else {
    alt = z / Math.sin(lat) - N * (1 - E2);
  }
  function cosLat() { return Math.cos(lat); }
  return { lat: rad2deg(lat), lon: rad2deg(lon), alt };
}

/**
 * Haversine great-circle distance between two geodetic points (meters)
 */
function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Initial bearing from point1 to point2 (degrees, 0..360)
 */
function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = deg2rad(lat1), p2 = deg2rad(lat2);
  const dl = deg2rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (rad2deg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Destination point given start, bearing (deg) and distance (m)
 */
function destinationPoint(lat, lon, bearing, dist) {
  const R = 6371000;
  const d = dist / R;
  const t = deg2rad(bearing);
  const p1 = deg2rad(lat), l1 = deg2rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: rad2deg(p2), lon: ((rad2deg(l2) + 540) % 360) - 180 };
}

/**
 * Interpolate between two geodetic points by fraction t (0..1) along the
 * great-circle route. Returns { lat, lon, heading }.
 */
function interpolateGC(lat1, lon1, lat2, lon2, t) {
  const p1 = deg2rad(lat1), p2 = deg2rad(lat2);
  const l1 = deg2rad(lon1);
  const dl = deg2rad(lon2 - lon1);
  const a = Math.sin(dl / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.cos(dl / 2) ** 2;
  const d = 2 * Math.asin(Math.sqrt(a));
  if (d < 1e-12) return { lat: lat1, lon: lon1, heading: 0 };
  const A = Math.sin((1 - t) * d) / Math.sin(d);
  const Bc = Math.sin(t * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + Bc * Math.cos(p2) * Math.cos(deg2rad(lon2));
  const y = A * Math.cos(p1) * Math.sin(l1) + Bc * Math.cos(p2) * Math.sin(deg2rad(lon2));
  const z = A * Math.sin(p1) + Bc * Math.sin(p2);
  const lat = rad2deg(Math.atan2(z, Math.sqrt(x * x + y * y)));
  const lon = rad2deg(Math.atan2(y, x));
  return { lat, lon, heading: bearingDeg(lat1, lon1, lat2, lon2) };
}

/**
 * Build an interpolated track from waypoints. Each waypoint:
 * { lat, lon, speedKmh, ... }. Between waypoints, samples are generated
 * at `sampleRateHz` with great-circle interpolation. Speeds are eased
 * linearly between waypoint speeds.
 */
function buildTrack(waypoints, sampleRateHz) {
  if (!waypoints || waypoints.length === 0) return [];
  const dt = 1 / sampleRateHz;
  const track = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const w0 = waypoints[i], w1 = waypoints[i + 1];
    const dist = distanceMeters(w0.lat, w0.lon, w1.lat, w1.lon);
    const v0 = (w0.speedKmh ?? 36) / 3.6;   // m/s
    const v1 = (w1.speedKmh ?? 36) / 3.6;
    // time to traverse (use average speed)
    const vAvg = Math.max(0.5, (v0 + v1) / 2);
    const segTime = dist / vAvg;
    const n = Math.max(2, Math.ceil(segTime * sampleRateHz));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const p = interpolateGC(w0.lat, w0.lon, w1.lat, w1.lon, t);
      const speedKmh = v0 + (v1 - v0) * t;
      track.push({
        t: i * 0 + t,           // local fraction
        lat: p.lat, lon: p.lon, alt: w0.alt ?? 0,
        heading: p.heading,
        speedKmh: Math.max(0, speedKmh),
        seg: i,
      });
    }
  }
  // append final waypoint
  const last = waypoints[waypoints.length - 1];
  track.push({
    t: 1, lat: last.lat, lon: last.lon, alt: last.alt ?? 0,
    heading: 0, speedKmh: last.speedKmh ?? 0, seg: waypoints.length - 1,
  });
  return track;
}

/**
 * Build gps-sdr-sim dynamic-mode motion file lines at a fixed rate (default 10 Hz).
 * Each line: "t[s], lat[deg], lon[deg], height[m]"  (comma-separated, per readUserMotionLLH).
 * Waypoints: { lat, lon, alt, speedKmh }. Returns { lines, durationSec, numPoints }.
 */
function buildMotionLines(waypoints, rateHz = 10) {
  if (!waypoints || waypoints.length < 2) {
    const w = waypoints && waypoints[0];
    if (!w) return { lines: [], durationSec: 0, numPoints: 0 };
    return { lines: [`0.0,${w.lat},${w.lon},${w.alt ?? 0}`], durationSec: 0, numPoints: 1 };
  }
  const dt = 1 / rateHz;
  const lines = [];
  let cumT = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const w0 = waypoints[i], w1 = waypoints[i + 1];
    const dist = distanceMeters(w0.lat, w0.lon, w1.lat, w1.lon);
    const v0 = (w0.speedKmh ?? 36) / 3.6, v1 = (w1.speedKmh ?? 36) / 3.6;
    const vAvg = Math.max(0.5, (v0 + v1) / 2);
    const segTime = dist / vAvg;
    const n = Math.max(1, Math.round(segTime * rateHz));
    for (let k = 0; k < n; k++) {
      const tLocal = k * dt;
      const frac = Math.min(1, tLocal / segTime);
      const p = interpolateGC(w0.lat, w0.lon, w1.lat, w1.lon, frac);
      const alt = (w0.alt ?? 0) + ((w1.alt ?? 0) - (w0.alt ?? 0)) * frac;
      lines.push(`${(cumT + tLocal).toFixed(3)},${p.lat.toFixed(7)},${p.lon.toFixed(7)},${alt.toFixed(2)}`);
    }
    cumT += segTime;
  }
  const last = waypoints[waypoints.length - 1];
  lines.push(`${cumT.toFixed(3)},${last.lat},${last.lon},${last.alt ?? 0}`);
  return { lines, durationSec: cumT, numPoints: lines.length };
}

module.exports = {
  A, B, E2, EP2,
  deg2rad, rad2deg,
  geodeticToECEF, ecefToGeodetic,
  distanceMeters, bearingDeg, destinationPoint, interpolateGC, buildTrack, buildMotionLines,
};
