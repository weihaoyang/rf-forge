// analysis_panel.js - constellation/EVM, spectrum measurements, SigMF I/O views
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const num = (v, d) => (Number.isFinite(+v) ? (+v).toFixed(d == null ? 1 : d) : '—');

  function prepCanvas(c) {
    if (!c) return null;
    const dpr = window.devicePixelRatio || 1;
    // CSS pins the layout size; only rebuild the bitmap when it actually changes
    const rect = c.getBoundingClientRect();
    const w = rect.width || c.clientWidth || 900, h = rect.height || c.clientHeight || 300;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  // ---------------- constellation ----------------
  function drawConstellation(r) {
    const p = prepCanvas($('cs-plot')); if (!p) return;
    const { ctx, w, h } = p;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, k = Math.min(w, h) * 0.42 / 1.7;
    ctx.strokeStyle = '#e2e6ec'; ctx.lineWidth = 1;
    for (let i = -1; i <= 1; i += 0.5) {
      ctx.beginPath(); ctx.moveTo(cx + i * k, 0); ctx.lineTo(cx + i * k, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, cy + i * k); ctx.lineTo(w, cy + i * k); ctx.stroke();
    }
    ctx.strokeStyle = '#b8c0cb'; ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.stroke();
    // ideal points
    const pts = r.ideal || [];
    ctx.fillStyle = '#e05c4a';
    for (const [i, q] of pts) { ctx.beginPath(); ctx.arc(cx + i * k, cy - q * k, 3.5, 0, 7); ctx.fill(); }
    // observed cloud
    ctx.fillStyle = 'rgba(38,88,196,0.55)';
    for (const [i, q] of (r.constellation || [])) {
      ctx.beginPath(); ctx.arc(cx + i * k, cy - q * k, 2, 0, 7); ctx.fill();
    }
    ctx.fillStyle = '#5b6675'; ctx.font = '11px monospace';
    ctx.fillText('Q', w - 16, cy - 6); ctx.fillText('I', cx + 6, 14);
  }

  function showConstellation(r) {
    if (!r.ok) { $('cs-note').textContent = '失败：' + (r.error || '未知错误'); return; }
    $('cs-note').textContent = r.expected
      ? (r.ok ? '算法自测通过：合成 QPSK → 识别 ' + r.modulation : '算法自测未通过')
      : `识别 ${r.modulation} · ${r.symbols} 符号 · 载波偏移 ${r.offsetHz} Hz`;
    $('cs-mod').textContent = r.modulation;
    $('cs-evm').textContent = num(r.evmPercent, 1) + ' %  (' + num(r.evmDb, 1) + ' dB)';
    $('cs-snr').textContent = num(r.snrDb, 1) + ' dB';
    $('cs-sym').textContent = `${r.symbols} / ${r.offsetHz} Hz`;
    drawConstellation(r);
  }

  async function csRun() {
    const opts = {
      name: $('cs-file').value,
      sps: parseFloat($('cs-sps').value) || 8,
      offset: (parseFloat($('cs-offset').value) || 0) * 1000,
      autoOffset: $('cs-auto').checked,
    };
    if (!opts.name) { $('cs-note').textContent = '请选择 IQ 文件'; return; }
    let r; try { r = await F.invoke('constellation:analyze', opts); } catch (e) { r = { ok: false, error: e.message }; }
    showConstellation(r);
  }
  async function csSelf() {
    let r; try { r = await F.invoke('constellation:selftest'); } catch (e) { r = { ok: false, error: e.message }; }
    showConstellation(r);
  }
  async function csList() {
    let list = []; try { list = await F.invoke('constellation:list'); } catch {}
    const s = $('cs-file'); s.innerHTML = '';
    for (const m of list) { const o = document.createElement('option'); o.value = m.file; o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
  }

  // ---------------- spectrum measurements ----------------
  function drawPsd(r) {
    const p = prepCanvas($('ms-plot')); if (!p) return;
    const { ctx, w, h } = p;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    const d = r.psd || []; if (!d.length) return;
    let lo = 200, hi = -200;
    for (const v of d) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi - lo < 1) hi = lo + 1;
    ctx.strokeStyle = '#e2e6ec';
    for (let i = 1; i < 4; i++) { const y = h * i / 4; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.strokeStyle = '#2662c4'; ctx.lineWidth = 1.2; ctx.beginPath();
    for (let i = 0; i < d.length; i++) {
      const x = i / (d.length - 1) * w;
      const y = h - (d[i] - lo) / (hi - lo) * (h - 16) - 8;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#5b6675'; ctx.font = '11px monospace';
    ctx.fillText(hi.toFixed(0) + ' dB', 6, 14);
    ctx.fillText(lo.toFixed(0) + ' dB', 6, h - 5);
    ctx.fillText((-(r.rate / 2e6)).toFixed(2) + ' MHz', 6, h - 18);
    ctx.fillText('+' + (r.rate / 2e6).toFixed(2) + ' MHz', w - 88, h - 18);
  }

  function showMeasure(r) {
    if (!r.ok) { $('ms-note').textContent = '失败：' + (r.error || '未知错误'); return; }
    $('ms-note').textContent = r.expectedObwHz != null
      ? (r.ok ? `算法自测通过：9 音合成信号 OBW ${(r.obwHz / 1e3).toFixed(1)} kHz（期望 ~180 kHz）` : '算法自测未通过')
      : `测量完成：${(r.obwHz / 1e3).toFixed(1)} kHz 占用带宽，${r.frames} 帧平均`;
    $('ms-ch').textContent = num(r.channelPowerDbm, 1) + ' dBm';
    $('ms-total').textContent = num(r.totalPowerDbm, 1) + ' dBm';
    $('ms-obw').textContent = (r.obwHz / 1e3).toFixed(1) + ' kHz';
    $('ms-range').textContent = `${(r.obwLoHz / 1e3).toFixed(1)} ~ +${(r.obwHiHz / 1e3).toFixed(1)} kHz`;
    $('ms-acpr').textContent = num(r.acprDb, 1) + ' dB';
    $('ms-crest').textContent = num(r.crestFactorDb, 1) + ' dB';
    $('ms-peak').textContent = num(r.peakToRms, 2);
    $('ms-fft').textContent = `${r.bins} / ${r.frames}`;
    drawPsd(r);
  }
  async function msRun() {
    const opts = { name: $('ms-file').value, bandwidth: (parseFloat($('ms-bw').value) || 130) * 1000 };
    if (!opts.name) { $('ms-note').textContent = '请选择 IQ 文件'; return; }
    let r; try { r = await F.invoke('measure:analyze', opts); } catch (e) { r = { ok: false, error: e.message }; }
    showMeasure(r);
  }
  async function msSelf() {
    let r; try { r = await F.invoke('measure:selftest'); } catch (e) { r = { ok: false, error: e.message }; }
    showMeasure(r);
  }
  async function msList() {
    let list = []; try { list = await F.invoke('measure:list'); } catch {}
    const s = $('ms-file'); s.innerHTML = '';
    for (const m of list) { const o = document.createElement('option'); o.value = m.file; o.textContent = `${m.file} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
  }

  // ---------------- SigMF ----------------
  function showSigmf(r) {
    if (!r.ok) { $('sf-note').textContent = '失败：' + (r.error || '未知错误'); return; }
    if (r.expectedRate != null) {
      $('sf-note').textContent = r.ok
        ? `格式自测通过：${r.datatype} · ${r.gotRate} Hz · ${r.gotBytes} 字节 · ${r.frequency} Hz`
        : '格式自测未通过';
      $('sf-json').textContent = JSON.stringify(r, null, 2);
    } else if (r.sampleRate != null) {
      $('sf-note').textContent = `已读取 ${r.name} · ${(r.sampleRate / 1e6).toFixed(2)} MSPS · ${(r.frequency / 1e6).toFixed(3)} MHz · ${(r.bytes / 1e6).toFixed(1)} MB`;
      $('sf-json').textContent = JSON.stringify(r, null, 2);
    } else {
      $('sf-note').textContent = `已导出 ${r.name} + ${r.data}（${(r.bytes / 1e6).toFixed(1)} MB）`;
      sfList();
    }
  }
  async function sfList() {
    let list = []; try { list = await F.invoke('sigmf:list'); } catch {}
    const box = $('sf-list'); box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="al">（暂无 SigMF 文件）</div>'; return; }
    for (const m of list) {
      const row = document.createElement('div'); row.className = 'al';
      row.innerHTML = `<span>${esc(m.name)}</span><span>${((m.sampleRate || 0) / 1e6).toFixed(2)} MSPS · ${((m.frequency || 0) / 1e6).toFixed(3)} MHz · ${(m.bytes / 1e6).toFixed(1)} MB</span>`;
      row.onclick = async () => { let r; try { r = await F.invoke('sigmf:read', { name: m.name }); } catch (e) { r = { ok: false, error: e.message }; } showSigmf(r); };
      box.appendChild(row);
    }
  }
  async function sfSrc() {
    let list = []; try { list = await F.invoke('iq:list'); } catch {}
    const s = $('sf-src'); s.innerHTML = '';
    for (const m of list) {
      if (m.generated || m.file) { const o = document.createElement('option'); o.value = m.file || m.name; o.textContent = `${m.file || m.name} · ${((m.freq || 0) / 1e6).toFixed(3)} MHz`; s.appendChild(o); }
    }
  }
  async function sfExport() {
    const name = $('sf-src').value; if (!name) { $('sf-note').textContent = '请选择 IQ 文件'; return; }
    let r; try { r = await F.invoke('sigmf:export', { name }); } catch (e) { r = { ok: false, error: e.message }; }
    showSigmf(r);
  }
  async function sfSelf() {
    let r; try { r = await F.invoke('sigmf:selftest'); } catch (e) { r = { ok: false, error: e.message }; }
    showSigmf(r);
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('cs-run').onclick = csRun; $('cs-selftest').onclick = csSelf;
    $('ms-run').onclick = msRun; $('ms-selftest').onclick = msSelf;
    $('sf-export').onclick = sfExport; $('sf-selftest').onclick = sfSelf; $('sf-refresh').onclick = () => { sfList(); sfSrc(); };
    fillAll();
    window.addEventListener('view:shown', (e) => {
      if (e.detail === 'constellation') csList();
      if (e.detail === 'measure') msList();
      if (e.detail === 'sigmf') { sfList(); sfSrc(); }
    });
  });

  async function fillAll() { await Promise.all([csList(), msList(), sfList(), sfSrc()]); }
})();
