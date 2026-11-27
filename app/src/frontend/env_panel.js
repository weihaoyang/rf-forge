// env_panel.js - built-in environment manager UI (component install/remove)
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const F = window.forge;
  const cards = new Map();

  function el(tag, cls, text) {
    const d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  async function load() {
    const box = $('env-list');
    if (!box) return;
    box.innerHTML = '';
    cards.clear();
    let list = [];
    try { list = await F.invoke('env:list'); } catch (e) {
      box.appendChild(el('div', 'hint', '读取失败：' + e.message));
      return;
    }
    for (const c of list) {
      const card = el('div', 'env-card');
      const top = el('div', 'env-top');
      const info = el('div');
      const name = el('div', 't-name');
      name.appendChild(document.createTextNode(c.name));
      name.appendChild(el('span', 't-badge', ' ' + c.group));
      name.appendChild(el('span', 't-state' + (c.installed ? ' ok' : ''), c.installed ? '  已安装' : `  ${c.sizeMB} MB`));
      info.appendChild(name);
      info.appendChild(el('div', 't-desc', c.desc));
      if (c.installed && c.path) info.appendChild(el('div', 't-path', c.path));
      const act = el('div', 't-actions');
      const btn = el('button', 'btn btn-xs', c.installed ? '移除' : '安装');
      btn.onclick = async () => {
        btn.disabled = true;
        if (c.installed) {
          await F.invoke('env:remove', { id: c.id });
          await load();
          window.dispatchEvent(new CustomEvent('env:changed'));
        } else {
          const r = await F.invoke('env:install', { id: c.id });
          if (!r.ok) { phase.textContent = r.error || '安装失败'; btn.disabled = false; }
        }
      };
      act.appendChild(btn);
      top.appendChild(info);
      top.appendChild(act);
      const bar = el('div', 'pbar hidden');
      const fill = el('i');
      bar.appendChild(fill);
      const phase = el('div', 'env-phase', c.installed ? '就绪' : '未安装');
      card.append(top, bar, phase);
      box.appendChild(card);
      cards.set(c.id, { card, bar, fill, phase, btn, installed: c.installed });
    }
  }

  F.onEnvProgress((p) => {
    const c = cards.get(p.id);
    if (!c) return;
    c.bar.classList.remove('hidden');
    if (p.phase === 'download') {
      const pct = p.total ? (p.bytes / p.total) * 100 : 0;
      c.fill.style.width = pct.toFixed(1) + '%';
      c.phase.textContent = `下载 ${(p.bytes / 1e6).toFixed(1)} / ${(p.total / 1e6).toFixed(1)} MB (${pct.toFixed(0)}%)`;
    } else if (p.phase === 'prepare') {
      c.phase.textContent = '准备下载…';
    } else if (p.phase === 'extract') {
      c.fill.style.width = '100%';
      c.phase.textContent = '解压中…';
    } else if (p.phase === 'install') {
      c.fill.style.width = '100%';
      c.phase.textContent = '安装中…（可能需要数分钟）';
    } else if (p.phase === 'install-log') {
      c.phase.textContent = '安装中 · ' + (p.text || '');
    } else if (p.phase === 'done') {
      c.fill.style.width = '100%';
      c.phase.textContent = '完成' + (p.version ? ' · ' + p.version : '');
      load();
      window.dispatchEvent(new CustomEvent('env:changed'));
    } else if (p.phase === 'error') {
      c.phase.textContent = '失败：' + (p.error || '');
      c.btn.disabled = false;
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    load();
    $('env-refresh').onclick = load;
    window.addEventListener('view:shown', (e) => { if (e.detail === 'env') load(); });
  });
})();
