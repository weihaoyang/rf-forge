// main.js - Electron main process for GNSS Forge.
'use strict';
const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');
const api = require('./src/backend/api');

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'GNSS Forge — PlutoSDR GPS 欺骗工作台',
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'src', 'frontend', 'preload.js'),
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'frontend', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
}

// Event-loop lag watchdog: if the main process ever spins (like the 11-25
// CDP-wedge incident), this records lag + orchestrator/transmitter state to
// cache/eventloop_watch.log so we can see WHAT was busy when it happened.
function startEventLoopWatch() {
  try {
    const fs = require('fs');
    const logPath = path.join(__dirname, '..', 'cache', 'eventloop_watch.log');
    const T = 250;
    let expected = Date.now() + T;
    let badRuns = 0;
    const flush = (tag, lag) => {
      let ctx = '';
      try {
        ctx = ' orch=' + (api.orch?.state || '?')
          + ' txRunning=' + (api.orch?.tx?.running || '?')
          + ' restarts=' + (api.orch?.tx?.restartCount ?? '?')
          + ' victimOpen=' + (api.victim?.open_ || '?');
      } catch {}
      try {
        fs.appendFileSync(logPath,
          `[${new Date().toISOString()}] ${tag} lag=${lag}ms${ctx}\n`);
      } catch {}
    };
    setInterval(() => {
      const now = Date.now();
      const lag = now - expected;
      expected = now + T;
      if (lag > T * 4) {
        badRuns++;
        if (badRuns % 4 === 1 || badRuns <= 3) flush('LAG', Math.round(lag));
      } else {
        badRuns = 0;
      }
    }, T);
    // initial marker
    try {
      fs.writeFileSync(logPath,
        `[${new Date().toISOString()}] watchdog started (interval=250ms, threshold=1000ms)\n`);
    } catch {}
  } catch (e) {
    console.error('[eventloop-watch] init failed:', e.message);
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  api.register(win);
  startEventLoopWatch();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      api.register(win);
    }
  });
});

app.on('window-all-closed', () => {
  // stop any TX before quitting
  try { api.orch.stop({ keepIq: false }); } catch {}
  try { api.victim.close(); } catch {}
  setTimeout(() => app.quit(), 700);
});
