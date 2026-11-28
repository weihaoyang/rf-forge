// tools.js - flat tool catalog: built-in workbench tools + local CLI / open-source suite.
// Detection is automatic (PATH + known dirs + python modules); run/stop streams output.
'use strict';
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const envMgr = require('./env');

const ROOT = path.join(__dirname, '..', '..', '..'); // repository root, portable
const CACHE_WAV = path.join(__dirname, '..', '..', 'cache', 'fm_record.wav').replace(/\\/g, '/');
const SEARCH_DIRS = [
  ...(process.env.RF_FORGE_TOOL_DIRS || '').split(path.delimiter).filter(Boolean),
  path.join(ROOT, 'tools', 'hackrf'),
  path.join(ROOT, 'tools'),
  path.join(ROOT, '..', 'pluto'),
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : null,
].filter(Boolean);

const BUILTIN = [
  { id: 'gps', name: 'GNSS 欺骗', desc: 'PlutoSDR GPS L1 信号生成与发射，地图选点/轨迹规划，受害接收机实时验证', view: 'gps' },
  { id: 'spec', name: '频谱分析 / 瀑布', desc: 'PlutoSDR 实时频谱与瀑布图，预设 GNSS / 2.4G / ADS-B / AIS 等频段', view: 'spec' },
  { id: 'radio', name: '收音机 / 对讲机', desc: 'FM / NFM / AM 解调收听，NFM 自动识别 CTCSS 亚音（iio 原生链路，纯被动）', view: 'radio' },
  { id: 'scan', name: '频段扫描 / 告警', desc: '宽带能量扫描：2.4G 图传、433 遥控、446 对讲、ADS-B、GNSS，超阈值告警', view: 'scan' },
  { id: 'rec', name: '录制 / 重放', desc: 'IQ 录制（2.6 MSPS）与任意频点重放，支持循环与衰减调节', view: 'rec' },
  { id: 'selftest', name: '环回自检', desc: '单进程全双工闭环：1 GHz CW + 445 MHz NFM/CTCSS，验证 TX/RX/频谱/解调整条链路', view: 'selftest' },
  { id: 'siggen', name: '信号发生器', desc: '生成 CW / 双音 / 噪声 / 扫频 / FM+亚音 IQ，一键送入重放库发射', view: 'siggen' },
  { id: 'iqview', name: 'IQ 离线分析', desc: '对任意录制/生成的 IQ 文件做离线 FFT、瀑布图与峰值频率分析', view: 'iqview' },
  { id: 'droneid', name: 'DroneID 侦测', desc: 'DJI OcuSync 2.0 DroneID：序列号、无人机/飞手位置解码（原生 C 库，需 ≥25 MSPS 采集）', view: 'droneid' },
  { id: 'df', name: '双通道测向', desc: '相位干涉法 AoA 测向：双通道 IQ → 到达角 + 相干度；内置自测（需双通道 SDR 录音）', view: 'df' },
  { id: 'dmr', name: 'DMR/PDT 检测', desc: '4FSK 突发检测：识别 DMR/PDT 数字对讲信号（12.5 kHz / 9600 baud），含算法自测', view: 'dmr' },
  { id: 'constellation', name: '星座图 / EVM', desc: '数字信号分析：QPSK / 16QAM / 64QAM 自动识别、星座散点图、EVM 与信噪比估计', view: 'constellation' },
  { id: 'measure', name: '频谱测量', desc: '频谱仪测量：信道功率、占用带宽 OBW(99%)、邻道功率比 ACPR、峰均比 PAPR', view: 'measure' },
  { id: 'sigmf', name: 'SigMF 格式', desc: 'SigMF v1.0.0 标准 IQ 元数据读写：把录制文件导出为 .sigmf-meta/.sigmf-data 并校验', view: 'sigmf' },
  { id: 'ssb', name: 'SSB 单边带', desc: 'USB/LSB 实时解调：BFO/通带/AGC/S 表/音频频谱/瀑布，含 700+1900 Hz 合成自测', view: 'ssb' },
  { id: 'dcs', name: 'DCS 数字亚音', desc: 'CTCSS 50 音 + DCS 512 码 Golay(23,12) 相关解码，含合成 DCS 码自测', view: 'dcs' },
  { id: 'aprs', name: 'APRS 包解码', desc: 'Bell 202 AFSK 1200 / AX.25 UI 帧：CRC、呼号、路径、经纬度、符号，含合成帧自测', view: 'aprs' },
  { id: 'rtty', name: 'RTTY 电传', desc: 'FSK 170 Hz / 45.45 baud ITA2 Baudot 解码：调谐指示、码流、文本，含合成报文自测', view: 'rtty' },
  { id: 'dtmf', name: 'DTMF 按键解码', desc: '8 音双频拨号解码：键盘高亮、电平条、按键时长/间隔统计，含合成拨号串自测', view: 'dtmf' },
  { id: 'pulse', name: '脉冲 / 雷达分析', desc: 'IQ 包络检波 → 脉冲宽度 PW、重复周期 PRI、PRF、占空比，含 15 脉冲合成自测', view: 'pulse' },
  { id: 'pocsag', name: 'POCSAG 寻呼', desc: '512/1200/2400 baud 寻呼解码：同步码字、地址/功能码、消息表，含合成寻呼自测', view: 'pocsag' },
  { id: 'morse', name: 'Morse 电码', desc: 'CW 摩尔斯电码译码：自动测频、点划/间隔判决、WPM 估计、码表速查，含 SOS 合成自测', view: 'morse' },
  { id: 'lora', name: 'LoRa CSS 解调', desc: 'LoRa 线性调频扩频：去斜频率估计、前导码/同步/SFD、符号值提取，含 SF7 合成自测', view: 'lora' },
  { id: 'iqconv', name: 'IQ 格式转换', desc: 'cs16 / cs8 / cf32 / cf64 互转，保留元数据，含无损往返自测', view: 'iqconv' },
  { id: 'acars', name: 'ACARS 报文', desc: '航空 ACARS 2400 baud FSK：HDLC 帧 + FCS + 报文/标签/地址，含合成报文自测', view: 'acars' },
  { id: 'rds', name: 'RDS 广播数据', desc: 'FM 57 kHz 子载波 DBPSK 解码：PI / PS 台名 / RadioText / PTY，含合成组自测（需 ≥120 kHz 录音）', view: 'rds' },
  { id: 'fir', name: 'FIR 滤波器设计', desc: '窗函数法低通/高通/带通/陷波 FIR：频响曲线、相位、系数导出，含 65 抽头自测', view: 'fir' },
  { id: 'ais', name: 'AIS 船舶解码', desc: '9600 baud FSK AIS：MMSI、船位、航速航向、船名呼号，含合成报文自测（需 ≥96 kHz 录音）', view: 'ais' },
];

const CLI = [
  // ---- HackRF suite ----
  {
    id: 'hackrf_info', group: 'HackRF', name: 'hackrf_info', exe: ['hackrf_info.exe', 'hackrf_info'],
    desc: '读取 HackRF 设备信息（序列号、板型、固件版本）',
    presets: [{ name: '设备信息', args: '' }],
  },
  {
    id: 'hackrf_sweep', group: 'HackRF', name: 'hackrf_sweep', exe: ['hackrf_sweep.exe', 'hackrf_sweep'],
    desc: '宽带频谱扫描 1 MHz–6 GHz，输出 CSV（可配合外部绘图）',
    presets: [
      { name: '2.4G WiFi/图传', args: '-f 2400:2500 -w 100000 -1' },
      { name: '5.8G 图传', args: '-f 5700:5900 -w 100000 -1' },
      { name: 'GNSS L1', args: '-f 1550:1600 -w 50000 -1' },
      { name: '900M 遥控', args: '-f 900:930 -w 100000 -1' },
    ],
  },
  {
    id: 'hackrf_transfer', group: 'HackRF', name: 'hackrf_transfer', exe: ['hackrf_transfer.exe', 'hackrf_transfer'],
    desc: 'IQ 收发：-r 接收 / -t 发射（需外接天线与功放）',
    presets: [
      { name: '接收 GNSS L1', args: '-r gnss_l1.iq -f 1575420000 -s 4000000 -g 32 -l 32 -a 1' },
      { name: '接收 2.4G', args: '-r wifi_24.iq -f 2440000000 -s 4000000 -g 32 -l 32 -a 1' },
      { name: '发射示例', args: '-t gnss_l1.iq -f 1575420000 -s 4000000 -a 0' },
    ],
  },
  {
    id: 'hackrf_clock', group: 'HackRF', name: 'hackrf_clock', exe: ['hackrf_clock.exe', 'hackrf_clock'],
    desc: '时钟检测：内部/外部参考、PPM 校准',
    presets: [{ name: '读取时钟状态', args: '' }],
  },
  {
    id: 'hackrf_debug', group: 'HackRF', name: 'hackrf_debug', exe: ['hackrf_debug.exe', 'hackrf_debug'],
    desc: '寄存器级调试与收发链路自检',
    presets: [{ name: '全部寄存器', args: '--register' }],
  },
  // ---- GNU Radio ----
  {
    id: 'gnuradio', group: 'GNU Radio', name: 'GNU Radio', exe: ['gnuradio-companion.exe', 'gnuradio-companion'],
    pyModule: 'gnuradio', gui: true, launchExe: 'gnuradio-companion.exe',
    desc: '流图框架：数千个现成流图与 OOT 模块（FM/ADS-B/AIS/寻呼/GNSS/雷达…）',
    url: 'https://github.com/radioconda/radioconda-installer/releases',
    presets: [
      { name: '检查版本', args: '-c "from gnuradio import gr; print(gr.version())"' },
      { name: '检查 Pluto', args: '-c "import SoapySDR; print(SoapySDR.Device.enumerate(\'driver=plutosdr\'))"' },
    ],
  },
  // ---- decoders ----
  {
    id: 'satdump', group: '卫星', name: 'SatDump', exe: ['satdump.exe', 'satdump'],
    gui: true, launchExe: 'satdump-ui.exe',
    desc: '气象卫星解码：NOAA APT、Meteor LRPT、HRPT 等（原生支持 PlutoSDR）',
    url: 'https://github.com/SatDump/SatDump/releases',
    presets: [],
  },
  {
    id: 'aiscatcher', group: 'AIS', name: 'AIS-catcher', exe: ['AIS-catcher.exe', 'AIS-catcher', 'aiscatcher.exe'],
    desc: '船舶 AIS 接收 161.975/162.025 MHz，支持 SoapySDR/Pluto，可输出 Web 地图',
    url: 'https://github.com/jvde-github/AIS-catcher/releases',
    presets: [
      { name: '列出 SDR 设备', args: '-l' },
      { name: 'AIS 实时（默认设备 48 kHz）', args: '-s 48000' },
    ],
  },
  {
    id: 'readsb', group: 'ADS-B', name: 'readsb / dump1090', exe: ['readsb.exe', 'readsb', 'dump1090.exe', 'dump1090'],
    desc: 'ADS-B 1090 MHz 飞机航迹（需 Soapy/Pluto 输入）',
    url: 'https://github.com/wiedehopf/readsb/releases',
    presets: [],
  },
  {
    id: 'multimon', group: '解调', name: 'multimon-ng', exe: ['multimon-ng.exe', 'multimon-ng'],
    desc: 'POCSAG/FLEX 寻呼、AIS、EAS 等数字解调（需音频源）',
    url: 'https://github.com/EliasOenal/multimon-ng/releases',
    presets: [
      { name: 'POCSAG 寻呼解码', args: `-t wav -c -a POCSAG512 -a POCSAG1200 -a POCSAG2400 "${CACHE_WAV}"` },
      { name: 'DTMF 解码', args: `-t wav -c -a DTMF "${CACHE_WAV}"` },
    ],
  },
  {
    id: 'sdrangel', group: '综合', name: 'SDRangel', exe: ['sdrangel.exe', 'SDRangel.exe'],
    gui: true,
    desc: '综合 SDR 工作台：频谱、模拟/数字解调、ADS-B/AIS/APRS 等',
    url: 'https://github.com/f4exb/sdrangel/releases',
    presets: [],
  },
  {
    id: 'pocketsdr', group: 'GNSS', name: 'PocketSDR (Python)', exe: [],
    pyModule: 'pocketsdr',
    desc: 'GNSS L1/L2/L5/L6 实时接收与信号分析，可把 PlutoSDR 当 GNSS 前端',
    url: 'https://github.com/tomojitakasu/PocketSDR',
    presets: [],
  },
];

function findExe(names) {
  if (!names || !names.length) return null;
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean).concat(SEARCH_DIRS);
  for (const d of dirs) {
    for (const n of names) {
      try { const p = path.join(d, n); if (fs.existsSync(p)) return p; } catch {}
    }
  }
  return null;
}

function hasPyModule(mod, pythonExe) {
  try {
    const exe = pythonExe || 'python';
    const env = pythonExe ? envMgr.runtimeEnv() : process.env;
    execSync(`"${exe}" -c "import ${mod}"`, { stdio: 'ignore', timeout: 10000, windowsHide: true, env });
    return true;
  } catch { return false; }
}

// split arguments honoring single/double quotes (flowgraph paths, -c "..." )
function splitArgs(s) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || '')))) out.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
  return out;
}

// catalog ids differ from env component ids for a few tools
const VENDOR_ID = {
  aiscatcher: 'ais-catcher',
  multimon: 'multimon-ng',
  gnuradio: 'gnuradio-runtime',
  pocketsdr: 'gnuradio-runtime',
};

function detect() {
  const vid = (id) => VENDOR_ID[id] || id;
  return CLI.map((t) => {
    let p = null, installed = false;
    // python-module tools run through the bundled interpreter (scripts, -c),
    // while the GUI entry point is exposed separately as launchPath
    const vpy = t.pyModule ? envMgr.vendorPython() : null;
    if (vpy && hasPyModule(t.pyModule, vpy)) {
      p = vpy; installed = true;
    } else {
      p = envMgr.findVendorExe(vid(t.id), t.exe) || findExe(t.exe);
      installed = !!p;
      if (!installed && t.pyModule && hasPyModule(t.pyModule)) { installed = true; p = 'python -m ' + t.pyModule; }
    }
    let launchPath = null;
    if (t.gui && t.launchExe) {
      launchPath = envMgr.findVendorExe(vid(t.id), [t.launchExe]) || findExe([t.launchExe]);
    }
    // ship ready-to-run example flowgraphs with the GNU Radio entry
    if (t.id === 'gnuradio') {
      const fg = path.join(__dirname, '..', '..', 'flowgraphs');
      t = {
        ...t,
        presets: [
          ...(t.presets || []),
          { name: '示例流图（自检）', args: `"${path.join(fg, 'test_hello.py')}"` },
          { name: 'Pluto 频谱探测', args: `"${path.join(fg, 'pluto_probe.py')}" 1090e6 2.4e6 40` },
          { name: 'ADS-B 1090 解码', args: `"${path.join(fg, 'adsb_receive.py')}" 30` },
          { name: 'FM 录音 (WAV)', args: `"${path.join(fg, 'fm_record.py')}" "${CACHE_WAV}" 97400000 20` },
        ],
      };
    }
    return { ...t, path: p, installed, launchPath };
  });
}

const running = new Map(); // id -> child

function run(id, args, send) {
  const t = CLI.find((x) => x.id === id);
  if (!t) return { ok: false, error: '未知工具: ' + id };
  const det = detect().find((x) => x.id === id);
  if (!det || !det.installed) return { ok: false, error: `${t.name} 未安装` };
  stop(id);
  const asMod = det.path === 'python -m ' + t.pyModule;
  const cmd = asMod ? 'python' : det.path;
  const argv = asMod
    ? ['-m', t.pyModule, ...splitArgs(args)]
    : splitArgs(args);
  let child;
  try {
    // bundled runtime needs its DLL dirs on PATH (GNU Radio / Soapy / Pluto)
    const isRtPy = det.path && envMgr.vendorPython() === det.path;
    const env = isRtPy ? envMgr.runtimeEnv() : process.env;
    child = spawn(cmd, argv, { windowsHide: true, cwd: process.cwd(), env });
  } catch (e) { return { ok: false, error: e.message }; }
  running.set(id, child);
  const emit = (data) => send('tools:out', { id, data: String(data) });
  child.stdout.on('data', emit);
  child.stderr.on('data', emit);
  child.on('error', (e) => send('tools:out', { id, data: `[error] ${e.message}\n` }));
  child.on('exit', (code) => {
    running.delete(id);
    send('tools:exit', { id, code });
  });
  return { ok: true, id, cmd, argv };
}

function stop(id) {
  const c = running.get(id);
  if (!c) return { ok: true };
  try { c.kill(); } catch {}
  running.delete(id);
  return { ok: true };
}

module.exports = { BUILTIN, CLI, detect, run, stop };
