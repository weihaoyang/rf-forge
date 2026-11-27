// sdr_panel.js - spectrum / waterfall / radio tool views (Pluto RX via libiio)
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  let running = false;
  let mode = 'spec';
  let audioCtx = null;
  let nextTime = 0;
  let vol = 0.6;

  const dpr = () => window.devicePixelRatio || 1;

  // ---------------- spectrum drawing ----------------
  function resizeSpec() {
    const sc = $('sdr-spec');
    if (!sc || sc.clientWidth === 0) return;
    sc.width = Math.round(sc.clientWidth * dpr());
    sc.height = Math.round(320 * dpr());
    const wc = $('sdr-water');
    wc.width = 512;
    wc.height = 300;
  }

  function drawSpectrum(spec, floor, peak) {
    const c = $('sdr-spec');
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#eef0f3';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (H * i) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    const n = spec.length;
    const yOf = (db) => H - Math.max(0, Math.min(1, (db - floor) / (peak - floor))) * (H - 10) - 5;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i < n; i++) ctx.lineTo((i / (n - 1)) * W, yOf(spec[i]));
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(10,127,94,.10)';
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W, y = yOf(spec[i]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#0a7f5e';
    ctx.lineWidth = 2 * dpr();
    ctx.stroke();
  }

  const STOPS = [
    [0, [255, 255, 255]],
    [0.45, [215, 236, 228]],
    [0.7, [95, 184, 148]],
    [0.88, [10, 127, 94]],
    [1, [180, 83, 9]],
  ];
  function palette(v) {
    for (let i = 1; i < STOPS.length; i++) {
      if (v <= STOPS[i][0]) {
        const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i];
        const t = (v - a) / (b - a || 1);
        return [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t];
      }
    }
    return STOPS[STOPS.length - 1][1];
  }

  function drawWater(water) {
    const c = $('sdr-water');
    const ctx = c.getContext('2d');
    ctx.drawImage(c, 0, 1);
    const img = ctx.createImageData(512, 1);
    for (let i = 0; i < 512; i++) {
      const [r, g, b] = palette(water[i] / 255);
      img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  F.onSdrFft((p) => {
    if (mode !== 'spec' || !running) return;
    const spec = new Float32Array(p.spec.buffer, p.spec.byteOffset, p.spec.byteLength / 4);
    drawSpectrum(spec, p.floor, p.peak);
    drawWater(new Uint8Array(p.water.buffer, p.water.byteOffset, p.water.byteLength));
    const f = p.freq / 1e6, r = p.rate / 1e6;
    $('sdr-meta').textContent =
      `中心 ${f.toFixed(3)} MHz · 跨度 ${r.toFixed(2)} MHz (${(f - r / 2).toFixed(3)}–${(f + r / 2).toFixed(3)}) · ` +
      `峰值 ${p.peak.toFixed(1)} dBFS · ${p.fps} fps`;
  });

  // ---------------- audio ----------------
  function ensureAudio() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
      nextTime = audioCtx.currentTime;
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
  }

  F.onSdrAudio((buf) => {
    if (mode === 'spec' || !running) return;
    ensureAudio();
    const f32 = new Float32Array(buf.buffer ? buf.buffer.slice(buf.byteOffset || 0, (buf.byteOffset || 0) + buf.byteLength) : buf);
    let rms = 0;
    for (let i = 0; i < f32.length; i++) rms += f32[i] * f32[i];
    rms = Math.sqrt(rms / f32.length);
    $('rad-bar').style.width = Math.min(100, rms * 320) + '%';
    const ab = audioCtx.createBuffer(1, f32.length, 48000);
    ab.copyToChannel(f32, 0);
    const src = audioCtx.createBufferSource();
    src.buffer = ab;
    const g = audioCtx.createGain();
    g.gain.value = vol;
    src.connect(g).connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    if (nextTime < now + 0.02) nextTime = now + 0.09;
    if (nextTime > now + 1.0) return;
    src.start(nextTime);
    nextTime += ab.duration;
  });

  // ---------------- engine control ----------------
  async function start(which) {
    const freqMHz = parseFloat($(which === 'spec' ? 'sdr-freq' : 'rad-freq').value) || (which === 'spec' ? 1090 : 97.4);
    const rate = which === 'spec' ? (parseFloat($('sdr-rate').value) || 2.4) * 1e6 : 1.2e6;
    const gain = which === 'spec' ? parseInt($('sdr-gain').value, 10) : 40;
    const m = which === 'spec' ? 'spec' : $('rad-demod').value;
    mode = m;
    const btn = $(which === 'spec' ? 'sdr-run' : 'rad-run');
    btn.disabled = true;
    const r = await F.invoke('sdr:open', { freq: freqMHz * 1e6, rate, gain, mode: m });
    btn.disabled = false;
    if (!r.ok) {
      note(which === 'spec' ? 'sdr-note' : 'rad-note', '启动失败：' + r.error);
      return false;
    }
    running = true;
    btn.textContent = '停止';
    btn.classList.add('on');
    note(which === 'spec' ? 'sdr-note' : 'rad-note', '');
    $('rad-info').textContent = `${freqMHz.toFixed(3)} MHz`;
    if (which === 'radio') ensureAudio();
    return true;
  }

  function note(id, txt) {
    const el = $(id);
    el.textContent = txt || '';
    el.classList.toggle('hidden', !txt);
  }

  async function stop() {
    if (!running) return;
    await F.invoke('sdr:close');
    running = false;
    for (const id of ['sdr-run', 'rad-run']) {
      const b = $(id);
      b.textContent = id === 'sdr-run' ? '开始接收' : '播放';
      b.classList.remove('on');
    }
    $('rad-bar').style.width = '0%';
    if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
  }

  // ---------------- engine errors (e.g. RX no data) ----------------
  F.onSdrError((p) => {
    const view = Shell.get();
    const id = view === 'radio' ? 'rad-note' : view === 'scan' ? 'scan-note' : 'sdr-note';
    note(id, p.error || 'SDR 错误');
    if (running) {
      running = false;
      const b = $(view === 'radio' ? 'rad-run' : 'sdr-run');
      if (b) { b.textContent = view === 'radio' ? '播放' : '开始接收'; b.classList.remove('on'); }
    }
  });

  // ---------------- CTCSS display ----------------
  F.onSdrCtcss((p) => {
    const e = $('rad-ctcss');
    if (!e) return;
    e.textContent = p.tone ? `${p.tone.toFixed(1)} Hz` : '—';
    e.style.color = p.tone ? 'var(--accent-ink)' : '';
  });

  // ---------------- band scan ----------------
  const scanState = { running: false, start: 0, stop: 0, threshold: -60, results: [] };

  function drawScan() {
    const c = $('scan-chart');
    if (!c || !c.clientWidth) return;
    const W = c.clientWidth, H = 260;
    if (c.width !== W) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    const { start, stop, threshold, results } = scanState;
    if (!stop || stop <= start) return;
    const span = stop - start;
    const yOf = (db) => H - ((db + 120) / 100) * (H - 26) - 14;
    ctx.strokeStyle = '#eef0f3';
    for (let i = 1; i < 5; i++) {
      const y = ((H - 14) * i) / 5 + 14;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    const ty = yOf(threshold);
    ctx.strokeStyle = '#d99a2b';
    ctx.setLineDash([5, 5]);
    ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(W, ty); ctx.stroke();
    ctx.setLineDash([]);
    const nSteps = Math.max(1, Math.round(span / (parseFloat($('scan-step').value) || 5) / 1e6));
    const bw = Math.max(2, Math.floor(W / nSteps));
    for (const r of results) {
      const x = ((r.freq - start) / span) * (W - bw);
      const y = Math.max(14, Math.min(H - 14, yOf(r.db)));
      ctx.fillStyle = r.db >= threshold ? '#b45309' : '#0a7f5e';
      ctx.fillRect(x, y, Math.max(1.5, bw - 1), H - 14 - y);
    }
    ctx.fillStyle = '#878d98';
    ctx.font = '11px Consolas, monospace';
    ctx.fillText((start / 1e6).toFixed(1), 6, H - 3);
    ctx.fillText(((start + stop) / 2 / 1e6).toFixed(1), W / 2 - 18, H - 3);
    ctx.fillText((stop / 1e6).toFixed(1), W - 44, H - 3);
    ctx.fillText(`${threshold} dB`, W - 64, ty - 5);
  }

  F.onSdrScan((p) => {
    if (p.done) {
      scanState.running = false;
      const btn = $('scan-run');
      btn.textContent = '开始扫描';
      btn.classList.remove('on');
      if (p.error) note('scan-note', p.error);
      const alerts = (p.results || []).filter((r) => r.db >= (p.threshold ?? scanState.threshold)).sort((a, b) => b.db - a.db);
      const box = $('scan-alerts');
      box.innerHTML = '';
      for (const a of alerts) {
        const d = document.createElement('div');
        d.className = 'al hot';
        d.innerHTML = '';
        d.appendChild(Object.assign(document.createElement('span'), { textContent: `${(a.freq / 1e6).toFixed(3)} MHz` }));
        d.appendChild(Object.assign(document.createElement('b'), { textContent: `${a.db.toFixed(1)} dB` }));
        box.appendChild(d);
      }
      $('scan-meta').textContent = `扫描完成：${(p.results || []).length} 个频点，超阈值 ${alerts.length} 个`;
      return;
    }
    scanState.results.push({ freq: p.freq, db: p.db });
    $('scan-meta').textContent = `扫描中 ${p.idx}/${p.total} · ${(p.freq / 1e6).toFixed(3)} MHz · ${p.db.toFixed(1)} dB`;
    drawScan();
  });

  async function scanRun() {
    if (scanState.running) {
      await F.invoke('sdr:scan-stop');
      scanState.running = false;
      const btn = $('scan-run');
      btn.textContent = '开始扫描';
      btn.classList.remove('on');
      return;
    }
    const start = (parseFloat($('scan-start').value) || 2380) * 1e6;
    const stop = (parseFloat($('scan-stop').value) || 2500) * 1e6;
    const step = (parseFloat($('scan-step').value) || 5) * 1e6;
    const dwell = parseInt($('scan-dwell').value, 10) || 140;
    const threshold = parseFloat($('scan-thres').value) || -60;
    scanState.start = start; scanState.stop = stop; scanState.threshold = threshold; scanState.results = [];
    const r = await F.invoke('sdr:scan', { start, stop, step, dwell, threshold, rate: 2.4e6, gain: 40 });
    if (!r.ok) { note('scan-note', '扫描失败：' + r.error); return; }
    scanState.running = true;
    const btn = $('scan-run');
    btn.textContent = '停止';
    btn.classList.add('on');
    $('scan-alerts').innerHTML = '';
    note('scan-note', '');
    drawScan();
  }

  // ---------------- record / replay ----------------
  let recActive = false;
  const el = (tag, cls, text) => {
    const d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  };

  F.onSdrRecord((p) => {
    if (p.state === 'stopped') {
      recActive = false;
      const btn = $('rec-run');
      btn.textContent = '开始录制';
      btn.classList.remove('on');
      setTimeout(refreshRecList, 900);
    }
  });

  async function recToggle() {
    if (recActive) { await F.invoke('sdr:record-stop'); return; }
    const freq = (parseFloat($('rec-freq').value) || 433.92) * 1e6;
    const seconds = parseInt($('rec-sec').value, 10) || 10;
    const gain = parseInt($('rec-gain').value, 10) || 40;
    const r = await F.invoke('sdr:record-start', { freq, seconds, gain });
    if (!r.ok) { note('rec-note', '录制失败：' + r.error); return; }
    recActive = true;
    const btn = $('rec-run');
    btn.textContent = '停止录制';
    btn.classList.add('on');
    note('rec-note', `录制中：${r.file}（${seconds}s）`);
  }

  async function refreshRecList() {
    const box = $('rec-list');
    if (!box) return;
    let list = [];
    try { list = await F.invoke('sdr:rec-list'); } catch {}
    box.innerHTML = '';
    if (!list.length) { box.appendChild(el('div', 'hint', '暂无录制')); return; }
    for (const m of list) {
      const row = el('div', 'rec-item');
      const left = el('div');
      left.appendChild(el('div', 'r-name', m.file));
      left.appendChild(el('div', 'r-meta',
        `${(m.freq / 1e6).toFixed(3)} MHz · ${(m.durationSec || 0).toFixed(1)}s · ${((m.sizeBytes || 0) / 1e6).toFixed(1)} MB`));
      const act = el('div', 'r-act');
      const att = () => parseFloat($('rep-att').value) || -40;
      const b1 = el('button', 'btn btn-xs', '重放');
      b1.onclick = () => F.invoke('sdr:replay', { file: m.file, freq: m.freq, att: att() });
      const b2 = el('button', 'btn btn-xs', '循环');
      b2.onclick = () => F.invoke('sdr:replay', { file: m.file, freq: m.freq, loop: true, att: att() });
      const b3 = el('button', 'btn btn-xs', '停止');
      b3.onclick = () => F.invoke('sdr:replay-stop');
      act.append(b1, b2, b3);
      row.append(left, act);
      box.appendChild(row);
    }
  }

  // ---------------- wiring ----------------
  document.addEventListener('DOMContentLoaded', () => {
    $('sdr-gain').oninput = (e) => { $('sdr-gain-v').textContent = e.target.value + ' dB'; };
    $('sdr-run').onclick = async () => { if (running) await stop(); else await start('spec'); };
    $('rad-run').onclick = async () => { if (running) await stop(); else await start('radio'); };
    $('rad-vol').oninput = (e) => { vol = parseInt(e.target.value, 10) / 100; };
    $('rad-demod').onchange = () => { if (running) { stop().then(() => start('radio')); } };

    (async () => {
      const sel = $('sdr-preset');
      let list = [];
      try { list = await F.invoke('sdr:presets'); } catch {}
      const ph = document.createElement('option');
      ph.value = ''; ph.textContent = '— 选择预设 —';
      sel.appendChild(ph);
      for (const p of list) {
        const o = document.createElement('option');
        o.value = String(p.freq);
        o.textContent = p.name;
        o.dataset.rate = p.rate; o.dataset.gain = p.gain; o.dataset.kind = p.kind || '';
        sel.appendChild(o);
      }
      sel.onchange = () => {
        const o = sel.selectedOptions[0];
        if (!o || !o.value) return;
        if (o.dataset.kind === 'radio') {
          Shell.switchView('radio');
          $('rad-freq').value = (Number(o.value) / 1e6).toFixed(3);
          return;
        }
        $('sdr-freq').value = (Number(o.value) / 1e6).toFixed(3);
        if (o.dataset.rate) $('sdr-rate').value = String(Number(o.dataset.rate) / 1e6);
        if (o.dataset.gain) { $('sdr-gain').value = o.dataset.gain; $('sdr-gain-v').textContent = o.dataset.gain + ' dB'; }
        if (running) stop().then(() => start('spec'));
      };
    })();

    // leaving the SDR views stops the stream (frees the Pluto USB link for TX)
    Shell.onLeave((from, to) => {
      if ((from === 'spec' || from === 'radio') && to !== from && running) stop();
      if (from === 'scan' && to !== from && scanState.running) {
        F.invoke('sdr:scan-stop');
        scanState.running = false;
        const b = $('scan-run');
        if (b) { b.textContent = '开始扫描'; b.classList.remove('on'); }
      }
    });
    window.addEventListener('view:shown', (e) => {
      if (e.detail === 'spec') resizeSpec();
      if (e.detail === 'radio') ensureAudio();
      if (e.detail === 'scan') drawScan();
      if (e.detail === 'rec') refreshRecList();
    });

    $('scan-run').onclick = scanRun;
    $('scan-band').onchange = () => {
      const v = $('scan-band').value;
      if (v === 'custom') return;
      const [a, b] = v.split(',').map(Number);
      $('scan-start').value = a;
      $('scan-stop').value = b;
      $('scan-step').value = a < 1000 ? 1 : 5;
    };
    $('rec-run').onclick = recToggle;
    refreshRecList();
    window.addEventListener('resize', () => {
      if (Shell.get() === 'spec') resizeSpec();
    });
    resizeSpec();
  });
})();
