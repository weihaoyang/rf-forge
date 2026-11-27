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
    });
    window.addEventListener('view:shown', (e) => {
      if (e.detail === 'spec') resizeSpec();
      if (e.detail === 'radio') ensureAudio();
    });
    window.addEventListener('resize', () => {
      if (Shell.get() === 'spec') resizeSpec();
    });
    resizeSpec();
  });
})();
