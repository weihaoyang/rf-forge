// commex_panel.js - DTMF / pulse-radar / POCSAG instrument views.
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
  async function fillIq(id) {
    let l = []; try { l = await F.invoke('pulse:list'); } catch {}
    const s = $(id); s.innerHTML = '';
    for (const m of l) { const o = document.createElement('option'); o.value = m.file; o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
  }

  // ===================== DTMF =====================
  const dtmf = (() => {
    const KEYS = [['1','2','3','A'],['4','5','6','B'],['7','8','9','C'],['*','0','#','D']];
    const FREQ = [[697,770,852,941],[1209,1336,1477,1633]];
    function build() {
      const box = $('dtmf-keypad'); box.innerHTML = '';
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        const k = KEYS[i][j];
        const d = document.createElement('div'); d.className = 'dtmf-key'; d.dataset.key = k;
        d.innerHTML = `${k}<small>${FREQ[0][i]}+${FREQ[1][j]}</small>`;
        box.appendChild(d);
      }
    }
    let flashTimers = [];
    function flash(keys) {
      flashTimers.forEach(clearTimeout); flashTimers = [];
      document.querySelectorAll('#dtmf-keypad .dtmf-key').forEach((x) => x.classList.remove('on'));
      let i = 0;
      const tick = () => {
        if (i >= keys.length) return;
        const k = keys[i++];
        const el = [...document.querySelectorAll('#dtmf-keypad .dtmf-key')].find((x) => x.dataset.key === k);
        if (el) {
          el.classList.add('on');
          flashTimers.push(setTimeout(() => el.classList.remove('on'), 260));
        }
        flashTimers.push(setTimeout(tick, 340));
      };
      tick();
    }
    function drawLevels(levels) {
      const p = prep($('dtmf-levels')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 4);
      if (!levels || !levels.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无电平数据)', 12, 22); return; }
      const bw = w / levels.length;
      for (let i = 0; i < levels.length; i++) {
        const v = Math.max(0, Math.min(1, (levels[i] + 100) / 70));
        ctx.fillStyle = i < 4 ? '#2563eb' : '#0a7f5e';
        ctx.fillRect(i * bw + bw * 0.2, h - v * (h - 24) - 4, bw * 0.6, v * (h - 24));
        ctx.fillStyle = '#5b6675'; ctx.font = '9px monospace';
        ctx.fillText(String(i < 4 ? FREQ[0][i] : FREQ[1][i - 4]), i * bw + 3, h - 5);
      }
      ctx.fillStyle = '#878d98'; ctx.font = '10px monospace';
      ctx.fillText('蓝=低频组  绿=高频组', 10, 14);
    }
    function show(r) {
      if (!r.ok) { set('dtmf-note', '失败：' + r.error); return; }
      set('dtmf-string', r.string || '—');
      $('dtmf-count').textContent = r.count + ' 位';
      $('dtmf-count').className = 'pill ' + (r.count ? 'pill-run' : 'pill-dim');
      set('dtmf-note', r.note);
      set('dtmf-st-count', `${r.count} / ${n2(r.avgDur, 3)} s`);
      set('dtmf-st-dur', n2(r.duration, 2) + ' s');
      set('dtmf-st-frames', String(r.frames));
      set('dtmf-st-state', '完成');
      drawLevels(r.levels);
      flash(r.digits.map((d) => d.key));
      const tb = $('dtmf-table').querySelector('tbody'); tb.innerHTML = '';
      r.digits.forEach((d, i) => {
        let li = -1, hi = -1;
        for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (KEYS[a][b] === d.key) { li = a; hi = b; }
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${d.key}</td><td>${li >= 0 ? FREQ[0][li] : '—'}</td><td>${hi >= 0 ? FREQ[1][hi] : '—'}</td><td>${n2(d.start, 3)}</td><td>${n2(d.dur * 1000, 0)}</td>`;
        tb.appendChild(tr);
      });
      $('dtmf-pair').querySelector('b').textContent = r.digits.length ? `${r.digits[r.digits.length - 1].key} 键` : '—';
      log('dtmf-log', `${r.file || '合成'} → ${r.note}`);
    }
    async function run() {
      const name = $('dtmf-file').value; if (!name) { set('dtmf-note', '请选择 WAV 录音'); return; }
      show(await F.invoke('dtmf:analyze', { name }));
    }
    async function selftest() { show(await F.invoke('dtmf:selftest')); }
    async function bind() { build(); drawLevels([]); $('dtmf-run').onclick = run; $('dtmf-selftest').onclick = selftest; await fillWav('dtmf-file'); }
    return { bind };
  })();

  // ===================== PULSE =====================
  const pulse = (() => {
    function drawEnv(r) {
      const p = prep($('pulse-env')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 10, 4);
      if (!r.trace || !r.trace.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无包络数据)', 12, 22); return; }
      const tr = r.trace, yOf = (db) => h - Math.max(0, Math.min(1, (db + 90) / 90)) * (h - 20) - 10;
      // highlight detected pulses
      if (r.count && r.duration) {
        ctx.fillStyle = 'rgba(10,127,94,0.10)';
        for (const pu of r.pulses) {
          const x0 = pu.startUs / (r.duration * 1e6) * w;
          const x1 = (pu.startUs + pu.widthUs) / (r.duration * 1e6) * w;
          ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
        }
      }
      ctx.strokeStyle = '#b3261e'; ctx.setLineDash([4, 3]); ctx.beginPath();
      const ty = yOf(r.threshold); ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.1; ctx.beginPath();
      for (let i = 0; i < tr.length; i++) { const x = i / (tr.length - 1) * w; const y = yOf(tr[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
      ctx.fillStyle = '#b3261e'; ctx.font = '10px monospace'; ctx.fillText(`阈值 ${r.threshold} dB`, 6, ty - 4);
      ctx.fillStyle = '#878d98'; ctx.fillText(`0 – ${n2((r.duration || 0) * 1e6, 0)} µs`, 6, h - 4);
    }
    function drawPri(r) {
      const p = prep($('pulse-pri')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 3);
      const vals = r.pulses.slice(1).map((x, i) => r.pulses[i + 1].startUs - r.pulses[i].startUs);
      if (!vals.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无 PRI 数据)', 12, 22); return; }
      const bins = 24, mn = Math.min(...vals), mx = Math.max(...vals), span = Math.max(1, mx - mn);
      const hist = new Array(bins).fill(0);
      for (const v of vals) hist[Math.min(bins - 1, Math.floor((v - mn) / span * bins))]++;
      const top = Math.max(...hist);
      for (let i = 0; i < bins; i++) {
        const bh = hist[i] / top * (h - 30);
        ctx.fillStyle = '#0a7f5e'; ctx.fillRect(w * i / bins + 2, h - bh - 4, w / bins - 4, bh);
      }
      ctx.fillStyle = '#878d98'; ctx.font = '10px monospace';
      ctx.fillText(n2(mn, 1) + ' µs', 4, h - 5); ctx.fillText(n2(mx, 1) + ' µs', w - 60, h - 5);
      ctx.fillText('PRI 直方图', 8, 14);
    }
    function show(r) {
      if (!r.ok) { set('pulse-note', '失败：' + r.error); return; }
      set('pulse-note', r.note);
      set('pu-n', r.count + ' 个');
      set('pu-pw', `${n2(r.pw.mean, 2)} / ${n2(r.pw.min, 1)}–${n2(r.pw.max, 1)} µs`);
      set('pu-pri', `${n2(r.pri.mean, 2)} / ${n2(r.pri.min, 1)}–${n2(r.pri.max, 1)} µs`);
      set('pu-prf', n2(r.prfHz, 0) + ' Hz');
      set('pu-duty', n2(r.dutyPct, 2) + ' %');
      set('pu-rate', `${n2(r.rate / 1e6, 2)} MSPS / ${n2(r.duration * 1e3, 2)} ms`);
      drawEnv(r); drawPri(r);
      const tb = $('pulse-table').querySelector('tbody'); tb.innerHTML = '';
      r.pulses.forEach((pu, i) => {
        const pri = i ? n2(pu.startUs - r.pulses[i - 1].startUs, 2) : '—';
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${n2(pu.startUs, 2)}</td><td>${n2(pu.widthUs, 2)}</td><td>${n2(pu.peakDb, 1)}</td><td>${pri}</td>`;
        tb.appendChild(tr);
      });
      log('pulse-log', `${r.file || '合成'} → ${r.note}`);
    }
    async function run() {
      const name = $('pulse-file').value; if (!name) { set('pulse-note', '请选择 IQ 文件'); return; }
      const r = await F.invoke('pulse:analyze', { name, threshold: parseFloat($('pulse-thr').value) || -12, block: parseInt($('pulse-block').value, 10) || 8 });
      show(r);
    }
    async function selftest() { show(await F.invoke('pulse:selftest')); }
    async function bind() {
      $('pulse-run').onclick = run; $('pulse-selftest').onclick = selftest;
      await fillIq('pulse-file');
    }
    return { bind };
  })();

  // ===================== POCSAG =====================
  const pocsag = (() => {
    function drawWords(r) {
      const p = prep($('ps-words')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 3);
      if (!r.messages || !r.messages.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无码字数据)', 12, 22); return; }
      const n = Math.min(40, r.words || 5);
      const bw = w / n;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = i === 0 ? '#0a7f5e' : i < 4 ? '#2563eb' : '#dfe3e9';
        ctx.fillRect(i * bw + 1, h * 0.35, bw - 2, h * 0.3);
      }
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      ctx.fillText('绿=同步  蓝=地址/消息  灰=空闲', 8, h - 8);
      ctx.fillText(`${r.words || 0} 个 32 位码字`, 8, 14);
    }
    function show(r) {
      if (!r.ok) { set('ps-note', '失败：' + r.error); return; }
      set('ps-note', r.note);
      set('ps-sync', r.sync ? `已同步（${r.syncCount} 次）` : '未同步');
      set('ps-idle', String(r.idle || 0));
      const chars = r.messages.reduce((a, m) => a + m.text.length, 0);
      set('ps-st-msg', `${r.messages.length} 条 / ${chars} 字符`);
      set('ps-st-words', `${r.words} / ${r.bits}`);
      set('ps-st-sync', String(r.syncCount || 0));
      set('ps-st-state', r.sync ? '完成' : '未同步');
      drawWords(r);
      const tb = $('ps-table').querySelector('tbody'); tb.innerHTML = '';
      r.messages.forEach((m, i) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${i + 1}</td><td>${esc(m.address)}</td><td>${esc(m.function)}</td><td>${esc(m.text)}</td>`;
        tb.appendChild(tr);
      });
      log('ps-log', `${r.file || '合成'} → ${r.note}${r.messages.length ? '：' + r.messages.map((m) => m.text).join(' / ') : ''}`);
    }
    async function run() {
      const name = $('ps-file').value; if (!name) { set('ps-note', '请选择 WAV 录音'); return; }
      show(await F.invoke('pocsag:analyze', { name, baud: parseFloat($('ps-baud').value) || 1200 }));
    }
    async function selftest() { show(await F.invoke('pocsag:selftest')); }
    async function bind() { $('ps-run').onclick = run; $('ps-selftest').onclick = selftest; await fillWav('ps-file'); drawWords({ messages: [] }); }
    return { bind };
  })();

  document.addEventListener('DOMContentLoaded', () => {
    dtmf.bind(); pulse.bind(); pocsag.bind();
    window.addEventListener('view:shown', async (e) => {
      if (e.detail === 'dtmf') await fillWav('dtmf-file');
      if (e.detail === 'pulse') await fillIq('pulse-file');
      if (e.detail === 'pocsag') await fillWav('ps-file');
    });
  });
})();
