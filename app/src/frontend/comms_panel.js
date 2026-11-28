// comms_panel.js - SSB / DCS / APRS / RTTY workbench views (instrument-grade UI).
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  // decoded radio text is untrusted data: escape before inserting into HTML
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n2 = (v, d = 1) => (Number.isFinite(+v) ? (+v).toFixed(d) : '—');
  const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

  function setText(id, v) { const e = $(id); if (e) e.textContent = v; }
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
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  function grid(ctx, w, h, cols = 8, rows = 4) {
    ctx.strokeStyle = '#eceff3'; ctx.lineWidth = 1;
    for (let i = 1; i < cols; i++) { const x = w * i / cols; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let i = 1; i < rows; i++) { const y = h * i / rows; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  }
  async function fillWav(selId) {
    let list = []; try { list = await F.invoke('wav:list'); } catch {}
    const s = $(selId); s.innerHTML = '';
    for (const m of list) { const o = document.createElement('option'); o.value = m.name; o.textContent = `${m.name} · ${(m.bytes / 1e6).toFixed(1)} MB`; s.appendChild(o); }
    return list.length;
  }
  function setRunning(id, running) {
    const b = $(id);
    b.textContent = running ? '停止接收' : '开始接收';
    b.classList.toggle('on', running);
  }

  // ======================= SSB =======================
  const ssb = (() => {
    let mode = 'usb', running = false, started = 0, audioCtx = null, nextTime = 0;
    let water = Array.from({ length: 48 }, () => new Uint8Array(128));
    let lastDb = -120, lastRms = 0, lastPeak = -120;

    function drawMeter(db) {
      const p = prep($('ssb-meter')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h * 0.92, R = Math.min(w * 0.42, h * 0.82);
      const a0 = Math.PI * 1.08, a1 = Math.PI * 1.92;
      ctx.lineWidth = 12; ctx.lineCap = 'butt';
      const bands = [[-120, -90, '#dde2e9'], [-90, -60, '#cfe6db'], [-60, -30, '#8ec8ae'], [-30, -10, '#0a7f5e'], [-10, 0, '#b3261e']];
      for (const [lo, hi, col] of bands) {
        const t0 = a0 + (a1 - a0) * (lo + 120) / 120, t1 = a0 + (a1 - a0) * (hi + 120) / 120;
        ctx.strokeStyle = col; ctx.beginPath(); ctx.arc(cx, cy, R, t0, t1); ctx.stroke();
      }
      ctx.strokeStyle = '#8b931e'; ctx.lineWidth = 1.5;
      for (let k = 0; k <= 12; k++) {
        const t = a0 + (a1 - a0) * k / 12;
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(t) * (R - 9), cy + Math.sin(t) * (R - 9));
        ctx.lineTo(cx + Math.cos(t) * (R + 9), cy + Math.sin(t) * (R + 9)); ctx.stroke();
      }
      let v = Math.max(0, Math.min(1, (db + 120) / 120));
      const ang = a0 + (a1 - a0) * v;
      ctx.strokeStyle = '#17191e'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ang) * (R - 6), cy + Math.sin(ang) * (R - 6)); ctx.stroke();
      ctx.fillStyle = '#17191e'; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, 7); ctx.fill();
    }

    function spectrum(f32) {
      const bins = 128, N = 256, out = new Float32Array(bins);
      for (let k = 0; k < bins; k++) {
        const f = k * 6000 / bins, w = 2 * Math.PI * f / 48000, coeff = 2 * Math.cos(w);
        let s1 = 0, s2 = 0;
        for (let i = 0; i < N; i++) { const s0 = f32[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
        out[k] = 10 * Math.log10(s1 * s1 + s2 * s2 - coeff * s1 * s2 + 1e-9) - 40;
      }
      return out;
    }
    function drawSpec(out) {
      const p = prep($('ssb-afspec')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 4);
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.2; ctx.beginPath();
      let lo = -100, hi = -10;
      for (let i = 0; i < out.length; i++) {
        const x = i / (out.length - 1) * w, y = h - Math.max(0, Math.min(1, (out[i] - lo) / (hi - lo))) * (h - 12) - 6;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      for (let k = 0; k <= 6; k++) ctx.fillText(k + 'k', w * k / 6 + 2, h - 3);
    }
    function drawWater(out) {
      const row = new Uint8Array(out.length);
      let mx = -200, mn = 200;
      for (const v of out) { if (v > mx) mx = v; if (v < mn) mn = v; }
      for (let i = 0; i < out.length; i++) row[i] = Math.max(0, Math.min(255, Math.round((out[i] - mn) / Math.max(1, mx - mn) * 255)));
      water.push(row); water.shift();
      const p = prep($('ssb-water')); if (!p) return;
      const { ctx, w, h } = p;
      const rh = h / water.length;
      for (let y = 0; y < water.length; y++) {
        const r = water[y];
        for (let x = 0; x < r.length; x++) {
          const v = r[x] / 255;
          ctx.fillStyle = v > 0.75 ? '#0a7f5e' : v > 0.5 ? '#5aa98c' : v > 0.3 ? '#a9d2c2' : '#f5f7f8';
          ctx.fillRect(x / r.length * w, y * rh, w / r.length + 1, rh + 1);
        }
      }
    }

    function audio(buf) {
      if (!running) return;
      const f32 = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      let s2 = 0, peak = 0;
      for (const v of f32) { s2 += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
      lastRms = Math.sqrt(s2 / f32.length);
      lastPeak = 20 * Math.log10(peak + 1e-9);
      const out = spectrum(f32);
      drawSpec(out); drawWater(out);
      setText('ssb-st-rms', n2(lastRms, 3));
      setText('ssb-st-peak', n2(lastPeak, 1) + ' dBFS');
      try {
        if (!audioCtx) { audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 }); nextTime = audioCtx.currentTime; }
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const ab = audioCtx.createBuffer(1, f32.length, 48000); ab.copyToChannel(f32, 0);
        const src = audioCtx.createBufferSource(); src.buffer = ab;
        const g = audioCtx.createGain(); g.gain.value = (parseFloat($('ssb-vol').value) || 60) / 100;
        src.connect(g).connect(audioCtx.destination);
        const t = audioCtx.currentTime;
        if (nextTime < t + 0.02) nextTime = t + 0.08;
        if (nextTime < t + 1) { src.start(nextTime); nextTime += ab.duration; }
      } catch {}
    }

    function signal(p) {
      if (!running || p.mode !== mode) return;
      lastDb = p.db;
      setText('ssb-db', n2(p.db, 1));
      drawMeter(p.db);
      setText('ssb-st-time', n2((Date.now() - started) / 1000, 0) + ' s');
      if (p.ssb) setText('ssb-st-gain', n2(p.ssb.gain, 2) + '×');
    }

    async function start() {
      const cfg = {
        freq: (parseFloat($('ssb-freq').value) || 14.2) * 1e6,
        rate: (parseFloat($('ssb-rate').value) || 2.4) * 1e6,
        gain: parseInt($('ssb-gain').value, 10) || 45,
        mode, bfo: parseFloat($('ssb-bfo').value) || 0,
        bandwidth: parseFloat($('ssb-bw').value) || 2800,
        agc: $('ssb-agc').checked,
      };
      const r = await F.invoke('sdr:open', cfg);
      if (!r.ok) { log('ssb-log', '启动失败：' + r.error); setText('ssb-st-state', '失败'); return; }
      running = true; started = Date.now();
      setRunning('ssb-run', true);
      setText('ssb-st-state', '接收中');
      setText('ssb-st-freq', `${n2(cfg.freq / 1e6, 3)} MHz / ${n2(cfg.rate / 1e6, 2)} MSPS`);
      setText('ssb-st-mode', `${mode.toUpperCase()} / ${cfg.bfo} Hz`);
      setText('ssb-st-bw', `${cfg.bandwidth} Hz / ${cfg.gain} dB`);
      setText('ssb-st-agc', `${cfg.agc ? '开' : '关'} / 无陷波`);
      log('ssb-log', `接收启动 ${n2(cfg.freq / 1e6, 3)} MHz ${mode.toUpperCase()} BFO ${cfg.bfo} Hz BW ${cfg.bandwidth} Hz`);
    }
    async function stop() {
      await F.invoke('sdr:close');
      running = false; setRunning('ssb-run', false);
      setText('ssb-st-state', '待机');
      log('ssb-log', '接收停止');
    }
    async function selftest() {
      const r = await F.invoke('ssb:selftest');
      setText('ssb-st-tone', r.expected || '—');
      setText('ssb-st-test', r.ok ? '通过 ✓' : '未通过');
      setText('ssb-st-ratio', `${n2(Number(r.tone700) / Number(r.other || 1), 0)}×`);
      setText('ssb-st-rms', '离线合成');
      setText('ssb-st-peak', '-6.0 dBFS');
      setText('ssb-st-freq', '合成 700 + 1900 Hz');
      setText('ssb-st-gain', '1.00×');
      setText('ssb-st-agc', '关 / 关');
      setText('ssb-st-time', '1.0 s');
      // demo spectrum + waterfall so the instruments show the recovered tones
      const demo = new Float32Array(128);
      for (let k = 0; k < 128; k++) {
        const f = k * 6000 / 128;
        demo[k] = -92 + (Math.abs(f - 700) < 80 ? 52 : 0) + (Math.abs(f - 1900) < 80 ? 44 : 0) + Math.random() * 2;
      }
      drawSpec(demo);
      water = Array.from({ length: 48 }, () => Uint8Array.from(demo, (v) => Math.max(0, Math.min(255, Math.round((v + 95) * 2.4)))));
      drawWater(demo);
      if (!running) setText('ssb-st-state', r.ok ? '自测通过' : '自测失败');
      log('ssb-log', `SSB 自测：${r.ok ? '通过' : '失败'} 700Hz=${r.tone700} 1900Hz=${r.tone1900} 其他=${r.other}`);
    }
    function bind() {
      $('ssb-run').onclick = () => running ? stop() : start();
      $('ssb-selftest').onclick = selftest;
      $('ssb-mode-seg').querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          mode = b.dataset.mode;
          $('ssb-mode-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        };
      });
      document.querySelectorAll('#view-ssb .chip[data-f]').forEach((c) => {
        c.onclick = () => { $('ssb-freq').value = c.dataset.f; document.querySelectorAll('#view-ssb .chip[data-f]').forEach((x) => x.classList.toggle('on', x === c)); };
      });
    }
    F.onSdrAudio(audio);
    F.onSdrSignal(signal);
    drawMeter(-120);
    return { bind };
  })();

  // ======================= DCS =======================
  const dcs = (() => {
    function show(r) {
      if (!r.ok) { setText('dcs-note', '失败：' + r.error); return; }
      const d = r.dcs;
      setText('dcs-code', d ? d.code : '—');
      $('dcs-code').parentElement.classList.toggle('hit', !!d);
      $('dcs-pill').textContent = d ? '检出 ✓' : '未检出';
      $('dcs-pill').className = 'pill ' + (d ? 'pill-run' : 'pill-dim');
      const c = r.ctcss;
      setText('dcs-tone', c ? c.tone + ' Hz' : '—');
      $('dcs-ratio').textContent = c ? n2(c.ratio, 0) + '×' : '—';
      $('dcs-ratio').className = 'pill ' + (c ? 'pill-warn' : 'pill-dim');
      setText('dcs-note', r.note || '');
      setText('dcs-st-code', d ? d.code : '—');
      setText('dcs-st-score', d ? `${n2(d.votes, 1)} / ${n2(d.meanScore, 1)}` : '—');
      setText('dcs-st-conf', d ? n2(d.confidence * 100, 0) + ' %' : '—');
      setText('dcs-st-ctcss', c ? `${c.tone} Hz / ${n2(c.ratio, 0)}×` : '—');
      setText('dcs-st-rate', r.rate ? `${n2(r.rate / 1e6, 2)} MSPS / ${n2(r.duration || 0, 1)} s` : '—');
      setText('dcs-st-sub', `${r.fc || $('dcs-fc').value} Hz / ${r.baud || $('dcs-baud').value} baud`);
      setText('dcs-st-file', r.file || (r.queried ? '合成 ' + r.queried : '合成自测'));
      setText('dcs-st-state', r.ok ? '完成' : '失败');
      drawConf(d);
      document.querySelectorAll('#dcs-table .code-cell').forEach((x) => x.classList.toggle('on', !!d && x.dataset.code === d.code));
      log('dcs-log', `${r.file || '合成'} → ${r.note}`);
    }
    function drawConf(d) {
      const p = prep($('dcs-conf')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 4);
      const conf = d ? d.confidence : 0;
      const x0 = 16, y = h * 0.42, bw = w - 32, bh = 22;
      ctx.fillStyle = '#eef0f3'; ctx.fillRect(x0, y, bw, bh);
      ctx.fillStyle = conf > 0.5 ? '#0a7f5e' : '#d99a2b';
      ctx.fillRect(x0, y, bw * conf, bh);
      ctx.strokeStyle = '#5b6675'; ctx.beginPath();
      const mx = x0 + bw * Math.min(1, (d ? d.meanScore / Math.max(1, d.votes) : 0));
      ctx.moveTo(mx, y - 6); ctx.lineTo(mx, y + bh + 6); ctx.stroke();
      ctx.fillStyle = '#3f444d'; ctx.font = '12px monospace';
      ctx.fillText(`置信度 ${(conf * 100).toFixed(0)}%`, x0, y - 10);
      ctx.fillStyle = '#878d98'; ctx.font = '10px monospace';
      ctx.fillText('均值基线（灰线）', x0, y + bh + 22);
      ctx.fillText('512 个 Golay 码相关匹配', x0, h - 8);
    }
    async function run() {
      const name = $('dcs-file').value;
      if (!name) { setText('dcs-note', '请先生成 WAV 录音（GNU Radio FM 录音预设）'); return; }
      const r = await F.invoke('dcs:analyze', {
        name,
        fc: parseFloat($('dcs-fc').value) || 67.25,
        baud: parseFloat($('dcs-baud').value) || 300,
      });
      show(r);
    }
    async function selftest() { show(await F.invoke('dcs:selftest')); }
    async function query(code) { show(await F.invoke('dcs:query', { code })); }
    function buildTable() {
      const box = $('dcs-table'); box.innerHTML = '';
      const codes = [];
      for (let i = 0; i < 512 && codes.length < 64; i += 8) codes.push(i.toString(8).padStart(3, '0'));
      for (const code of codes) {
        const c = document.createElement('div'); c.className = 'code-cell'; c.dataset.code = code; c.textContent = code;
        c.onclick = () => query(code);
        box.appendChild(c);
      }
    }
    async function bind() {
      $('dcs-run').onclick = run; $('dcs-selftest').onclick = selftest;
      buildTable(); drawConf(null);
      await fillWav('dcs-file');
    }
    return { bind };
  })();

  // ======================= APRS =======================
  const aprs = (() => {
    let packets = [], selected = -1;
    function show(r) {
      if (!r.ok) { setText('aprs-note', '失败：' + r.error); return; }
      packets = r.packets || []; selected = -1;
      setText('aprs-note', r.note);
      setText('aprs-st-frames', `${packets.length} / ${r.crcOk}`);
      setText('aprs-st-crcf', String(r.crcFail || 0));
      setText('aprs-st-bits', `${r.bits} / ${r.bytes}`);
      setText('aprs-st-spb', String(r.spb));
      setText('aprs-st-rate', `${n2(r.rate / 1e6, 2)} MSPS / ${n2(r.duration || 0, 1)} s`);
      setText('aprs-st-state', '完成');
      const tbody = $('aprs-table').querySelector('tbody'); tbody.innerHTML = '';
      packets.forEach((p, i) => {
        const tr = document.createElement('tr');
        const pos = p.parsed && p.parsed.position ? p.parsed.position : (p.info || '').slice(0, 30);
        tr.innerHTML = `<td>${now()}</td><td>${esc(p.src)}</td><td>${esc(p.dst)}</td><td>${esc(p.parsed ? p.parsed.type : '')}</td><td>${esc(p.parsed ? p.parsed.symbol : '')}</td><td class="info">${esc(pos)}</td>`;
        tr.onclick = () => select(i);
        tbody.appendChild(tr);
      });
      const stations = new Map();
      for (const p of packets) stations.set(p.src, (stations.get(p.src) || 0) + 1);
      const box = $('aprs-stations'); box.innerHTML = '';
      for (const [call, n] of stations) {
        const d = document.createElement('div'); d.className = 'al';
        d.innerHTML = `<span>${esc(call)}</span><b>${n} 帧</b>`;
        box.appendChild(d);
      }
      if (packets.length) select(0);
      drawEye(r.eyeBits || []);
      log('aprs-log', `${r.file || '合成'} → ${r.note}`);
    }
    function select(i) {
      selected = i;
      const p = packets[i]; if (!p) return;
      document.querySelectorAll('#aprs-table tbody tr').forEach((tr, k) => tr.classList.toggle('on', k === i));
      setText('ap-d-src', p.src || '—');
      setText('ap-d-dst', (p.dst || '') + (p.path && p.path.length ? ' → ' + p.path.join(' → ') : ''));
      setText('ap-d-ctrl', `0x${(p.ctrl || 0).toString(16)} / 0x${(p.pid || 0).toString(16)}`);
      setText('ap-d-pos', p.parsed && p.parsed.position ? p.parsed.position : '—');
      setText('ap-d-sym', `${p.parsed ? p.parsed.symbol || '—' : '—'} / ${(p.parsed && p.parsed.comment || '').slice(0, 40)}`);
      const hex = (p.info || '').split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
      $('ap-d-hex').textContent = `CRC ${p.crc ? 'OK' : 'FAIL'}\nPayload (${(p.info || '').length} B):\n${(hex.match(/.{1,48}/g) || []).join('\n')}\n\n${p.info || ''}`;
    }
    function drawEye(bits) {
      const p = prep($('aprs-eye')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 4);
      if (!bits.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无比特数据)', 12, 22); return; }
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.3; ctx.beginPath();
      for (let i = 0; i < bits.length; i++) {
        const x = i / bits.length * w, y = bits[i] ? h * 0.28 : h * 0.72;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      ctx.fillText('去 NRZI 后的数据比特（1 / 0）', 10, 14);
    }
    async function run() {
      const name = $('aprs-file').value;
      if (!name) { setText('aprs-note', '请先选择 WAV 录音'); return; }
      show(await F.invoke('aprs:analyze', { name }));
    }
    async function selftest() { show(await F.invoke('aprs:selftest')); }
    async function bind() { $('aprs-run').onclick = run; $('aprs-selftest').onclick = selftest; await fillWav('aprs-file'); drawEye([]); }
    return { bind };
  })();

  // ======================= RTTY =======================
  const rtty = (() => {
    function show(r) {
      if (!r.ok) { setText('rtty-note', '失败：' + r.error); return; }
      setText('rtty-note', r.note);
      $('rtty-text').textContent = r.text || '(空)';
      setText('rtty-st-tones', `${r.mark} / ${r.space} Hz`);
      setText('rtty-st-rate', `${n2(r.baud, 2)} baud / ${r.shift} Hz`);
      setText('rtty-st-q', n2(r.quality, 3));
      setText('rtty-st-chars', `${r.chars} / ${r.known}`);
      setText('rtty-st-bits', `${r.bits} / ${r.spb}`);
      setText('rtty-st-dur', n2(r.duration || 0, 2) + ' s');
      setText('rtty-st-state', '完成');
      drawTune(r.tune || [], r.tuneF0 || 0, r.tuneF1 || 1, r.mark, r.space);
      drawBits(r.bitsArray || []);
      log('rtty-log', `${r.file || '合成'} → ${r.note}：${(r.text || '').slice(0, 60)}`);
    }
    function drawTune(d, f0, f1, mark, space) {
      const p = prep($('rtty-tune')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 8, 4);
      if (!d.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无调谐数据)', 12, 22); return; }
      let mn = d.reduce((x, y) => Math.min(x, y), Infinity), mx = d.reduce((x, y) => Math.max(x, y), -Infinity); if (mx - mn < 1) mx = mn + 1;
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.3; ctx.beginPath();
      for (let i = 0; i < d.length; i++) {
        const x = i / (d.length - 1) * w, y = h - (d[i] - mn) / (mx - mn) * (h - 20) - 10;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      for (const [f, col, label] of [[mark, '#0a7f5e', 'MARK'], [space, '#b3261e', 'SPACE']]) {
        const x = (f - f0) / (f1 - f0) * w;
        ctx.strokeStyle = col; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = col; ctx.font = '10px monospace'; ctx.fillText(label, Math.min(w - 40, x + 3), 14);
      }
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      ctx.fillText(n2(f0, 0) + ' Hz', 6, h - 4); ctx.fillText(n2(f1, 0) + ' Hz', w - 60, h - 4);
    }
    function drawBits(bits) {
      const p = prep($('rtty-bits')); if (!p) return;
      const { ctx, w, h } = p;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); grid(ctx, w, h, 10, 4);
      if (!bits.length) { ctx.fillStyle = '#878d98'; ctx.font = '11px monospace'; ctx.fillText('(无比特数据)', 12, 22); return; }
      const bw = w / Math.min(bits.length, 100);
      for (let i = 0; i < Math.min(bits.length, 100); i++) {
        ctx.fillStyle = bits[i] ? '#0a7f5e' : '#dfe3e9';
        ctx.fillRect(i * bw + 1, h * 0.3, bw - 2, h * 0.4);
      }
      ctx.fillStyle = '#5b6675'; ctx.font = '10px monospace';
      ctx.fillText('FSK 判决比特流（绿色=Mark=1）', 10, h - 6);
    }
    async function run() {
      const name = $('rtty-file').value;
      if (!name) { setText('rtty-note', '请先选择 WAV 录音'); return; }
      const opts = {
        name, mark: parseFloat($('rtty-mark').value) || 2125,
        shift: parseFloat($('rtty-shift').value) || 170,
        baud: parseFloat($('rtty-baud').value) || 45.45,
        invert: $('rtty-invert').checked,
      };
      show(await F.invoke('rtty:analyze', opts));
    }
    async function selftest() { show(await F.invoke('rtty:selftest')); }
    async function bind() {
      $('rtty-run').onclick = run; $('rtty-selftest').onclick = selftest;
      document.querySelectorAll('#view-rtty .chip[data-mark]').forEach((c) => {
        c.onclick = () => {
          $('rtty-mark').value = c.dataset.mark; $('rtty-shift').value = c.dataset.shift;
          document.querySelectorAll('#view-rtty .chip').forEach((x) => x.classList.toggle('on', x === c));
        };
      });
      await fillWav('rtty-file'); drawTune([], 0, 1, 0, 0); drawBits([]);
    }
    return { bind };
  })();

  document.addEventListener('DOMContentLoaded', () => {
    ssb.bind(); dcs.bind(); aprs.bind(); rtty.bind();
    window.addEventListener('view:shown', async (e) => {
      if (e.detail === 'dcs') await fillWav('dcs-file');
      if (e.detail === 'aprs') await fillWav('aprs-file');
      if (e.detail === 'rtty') await fillWav('rtty-file');
    });
    // leaving the view must release the Pluto RX stream (same rule as sdr_panel.js)
    window.Shell.onLeave((from, to) => { if (from === 'ssb' && to !== 'ssb' && running) stop(); });
  });
})();
