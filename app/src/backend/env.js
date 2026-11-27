// env.js - built-in runtime manager: downloads/installs portable open-source
// SDR components into app\vendor (tools + a GNU Radio runtime), fully offline
// afterwards. GNU Radio is only ever invoked as an external process.
'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const APP_DIR = path.join(__dirname, '..', '..');
const VENDOR = path.join(APP_DIR, 'vendor');
const TOOLS_DIR = path.join(VENDOR, 'tools');
const RUNTIME_DIR = path.join(VENDOR, 'runtime');
const DL_DIR = path.join(VENDOR, 'downloads');

const COMPONENTS = [
  {
    id: 'ais-catcher', name: 'AIS-catcher', group: 'AIS',
    desc: '船舶 AIS 接收与解码（161.975/162.025 MHz），支持 SoapySDR / Pluto',
    repo: 'jvde-github/AIS-catcher', asset: /AIS-catcher\.x64\.zip$/i,
    kind: 'zip', sizeMB: 5.8, exeNames: ['AIS-catcher.exe'],
  },
  {
    id: 'multimon-ng', name: 'multimon-ng', group: '解调',
    desc: 'POCSAG/FLEX 寻呼、AIS、EAS 等数字解调（配合音频源）',
    repo: 'EliasOenal/multimon-ng', asset: /win64\.zip$/i,
    kind: 'zip', sizeMB: 0.4, exeNames: ['multimon-ng.exe'],
  },
  {
    id: 'satdump', name: 'SatDump', group: '卫星',
    desc: '气象卫星 NOAA APT / Meteor LRPT / HRPT（原生支持 PlutoSDR）',
    repo: 'SatDump/SatDump', asset: /Windows_x64_Portable\.zip$/i,
    kind: 'zip', sizeMB: 46, exeNames: ['satdump.exe', 'satdump-ui.exe'],
  },
  {
    id: 'gnuradio-runtime', name: 'GNU Radio 运行时', group: 'GNU Radio',
    desc: 'GNU Radio 3.10 + SoapySDR + PlutoSDR 模块（radioconda），独立进程调用',
    repo: 'radioconda/radioconda-installer', asset: /Windows-x86_64\.exe$/i,
    kind: 'installer', sizeMB: 600, exeNames: [],
  },
];

// note: radioconda's installer (/D=) rolls back on this platform, so it is
// installed to its default per-user location and detected from there.
const USER_RUNTIME = path.join(process.env.USERPROFILE || '', 'radioconda');

function runtimeCandidates() { return [RUNTIME_DIR, USER_RUNTIME]; }

function activeRuntime() {
  for (const d of runtimeCandidates()) {
    try { if (fs.existsSync(path.join(d, 'python.exe'))) return d; } catch {}
  }
  return null;
}

const MICROMAMBA_URL = 'https://micro.mamba.pm/api/micromamba/win-64/latest';

/** runtime env vars: bundled DLLs first (GNU Radio / Soapy / Pluto modules) */
function runtimeEnv(extraPath) {
  const rt = activeRuntime() || RUNTIME_DIR;
  const parts = [
    extraPath,
    rt,
    path.join(rt, 'Library', 'bin'),
    path.join(rt, 'Scripts'),
  ].filter(Boolean);
  return { ...process.env, PATH: parts.join(path.delimiter) + path.delimiter + (process.env.PATH || '') };
}

function micromambaPath() {
  const p = path.join(VENDOR, 'bin', 'Library', 'bin', 'micromamba.exe');
  return fs.existsSync(p) ? p : null;
}

async function ensureMicromamba(id) {
  let mm = micromambaPath();
  if (mm) return mm;
  fs.mkdirSync(path.join(VENDOR, 'bin'), { recursive: true });
  const dl = path.join(DL_DIR, 'micromamba.tar.bz2');
  fs.mkdirSync(DL_DIR, { recursive: true });
  onProgress({ id, phase: 'prepare', bytes: 0, total: 5e6 });
  await download(MICROMAMBA_URL, dl, id);
  onProgress({ id, phase: 'extract', pct: 0 });
  const r = await runCmd('tar', ['-xjf', dl, '-C', path.join(VENDOR, 'bin')]);
  if (r.code !== 0) throw new Error('micromamba 解压失败');
  mm = micromambaPath();
  if (!mm) throw new Error('未找到 micromamba.exe');
  return mm;
}

let onProgress = () => {};

function setProgress(fn) { onProgress = fn || (() => {}); }

function markerOf(id) { return path.join(VENDOR, id + '.installed.json'); }

function findIn(dir, names, depth = 6) {
  if (!dir || !fs.existsSync(dir) || !names || !names.length) return null;
  const lower = names.map((n) => n.toLowerCase());
  // honor the caller's preference order (e.g. satdump.exe before satdump-ui.exe)
  for (const want of lower) {
    const stack = [{ d: dir, lvl: 0 }];
    while (stack.length) {
      const { d, lvl } = stack.pop();
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (lvl < depth) stack.push({ d: p, lvl: lvl + 1 });
        } else if (e.name.toLowerCase() === want) {
          return p;
        }
      }
    }
  }
  return null;
}

/** search the bundled vendor tree for a tool executable */
function findVendorExe(toolId, exeNames) {
  const rt = activeRuntime();
  const cands = [
    path.join(TOOLS_DIR, toolId),
    rt ? path.join(rt, 'Scripts') : null,
    rt ? path.join(rt, 'Library', 'bin') : null,
    rt,
  ].filter(Boolean);
  for (const d of cands) {
    const p = findIn(d, exeNames, 4);
    if (p) return p;
  }
  return null;
}

/** bundled GNU Radio / conda python, if installed (portable or per-user) */
function vendorPython() {
  const rt = activeRuntime();
  return rt ? path.join(rt, 'python.exe') : null;
}

function detect() {
  return COMPONENTS.map((c) => {
    const marker = markerOf(c.id);
    const meta = fs.existsSync(marker) ? safeJson(marker) : null;
    let installed = !!meta;
    let bin = null;
    if (installed) {
      if (c.kind !== 'zip') {
        bin = vendorPython();
        if (!bin) installed = false;
      } else {
        bin = findIn(path.join(TOOLS_DIR, c.id), c.exeNames);
        if (!bin) installed = false;
      }
    }
    return {
      id: c.id, name: c.name, group: c.group, desc: c.desc, kind: c.kind,
      sizeMB: c.sizeMB, installed, path: bin, version: meta ? meta.version : null,
    };
  });
}

function safeJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function resolveAsset(c) {
  return new Promise(async (resolve, reject) => {
    try {
      const r = await fetch(`https://api.github.com/repos/${c.repo}/releases/latest`, {
        headers: { 'User-Agent': 'rf-forge' },
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error('GitHub API HTTP ' + r.status);
      const j = await r.json();
      const a = (j.assets || []).find((x) => c.asset.test(x.name));
      if (!a) throw new Error('未找到匹配的发布资产');
      resolve({ url: a.browser_download_url, name: a.name, size: a.size, tag: j.tag_name });
    } catch (e) { reject(e); }
  });
}

function download(url, dest, id) {
  return new Promise((resolve, reject) => {
    const go = (u, redirects) => {
      https.get(u, { headers: { 'User-Agent': 'rf-forge' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 6) {
          res.resume();
          go(new URL(res.headers.location, u).toString(), redirects + 1);
          return;
        }
        if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
        const total = Number(res.headers['content-length'] || 0);
        let got = 0, last = 0;
        const ws = fs.createWriteStream(dest);
        res.on('data', (b) => {
          got += b.length;
          const now = Date.now();
          if (now - last > 250) { last = now; onProgress({ id, phase: 'download', bytes: got, total }); }
        });
        res.pipe(ws);
        ws.on('finish', () => { onProgress({ id, phase: 'download', bytes: got, total: total || got }); resolve({ bytes: got }); });
        ws.on('error', reject);
      }).on('error', reject);
    };
    go(url, 0);
  });
}

function runCmd(exe, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(exe, args, { windowsHide: true, ...opts });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); if (opts.onLine) opts.onLine(d.toString()); });
    p.stderr.on('data', (d) => { out += d.toString(); if (opts.onLine) opts.onLine(d.toString()); });
    p.on('error', (e) => resolve({ code: -1, out: e.message }));
    p.on('exit', (code) => resolve({ code, out }));
  });
}

async function install(id) {
  const c = COMPONENTS.find((x) => x.id === id);
  if (!c) return { ok: false, error: '未知组件 ' + id };
  const det = detect().find((x) => x.id === id);
  if (det && det.installed) return { ok: true, already: true };
  fs.mkdirSync(DL_DIR, { recursive: true });
  if (c.kind === 'zip') {
    const asset = await resolveAsset(c);
    const dlPath = path.join(DL_DIR, asset.name);
    onProgress({ id, phase: 'prepare', total: asset.size, bytes: 0, version: asset.tag });
    if (!fs.existsSync(dlPath) || fs.statSync(dlPath).size !== asset.size) {
      await download(asset.url, dlPath, id);
    }
    const dest = path.join(TOOLS_DIR, id);
    fs.mkdirSync(dest, { recursive: true });
    onProgress({ id, phase: 'extract', pct: 0 });
    const r = await runCmd('tar', ['-xf', dlPath, '-C', dest]);
    if (r.code !== 0) {
      // fallback to PowerShell
      const r2 = await runCmd('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${dlPath}' -DestinationPath '${dest}' -Force`]);
      if (r2.code !== 0) return { ok: false, error: '解压失败：' + (r.out || r2.out).slice(0, 300) };
    }
    const bin = findIn(dest, c.exeNames);
    if (!bin) return { ok: false, error: '解压后未找到可执行文件' };
    fs.writeFileSync(markerOf(id), JSON.stringify({ id, version: asset.tag, bin, installedAt: new Date().toISOString() }, null, 1));
    onProgress({ id, phase: 'done', pct: 100 });
    return { ok: true, path: bin, version: asset.tag };
  }
  // installer (radioconda): silent install to its DEFAULT per-user location.
  // (/D=<dir> rolls back on this platform, so no target dir is passed.)
  const asset = await resolveAsset(c);
  const dlPath = path.join(DL_DIR, asset.name);
  onProgress({ id, phase: 'prepare', total: asset.size, bytes: 0, version: asset.tag });
  if (!fs.existsSync(dlPath) || fs.statSync(dlPath).size !== asset.size) {
    await download(asset.url, dlPath, id);
  }
  onProgress({ id, phase: 'install', pct: 0, text: '运行 GNR 安装器…' });
  const r = await runCmd(dlPath, ['/S']);
  if (r.code !== 0) return { ok: false, error: '安装器退出码 ' + r.code + ' ' + (r.out || '').slice(-200) };
  const py = vendorPython();
  if (!py) return { ok: false, error: '安装器结束但未找到 python.exe' };
  const ver = await runCmd(py, ['-c', 'from gnuradio import gr; print(gr.version())'], { env: runtimeEnv() });
  const version = (ver.out || '').trim().split(/\r?\n/).pop() || asset.tag;
  fs.writeFileSync(markerOf(id), JSON.stringify({ id, version, bin: py, installedAt: new Date().toISOString() }, null, 1));
  onProgress({ id, phase: 'done', pct: 100, version });
  return { ok: true, path: py, version };
}

async function remove(id) {
  const c = COMPONENTS.find((x) => x.id === id);
  if (!c) return { ok: false, error: '未知组件' };
  try { fs.rmSync(markerOf(id), { force: true }); } catch {}
  try {
    if (c.kind === 'zip') {
      fs.rmSync(path.join(TOOLS_DIR, id), { recursive: true, force: true });
    } else {
      const rt = activeRuntime();
      const uninst = rt ? path.join(rt, 'Uninstall-radioconda.exe') : null;
      if (uninst && fs.existsSync(uninst)) await new Promise((res) => { const p = spawn(uninst, ['/S'], { windowsHide: true }); p.on('exit', res); setTimeout(res, 120000); });
      else if (rt) fs.rmSync(rt, { recursive: true, force: true });
    }
  } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true };
}

const jobs = new Map();
function startInstall(id) {
  if (jobs.has(id)) return { ok: false, error: '正在安装中' };
  const p = install(id)
    .then((r) => { jobs.delete(id); onProgress({ id, phase: r.ok ? 'done' : 'error', error: r.error, path: r.path, version: r.version }); return r; })
    .catch((e) => { jobs.delete(id); onProgress({ id, phase: 'error', error: e.message }); return { ok: false, error: e.message }; });
  jobs.set(id, p);
  return { ok: true, started: true };
}

module.exports = { COMPONENTS, detect, install, startInstall, remove, setProgress, findVendorExe, vendorPython, runtimeEnv, VENDOR, TOOLS_DIR, RUNTIME_DIR };
