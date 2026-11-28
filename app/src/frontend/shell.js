// shell.js - workbench shell: left rail + view switching + leave hooks
'use strict';
window.Shell = (() => {
  const VIEWS = ['tools', 'gps', 'spec', 'radio', 'scan', 'rec', 'selftest', 'siggen', 'iqview', 'droneid', 'df', 'dmr', 'constellation', 'measure', 'sigmf', 'ssb', 'dcs', 'aprs', 'rtty', 'dtmf', 'pulse', 'pocsag', 'morse', 'lora', 'iqconv', 'acars', 'rds', 'fir', 'ais', 'env', 'runner'];
  const leaveHooks = [];
  let current = 'tools';

  function switchView(name) {
    if (!VIEWS.includes(name) || name === current) return;
    const from = current;
    for (const fn of leaveHooks) { try { fn(from, name); } catch {} }
    document.querySelectorAll('#rail button').forEach((b) => {
      b.classList.toggle('on', b.dataset.tool === (name === 'runner' ? 'tools' : name));
    });
    VIEWS.forEach((v) => document.getElementById('view-' + v).classList.toggle('hidden', v !== name));
    current = name;
    if (name === 'gps') { try { MapCtl.refresh(); } catch {} }
    window.dispatchEvent(new CustomEvent('view:shown', { detail: name }));
  }

  function onLeave(fn) { leaveHooks.push(fn); }
  function get() { return current; }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('#rail button').forEach((b) => {
      b.onclick = () => switchView(b.dataset.tool);
    });
  });

  return { switchView, onLeave, get, VIEWS };
})();
