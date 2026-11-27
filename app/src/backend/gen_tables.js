// gen_tables.js - Extract sinTable512/cosTable512/ant_pat_db from gpssim.c into gps_sim_tables.js
'use strict';
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync('F:/pluto/gps-sdr-sim/gpssim.c', 'utf8');

function extractArray(name) {
  const start = src.indexOf(name);
  if (start < 0) throw new Error('not found: ' + name);
  const brace = src.indexOf('{', start);
  let depth = 0, end = brace;
  for (let i = brace; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  const body = src.slice(brace + 1, end);
  const nums = body.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g).map(Number);
  return nums;
}

const sinT = extractArray('int sinTable512');
const cosT = extractArray('int cosTable512');
const antDb = extractArray('ant_pat_db');

if (sinT.length !== 512 || cosT.length !== 512) throw new Error('bad table lengths ' + sinT.length + '/' + cosT.length);
if (antDb.length !== 37) throw new Error('bad ant_pat_db length ' + antDb.length);

function arr(n, vals) {
  const lines = [];
  for (let i = 0; i < vals.length; i += 16) {
    lines.push('  ' + vals.slice(i, i + 16).join(', '));
  }
  return n + ' = [\n' + lines.join(',\n') + ',\n];';
}

const out = `// gps_sim_tables.js - Tables extracted verbatim from gps-sdr-sim (gpssim.c lines 15-91).
// sinTable512/cosTable512: 512-entry sin/cos lookup (amplitude ~250) used by the IQ loop.
// antPatDb: receiver antenna pattern in dB (37 entries, 5-degree boresight steps, 0..180 deg).
'use strict';
${arr('const sinTable512', sinT)}
${arr('const cosTable512', cosT)}
${arr('const antPatDb', antDb)}
module.exports = { sinTable512, cosTable512, antPatDb };
`;

const dst = path.join(__dirname, 'gps_sim_tables.js');
fs.writeFileSync(dst, out);
console.log('WROTE', dst, out.length, 'bytes');
console.log('sinTable512[0..3] =', sinT.slice(0, 4).join(','), ' cosTable512[0] =', cosT[0]);
console.log('antPatDb[0..3] =', antDb.slice(0, 4).join(','));
