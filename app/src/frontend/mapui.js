// mapui.js - place search, current-position locate, route planning (all keyless)
//   search : Photon (primary) -> Nominatim (fallback), both WGS-84
//   locate : victim receiver fix -> spoof target -> IP approximation (last resort)
//   route  : Valhalla demo (auto/pedestrian/bicycle) -> OSRM driving (fallback)
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const PROFILES = { auto: '驾车', pedestrian: '步行', bicycle: '骑行' };
  let results = [];
  let routeCoords = null;

  // ---------------- small helpers ----------------
  const setNote = (txt) => {
    const n = $('search-note');
    n.textContent = txt || '';
    n.classList.toggle('hidden', !txt);
  };
  const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m');
  const fmtDur = (s) => {
    const min = Math.max(1, Math.round(s / 60));
    return min >= 60 ? Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分' : min + ' 分钟';
  };
  function parseLatLon(s) {
    const m = String(s || '').match(/^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,，;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
    if (!m) return null;
    const lat = parseFloat(m[1]), lon = parseFloat(m[2]);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
  }

  // polyline6 (Valhalla leg shape) -> [[lat, lon], ...]
  function decodePolyline6(str, precision = 6) {
    const factor = Math.pow(10, precision);
    let idx = 0, lat = 0, lon = 0;
    const out = [];
    while (idx < str.length) {
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += result & 1 ? ~(result >> 1) : result >> 1;
      shift = 0; result = 0;
      do { b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lon += result & 1 ? ~(result >> 1) : result >> 1;
      out.push([lat / factor, lon / factor]);
    }
    return out;
  }

  // ---------------- geocoding ----------------
  async function geocode(q) {
    const out = [];
    try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6`, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const j = await r.json();
        for (const f of j.features || []) {
          const p = f.properties || {};
          const name = p.name || p.street || p.city || q;
          const addr = [p.street && p.street !== name ? p.street : '', p.district, p.city, p.state, p.country]
            .filter(Boolean).join(' · ');
          out.push({ lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], name, addr });
        }
      }
    } catch {}
    if (!out.length) {
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const j = await r.json();
          for (const x of j) {
            out.push({ lat: +x.lat, lon: +x.lon, name: x.name || String(x.display_name || '').split(',')[0], addr: x.display_name });
          }
        }
      } catch {}
    }
    return out;
  }

  // ---------------- search box ----------------
  function renderResults(list) {
    const el = $('search-results');
    el.innerHTML = '';
    results = list;
    if (!list.length) { el.classList.add('hidden'); return; }
    list.forEach((it, i) => {
      const d = document.createElement('div');
      d.className = 'it';
      const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = it.name;
      const ad = document.createElement('div'); ad.className = 'ad';
      ad.textContent = it.addr || `${it.lat.toFixed(5)}, ${it.lon.toFixed(5)}`;
      d.appendChild(nm); d.appendChild(ad);
      d.onclick = () => pickResult(i);
      el.appendChild(d);
    });
    el.classList.remove('hidden');
  }

  function pickResult(i) {
    const it = results[i];
    if (!it) return;
    $('search-results').classList.add('hidden');
    $('map-search').value = it.name;
    MapCtl.flyTo(it.lat, it.lon, 16);
    MapCtl.setSearchMarker(it.lat, it.lon, it.name);
    // same semantics as clicking the map: static -> spoof target, track -> waypoint
    if (GF.getState().mode === 'static') {
      GF.setTarget(it.lat, it.lon, it.name);
      setNote(`已设为欺骗位置：${it.name}`);
      GF.log(`搜索定位：${it.name} → 欺骗位置 ${it.lat.toFixed(5)}, ${it.lon.toFixed(5)}`, 'ok');
    } else {
      GF.addWaypoint(it.lat, it.lon);
      setNote(`已添加航路点：${it.name}（共 ${GF.getState().waypoints.length} 个）`);
      GF.log(`搜索定位：${it.name} → 航路点`, 'ok');
    }
  }

  let searchTimer = null;
  function initSearch() {
    const input = $('map-search');
    input.addEventListener('input', () => {
      setNote('');
      clearTimeout(searchTimer);
      const q = input.value.trim();
      if (q.length < 2) { $('search-results').classList.add('hidden'); return; }
      searchTimer = setTimeout(async () => {
        const list = await geocode(q);
        if (input.value.trim() === q) renderResults(list);
      }, 350);
    });
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Escape') { $('search-results').classList.add('hidden'); return; }
      if (e.key !== 'Enter') return;
      clearTimeout(searchTimer);
      const q = input.value.trim();
      if (!q) return;
      const ll = parseLatLon(q);
      if (ll) {
        MapCtl.flyTo(ll.lat, ll.lon, 16);
        MapCtl.setSearchMarker(ll.lat, ll.lon, '坐标点');
        if (GF.getState().mode === 'static') {
          GF.setTarget(ll.lat, ll.lon, '坐标点');
          setNote(`已设为欺骗位置：${ll.label}`);
        } else {
          GF.addWaypoint(ll.lat, ll.lon);
          setNote(`已添加航路点：${ll.label}`);
        }
        return;
      }
      setNote('搜索中…');
      const list = await geocode(q);
      if (!list.length) { setNote('未找到该地点'); return; }
      renderResults(list);
      pickResult(0);
    });
    document.addEventListener('click', (e) => {
      if (!$('search-card').contains(e.target)) $('search-results').classList.add('hidden');
    });
  }

  // ---------------- locate current position ----------------
  function locateEndpoint() {
    const v = GF.getVictimFix();
    if (v) return { lat: v.lat, lon: v.lon, label: '接收机定位' };
    const t = GF.getTarget();
    if (t) return { lat: t.lat, lon: t.lon, label: '欺骗位置' };
    return null;
  }

  async function locateMe() {
    const btn = $('btn-locate');
    btn.classList.add('on');
    try {
      const ep = locateEndpoint();
      if (ep) {
        MapCtl.setHereMarker(ep.lat, ep.lon);
        MapCtl.flyTo(ep.lat, ep.lon, 16);
        const srch = ep.label === '接收机定位' ? '接收机定位' : '欺骗位置（接收机当前无定位）';
        setNote(`当前位置：${srch} ${ep.lat.toFixed(5)}, ${ep.lon.toFixed(5)}`);
        return;
      }
      // last resort: IP geolocation (note: a VPN/proxy makes this wrong)
      let ll = null;
      try {
        const r = await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(5000) });
        if (r.ok) {
          const j = await r.json();
          const [la, lo] = String(j.loc || '').split(',').map(Number);
          if (isFinite(la) && isFinite(lo)) {
            ll = { lat: la, lon: lo, label: [j.city, j.region, j.country].filter(Boolean).join(', ') };
          }
        }
      } catch {}
      if (!ll) throw new Error('接收机无定位，IP 查询失败');
      MapCtl.setHereMarker(ll.lat, ll.lon);
      MapCtl.flyTo(ll.lat, ll.lon, 10);
      setNote(`当前位置：IP 近似（${ll.label}）— 使用代理/VPN 时可能不准`);
      GF.log(`定位：IP 近似 ${ll.label} ${ll.lat.toFixed(4)}, ${ll.lon.toFixed(4)}`, '');
    } catch (e) {
      setNote('定位失败：' + e.message);
    } finally {
      setTimeout(() => btn.classList.remove('on'), 700);
    }
  }

  // ---------------- route planning ----------------
  const ep = { from: null, to: null, fromText: '', toText: '' };

  function setEp(which, e) {
    ep[which] = e;
    const fmt = `${e.label || '选点'} (${e.lat.toFixed(4)}, ${e.lon.toFixed(4)})`;
    ep[which + 'Text'] = fmt;
    $(which === 'from' ? 'rd-from' : 'rd-to').value = fmt;
    setNote('');
  }

  async function resolveEp(which) {
    const input = $(which === 'from' ? 'rd-from' : 'rd-to');
    const v = input.value.trim();
    if (!v || v === ep[which + 'Text']) return;
    const ll = parseLatLon(v);
    if (ll) return setEp(which, ll);
    setNote('搜索中…');
    const list = await geocode(v);
    if (!list.length) { setNote('未找到：' + v); return; }
    setEp(which, { lat: list[0].lat, lon: list[0].lon, label: list[0].name });
  }

  async function planRoute() {
    if (!ep.from) { setNote('请先设置起点（点 ◎ 用当前定位，或输入地点）'); return; }
    if (!ep.to) { setNote('请先设置终点（点 ⊕ 用欺骗位置，或输入地点）'); return; }
    const prof = document.querySelector('#seg-prof button.on')?.dataset.prof || 'auto';
    const btn = $('btn-plan');
    btn.disabled = true;
    setNote('规划中…');
    try {
      let coords = null, distM = 0, durS = 0;
      try {
        const body = {
          locations: [{ lat: ep.from.lat, lon: ep.from.lon }, { lat: ep.to.lat, lon: ep.to.lon }],
          costing: prof,
          directions_options: { units: 'kilometers' },
        };
        const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)), { signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!j.trip) throw new Error(j.error || '无路线');
        coords = [];
        for (const leg of j.trip.legs) coords.push(...decodePolyline6(leg.shape));
        distM = j.trip.summary.length * 1000;
        durS = j.trip.summary.time;
      } catch (e) {
        // fallback: OSRM demo (driving only)
        const r2 = await fetch(`https://router.project-osrm.org/route/v1/driving/${ep.from.lon},${ep.from.lat};${ep.to.lon},${ep.to.lat}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(10000) });
        const j2 = await r2.json();
        if (!j2.routes || !j2.routes.length) throw new Error(j2.message || '无路线');
        coords = j2.routes[0].geometry.coordinates.map(([lon, lat]) => [lat, lon]);
        distM = j2.routes[0].distance;
        durS = j2.routes[0].duration;
        setNote('Valhalla 不可用，已回退 OSRM（仅驾车）');
      }
      routeCoords = coords;
      MapCtl.setRoute(coords);
      MapCtl.fitRoute();
      setNote('');
      const res = $('route-res');
      res.innerHTML = '';
      const b = document.createElement('b');
      b.textContent = `${fmtDist(distM)} · 约 ${fmtDur(durS)}`;
      const s = document.createElement('span');
      s.textContent = ` ${PROFILES[prof]}`;
      res.appendChild(b); res.appendChild(s);
      $('btn-use-route').classList.remove('hidden');
      $('btn-clear-route').classList.remove('hidden');
      GF.log(`路线规划：${ep.from.label} → ${ep.to.label}，${fmtDist(distM)}，约 ${fmtDur(durS)}（${PROFILES[prof]}）`, 'ok');
    } catch (e) {
      setNote('路线规划失败：' + e.message);
    } finally {
      btn.disabled = false;
    }
  }

  function useRouteAsTrack() {
    if (!routeCoords || routeCoords.length < 2) return;
    const n = routeCoords.length;
    const step = Math.max(1, Math.ceil(n / 40));
    const pts = [];
    for (let i = 0; i < n; i += step) pts.push({ lat: routeCoords[i][0], lon: routeCoords[i][1] });
    const last = routeCoords[n - 1];
    const tail = pts[pts.length - 1];
    if (!tail || tail.lat !== last[0] || tail.lon !== last[1]) pts.push({ lat: last[0], lon: last[1] });
    GF.setWaypoints(pts);
    MapCtl.clearRoute();
    $('btn-use-route').classList.add('hidden');
    $('btn-clear-route').classList.add('hidden');
    setNote(`已转为 ${pts.length} 个航路点（轨迹模式），可直接开始`);
    GF.log(`路线 → ${pts.length} 个航路点`, 'ok');
  }

  function clearRouteAll() {
    routeCoords = null;
    MapCtl.clearRoute();
    $('route-res').textContent = '';
    $('btn-use-route').classList.add('hidden');
    $('btn-clear-route').classList.add('hidden');
    setNote('');
  }

  function initRoute() {
    $('btn-route').onclick = () => {
      const card = $('route-card');
      card.classList.toggle('hidden');
      $('btn-route').classList.toggle('on', !card.classList.contains('hidden'));
      if (!card.classList.contains('hidden')) {
        const here = locateEndpoint();
        if (!ep.from && here) setEp('from', here);
        const t = GF.getTarget();
        if (!ep.to && t) setEp('to', { lat: t.lat, lon: t.lon, label: '欺骗位置' });
      }
    };
    $('btn-from-here').onclick = () => {
      const e = locateEndpoint();
      if (!e) { setNote('接收机无定位，且未设置欺骗位置'); return; }
      setEp('from', e);
    };
    $('btn-to-target').onclick = () => {
      const t = GF.getTarget();
      if (!t) { setNote('尚未设置欺骗位置'); return; }
      setEp('to', { lat: t.lat, lon: t.lon, label: '欺骗位置' });
    };
    $('rd-from').addEventListener('keydown', (e) => { if (e.key === 'Enter') resolveEp('from'); });
    $('rd-to').addEventListener('keydown', (e) => { if (e.key === 'Enter') resolveEp('to'); });
    $('rd-from').addEventListener('blur', () => resolveEp('from'));
    $('rd-to').addEventListener('blur', () => resolveEp('to'));
    document.querySelectorAll('#seg-prof button').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('#seg-prof button').forEach((x) => x.classList.toggle('on', x === b));
      };
    });
    $('btn-plan').onclick = planRoute;
    $('btn-use-route').onclick = useRouteAsTrack;
    $('btn-clear-route').onclick = clearRouteAll;
  }

  // ---------------- init ----------------
  document.addEventListener('DOMContentLoaded', () => {
    initSearch();
    initRoute();
    $('btn-locate').onclick = locateMe;
  });
})();
