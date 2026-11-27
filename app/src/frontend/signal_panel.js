// signal_panel.js - signal generator + offline IQ analyzer views
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  let ivData = null;

  // ---------------- generator ----------------
  async function generate() {
    const p = {
      kind: $('sg-kind').value,
      freq: (parseFloat($('sg-freq').value) || 433.92) * 1e6,
      offset: (parseFloat($('sg-offset').value) || 100) * 1000,
      seconds: parseFloat($('sg-sec').value) || 3,
      tone: parseFloat($('sg-tone').value) || 1000,
      ctcss: parseFloat($('sg-ctcss').value) || 177.3,
    };
    $('sg-run').disabled = true;
    let r;
    try { r = await F.invoke('siggen:generate', p); } catch (e) { r = { ok: false, error: e.message }; }
    $('sg-run').disabled = false;
    if (!r.ok) { $('sg-note').textContent = '生成失败：' + r.error; return; }
    $('sg-note').textContent = `已生成 ${r.file}（${r.meta.seconds}s，频偏 ${(p.offset / 1000).toFixed(0)} kHz）— 已放入「录制 / 重放」库，可直接发射`;
  }

  // ---------------- offline analyzer ----------------
  async function fillFiles() {
    const sel = $('iv-file');
    if (!sel) return;
    let list = [];
    try { list = await F.invoke('iq:list'); } catch {}
    sel.innerHTML = '';
    for (const m of list) {
      const o = document.createElement('option');
      o.value = m.file;
      o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz · ${(m.durationSec || 0).toFixed(1)}s`;
      sel.appendChild(o);
    }
  }

  function drawSpec(data) {
    const c = $('iv-spec');
    const W = c.clientWidth || 800, H = 260;
    if (c.width !== W) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#eef0f3';
    for (let i = 1; i < 4; i++) {
      const y = (H * i) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    const n = data.spec.length;
    const lo = Math.min(...data.spec) - 2, hi = Math.max(...data.spec) + 2;
    const yOf = (v) => H - ((v - lo) / (hi - lo)) * (H - 12) - 6;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i < n; i++) ctx.lineTo((i / (n - 1)) * W, yOf(data.spec[i]));
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(10,127,94,.10)';
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W, y = yOf(data.spec[i]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#0a7f5e';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawWater(data) {
    const c = $('iv-water');
    const ctx = c.getContext('2d');
    const bins = data.spec.length, rows = data.rows;
    if (c.width !== bins) { c.width = bins; c.height = 300; }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    const rowH = Math.max(1, Math.floor(c.height / Math.max(1, rows.length)));
    rows.forEach((row, ri) => {
      const img = ctx.createImageData(bins, 1);
      for (let i = 0; i < bins; i++) {
        const v = row[i] / 255;
        const r = Math.round(255 - 245 * v);
        const g = Math.round(255 - 128 * Math.max(0, v - 0.45) - 10 * v);
        const b = Math.round(255 - 230 * Math.max(0, 0.6 - v));
        img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, c.height - (ri + 1) * rowH);
      if (rowH > 1) { /* one row per line; fill remaining via scale below */ }
    });
  }

  async function analyze() {
    const name = $('iv-file').value;
    if (!name) { $('iv-note').textContent = '请先选择 IQ 文件'; return; }
    $('iv-run').disabled = true;
    let r;
    try { r = await F.invoke('iq:analyze', { name }); } catch (e) { r = { ok: false, error: e.message }; }
    $('iv-run').disabled = false;
    if (!r.ok) { $('iv-note').textContent = '分析失败：' + r.error; return; }
    ivData = r;
    drawSpec(r);
    drawWater(r);
    const f = r.meta.freq ? r.meta.freq / 1e6 : 0;
    $('iv-meta').textContent =
      `文件 ${r.name} · ${r.duration}s · ${(r.rate / 1e6).toFixed(2)} MSPS · ` +
      `峰值 ${r.peakHz / 1000 >= 1000 ? (r.peakHz / 1e6).toFixed(3) + ' MHz' : Math.round(r.peakHz / 1000) + ' kHz'} (相对中心) · ` +
      `动态 ${(r.maxDb - r.minDb).toFixed(1)} dB${f ? ' · 原始中心 ' + f.toFixed(3) + ' MHz' : ''}`;
    $('iv-note').textContent = '';
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('sg-run').onclick = generate;
    $('iv-run').onclick = analyze;
    fillFiles();
    window.addEventListener('view:shown', (e) => {
      if (e.detail === 'iqview') { fillFiles(); if (ivData) { drawSpec(ivData); drawWater(ivData); } }
    });
    window.addEventListener('resize', () => { if (ivData && Shell.get() === 'iqview') drawSpec(ivData); });
  });
})();
