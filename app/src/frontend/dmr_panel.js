// dmr_panel.js - DMR/PDT 4FSK detector view
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;

  function show(r) {
    if (!r.ok) { $('dm-note').textContent = '失败：' + (r.error || '未知错误'); return; }
    if (r.expected) {
      $('dm-note').textContent = r.detected ? '算法自测通过：合成 4FSK 被正确识别' : '算法自测未通过';
    } else {
      $('dm-note').textContent = r.note || '';
    }
    $('dm-detected').textContent = r.detected ? '检出 ✓' : '未检出';
    $('dm-detected').className = r.detected ? 'st-ok' : 'st-bad';
    $('dm-levels').textContent = (r.levelsHz || []).map((v) => v + ' Hz').join(' / ') || '—';
    $('dm-spacing').textContent = (r.spacingHz || 0) + ' Hz';
    $('dm-conf').textContent = (r.confidence || 0).toFixed(2);
  }

  async function run() {
    const name = $('dm-file').value;
    if (!name) { $('dm-note').textContent = '请选择 IQ 文件'; return; }
    let r;
    try { r = await F.invoke('dmr:analyze', { name }); } catch (e) { r = { ok: false, error: e.message }; }
    show(r);
  }

  async function selftest() {
    let r;
    try { r = await F.invoke('dmr:selftest'); } catch (e) { r = { ok: false, error: e.message }; }
    show(r);
  }

  async function fill() {
    let list = [];
    try { list = await F.invoke('dmr:list'); } catch {}
    const sel = $('dm-file');
    sel.innerHTML = '';
    for (const m of list) {
      const o = document.createElement('option');
      o.value = m.file;
      o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`;
      sel.appendChild(o);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('dm-run').onclick = run;
    $('dm-selftest').onclick = selftest;
    fill();
    window.addEventListener('view:shown', (e) => { if (e.detail === 'dmr') fill(); });
  });
})();
