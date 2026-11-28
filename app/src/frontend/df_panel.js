// df_panel.js - direction finding view
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;

  function show(r) {
    if (!r.ok) { $('df-note').textContent = '失败：' + (r.error || '未知错误'); return; }
    $('df-note').textContent = r.expectedDeg != null
      ? (Math.abs(r.angleDeg - r.expectedDeg) < 2 ? '算法自测通过：合成 35° → 估计 ' + r.angleDeg + '°' : '自测偏差过大：' + r.angleDeg + '°')
      : '分析完成';
    $('df-angle').textContent = r.angleDeg + ' °';
    $('df-phase').textContent = r.phaseDeg + ' °';
    $('df-coh').textContent = r.coherence;
    $('df-samples').textContent = `${r.samples} / ${r.frames}`;
  }

  async function run() {
    const name = $('df-file').value;
    if (!name) { $('df-note').textContent = '请选择双通道 IQ 文件'; return; }
    let r;
    try { r = await F.invoke('df:analyze', { name, spacing: parseFloat($('df-spacing').value) || 1 }); }
    catch (e) { r = { ok: false, error: e.message }; }
    show(r);
  }

  async function selftest() {
    let r;
    try { r = await F.invoke('df:selftest'); } catch (e) { r = { ok: false, error: e.message }; }
    show(r);
  }

  async function fill() {
    let list = [];
    try { list = await F.invoke('df:list'); } catch {}
    const sel = $('df-file');
    sel.innerHTML = '';
    for (const m of list) {
      const o = document.createElement('option');
      o.value = m.file;
      o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`;
      sel.appendChild(o);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('df-run').onclick = run;
    $('df-selftest').onclick = selftest;
    fill();
    window.addEventListener('view:shown', (e) => { if (e.detail === 'df') fill(); });
  });
})();
