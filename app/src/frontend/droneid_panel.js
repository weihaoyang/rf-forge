// droneid_panel.js - DJI DroneID detection view
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;

  function set(id, text) { const e = $(id); if (e) e.textContent = text; }

  async function run() {
    const p = {
      freq: (parseFloat($('di-freq').value) || 2429.5) * 1e6,
      rate: (parseFloat($('di-rate').value) || 25) * 1e6,
      seconds: parseFloat($('di-sec').value) || 1,
    };
    $('di-run').disabled = true;
    $('di-run').textContent = '侦测中…';
    $('di-note').textContent = `采集中：${(p.freq / 1e6).toFixed(1)} MHz / ${(p.rate / 1e6).toFixed(2)} MSPS / ${p.seconds}s …`;
    let r;
    try { r = await F.invoke('droneid:run', p); } catch (e) { r = { ok: false, error: e.message }; }
    $('di-run').disabled = false;
    $('di-run').textContent = '开始侦测';
    if (!r.ok) { $('di-note').textContent = '失败：' + r.error; return; }

    const frames = r.frames || 0;
    $('di-note').textContent = frames > 0
      ? `侦测到 ${frames} 个 DroneID 帧（CRC ${r.crcValid === 1 ? '有效' : '无效'}）`
      : `未侦测到 DroneID 帧（采集 ${((r.capturedBytes || 0) / 1e6).toFixed(1)} MB — 若 Pluto USB 吞吐不足请换 HackRF/USRP）`;
    set('di-serial', r.serial || '—');
    set('di-lat', r.latitude ? r.latitude.toFixed(6) : '—');
    set('di-lon', r.longitude ? r.longitude.toFixed(6) : '—');
    set('di-alt', r.altitudeM ? `${r.altitudeM.toFixed(1)} / ${(r.heightM || 0).toFixed(1)} m` : '—');
    set('di-alat', r.appLatitude ? r.appLatitude.toFixed(6) : '—');
    set('di-alon', r.appLongitude ? r.appLongitude.toFixed(6) : '—');
    set('di-frames', `${frames} / ${r.crcValid ?? '—'}`);
    set('di-bytes', `${((r.capturedBytes || 0) / 1e6).toFixed(1)} MB`);
    $('di-json').textContent = r.json || '(无解码帧)';
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('di-run').onclick = run;
  });
})();
