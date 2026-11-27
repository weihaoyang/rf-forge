// app.js - GNSS Forge renderer logic.
'use strict';

const $ = (id) => document.getElementById(id);
const F = window.forge;

// ---------------- state ----------------
const S = {
  mode: 'static',
  target: { lat: 39.9042, lon: 116.4074, alt: 50 },
  waypoints: [],
  victimPort: null,
  victimBaud: 9600,
  running: false,
  startedAt: 0,
  lastGGA: null,
  lastRMC: null,
};

// ---------------- utils ----------------
const pad = (n, w = 2) => String(n).padStart(w, '0');
function fmtBytes(b) {
  if (b == null) return '—';
  if (b > 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b > 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b > 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}
function fmtDur(ms) {
  const s = Math.floor(ms / 1000);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

function addLog(line, cls = '') {
  const el = $('sys-log');
  const t = new Date().toISOString().slice(11, 23);
  const div = document.createElement('div');
  div.className = 'ln ' + cls;
  div.textContent = `[${t}] ${line}`;
  el.appendChild(div);
  while (el.childNodes.length > 600) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}
function addNmea(line, cls = '') {
  const el = $('nmea-feed');
  const div = document.createElement('div');
  div.className = 'line ' + cls;
  div.textContent = line;
  el.appendChild(div);
  while (el.childNodes.length > 300) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}

// ---------------- clock ----------------
setInterval(() => {
  const d = new Date();
  $('clock').textContent =
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}, 1000);

// ---------------- device scan ----------------
async function scanDevices() {
  addLog('扫描设备…');
  $('btn-scan').disabled = true;
  try {
    const r = await F.invoke('devices:scan');
    // Pluto
    const p = r.pluto || {};
    S.pluto = { present: !!p.present, iioOk: !!p.iioOk, problem: p.problem || null };
    $('dot-pluto').className = 'dot ' + (p.iioOk ? 'ok' : p.present ? 'warn' : 'bad');
    $('pluto-present').textContent = p.present ? '已连接 (0456:B673)' : '未检测到';
    $('pluto-iio').textContent = p.iioOk ? '正常' : (p.problem ? `问题 ${p.problem}` : '—');
    $('pluto-iio').style.color = p.iioOk ? 'var(--accent)' : p.present ? 'var(--warn)' : 'var(--bad)';
    $('tool-sim').textContent = p.tools?.gpsSim ? '就绪' : '缺失';
    $('tool-player').textContent = p.tools?.plutoplayer ? '就绪' : '缺失';

    // victim
    $('victim-port').textContent = r.victimCandidate || (r.serialPorts?.length ? `${r.serialPorts.length} 个串口` : '无串口');
    if (r.victimCandidate && !S.victimPort) {
      S.victimPort = r.victimCandidate;
      $('vt-port').textContent = r.victimCandidate;
      addLog(`检测到受害接收机: ${r.victimCandidate}`, 'ok');
    }
    if (!S.victimPort && r.serialPorts?.length) {
      // prefer the u-blox adapter; never fall back to the Pluto console (COM6)
      // or the PlutoSDR itself (VID 0456)
      const cand = r.serialPorts.find((x) => x.usbVendorId === 0x1546)
        || r.serialPorts.find((x) => /COM/i.test(x.path) && !/COM6/i.test(x.path) && x.usbVendorId !== 0x0456);
      if (cand) { S.victimPort = cand.path; $('vt-port').textContent = cand.path; }
    }
    addLog(`设备扫描完成: ${r.serialPorts?.length || 0} 串口, Pluto IIO ${p.iioOk ? 'OK' : (p.problem ? '问题' + p.problem : '?')}`);
  } catch (e) {
    addLog('设备扫描失败: ' + e.message, 'err');
  }
  $('btn-scan').disabled = false;
}

// ---------------- mission controls ----------------
function setMode(mode) {
  S.mode = mode;
  MapCtl.setMode(mode);
  document.querySelectorAll('#seg-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('static-row').classList.toggle('hidden', mode !== 'static');
  $('track-row').classList.toggle('hidden', mode !== 'track');
  if (mode === 'static' && S.target) MapCtl.setTarget(S.target.lat, S.target.lon);
  if (mode === 'track') MapCtl.setWaypoints(S.waypoints);
  refreshTrackStats();
}

function refreshTrackStats() {
  $('wp-count').textContent = `${S.waypoints.length} 个`;
  if (S.waypoints.length >= 2) {
    F.invoke('geo:preview', S.waypoints).then((r) => {
      if (r.ok) {
        $('track-dist').textContent = (r.totalDistM / 1000).toFixed(2) + ' km';
        $('track-time').textContent = (r.estTimeSec > 0 ? r.estTimeSec + ' s' : '按速度计算');
        MapCtl.addTrackPreview(r.points);
      }
    });
  } else {
    $('track-dist').textContent = '—';
    $('track-time').textContent = '—';
  }
  renderWpList();
}

function renderWpList() {
  const el = $('wp-list');
  el.innerHTML = '';
  S.waypoints.forEach((w, i) => {
    const d = document.createElement('div');
    d.className = 'wp-item';
    d.innerHTML = `<span class="wp-i">${i + 1}</span><span class="wp-ll">${w.lat.toFixed(5)}, ${w.lon.toFixed(5)}</span>`;
    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = '删除航路点';
    del.onclick = () => { S.waypoints.splice(i, 1); refreshTrackStats(); };
    d.appendChild(del);
    el.appendChild(d);
  });
}

function onMapClick(lat, lon) {
  if (S.mode === 'static') {
    S.target = { lat, lon, alt: parseFloat($('in-alt').value) || 0 };
    MapCtl.setTarget(lat, lon);
    $('in-lat').value = lat.toFixed(6);
    $('in-lon').value = lon.toFixed(6);
    $('loc-display').textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  } else {
    const speed = parseFloat($('in-speed').value) || 36;
    const alt = parseFloat($('in-alt').value) || 0;
    S.waypoints.push({ lat, lon, alt, speedKmh: speed });
    MapCtl.setWaypoints(S.waypoints);
    refreshTrackStats();
  }
}
function onMapRightClick() {
  if (S.mode === 'track' && S.waypoints.length) {
    S.waypoints.pop();
    MapCtl.setWaypoints(S.waypoints);
    refreshTrackStats();
  }
}

// ---------------- start / stop ----------------
async function startMission() {
  // Live Pluto health gate (pnputil only, ~1s, no COM5 probe). A stale scan can
  // say "已连接" long after the cable is unplugged; without this check the
  // transmitter restart-loops with "Bad URI: 'usb:'" and the victim just sees
  // real sky for the entire mission (2026-11-26: 8 min of RF silence).
  try {
    const pc = await F.invoke('pluto:check');
    S.pluto = { present: !!pc.present, iioOk: !!pc.iioOk, problem: pc.problem || null };
    if (!pc.iioOk) {
      const why = !pc.present ? '，USB 设备未连接' : (pc.problem ? `，问题代码 ${pc.problem}` : '');
      addLog(`Pluto IIO 接口 (MI_05) 当前不正常${why} — 重新插拔 USB 线缆，点「扫描设备」后再启动`, 'err');
      return;
    }
  } catch (e) {
    addLog('Pluto 状态检查失败: ' + e.message, 'err');
  }
  const params = {
    mode: S.mode,
    durationSec: parseInt($('in-dur').value, 10) || 120,
    attenuation: parseInt($('in-att').value, 10),
    bandwidthMhz: parseFloat($('in-bw').value),
    loop: $('in-loop').checked,
  };
  const simTime = ($('in-simtime').value || '').trim();
  if (simTime) {
    if (!/^\d{4}\/\d{2}\/\d{2},\d{2}:\d{2}:\d{2}$/.test(simTime)) {
      addLog('模拟时间格式应为 YYYY/MM/DD,HH:MM:SS (UTC)', 'err');
      return;
    }
    params.simTimeUtc = simTime;
  }
  if (S.mode === 'static') {
    const lat = parseFloat($('in-lat').value), lon = parseFloat($('in-lon').value);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      params.lat = lat; params.lon = lon;
      params.alt = parseFloat($('in-alt').value) || 0;
      S.target = { lat, lon, alt: params.alt };
      MapCtl.setTarget(lat, lon);
    } else {
      Object.assign(params, S.target);
    }
  } else {
    if (S.waypoints.length < 2) { addLog('轨迹模式至少需要 2 个航路点', 'err'); return; }
    params.waypoints = S.waypoints;
  }
  $('btn-start').disabled = true;
  addLog(`开始任务: ${params.mode} 衰减=${params.attenuation}dB 带宽=${params.bandwidthMhz}MHz 时长=${params.durationSec}s`);
  const r = await F.invoke('forge:start', params);
  if (!r.ok) {
    addLog('启动失败: ' + r.error, 'err');
    $('btn-start').disabled = false;
    setRunningUI(false);
  }
}

async function stopMission() {
  $('btn-stop').disabled = true;
  addLog('停止任务…');
  await F.invoke('forge:stop', {});
}

function setRunningUI(on) {
  S.running = on;
  if (on) S.startedAt = Date.now();
  $('btn-start').classList.toggle('hidden', on);
  $('btn-stop').classList.toggle('hidden', !on);
  // disabled while running (double-click guard); must be ENABLED when idle,
  // otherwise the button stays dead after the first mission ends.
  $('btn-start').disabled = on;
  $('btn-stop').disabled = false;
}

// ---------------- events from main ----------------
F.onLog(({ line }) => {
  addLog(line, /error/i.test(line) ? 'err' : /ready|done|ok/i.test(line) ? 'ok' : '');
});

F.onEvent(({ ev, data }) => {
  if (ev === 'state') {
    const st = data.state;
    $('sp-state').textContent = st;
    const pill = $('state-pill');
    const map = {
      idle: ['pill-idle', '待机'],
      ephemeris: ['pill-warn', '下载星历…'],
      generating: ['pill-warn', '生成信号…'],
      transmitting: ['pill-run', '欺骗中'],
      stopping: ['pill-warn', '停止中…'],
      error: ['pill-bad', '错误'],
    };
    const [cls, label] = map[st] || ['pill-idle', st];
    pill.className = 'pill ' + cls;
    pill.textContent = label;
    if (st === 'transmitting') setRunningUI(true);
    if (st === 'idle' || st === 'error') setRunningUI(false);
  } else if (ev === 'generated') {
    $('sp-file').textContent = data.iqFile ? data.iqFile.split('\\').pop() : '—';
    $('sp-size').textContent = fmtBytes(data.size);
    $('sp-sats').textContent = data.sats != null ? data.sats + ' 颗' : '—';
    $('sat-badge').textContent = `卫星 ${data.sats ?? '—'}`;
    $('sat-badge').className = 'pill pill-run';
    $('run-info').textContent = `信号 ${fmtBytes(data.size)} / ${data.durationSec}s`;
  } else if (ev === 'started') {
    addLog('发射已启动', 'ok');
  } else if (ev === 'tx-state') {
    const on = data.state === 'running' || data.running;
    $('tx-badge').textContent = on ? 'TX 发射中' : 'TX 停止';
    $('tx-badge').className = 'pill ' + (on ? 'pill-run' : 'pill-dim');
    if (data.restartCount != null) $('sp-restarts').textContent = String(data.restartCount);
  }
});

setInterval(() => {
  if (S.running) {
    $('sp-runtime').textContent = fmtDur(Date.now() - S.startedAt);
  }
}, 1000);

// ---------------- victim receiver ----------------
async function openVictim() {
  if (!S.victimPort) { addLog('未检测到受害接收机串口', 'err'); return; }
  const baud = parseInt($('sel-baud').value, 10) || 9600;
  S.victimBaud = baud;
  const r = await F.invoke('victim:open', { port: S.victimPort, baud });
  if (r.ok) {
    addLog(`已监听 ${S.victimPort} @ ${baud}`, 'ok');
    $('dot-victim').className = 'dot ok';
    $('vt-port').textContent = `${S.victimPort} @${baud}`;
  } else {
    addLog('打开串口失败: ' + (r.error || ''), 'err');
    $('dot-victim').className = 'dot bad';
  }
}
async function closeVictim() {
  await F.invoke('victim:close');
  $('dot-victim').className = 'dot';
  addLog('已关闭接收机监听');
}

F.onVictimState(({ open, port }) => {
  $('dot-victim').className = 'dot ' + (open ? 'ok' : '');
  if (port) $('vt-port').textContent = port;
});
F.onVictimSentence(({ s }) => {
  // GGA/RMC drive the fix panel; GSV/GSA are diagnostic (which sats the
  // receiver actually tracks / uses in the solution) — show them too.
  if (/GGA|RMC/.test(s)) addNmea(s, /GGA/.test(s) ? 'fix' : '');
  else if (/GSV|GSA/.test(s)) addNmea(s, 'diag');
});
// NOTE: api.js wraps the fix as { f } (same convention as { s } / state), so destructure.
F.onVictimFix(({ f }) => {
  if (/GGA/.test(f.type)) S.lastGGA = f;
  if (/RMC/.test(f.type)) S.lastRMC = f;
  const g = S.lastGGA, rmc = S.lastRMC;
  const lat = (g && g.lat) != null ? g.lat : rmc?.lat;
  const lon = (g && g.lon) != null ? g.lon : rmc?.lon;
  if (lat != null && lon != null) {
    $('vt-lat').textContent = lat.toFixed(6);
    $('vt-lon').textContent = lon.toFixed(6);
    MapCtl.setVictim(lat, lon);
    if (g) {
      $('vt-alt').textContent = g.alt != null ? g.alt.toFixed(1) : '—';
      $('vt-sats').textContent = String(g.sats);
      $('vt-dop').textContent = g.hdop != null ? g.hdop.toFixed(1) : '—';
      $('vt-quality').textContent = ['无效', '单点定位', '差分定位', '3D 定位', '伪距差分'][g.fix] || ('Q' + g.fix);
    }
    if (rmc) $('vt-spd').textContent = rmc.speedKnots != null ? (rmc.speedKnots * 0.5144).toFixed(1) : '—';
    // spoof check: victim near spoof target?
    if (S.target && Math.abs(lat - S.target.lat) < 0.01 && Math.abs(lon - S.target.lon) < 0.01 && g && g.fix >= 1) {
      const pill = $('state-pill');
      if (S.running) pill.textContent = '欺骗成功 ✓';
    }
  }
});

// ---------------- wiring ----------------
document.addEventListener('DOMContentLoaded', () => {
  MapCtl.init();
  MapCtl._state.onMapClick = onMapClick;
  MapCtl._state.onMapRightClick = onMapRightClick;
  MapCtl.setTarget(S.target.lat, S.target.lon);
  $('in-lat').value = S.target.lat;
  $('in-lon').value = S.target.lon;
  $('loc-display').textContent = `${S.target.lat}, ${S.target.lon}`;

  document.querySelectorAll('#seg-mode button').forEach((b) => {
    b.onclick = () => setMode(b.dataset.mode);
  });

  $('btn-scan').onclick = scanDevices;
  $('btn-start').onclick = startMission;
  $('btn-stop').onclick = stopMission;
  $('btn-logclear').onclick = () => { $('sys-log').innerHTML = ''; };
  $('btn-vopen').onclick = openVictim;
  $('btn-vclose').onclick = closeVictim;

  $('in-att').oninput = (e) => { $('att-val').textContent = e.target.value + ' dB'; };
  $('in-bw').oninput = (e) => { $('bw-val').textContent = parseFloat(e.target.value).toFixed(1) + ' MHz'; };
  $('in-lat').onchange = $('in-lon').onchange = () => {
    const lat = parseFloat($('in-lat').value), lon = parseFloat($('in-lon').value);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      S.target = { lat, lon, alt: parseFloat($('in-alt').value) || 0 };
      MapCtl.setTarget(lat, lon);
      $('loc-display').textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    }
  };
  $('in-speed').onchange = refreshTrackStats;

  scanDevices();
  F.invoke('app:info').then((info) => addLog(`${info.name} v${info.version} 就绪`));
});

// ---------------- integration API for map UI (search / locate / route) ----------------
window.GF = {
  getState: () => ({ mode: S.mode, target: S.target, waypoints: S.waypoints, running: S.running }),
  getTarget: () => S.target,
  getVictimFix: () => (S.lastGGA && S.lastGGA.fix >= 1 && S.lastGGA.lat != null ? S.lastGGA : null),
  setTarget(lat, lon, label) {
    const alt = parseFloat($('in-alt').value) || 0;
    S.target = { lat, lon, alt };
    MapCtl.setTarget(lat, lon);
    $('in-lat').value = lat.toFixed(6);
    $('in-lon').value = lon.toFixed(6);
    $('loc-display').textContent = label ? String(label).slice(0, 42) : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  },
  addWaypoint(lat, lon) {
    const speed = parseFloat($('in-speed').value) || 36;
    const alt = parseFloat($('in-alt').value) || 0;
    S.waypoints.push({ lat, lon, alt, speedKmh: speed });
    MapCtl.setWaypoints(S.waypoints);
    refreshTrackStats();
  },
  setWaypoints(pts) {
    S.waypoints = pts;
    setMode('track');
    MapCtl.setWaypoints(S.waypoints);
    refreshTrackStats();
  },
  log: addLog,
};
