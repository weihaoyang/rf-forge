// commex2_panel.js - Morse / LoRa CSS / IQ format converter views.
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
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
  async function fillIq(id) {
    let l = []; try { l = await F.invoke('lora:list'); } catch {}
    const s = $(id); s.innerHTML = '';
    for (const m of l) { const o = document.createElement('option'); o.value = m.file; o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
  }

  // ===================== MORSE =====================
  const morse = (() => {
    const REF = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const CODES = [".-","-...","-.-.","-..",".","..-.","--.","....","..",".---","-.-",".-..","--","-.","---",".--.","--.-",".-.","...","-","..-","...-",".--","-..-","-.--","--..",".----","..---","...--","....-",".....","-....","--...","---..","----.","-----"];
    function build() {
      const box = $('mo-table'); box.innerHTML = '';
      for (let i = 0; i < REF.length; i++) {
        const d = document.createElement('div'); d.className = 'code-cell';
        d.textContent = `${REF[i]} ${CODES[i]}`; d.title = REF[i] + ' = ' + CODES[i];
        box.appendChild(d);
      }
    }
    function drawEnv(r) {
      const p = prep($('mo-env')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 10, 4);
      if (!r.trace || !r.trace.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无包络数据)', 12, 22); return; }
      const bw = w / r.trace.length;
      for (let i = 0; i < r.trace.length; i++) {
        ctx.fillStyle = r.trace[i] >= 40 ? '#0a7f5e' : '#cdd6e0';
        ctx.fillRect(i * bw, h - r.trace[i] / 100 * (h - 12) - 4, Math.max(1, bw), r.trace[i] / 100 * (h - 12));
      }
      ctx.fillStyle = '#b3261e'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(0, h - 0.4 * (h - 12) - 4); ctx.lineTo(w, h - 0.4 * (h - 12) - 4); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#878d98'; ctx.font = '10px monospace'; ctx.fillText('红色虚线 = 判决门限 40%', 8, 14);
    }
    function show(r) {
      if (!r.ok) { set('mo-note', '失败：' + r.error); return; }
      set('mo-note', r.note);
      set('mo-text', r.text);
      $('mo-wpm').textContent = r.wpm + ' WPM';
      $('mo-wpm').className = 'pill ' + (r.chars.length ? 'pill-run' : 'pill-dim');
      drawEnv(r);
      const tb = $('mo-chars').querySelector('tbody'); tb.innerHTML = '';
      r.chars.forEach((c, i) => { const tr = document.createElement('tr'); tr.innerHTML = `<td>${i + 1}</td><td>${c.code}</td><td>${c.char}</td>`; tb.appendChild(tr); });
      document.querySelectorAll('#mo-table .code-cell').forEach((x) => x.classList.toggle('on', r.chars.some((c) => c.char === x.textContent.trim()[0])));
      set('mo-st-tone', `${n2(r.tone, 0)} Hz / ${n2(r.unitMs, 0)} ms`);
      set('mo-st-wpm', `${r.wpm} / ${n2(r.threshold, 1)}`);
      set('mo-st-runs', `${r.marks} / ${r.runs}`);
      set('mo-st-state', '完成');
      log('mo-log', `${r.file || '合成'} → ${r.note}：${r.text}`);
    }
    async function run() {
      const name = $('mo-file').value; if (!name) { set('mo-note', '请选择 WAV 录音'); return; }
      show(await F.invoke('morse:analyze', { name, tone: parseFloat($('mo-tone').value) || 0, unitMs: parseFloat($('mo-unit').value) || 0 }));
    }
    async function selftest() { show(await F.invoke('morse:selftest')); }
    async function bind() { build(); $('mo-run').onclick = run; $('mo-selftest').onclick = selftest; await fillWav('mo-file'); }
    return { bind };
  })();

  // ===================== LORA =====================
  const lora = (() => {
    function drawSpec(d) {
      const p = prep($('lr-spec')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 12, 4);
      if (!d || !d.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无频谱数据)', 12, 22); return; }
      let mn = d.reduce((x, y) => Math.min(x, y), Infinity), mx = d.reduce((x, y) => Math.max(x, y), -Infinity); if (mx - mn < 1) mx = mn + 1;
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.2; ctx.beginPath();
      for (let i = 0; i < d.length; i++) { const x = i / (d.length - 1) * w; const y = h - (d[i] - mn) / (mx - mn) * (h - 20) - 10; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
      const pk = d.indexOf(d.reduce((x, y) => Math.max(x, y), -Infinity));
      ctx.strokeStyle = '#0a7f5e'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(w * pk / (d.length - 1), 0); ctx.lineTo(w * pk / (d.length - 1), h); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace'; ctx.fillText(`峰值 bin ${pk}`, Math.min(w - 70, w * pk / (d.length - 1) + 4), 14);
      ctx.fillStyle = '#878d98'; ctx.fillText('bin 0 → N-1', 6, h - 4);
    }
    function show(r) {
      if (!r.ok) { set('lr-note', '失败：' + r.error); return; }
      set('lr-note', r.note);
      set('lr-data-dec', r.data.join(' · ') || '—');
      set('lr-data-hex', r.data.map((v) => v.toString(16).toUpperCase().padStart(2, '0')).join(' ') || '—');
      set('lr-pre', String(r.preamble));
      set('lr-symus', n2(r.symbolUs, 1) + ' µs');
      set('lr-st-cfg', `SF${r.sf} / ${n2(r.bw / 1e3, 0)} kHz / ${n2(r.rate / 1e6, 2)} MSPS`);
      set('lr-st-spc', `${r.N} / ${n2(r.spc, 2)}`);
      set('lr-st-count', `${r.preamble} / ${r.data.length}`);
      set('lr-st-state', '完成');
      drawSpec(r.spectrum);
      const box = $('lr-symbols'); box.innerHTML = '';
      (r.symbols || []).forEach((v, i) => {
        const d = document.createElement('div'); d.className = 'code-cell';
        d.textContent = String(v);
        const preAt = r.preambleAt || 0;
        const isPre = i >= preAt && i < preAt + r.preamble;
        const isData = i >= preAt + r.preamble + 4;
        d.style.background = isData ? 'var(--accent)' : isPre ? 'var(--accent-bg)' : 'var(--blue-bg)';
        d.style.color = isData ? '#fff' : '';
        box.appendChild(d);
      });
      log('lr-log', `${r.file || '合成'} → ${r.note}：${r.data.join(',')}`);
    }
    async function run() {
      const name = $('lr-file').value; if (!name) { set('lr-note', '请选择 IQ 文件'); return; }
      const r = await F.invoke('lora:analyze', {
        name, sf: parseInt($('lr-sf').value, 10), bw: parseFloat($('lr-bw').value) * 1000,
        rate: (parseFloat($('lr-rate').value) || 1) * 1e6,
      });
      show(r);
    }
    async function selftest() { show(await F.invoke('lora:selftest')); }
    async function bind() { $('lr-run').onclick = run; $('lr-selftest').onclick = selftest; await fillIq('lr-file'); drawSpec([]); }
    return { bind };
  })();

  // ===================== IQ CONVERTER =====================
  const iqconv = (() => {
    const FMT = [
      { id: 'cs16', label: 'int16 I/Q', bytes: 4, note: 'PlutoSDR / 本工具箱默认' },
      { id: 'cs8', label: 'int8 I/Q', bytes: 2, note: '8 位紧凑存储，动态范围低' },
      { id: 'cf32', label: 'float32 I/Q', bytes: 8, note: 'GNU Radio / SigMF 通用' },
      { id: 'cf64', label: 'float64 I/Q', bytes: 16, note: '高精度处理 / MATLAB' },
    ];
    function build() {
      const box = $('ic-formats'); box.innerHTML = '';
      for (const f of FMT) {
        const d = document.createElement('div'); d.className = 'fmt-card'; d.dataset.fmt = f.id;
        d.innerHTML = `<b>${f.id}</b><span>${f.label}</span><i>${f.bytes} B / 复样本 · ${f.note}</i>`;
        box.appendChild(d);
      }
      const mark = () => document.querySelectorAll('#ic-formats .fmt-card').forEach((x) => x.classList.toggle('on', x.dataset.fmt === $('ic-src').value || x.dataset.fmt === $('ic-dst').value));
      $('ic-src').onchange = mark; $('ic-dst').onchange = mark; mark();
    }
    async function run() {
      const name = $('ic-file').value; if (!name) { set('ic-note', '请选择 IQ 文件'); return; }
      const r = await F.invoke('iqconv:convert', { name, src: $('ic-src').value, dst: $('ic-dst').value });
      if (!r.ok) { set('ic-note', '失败：' + r.error); return; }
      set('ic-note', `转换完成：${r.srcFmt} → ${r.dstFmt}`);
      set('ic-st-file', r.file);
      set('ic-st-count', r.count.toLocaleString());
      set('ic-st-size', `${(r.bytes / 1e6).toFixed(2)} MB · ${n2(r.ratio, 2)}×`);
      log('ic-log', `${name} ${r.srcFmt} → ${r.file} ${r.dstFmt}（${r.count} 样本，${r.ratio}×）`);
      await fillIq('ic-file');
    }
    async function selftest() {
      const r = await F.invoke('iqconv:selftest');
      set('ic-st-err', r.ok ? `${r.maxErr} LSB（${r.samples} 样本）` : '失败');
      set('ic-note', r.ok ? `往返自测通过：100 样本 · ${r.cf32Bytes} B · 最大误差 ${r.maxErr}` : '往返自测失败');
      log('ic-log', `cs16→cf32→cs16 往返：${r.ok ? '通过' : '失败'}，最大误差 ${r.maxErr}`);
    }
    async function bind() {
      build(); $('ic-run').onclick = run; $('ic-selftest').onclick = selftest;
      let l = []; try { l = await F.invoke('iqconv:list'); } catch {}
      const s = $('ic-file'); s.innerHTML = '';
      for (const m of l) { const o = document.createElement('option'); o.value = m.file; o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
    }
    return { bind };
  })();

  document.addEventListener('DOMContentLoaded', () => {
    morse.bind(); lora.bind(); iqconv.bind();
    window.addEventListener('view:shown', async (e) => {
      if (e.detail === 'morse') await fillWav('mo-file');
      if (e.detail === 'lora') await fillIq('lr-file');
      if (e.detail === 'iqconv') {
        let l = []; try { l = await F.invoke('iqconv:list'); } catch {}
        const s = $('ic-file'); s.innerHTML = '';
        for (const m of l) { const o = document.createElement('option'); o.value = m.file; o.textContent = m.file; s.appendChild(o); }
      }
    });
  });
})();
