// commex3_panel.js - ACARS / RDS / FIR filter designer views.
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n2 = (v, d = 1) => (Number.isFinite(+v) ? (+v).toFixed(d) : '—');
  const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const set = (id, v) => { const e = $(id); if (e) e.textContent = v; };
  function log(id, msg) {
    const e = $(id); if (!e) return;
    e.textContent = `[${now()}] ${msg}\n` + e.textContent;
    if (e.textContent.length > 12000) e.textContent = e.textContent.slice(0, 12000);
  }
  function prep(c) {
    if (!c) return null;
    const dpr = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    const w = rect.width || c.clientWidth || 600, h = rect.height || c.clientHeight || 160;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  function grid(ctx, w, h, cols = 8, rows = 4) {
    ctx.strokeStyle = '#eceff3'; ctx.lineWidth = 1;
    for (let i = 1; i < cols; i++) { const x = w * i / cols; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let i = 1; i < rows; i++) { const y = h * i / rows; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  }
  async function fillWav(id) {
    let l = []; try { l = await F.invoke('wav:list'); } catch {}
    const s = $(id); s.innerHTML = '';
    for (const m of l) { const o = document.createElement('option'); o.value = m.name; o.textContent = `${m.name} · ${(m.bytes / 1e6).toFixed(1)} MB`; s.appendChild(o); }
  }

  // ===================== ACARS =====================
  const acars = (() => {
    let frames = [];
    function select(i) {
      const f = frames[i]; if (!f) return;
      document.querySelectorAll('#ac-table tbody tr').forEach((tr, k) => tr.classList.toggle('on', k === i));
      set('ac-d-label', f.label); set('ac-d-addr', f.address);
      set('ac-d-crc', f.crcOk ? '有效 ✓' : '失败');
      $('ac-d-hex').textContent = f.rawHex.match(/.{1,64}/g)?.join('\n') || '';
    }
    function show(r) {
      if (!r.ok) { set('ac-note', '失败：' + r.error); return; }
      frames = r.frames;
      set('ac-note', r.note);
      set('ac-st-frames', `${frames.length} / ${r.crcOk}`);
      set('ac-st-bits', `${r.bits} / ${r.bytes}`);
      set('ac-st-spb', String(r.spb));
      set('ac-st-state', '完成');
      const tb = $('ac-table').querySelector('tbody'); tb.innerHTML = '';
      frames.forEach((f, i) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${f.crcOk ? 'OK' : 'FAIL'}</td><td>${esc(f.label)}</td><td>${esc(f.address)}</td><td class="info">${esc(f.text)}</td>`;
        tr.onclick = () => select(i);
        tb.appendChild(tr);
      });
      if (frames.length) select(0);
      log('ac-log', `${r.file || '合成'} → ${r.note}${frames.length ? '：' + frames[0].text : ''}`);
    }
    async function run() { const name = $('ac-file').value; if (!name) { set('ac-note', '请选择 WAV'); return; } show(await F.invoke('acars:analyze', { name })); }
    async function selftest() { show(await F.invoke('acars:selftest')); }
    async function bind() { $('ac-run').onclick = run; $('ac-selftest').onclick = selftest; await fillWav('ac-file'); }
    return { bind };
  })();

  // ===================== RDS =====================
  const rds = (() => {
    function show(r) {
      if (!r.ok) { set('rd-note', '失败：' + r.error); return; }
      set('rd-note', r.note);
      set('rd-pi', r.pi); set('rd-ps', r.ps); set('rd-rt', r.radioText);
      set('rd-st-groups', `${r.groups.length} / ${r.bits}`);
      set('rd-st-rate', `${n2(r.rate / 1e3, 0)} kHz / ${n2(r.duration * 1000, 0)} ms`);
      set('rd-st-state', '完成');
      const tb = $('rd-table').querySelector('tbody'); tb.innerHTML = '';
      r.groups.forEach((g, i) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${esc(g.pi)}</td><td>${esc(g.type + g.version)}</td><td>${esc(g.pty)}</td><td class="info">${esc(g.chars)}</td>`;
        tb.appendChild(tr);
      });
      const box = $('rd-blocks'); box.innerHTML = '';
      ['A','B','C','D'].forEach((name) => { const d = document.createElement('div'); d.className = 'code-cell'; d.textContent = name; box.appendChild(d); });
      log('rd-log', `${r.file || '合成'} → ${r.note} · PS=${r.ps} · RT=${r.radioText}`);
    }
    async function run() { const name = $('rd-file').value; if (!name) { set('rd-note', '请选择 WAV'); return; } show(await F.invoke('rds:analyze', { name })); }
    async function selftest() { show(await F.invoke('rds:selftest')); }
    async function bind() { $('rd-run').onclick = run; $('rd-selftest').onclick = selftest; await fillWav('rd-file'); }
    return { bind };
  })();

  // ===================== FIR =====================
  const fir = (() => {
    let coeffs = [];
    function drawMag(r) {
      const p = prep($('fir-mag')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 10, 6);
      const d = r.mag; if (!d || !d.length) return;
      ctx.strokeStyle = '#b3261e'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(0, h / 3); ctx.lineTo(w, h / 3); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.4; ctx.beginPath();
      for (let i = 0; i < d.length; i++) {
        const x = i / (d.length - 1) * w;
        const y = h - Math.max(0, Math.min(1, (d[i] + 100) / 100)) * (h - 16) - 8;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      for (let k = 0; k <= 5; k++) ctx.fillText((k / 10).toFixed(1), w * k / 5 + 2, h - 4);
      ctx.fillStyle = '#b3261e'; ctx.fillText('-60 dB', 6, h / 3 - 4);
    }
    function drawPhase(r) {
      const p = prep($('fir-phase')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 10, 4);
      const d = r.phase; if (!d || !d.length) return;
      ctx.strokeStyle = '#0a7f5e'; ctx.lineWidth = 1.2; ctx.beginPath();
      for (let i = 0; i < d.length; i++) {
        const x = i / (d.length - 1) * w, y = h - (d[i] + 180) / 360 * (h - 14) - 7;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#878d98'; ctx.font = '10px monospace'; ctx.fillText('相位 (°)', 6, 14);
    }
    function show(r, isTest) {
      if (!r.ok) { set('fir-note', '失败：' + r.error); return; }
      coeffs = r.coefficients;
      set('fir-note', r.note);
      drawMag(r); drawPhase(r);
      set('fir-d-kind', `${r.kind} / ${r.window}`);
      set('fir-d-taps', String(r.taps));
      set('fir-d-cut', `${n2(r.f1, 3)} – ${n2(r.f2, 3)} fs`);
      set('fir-d-test', isTest ? `${n2(r.passDb, 1)} / ${n2(r.stopDb, 1)} dB` : '—');
      const tb = $('fir-table').querySelector('tbody'); tb.innerHTML = '';
      r.coefficients.slice(0, 32).forEach((v, i) => { const tr = document.createElement('tr'); tr.innerHTML = `<td>${i}</td><td>${v.toFixed(6)}</td>`; tb.appendChild(tr); });
      log('fir-log', `${r.note}${isTest ? ' · 自测 ' + (r.ok ? '通过' : '失败') : ''}`);
    }
    async function run() {
      const r = await F.invoke('fir:design', {
        kind: $('fir-kind').value, f1: parseFloat($('fir-f1').value) || 0.2,
        f2: parseFloat($('fir-f2').value) || 0.35, taps: parseInt($('fir-taps').value, 10) || 64,
        window: $('fir-win').value,
      });
      show(r, false);
    }
    async function selftest() { show(await F.invoke('fir:selftest'), true); }
    async function apply() {
      const name = $('fir-iq').value;
      if (!name) { set('fir-note', '请选择 IQ 录制文件'); return; }
      const r = await F.invoke('fir:apply', {
        name, kind: $('fir-kind').value,
        f1: parseFloat($('fir-f1').value) || 0.2, f2: parseFloat($('fir-f2').value) || 0.35,
        taps: parseInt($('fir-taps').value, 10) || 64, window: $('fir-win').value,
        rate: 2.6e6, maxSeconds: 2,
      });
      if (!r.ok) { set('fir-note', '应用失败：' + r.error); return; }
      set('fir-note', `已滤波输出 ${r.file}（${r.samples} 样本，${r.taps} 抽头）`);
      log('fir-log', `FIR 应用 → ${r.file}（${r.samples} 样本）`);
    }
    async function iqList() {
      let l = []; try { l = await F.invoke('iqconv:list'); } catch {}
      const s = $('fir-iq'); s.innerHTML = '';
      for (const m of l) { const o = document.createElement('option'); o.value = m.file; o.textContent = m.file; s.appendChild(o); }
    }
    async function bind() {
      $('fir-run').onclick = run; $('fir-selftest').onclick = selftest; $('fir-apply').onclick = apply;
      await iqList();
      $('fir-copy').onclick = async () => {
        try { await navigator.clipboard.writeText(coeffs.join(', ')); log('fir-log', `已复制 ${coeffs.length} 个系数到剪贴板`); }
        catch { log('fir-log', '剪贴板不可用'); }
      };
      await run();
    }
    return { bind, redraw: run, iqList };
  })();

  // ===================== AIS =====================
  const ais = (() => {
    let msgs = [];
    function select(i) {
      const m = msgs[i]; if (!m) return;
      document.querySelectorAll('#ai-table tbody tr').forEach((tr, k) => tr.classList.toggle('on', k === i));
      set('ai-d-mmsi', m.mmsi);
      set('ai-d-pos', m.position || '—');
      set('ai-d-move', m.sog != null ? `${m.sog} kn / ${m.cog}°` : '—');
      set('ai-d-crc', m.crcOk ? '有效 ✓' : '失败');
    }
    function show(r) {
      if (!r.ok) { set('ai-note', '失败：' + r.error); return; }
      msgs = r.messages;
      set('ai-note', r.note);
      set('ai-st-msgs', `${msgs.length} / ${r.crcOk}`);
      set('ai-st-bits', `${r.bits} / ${r.bytes}`);
      set('ai-st-rate', `${n2(r.rate / 1e3, 0)} kHz / ${r.spb}`);
      set('ai-st-state', '完成');
      const tb = $('ai-table').querySelector('tbody'); tb.innerHTML = '';
      msgs.forEach((m, i) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${esc(m.type)}</td><td>${esc(m.mmsi)}</td><td>${esc(m.position)}</td><td>${m.sog != null ? m.sog + ' kn / ' + m.cog + '°' : '—'}</td><td class="info">${esc(m.name || m.dest || '位置报告')}</td>`;
        tr.onclick = () => select(i);
        tb.appendChild(tr);
      });
      if (msgs.length) select(0);
      log('ai-log', `${r.file || '合成'} → ${r.note}${msgs.length ? '：MMSI ' + msgs[0].mmsi : ''}`);
    }
    async function run() { const name = $('ai-file').value; if (!name) { set('ai-note', '请选择 WAV'); return; } show(await F.invoke('ais:analyze', { name })); }
    async function selftest() { show(await F.invoke('ais:selftest')); }
    async function bind() { $('ai-run').onclick = run; $('ai-selftest').onclick = selftest; await fillWav('ai-file'); }
    return { bind };
  })();

  document.addEventListener('DOMContentLoaded', () => {
    acars.bind(); rds.bind(); fir.bind(); ais.bind();
    window.addEventListener('view:shown', async (e) => {
      if (e.detail === 'acars') await fillWav('ac-file');
      if (e.detail === 'rds') await fillWav('rd-file');
      if (e.detail === 'ais') await fillWav('ai-file');
      if (e.detail === 'fir') { fir.redraw(); fir.iqList(); }
    });
  });
})();
