// preload.js - contextBridge: expose a minimal, promise-based API to the renderer.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('forge', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  onLog: (fn) => on('log', fn),
  onEvent: (fn) => on('forge-event', fn),
  onVictimSentence: (fn) => on('victim:sentence', fn),
  onVictimFix: (fn) => on('victim:fix', fn),
  onVictimState: (fn) => on('victim:state', fn),
  onSdrFft: (fn) => on('sdr:fft', fn),
  onSdrAudio: (fn) => on('sdr:audio', fn),
  onToolsOut: (fn) => on('tools:out', fn),
  onToolsExit: (fn) => on('tools:exit', fn),
  onSdrScan: (fn) => on('sdr:scan', fn),
  onSdrCtcss: (fn) => on('sdr:ctcss', fn),
  onSdrRecord: (fn) => on('sdr:record', fn),
  onSdrSignal: (fn) => on('sdr:signal', fn),
  onSdrError: (fn) => on('sdr:error', fn),
  onEnvProgress: (fn) => on('env:progress', fn),
  onSelftest: (fn) => on('selftest:progress', fn),
});
