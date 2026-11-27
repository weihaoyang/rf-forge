// map.js - Leaflet map for GNSS Forge (spoof target, waypoints, victim fix).
'use strict';

const MapCtl = (() => {
  let map = null;
  let baseLayer = null;
  const layers = {
    target: null,    // spoof position marker
    victim: null,    // victim receiver fix marker
    trackLine: null,
    trackPoly: null,
    wpMarkers: [],   // waypoint div markers
    search: null,    // searched-place marker
    here: null,      // current-position marker
    routeCasing: null,
    routeLine: null,
  };

  function init() {
    map = L.map('map', { zoomControl: true, preferCanvas: true }).setView([39.9042, 116.4074], 13);
    // Basemaps — keyless, free, WGS-84 (unlike AMap/Tencent GCJ-02, which
    // would shift the selected target by ~300-500 m on the map). Carto's
    // basemaps now demand an API key (watermarked tiles), so the light
    // minimal layer is Esri Light Gray Canvas + its reference labels.
    // Each base layer is a complete package (base + labels), so switching
    // in the layer control never leaves a label-less map.
    const light = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
        maxNativeZoom: 16, maxZoom: 19,
      }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; Esri', maxNativeZoom: 16, maxZoom: 19,
      }),
    ]);
    const sat = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; Esri, Maxar, Earthstar Geographics', maxZoom: 19,
      }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; Esri', maxZoom: 19,
      }),
    ]);
    const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
    });
    baseLayer = light;
    light.addTo(map);
    L.control.layers(
      { '浅色地图': light, '卫星影像': sat, '街道地图': street },
      null,
      { position: 'topright', collapsed: true }
    ).addTo(map);

    map.on('click', (e) => {
      if (state.onMapClick) state.onMapClick(e.latlng.lat, e.latlng.lng);
    });
    map.on('contextmenu', (e) => {
      if (state.onMapRightClick) state.onMapRightClick(e.latlng.lat, e.latlng.lng);
    });
    return true;
  }

  const state = { onMapClick: null, onMapRightClick: null };

  function setMode(mode) {
    // mode: 'static' | 'track'
    state.mode = mode;
  }
  function getMode() { return state.mode; }

  function setTarget(lat, lon) {
    if (layers.target) map.removeLayer(layers.target);
    layers.target = L.marker([lat, lon], {
      icon: L.divIcon({ className: '', html: '<div class="mk-target"></div>', iconSize: [26, 26], iconAnchor: [13, 13] }),
      zIndexOffset: 900,
    }).addTo(map).bindTooltip('欺骗位置', { direction: 'top', offset: [0, -12] });
  }

  function clearTarget() {
    if (layers.target) { map.removeLayer(layers.target); layers.target = null; }
  }

  function setVictim(lat, lon) {
    if (layers.victim) {
      layers.victim.setLatLng([lat, lon]);
    } else {
      layers.victim = L.marker([lat, lon], {
        icon: L.divIcon({ className: '', html: '<div class="mk-victim"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
        zIndexOffset: 800,
      }).addTo(map).bindTooltip('接收机定位', { direction: 'top', offset: [0, -12] });
    }
  }

  function clearVictim() {
    if (layers.victim) { map.removeLayer(layers.victim); layers.victim = null; }
  }

  /** wps: [{lat, lon}] -> numbered markers + polyline */
  function setWaypoints(wps) {
    for (const m of layers.wpMarkers) map.removeLayer(m);
    layers.wpMarkers = [];
    if (layers.trackLine) map.removeLayer(layers.trackLine);
    if (layers.trackPoly) map.removeLayer(layers.trackPoly);
    layers.trackLine = null;
    if (!wps || wps.length === 0) return;
    wps.forEach((w, i) => {
      const m = L.marker([w.lat, w.lon], {
        icon: L.divIcon({ className: '', html: `<div class="mk-wp">${i + 1}</div>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
        zIndexOffset: 700,
      }).addTo(map).bindTooltip(`航路点 ${i + 1}`, { direction: 'top', offset: [0, -10] });
      layers.wpMarkers.push(m);
    });
    const latlngs = wps.map((w) => [w.lat, w.lon]);
    layers.trackLine = L.polyline(latlngs, { color: '#38bdf8', weight: 3, dashArray: '8 6', opacity: 0.9 }).addTo(map);
    if (latlngs.length >= 3) {
      layers.trackPoly = L.polygon(latlngs, { color: '#38bdf8', weight: 1, fillColor: '#38bdf8', fillOpacity: 0.08 }).addTo(map);
    }
  }

  function fitToPoints(pts) {
    if (!pts || pts.length === 0) return;
    map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])).pad(0.3));
  }

  function centerOn(lat, lon, zoom) {
    map.setView([lat, lon], zoom || map.getZoom());
  }

  function flyTo(lat, lon, zoom) {
    if (!map) return;
    map.flyTo([lat, lon], zoom || Math.max(map.getZoom(), 15), { duration: 0.6 });
  }

  // the map lives in a view that can be display:none; after showing it again
  // Leaflet must recompute its size or it renders blank / half-tiled.
  function refresh() {
    if (!map) return;
    setTimeout(() => { try { map.invalidateSize(); } catch {} }, 60);
  }

  function setSearchMarker(lat, lon, label) {
    if (layers.search) map.removeLayer(layers.search);
    layers.search = L.marker([lat, lon], {
      icon: L.divIcon({ className: '', html: '<div class="mk-search"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }),
      zIndexOffset: 950,
    }).addTo(map);
    if (label) layers.search.bindTooltip(label, { direction: 'top', offset: [0, -9] });
  }
  function clearSearchMarker() {
    if (layers.search) { map.removeLayer(layers.search); layers.search = null; }
  }

  function setHereMarker(lat, lon) {
    if (layers.here) { layers.here.setLatLng([lat, lon]); return; }
    layers.here = L.marker([lat, lon], {
      icon: L.divIcon({ className: '', html: '<div class="mk-here"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
      zIndexOffset: 940,
    }).addTo(map).bindTooltip('当前位置', { direction: 'top', offset: [0, -10] });
  }
  function clearHereMarker() {
    if (layers.here) { map.removeLayer(layers.here); layers.here = null; }
  }

  /** coords: [[lat, lon], ...] — planned route (blue, white casing) */
  function setRoute(coords) {
    clearRoute();
    if (!coords || coords.length < 2) return;
    layers.routeCasing = L.polyline(coords, {
      color: '#ffffff', weight: 9, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false,
    }).addTo(map);
    layers.routeLine = L.polyline(coords, {
      color: '#2563eb', weight: 4, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false,
    }).addTo(map);
  }
  function clearRoute() {
    for (const k of ['routeCasing', 'routeLine']) {
      if (layers[k]) { map.removeLayer(layers[k]); layers[k] = null; }
    }
  }
  function fitRoute() {
    if (layers.routeLine) map.fitBounds(layers.routeLine.getBounds().pad(0.12));
  }

  function addTrackPreview(points) {
    // faint dotted preview of the interpolated track (from geo:preview)
    if (layers.trackPoly) map.removeLayer(layers.trackPoly);
    layers.trackPoly = L.polyline(
      (points || []).map((p) => [p.lat, p.lon]),
      { color: '#35e08d', weight: 2, dashArray: '2 8', opacity: 0.75 }
    ).addTo(map);
  }

  return {
    init, setMode, getMode,
    setTarget, clearTarget,
    setVictim, clearVictim,
    setWaypoints, addTrackPreview,
    fitToPoints, centerOn, flyTo, refresh,
    setSearchMarker, clearSearchMarker,
    setHereMarker, clearHereMarker,
    setRoute, clearRoute, fitRoute,
    _state: state,
  };
})();
