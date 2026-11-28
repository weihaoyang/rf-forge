// api.js - IPC layer: registers ipcMain handlers bridging renderer <-> backend.
'use strict';
const { ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const devices = require('./devices');
const { SdrEngine } = require('./sdr');
const toolCatalog = require('./tools');
const envMgr = require('./env');
const selftest = require('./selftest');
const signalgen = require('./signalgen');
const iqanalyze = require('./iqanalyze');
const df = require('./df');
const dmr = require('./dmr');
const sigmf = require('./sigmf');
const constellation = require('./constellation');
const measure = require('./measure');
const wav = require('./wav');
const ssb = require('./ssb');
const dcs = require('./dcs');
const aprs = require('./aprs');
const rtty = require('./rtty');
const dtmf = require('./dtmf');
const pulse = require('./pulse');
const pocsag = require('./pocsag');
const morse = require('./morse');
const lora = require('./lora');
const iqconvert = require('./iqconvert');
const acars = require('./acars');
const rds = require('./rds');
const firdesign = require('./firdesign');
const ais = require('./ais');
const { spawn } = require('child_process');
const ephemeris = require('./ephemeris');
const geodesy = require('./geodesy');
const { Orchestrator } = require('./orchestrator');
const { VictimMonitor } = require('./victim');

let winRef = null;
const send = (channel, payload) => { if (winRef && !winRef.isDestroyed()) winRef.send(channel, payload); };
const log = (line) => send('log', { line, at: Date.now() });
envMgr.setProgress((p) => send('env:progress', p));

const orch = new Orchestrator({ log, emit: (ev, data) => send('forge-event', { ev, data, at: Date.now() }) });
const victim = new VictimMonitor({
  onSentence: (s) => send('victim:sentence', { s }),
  onFix: (f) => send('victim:fix', { f }),
  onState: (s) => send('victim:state', s),
});
const sdr = new SdrEngine({
  onFft: (p) => send('sdr:fft', p),
  onAudio: (b) => send('sdr:audio', b),
  onLog: log,
  onScan: (p) => send('sdr:scan', p),
  onCtcss: (p) => send('sdr:ctcss', p),
  onRecord: (p) => send('sdr:record', p),
  onSignal: (p) => send('sdr:signal', p),
  onError: (msg) => send('sdr:error', { error: msg }),
});

let registered = false;
function register(win) {
  winRef = win;
  if (registered) return;
  registered = true;

  ipcMain.handle('devices:scan', async () => devices.scanDevices());
  ipcMain.handle('devices:probe', async (_e, p) => devices.probeVictimPort(p.port, p.baud || 9600));
  // lightweight Pluto health check (pnputil only, no COM probing) used as a
  // live gate before forge:start — see plutoIioStatus in devices.js
  ipcMain.handle('pluto:check', async () => devices.plutoIioStatus());

  // GNSS TX and the SDR RX share the Pluto's USB link: free the RX stream first
  ipcMain.handle('forge:start', async (_e, params) => {
    // TX paths share one USB link: never let IQ replay transmit at the same time
    if (sdr.status().tx) return { ok: false, error: '请先停止 IQ 重放再启动欺骗' };
    try { await sdr.close(); } catch {}
    return orch.start(params || {});
  });
  ipcMain.handle('forge:stop', async (_e, opts) => orch.stop(opts || {}));
  ipcMain.handle('forge:status', () => orch.status());

  ipcMain.handle('victim:open', async (_e, p) => victim.open(p.port, p.baud || 9600));
  ipcMain.handle('victim:close', async () => victim.close());
  // send a raw NMEA/UBX command (e.g. $PUBXCONFIG to enable GSV/GSA)
  ipcMain.handle('victim:send', async (_e, p) => victim.send(p && p.text));

  // ---- SDR toolbox ----
  ipcMain.handle('sdr:open', async (_e, cfg) => {
    const st = sdr.status();
    if (st.tx) return { ok: false, error: '重放发射进行中，请先停止再接收' };
    try { return await sdr.open(cfg || {}); } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('sdr:close', async () => { try { return await sdr.close(); } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('sdr:status', () => sdr.status());
  ipcMain.handle('sdr:presets', () => SdrEngine.presets());
  ipcMain.handle('sdr:scan', async (_e, cfg) => { try { return await sdr.startScan(cfg || {}); } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('sdr:scan-stop', () => sdr.stopScan());
  ipcMain.handle('sdr:record-start', async (_e, cfg) => { try { return await sdr.recordStart(cfg || {}); } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('sdr:record-stop', () => sdr.recordStop());
  ipcMain.handle('sdr:rec-list', () => sdr.listRecordings());
  ipcMain.handle('sdr:replay', (_e, cfg) => sdr.replay(cfg || {}));
  ipcMain.handle('sdr:replay-stop', () => sdr.replayStop());

  // ---- signal generator + offline IQ analysis ----
  ipcMain.handle('siggen:generate', (_e, p) => signalgen.generate(p || {}));
  ipcMain.handle('iq:list', () => iqanalyze.list());
  ipcMain.handle('iq:analyze', (_e, p) => iqanalyze.analyze(p && p.name));

  // ---- DMR / PDT 4FSK burst detection ----
  ipcMain.handle('dmr:analyze', (_e, p) => dmr.analyzeFile(p && p.name));
  ipcMain.handle('dmr:selftest', () => dmr.selftest());
  ipcMain.handle('dmr:list', () => iqanalyze.list());

  // ---- dual-channel phase-interferometry direction finding ----
  ipcMain.handle('df:analyze', (_e, p) => df.analyzeFile(p && p.name, p && p.spacing));
  ipcMain.handle('df:selftest', () => df.selftest());
  ipcMain.handle('df:list', () => iqanalyze.list());

  // ---- SigMF standard I/O + digital constellation / spectrum measurements ----
  ipcMain.handle('sigmf:list', () => sigmf.list());
  ipcMain.handle('sigmf:export', (_e, p) => sigmf.exportIQ(p && p.name));
  ipcMain.handle('sigmf:read', (_e, p) => sigmf.readMeta(p && p.name));
  ipcMain.handle('sigmf:selftest', () => sigmf.selftest());
  ipcMain.handle('constellation:analyze', (_e, p) => constellation.analyzeFile(p && p.name, p));
  ipcMain.handle('constellation:selftest', () => constellation.selftest());
  ipcMain.handle('constellation:list', () => iqanalyze.list());
  ipcMain.handle('measure:analyze', (_e, p) => measure.analyzeFile(p && p.name, p));
  ipcMain.handle('measure:selftest', () => measure.selftest());
  ipcMain.handle('measure:list', () => iqanalyze.list());

  // ---- SSB / DCS / APRS / RTTY communication decoders ----
  ipcMain.handle('ssb:selftest', () => ssb.selftest());
  ipcMain.handle('wav:list', () => wav.list());
  ipcMain.handle('dcs:analyze', (_e, p) => dcs.analyze(p && p.name, p));
  ipcMain.handle('dcs:selftest', () => dcs.selftest());
  ipcMain.handle('dcs:query', (_e, p) => dcs.queryCode(p && p.code, p));
  ipcMain.handle('aprs:analyze', (_e, p) => aprs.readWav(p && p.name));
  ipcMain.handle('aprs:selftest', () => aprs.selftest());
  ipcMain.handle('rtty:analyze', (_e, p) => rtty.decode(p && p.name, p));
  ipcMain.handle('rtty:selftest', () => rtty.selftest());
  ipcMain.handle('dtmf:analyze', (_e, p) => dtmf.decode(p && p.name));
  ipcMain.handle('dtmf:selftest', () => dtmf.selftest());
  ipcMain.handle('pulse:analyze', (_e, p) => pulse.analyzeFile(p && p.name, p));
  ipcMain.handle('pulse:selftest', () => pulse.selftest());
  ipcMain.handle('pulse:list', () => iqanalyze.list());
  ipcMain.handle('pocsag:analyze', (_e, p) => pocsag.decode(p && p.name, p));
  ipcMain.handle('pocsag:selftest', () => pocsag.selftest());
  ipcMain.handle('morse:analyze', (_e, p) => morse.decode(p && p.name, p));
  ipcMain.handle('morse:selftest', () => morse.selftest());
  ipcMain.handle('lora:analyze', (_e, p) => lora.analyzeFile(p && p.name, p));
  ipcMain.handle('lora:selftest', () => lora.selftest());
  ipcMain.handle('lora:list', () => iqanalyze.list());
  ipcMain.handle('iqconv:convert', (_e, p) => iqconvert.convertFile(p && p.name, p && p.src, p && p.dst));
  ipcMain.handle('iqconv:selftest', () => iqconvert.selftest());
  ipcMain.handle('iqconv:list', () => iqanalyze.list());
  ipcMain.handle('acars:analyze', (_e, p) => acars.decode(p && p.name));
  ipcMain.handle('acars:selftest', () => acars.selftest());
  ipcMain.handle('rds:analyze', (_e, p) => rds.decode(p && p.name));
  ipcMain.handle('rds:selftest', () => rds.selftest());
  ipcMain.handle('fir:design', (_e, p) => firdesign.design(p || {}));
  ipcMain.handle('fir:selftest', () => firdesign.selftest());
  ipcMain.handle('fir:apply', (_e, p) => {
    const dir = path.join(__dirname, '..', '..', 'cache', 'sdr_rec');
    const src = path.join(dir, path.basename(String((p && p.name) || '')));
    if (!fs.existsSync(src)) return { ok: false, error: 'IQ 文件不存在' };
    const r = firdesign.applyIq(fs.readFileSync(src), p || {});
    if (!r.ok) return r;
    const outName = path.basename(src, path.extname(src)) + '_fir.iq';
    fs.writeFileSync(path.join(dir, outName), r.data);
    return { ok: true, file: outName, samples: r.samples, taps: r.taps, bytes: r.data.length };
  });
  ipcMain.handle('ais:analyze', (_e, p) => ais.decode(p && p.name));
  ipcMain.handle('ais:selftest', () => ais.selftest());

  // ---- DJI DroneID detection (native C bridge, ≥25 MSPS capture) ----
  ipcMain.handle('droneid:run', (_e, p) => new Promise((resolve) => {
    const script = path.join(__dirname, 'droneid_capture.py');
    const args = [script,
      '--freq', String(Math.round((p && p.freq) || 2429500000)),
      '--rate', String(Math.round((p && p.rate) || 25000000)),
      '--seconds', String((p && p.seconds) || 1.0),
    ];
    const proc = spawn('python', args, { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.on('data', (d) => { out += d.toString(); });
    const t = setTimeout(() => { try { proc.kill(); } catch {} }, 90000);
    proc.on('exit', () => {
      clearTimeout(t);
      const line = out.split(/\r?\n/).find((l) => l.startsWith('DRONEID_RESULT '));
      if (!line) return resolve({ ok: false, error: out.slice(-500) || '无输出' });
      try { resolve(JSON.parse(line.slice('DRONEID_RESULT '.length))); }
      catch (e) { resolve({ ok: false, error: e.message }); }
    });
  }));

  // ---- RF loopback self-test (TX -> air -> RX, single process) ----
  ipcMain.handle('selftest:run', async () => {
    try { return await selftest.run((p) => send('selftest:progress', p)); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- built-in environment manager (portable runtime + decoders) ----
  ipcMain.handle('env:list', () => envMgr.detect());
  ipcMain.handle('env:install', (_e, p) => envMgr.startInstall(p && p.id));
  ipcMain.handle('env:remove', async (_e, p) => envMgr.remove(p && p.id));
  ipcMain.handle('dialog:open', async (_e, p) => {
    const { dialog } = require('electron');
    const r = await dialog.showOpenDialog(winRef, {
      properties: ['openFile'],
      filters: (p && p.filters) || [{ name: '所有文件', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  // ---- flat tool catalog (built-in + local CLI / open-source suite) ----
  ipcMain.handle('tools:catalog', () => ({ builtin: toolCatalog.BUILTIN, cli: toolCatalog.detect() }));
  ipcMain.handle('tools:run', (_e, p) => toolCatalog.run(p && p.id, p && p.args, send));
  ipcMain.handle('tools:stop', (_e, p) => toolCatalog.stop(p && p.id));
  ipcMain.handle('shell:open', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
    return { ok: true };
  });
  ipcMain.handle('shell:launch', (_e, exe) => {
    // only launch executables that the tool catalog itself detected
    const wanted = path.basename(String(exe || '')).toLowerCase();
    const allowed = toolCatalog.detect().map((t) => t.launchPath || t.path).filter(Boolean)
      .map((p) => path.basename(String(p)).toLowerCase());
    if (!wanted || !allowed.includes(wanted)) return { ok: false, error: '未授权的可执行文件' };
    try {
      const { spawn } = require('child_process');
      const p = spawn(String(exe), [], { detached: true, stdio: 'ignore', windowsHide: false });
      p.unref();
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('ephem:refresh', async (_e, opts) => {
    try {
      const nav = await ephemeris.getRinex2Nav(new Date(), { force: true, log });
      return { ok: true, ...nav };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // trajectory preview: given waypoints, return sampled track + stats for UI
  ipcMain.handle('geo:preview', (_e, wps) => {
    try {
      const track = geodesy.buildTrack(wps || [], 10);
      let totalDist = 0, totalTime = 0;
      for (let i = 0; i < (wps || []).length - 1; i++) {
        const d = geodesy.distanceMeters(wps[i].lat, wps[i].lon, wps[i + 1].lat, wps[i + 1].lon);
        totalDist += d;
        const kmh = Number(wps[i].speedKmh) || 50;
        totalTime += d / (kmh / 3.6);
      }
      return { ok: true, points: track, totalDistM: totalDist, estTimeSec: totalTime, wpCount: (wps || []).length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('app:info', () => ({
    name: 'GNSS Forge',
    version: require(path.join(__dirname, '..', '..', 'package.json')).version,
    tools: devices.TOOLS,
    cacheDir: ephemeris.CACHE_DIR,
  }));
}

module.exports = { register, orch, victim, send, log };
