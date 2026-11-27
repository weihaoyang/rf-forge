// selftest_panel.js - loopback self-test view
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  let running = false;

  function setState(id, ok, text) {
    const e = $(id);
    e.textContent = text;
    e.className = ok == null ? '' : ok ? 'st-ok' : 'st-bad';
  }

  function reset() {
    for (const id of ['st-cw-state', 'st-cw-peak', 'st-cw-snr', 'st-nfm-state', 'st-nfm-tone', 'st-nfm-ctcss']) {
      const e = $(id);
      e.textContent = '—';
      e.className = '';
    }
    $('st-log').textContent = '';
    $('st-note').textContent = '';
  }

  F.onSelftest((p) => {
    if (p.text) {
      $('st-note').textContent = p.text;
      $('st-log').textContent = ($('st-log').textContent + '\n' + p.text).trim();
    }
    if (p.stage === 'cw-done' && p.result) {
      // text already updated; detailed fields come in the final result
    }
  });

  async function run() {
    if (running) return;
    running = true;
    reset();
    $('st-run').disabled = true;
    $('st-run').textContent = '自检中…';
    $('st-note').textContent = '开始…';
    let r;
    try { r = await F.invoke('selftest:run'); } catch (e) { r = { ok: false, error: e.message }; }
    running = false;
    $('st-run').disabled = false;
    $('st-run').textContent = '运行自检';

    if (r && r.cw) {
      setState('st-cw-state', r.cw.ok, r.cw.ok ? '通过 ✓' : '失败 ✗');
      if (r.cw.peakKHz != null) $('st-cw-peak').textContent = r.cw.peakKHz + ' kHz';
      if (r.cw.snr != null) $('st-cw-snr').textContent = r.cw.snr + ' dB';
    } else if (r && r.error) {
      setState('st-cw-state', false, '失败：' + r.error);
    }
    if (r && r.nfm) {
      setState('st-nfm-state', r.nfm.ok, r.nfm.ok ? '通过 ✓' : '失败 ✗');
      if (r.nfm.toneSnr != null) $('st-nfm-tone').textContent = r.nfm.toneSnr + ' dB';
      if (r.nfm.ctcssSnr != null) $('st-nfm-ctcss').textContent = r.nfm.ctcssSnr + ' dB';
    }
    $('st-note').textContent = r && r.ok ? '环回自检通过：TX → 空气 → RX 全链路正常' :
      (r && r.error ? '自检失败：' + r.error : '自检未通过，请检查天线/衰减设置');
    $('st-note').className = 'note ' + (r && r.ok ? '' : '');
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('st-run').onclick = run;
  });
})();
