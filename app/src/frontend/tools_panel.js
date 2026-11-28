// tools_panel.js - flat tool catalog (built-in + CLI) and the generic CLI runner
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  let cliTools = [];
  let current = null; // tool open in the runner

  function el(tag, cls, text) {
    const d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  // ---------------- quick functions ----------------
  const QUICK = [
    { name: 'ADS-B 解码', icon: '✈', tool: 'gnuradio', preset: 'ADS-B 1090 解码' },
    { name: 'FM 录音', icon: '♪', tool: 'gnuradio', preset: 'FM 录音 (WAV)' },
    { name: '频谱采集', icon: '▥', tool: 'gnuradio', preset: 'Pluto 频谱探测' },
    { name: '寻呼解码', icon: '✉', tool: 'multimon', preset: 'POCSAG 寻呼解码' },
    { name: 'AIS 设备扫描', icon: '⚓', tool: 'aiscatcher', preset: '列出 SDR 设备' },
    { name: '环回自检', icon: '⟳', builtin: 'selftest', run: 'st-run' },
    { name: 'DroneID 侦测', icon: '◆', builtin: 'droneid', run: 'di-run' },
    { name: '星座图自测', icon: '◇', builtin: 'constellation', run: 'cs-selftest' },
    { name: '频谱测量自测', icon: '▤', builtin: 'measure', run: 'ms-selftest' },
    { name: 'SigMF 格式自测', icon: '▧', builtin: 'sigmf', run: 'sf-selftest' },
    { name: 'SSB 自测', icon: '⌁', builtin: 'ssb', run: 'ssb-selftest' },
    { name: 'DCS 自测', icon: '◈', builtin: 'dcs', run: 'dcs-selftest' },
    { name: 'APRS 自测', icon: '✉', builtin: 'aprs', run: 'aprs-selftest' },
    { name: 'RTTY 自测', icon: '⌨', builtin: 'rtty', run: 'rtty-selftest' },
    { name: 'DTMF 自测', icon: '☎', builtin: 'dtmf', run: 'dtmf-selftest' },
    { name: '脉冲自测', icon: '⌁', builtin: 'pulse', run: 'pulse-selftest' },
    { name: '寻呼自测', icon: '✆', builtin: 'pocsag', run: 'ps-selftest' },
    { name: 'Morse 自测', icon: '·', builtin: 'morse', run: 'mo-selftest' },
    { name: 'LoRa 自测', icon: '≋', builtin: 'lora', run: 'lr-selftest' },
    { name: 'IQ 转换自测', icon: '⇄', builtin: 'iqconv', run: 'ic-selftest' },
    { name: 'ACARS 自测', icon: '✈', builtin: 'acars', run: 'ac-selftest' },
    { name: 'RDS 自测', icon: '◉', builtin: 'rds', run: 'rd-selftest' },
    { name: 'FIR 自测', icon: '⌇', builtin: 'fir', run: 'fir-selftest' },
    { name: 'AIS 自测', icon: '⚓', builtin: 'ais', run: 'ai-selftest' },
  ];

  function renderQuick() {
    const box = $('quick-funcs');
    if (!box) return;
    box.innerHTML = '';
    for (const q of QUICK) {
      const b = el('button', 'quick-fn');
      b.appendChild(el('i', '', q.icon));
      b.appendChild(document.createTextNode(q.name));
      b.onclick = () => {
        if (q.builtin) {
          Shell.switchView(q.builtin);
          const r = q.run ? $(q.run) : null;
          if (r) setTimeout(() => r.click(), 150);
        } else {
          window.dispatchEvent(new CustomEvent('tool:quick', { detail: q }));
        }
      };
      box.appendChild(b);
    }
  }

  window.addEventListener('tool:quick', (e) => {
    const { tool, preset } = e.detail;
    const t = cliTools.find((x) => x.id === tool && x.installed);
    if (!t) {
      const note = $('run-desc') || $('sdr-note');
      if (note) note.textContent = `工具未安装：${tool} — 请到「环境」页安装后重试`;
      return;
    }
    openRunner(t);
    setTimeout(() => {
      const b = [...document.querySelectorAll('#run-presets button')].find((x) => x.textContent.includes(preset));
      if (b) b.click();
      $('run-start').click();
    }, 250);
  });

  // ---------------- catalog ----------------
  async function loadCatalog() {
    let cat = { builtin: [], cli: [] };
    try { cat = await F.invoke('tools:catalog'); } catch (e) { /* leave empty catalog on failure */ }
    cliTools = cat.cli || [];

    // built-in cards
    const b = $('tools-builtin');
    b.innerHTML = '';
    for (const t of cat.builtin || []) {
      const card = el('div', 'tool-card');
      const left = el('div');
      const nm = el('div', 't-name', t.name);
      nm.appendChild(el('span', 't-state ok', '  内置'));
      left.appendChild(nm);
      left.appendChild(el('div', 't-desc', t.desc));
      const act = el('div', 't-actions');
      const btn = el('button', 'btn btn-xs', '打开');
      btn.onclick = () => Shell.switchView(t.view);
      act.appendChild(btn);
      card.appendChild(left); card.appendChild(act);
      b.appendChild(card);
    }

    // CLI cards, grouped: tools sharing a group collapse into one card
    const c = $('tools-cli');
    c.innerHTML = '';
    const groups = new Map();
    for (const t of cliTools) {
      const g = t.group || '其他';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(t);
    }
    for (const [group, items] of groups) {
      const card = el('div', 'tool-card');
      const left = el('div');
      const nm = el('div', 't-name');
      const multi = items.length > 1;
      nm.appendChild(document.createTextNode(multi ? group + ' 工具组' : items[0].name));
      const inst = items.filter((x) => x.installed).length;
      nm.appendChild(el('span', 't-state' + (inst === items.length ? ' ok' : ''), inst === items.length ? '  已安装' : `  ${inst}/${items.length} 已安装`));
      if (multi) nm.appendChild(el('span', 't-badge', `  ${items.length} 个工具`));
      else nm.appendChild(el('span', 't-badge', '  ' + group));
      left.appendChild(nm);
      left.appendChild(el('div', 't-desc', multi ? items.map((x) => x.name).join(' · ') : items[0].desc));
      if (!multi && items[0].installed && items[0].path) left.appendChild(el('div', 't-path', items[0].path));
      const act = el('div', 't-actions');

      if (multi) {
        const sel = document.createElement('select');
        sel.className = 't-sel';
        for (const t of items) {
          const o = document.createElement('option');
          o.value = t.id;
          o.textContent = t.name + (t.installed ? '' : '（未安装）');
          o.disabled = !t.installed;
          sel.appendChild(o);
        }
        const firstInst = items.find((x) => x.installed);
        if (firstInst) sel.value = firstInst.id;
        act.appendChild(sel);
        const r = el('button', 'btn btn-xs', '运行');
        r.disabled = !firstInst;
        r.onclick = () => {
          const t = items.find((x) => x.id === sel.value);
          if (t && t.installed) openRunner(t);
        };
        act.appendChild(r);
        if (inst < items.length) {
          const g = el('button', 'btn btn-xs', '获取');
          const miss = items.find((x) => !x.installed && x.url);
          g.onclick = () => miss && F.invoke('shell:open', miss.url);
          act.appendChild(g);
        }
      } else {
        const t = items[0];
        if (t.installed) {
          const r = el('button', 'btn btn-xs', '运行');
          r.onclick = () => openRunner(t);
          act.appendChild(r);
          if (t.id === 'gnuradio') {
            const f = el('button', 'btn btn-xs', '选择流图');
            f.onclick = async () => {
              const p = await F.invoke('dialog:open', { filters: [{ name: 'GNU Radio', extensions: ['py', 'grc'] }] });
              if (!p) return;
              openRunner(t);
              $('run-args').value = `"${p}"`;
            };
            act.appendChild(f);
          }
          if (t.launchPath) {
            const o = el('button', 'btn btn-xs', '直接打开');
            o.onclick = () => F.invoke('shell:launch', t.launchPath);
            act.appendChild(o);
          }
        } else if (t.url) {
          const g = el('button', 'btn btn-xs', '获取');
          g.onclick = () => F.invoke('shell:open', t.url);
          act.appendChild(g);
        }
      }
      card.appendChild(left); card.appendChild(act);
      c.appendChild(card);
    }
  }

  // ---------------- runner ----------------
  function openRunner(t) {
    current = t;
    $('run-title').textContent = t.name;
    $('run-desc').textContent = t.desc || '';
    $('run-exe').textContent = t.path || '—';
    $('run-out').textContent = '';
    $('run-stop').classList.add('hidden');
    $('run-start').disabled = false;
    const pre = $('run-presets');
    pre.innerHTML = '';
    const argsEl = $('run-args');
    argsEl.value = '';
    for (const p of t.presets || []) {
      const b = el('button', 'btn btn-xs', p.name);
      b.onclick = () => { argsEl.value = p.args || ''; };
      pre.appendChild(b);
    }
    Shell.switchView('runner');
  }

  function appendOut(s) {
    const out = $('run-out');
    out.textContent += s;
    if (out.textContent.length > 200000) out.textContent = out.textContent.slice(-120000);
    out.scrollTop = out.scrollHeight;
  }

  F.onToolsOut((p) => {
    if (current && p.id === current.id) appendOut(p.data);
  });
  F.onToolsExit((p) => {
    if (current && p.id === current.id) {
      appendOut(`\n[进程退出 code=${p.code}]\n`);
      $('run-stop').classList.add('hidden');
      $('run-start').disabled = false;
    }
  });

  // ---------------- wiring ----------------
  document.addEventListener('DOMContentLoaded', () => {
    renderQuick();
    loadCatalog();
    $('tools-refresh').onclick = loadCatalog;
    window.addEventListener('env:changed', loadCatalog);
    $('run-back').onclick = () => Shell.switchView('tools');
    $('run-start').onclick = async () => {
      if (!current) return;
      const args = $('run-args').value;
      appendOut(`\n> ${current.path || current.name} ${args}\n\n`);
      $('run-start').disabled = true;
      $('run-stop').classList.remove('hidden');
      const r = await F.invoke('tools:run', { id: current.id, args });
      if (!r.ok) {
        appendOut('[启动失败] ' + r.error + '\n');
        $('run-start').disabled = false;
        $('run-stop').classList.add('hidden');
      }
    };
    $('run-stop').onclick = async () => {
      if (!current) return;
      await F.invoke('tools:stop', { id: current.id });
      appendOut('\n[已停止]\n');
      $('run-stop').classList.add('hidden');
      $('run-start').disabled = false;
    };
  });
})();
