# RF Forge

**本地全功能 SDR 工作台** —— 把 GNSS 欺骗、频谱分析、信号解码、测向、录制重放、GNU Radio 生态和开源 CLI 工具集全部收进一个统一的图形工作台。所有 TX/RX 链路均经过真实硬件闭环验证。

> 纯本地 Electron 应用。无云端、无账号、无遥测。数据全部留在你的机器上。

![工具集首页](docs/toolbox.png)

![一键环回自检](docs/selftest.png)

![星座图 / EVM 分析](docs/constellation.png)

![频谱测量](docs/measure.png)

![SSB 收发信机（S 表 / 音频频谱 / 瀑布）](docs/ssb.png)

![DCS / CTCSS 亚音分析](docs/dcs.png)

![APRS / AX.25 包解码](docs/aprs.png)

![RTTY 电传解码](docs/rtty.png)

![DTMF 按键解码](docs/dtmf.png)

![脉冲 / 雷达信号分析](docs/pulse.png)

![POCSAG 寻呼解码](docs/pocsag.png)

![Morse 电码解码](docs/morse.png)

![LoRa CSS 解调](docs/lora.png)

![IQ 格式转换](docs/iqconv.png)

![ACARS 航空报文](docs/acars.png)

![RDS 广播数据](docs/rds.png)

![FIR 滤波器设计器](docs/fir.png)

![AIS 船舶解码](docs/ais.png)

---

## 为什么做这个

传统的 SDR 工作流很碎：每个工具一个窗口、一套参数、一份日志。做一次「欺骗 → 观测 → 取证」要在四五个软件之间来回切。RF Forge 的目标是把这些环节收进一个界面：

- **一个工具集首页**管理所有能力，所有工具平级、一键进入
- **原生 DSP 引擎**（libiio + Node.js）做频谱、瀑布、FM/NFM/AM 解调、CTCSS 亚音识别、频段扫描、IQ 录制
- **GNU Radio 仅作独立进程调用**——不链接、不改动其运行时，随时可升级
- **闭环自检**：TX → 空气 → RX 的单进程全双工自检，一键证明整条链路是通的
- **所有关键能力都有实测证据**（见下方验证矩阵）

---

## 功能矩阵

### 内置工具（28）

| 工具 | 说明 | 关键能力 |
|---|---|---|
| **GNSS 欺骗** | PlutoSDR GPS L1 C/A 欺骗 | 地图选点 / 轨迹飞行 / 星历自动管理 / 一键发射 / 受害机实时 GSV+GSA 诊断 |
| **频谱 / 瀑布** | 实时频谱 | 2048 点 FFT · dBFS 自动标定 · 24 fps · DC 泄漏抑制 · 频率预设 |
| **收音机 / 对讲机** | FM / NFM / AM | Goertzel CTCSS 亚音识别（实测 177.3 Hz）· 音量 / 电平表 |
| **频段扫描** | 宽频能量扫描 | 2.4G 图传 / 433 遥控 / 446 对讲 / ADS-B / GNSS 预设 · 超阈值告警 · 空转自动中止 |
| **录制 / 重放** | IQ 存取 | 2.6 MSPS int16 I/Q · 任意频点重放 · 循环 / 衰减可调 · 自动元数据 |
| **环回自检** | TX → 空气 → RX | 单进程全双工：1 GHz CW 的 FFT SNR + 445 MHz NFM 的语音/亚音 SNR，一键判定 |
| **信号发生器** | 测试信号 | CW / 双音 / 噪声 / 线性扫频 / FM+CTCSS，一键进重放库发射 |
| **IQ 离线分析** | 文件 FFT | 对任意录制 IQ 做 FFT / 瀑布 / 峰值频率 / 动态范围，不占用 SDR |
| **DroneID 侦测** | DJI OcuSync 2.0 | 原生 C 解码库：序列号 / 无人机经纬度高度 / 飞手位置 |
| **双通道测向** | 相位干涉 AoA | 双通道 IQ → 到达角 + 相干度，内置 35° 合成自测 |
| **DMR/PDT 检测** | 4FSK 突发识别 | 12.5 kHz / 9600 baud 四电平聚类 + 置信度，内置合成自测 |
| **星座图 / EVM** | 数字信号质量 | QPSK / 16QAM / 64QAM 自动识别 · 星座散点图 · EVM / SNR 估计 · 载波偏移估计 |
| **频谱测量** | 定量分析 | 信道功率 · 占用带宽 OBW(99%) · 邻道功率比 ACPR · 峰均比 PAPR · PSD 绘图 |
| **SigMF 格式** | 标准化交换 | SigMF v1.0.0 `.sigmf-meta` / `.sigmf-data` 导出、读取与格式自测 |
| **SSB 单边带** | USB / LSB 实时解调 | Weaver + BFO + 通带 + DC 阻断 + AGC · S 表指针 · 音频频谱/瀑布 · 6 个业余波段预设 |
| **DCS / CTCSS** | 亚音分析 | 50 个 CTCSS 音 + 512 个 DCS 码（Golay 23,12 相关匹配）· 64 码速查表 · 置信度分布 |
| **APRS 包解码** | Bell 202 AFSK | 1200 baud AX.25 UI 帧 · FCS-16 CRC · 呼号/路径/经纬度/符号 · 原始 HEX · 眼图 · 站点表 |
| **RTTY 电传** | FSK + ITA2 | Mark/Space 双音 Goertzel · 5 位 Baudot · FIGS/LTRS 切换 · 调谐指示 + 比特示波 + 译码文本 |
| **DTMF 按键** | 双音多频拨号 | 8 音 Goertzel · 4×4 键盘高亮 · 8 音频谱电平条 · 按键时序表 · 合成拨号串自测 |
| **脉冲 / 雷达** | IQ 包络分析 | 阈值穿越检测 · PW / PRI / PRF / 占空比 · 包络图 + PRI 直方图 + 脉冲表 · 15 脉冲自测 |
| **POCSAG 寻呼** | 数字寻呼解码 | 512/1200/2400 baud · 同步码字 + 32 位码字 · 地址/功能/消息表 · 合成寻呼自测 |
| **Morse 电码** | CW 摩尔斯 | 自动测频 + 包络点划判决 + WPM 估计 · 码表速查 + 字符表 · 合成 SOS 自测 |
| **LoRa CSS 解调** | 扩频信号 | 去斜 + FFT 符号提取 · 前导/同步/SFD 识别 · 符号序列 + 频谱 · SF7 合成自测 |
| **IQ 格式转换** | 文件互转 | cs16 / cs8 / cf32 / cf64 · 元数据保留 · 格式说明卡 + 无损往返自测 |
| **ACARS 报文** | 航空数据链 | 2400 baud FSK · HDLC 帧 + FCS-16 · 标签/地址/报文表 + 原始 HEX · 合成报文自测 |
| **RDS 广播数据** | FM 附加数据 | 57 kHz DBPSK · PI / PS 台名 / RadioText / PTY · 组结构视图（需 ≥120 kHz 录音） |
| **FIR 滤波器设计** | DSP 设计工具 | 低通/高通/带通/陷波 · 4 种窗函数 · 幅频+相频曲线 · 系数表 + 应用到 IQ 录制 |
| **AIS 船舶解码** | 船舶自动识别 | 9600 baud FSK · MMSI / 船位 / 航速航向 / 船名 · 合成报文自测（需 ≥96 kHz 录音） |

### 一键快速功能

`ADS-B 解码` · `FM 录音` · `频谱采集` · `寻呼解码` · `AIS 设备扫描` · `环回自检` · `DroneID 侦测` · `星座图自测` · `频谱测量自测` · `SigMF 格式自测` · `SSB 自测` · `DCS 自测` · `APRS 自测` · `RTTY 自测` · `DTMF 自测` · `脉冲自测` · `寻呼自测` · `Morse 自测` · `LoRa 自测` · `IQ 转换自测` · `ACARS 自测` · `RDS 自测` · `FIR 自测` · `AIS 自测`

### CLI / 开源工具集（自动检测 + 安装引导 + 预设 + 控制台）

| 组 | 工具 |
|---|---|
| HackRF | `hackrf_info` / `hackrf_sweep` / `hackrf_transfer` / `hackrf_clock` / `hackrf_debug`（同组折叠） |
| GNU Radio | 检查版本 / 检查 Pluto / 自检流图 / 频谱采集 / ADS-B 1090 解码 / FM 录音(WAV) |
| 解码器 | SatDump · AIS-catcher · multimon-ng (POCSAG / DTMF) · readSB/dump1090 · SDRangel · PocketSDR |

### 内置 GNU Radio 流图（`app/flowgraphs/`）

`test_hello.py` · `pluto_probe.py` · `adsb_receive.py` · `fm_record.py` —— 全部独立进程可运行，输出直接进工具控制台。

---

## 闭环验证矩阵（真实硬件实测）

| 验证项 | 方法 | 结果 |
|---|---|---|
| **GNSS 欺骗** | Pluto TX → 真实 u-blox M8 | **8 星 3D 锁定，HDOP 0.96**，位置偏差 0.4 m / 4.9 m，锁定耗时 64.9 s，时钟按 +33 min 跳变 |
| **RF 环回 CW** | 1 GHz 自发自收（单进程双工） | 峰值 **100.3 kHz**，SNR **59.8 dB** |
| **RF 环回 NFM** | 445 MHz 自发自收 | 1 kHz 音调 SNR **59 dB**，CTCSS 177.3 Hz SNR **49.2 dB** |
| **对讲 NFM** | 真实 445 MHz 信号 | 自动识别 CTCSS **177.3 Hz** |
| **接收吞吐** | iio_readdev 直采 | 2 秒 **47.2 MB**（~23.6 MB/s） |
| **频段扫描** | 2400–2500 MHz 步进 5 MHz | **21 个频点完整完成** |
| **FM 录音** | GNU Radio WAV 录制 | 20 s → 1.44 MB WAV |
| **ADS-B 流图** | gr-soapy → framer → demod → decoder | 30 s 运行完成，退出码 0 |
| **DroneID** | 原生 DLL 解码链路 | 25 MSPS 采集 24.1 MB，解码器正常返回（无帧） |
| **测向自测** | 合成 35° 双通道 IQ | 估计 **35.0°**，相干度 **1.000** |
| **DMR 自测** | 合成 ±2400/±800 Hz 4FSK | 检出四电平，间距 1598 Hz，置信度 0.99 |
| **星座图自测** | 合成 QPSK（SPS=8） | 识别 **QPSK**，EVM 0%，4 个理想点正确绘制 |
| **频谱测量自测** | 合成 9 音（-90~+90 kHz） | OBW **198 kHz**（期望 180 kHz），PAPR 3.0 |
| **SigMF 格式自测** | 导出→回读小 IQ 文件 | 采样率 2.4 MSPS / 频点 433.92 MHz / 256 字节全部一致 |
| **WAV I/O 自测** | PCM16 写入→回读 | 48 kHz / 4800 帧，样本值一致 |
| **SSB 自测** | 合成 700 + 1900 Hz USB | 双音正确恢复，能量比 > 5× |
| **DCS 自测** | 合成 DCS 码 023 | Golay 相关检出 **023**，置信度 **86%** |
| **APRS 自测** | 合成 AX.25 UI 帧 | FCS-16 有效，呼号 RF4FGE，位置 49.0583 / -72.0292 |
| **RTTY 自测** | 合成 170 Hz FSK 报文 | 23/23 字符正确：`HELLO WORLD DE RF FORGE` |
| **DTMF 自测** | 合成拨号串 `1590D#` | 6/6 位正确，平均按键 105 ms |
| **脉冲自测** | 15 脉冲（20 µs / 200 µs） | 检出 **15** 个，PW 23 µs，PRI 199.9 µs，PRF 5003 Hz |
| **POCSAG 自测** | 合成寻呼 123456 | 同步成功，地址 123456，消息 `RFFORGEALPHA` |
| **Morse 自测** | 合成 600 Hz / 15 WPM `SOS` | 译出 `SOS`，点长 80 ms，WPM 15 |
| **LoRa 自测** | SF7 / 125 kHz 合成 6 符号 | 前导码 8，数据 `[12,34,56,78,90,123]` 全部正确 |
| **IQ 转换自测** | cs16 → cf32 → cs16 | 100 样本无损，最大误差 0 |
| **ACARS 自测** | 合成 2400 baud 报文 | FCS 有效，`ACARS TEST MESSAGE` 完整还原 |
| **RDS 自测** | 合成 57 kHz DBPSK 组 | PI `0x1234`，PS `ABCD` 正确 |
| **FIR 自测** | 65 抽头 Hamming 低通 | 通带 -0.02 dB，阻带 -69.18 dB |
| **AIS 自测** | 合成 9600 baud AIS 位置报告 | CRC 有效，MMSI 123456789，位置 31.2304 / 121.4737 |
| **IQ 分析** | 生成的扫频文件 | 峰值 157 kHz（50→250 kHz 扫频中点），动态 30.1 dB |

---

## 架构

```
┌───────────────────────────────────────────────────────────────┐
│                  Electron Renderer (UI)                      │
│  工具集首页 · 地图 · 频谱画布 · 控制台 · 环境管理 · 自检面板    │
└──────────────────────────┬────────────────────────────────────┘
                           │ contextBridge (invoke / on*)
┌──────────────────────────▼────────────────────────────────────┐
│                    IPC 层 (api.js)                            │
├───────────────────────────────────────────────────────────────┤
│  sdr.js        原生 libiio + Node DSP：FFT / FM / AM / NFM    │
│  orchestrator  GNSS 星历 → IQ 生成 → 发射 → 状态机            │
│  victim.js     COM5 NMEA 解析（GGA/RMC/GSV/GSA）              │
│  env.js        组件管理器（下载/解压/检测/PATH 注入）          │
│  selftest.js   环回自检（信号生成 + FFT + Goertzel）           │
│  droneid_capture.py / df.js / dmr.js / signalgen.js / iqanalyze.js │
│  pluto_duplex.py  单进程双流 TX+RX（关键：USB 后端按进程独占） │
└──────────────────────────┬────────────────────────────────────┘
                           │
┌──────────────────────────▼────────────────────────────────────┐
│   PlutoSDR (AD9361)  ·  u-blox M8  ·  GNU Radio (独立进程)    │
│   HackRF / USRP / RTL-SDR（可选外部设备）                      │
└───────────────────────────────────────────────────────────────┘
```

### 两个关键设计决策

1. **GNU Radio 只做独立进程调用**，不链接、不内嵌解释器。子进程自动注入 runtime 的 `PATH`/DLL 目录，所以安装、升级、回滚都很干净。
2. **单进程全双工**：libiio 的 USB 后端按进程独占——TX 进程运行时，第二进程连 context 都建不了。所以环回自检用 `pluto_duplex.py` 在同一个 context 里同时开 TX/RX 流。这不是绕路，是硬件约束下的正确架构。

---

## 快速开始

### 环境

- Windows 10/11 x64，Node.js 22+，Python 3.12+
- PlutoSDR（IIO USB，0456:B673）+ ADI WinUSB 驱动
- 受害接收机（u-blox M8，COM5 @9600 NMEA）
- 两根天线：TX 口一根、RX 口一根

```bash
cd app
npm install
npx electron . --remote-debugging-port=19333
```

首次启动后进「环境」页，按需安装组件（GNU Radio / SatDump / AIS-catcher / multimon-ng）。

### 推荐上手顺序

1. 「环回自检」→ 两项都通过，说明 RF 链路正常
2. 「频谱」→ 选 1090 / 2.4G 预设，确认真实信号
3. 「GNSS 欺骗」→ 地图选点 → 一键开始 → 观察 pill `欺骗成功 ✓` 与 GSA 3D
4. 「录制 / 重放」→ 录一段 IQ，用「IQ 离线分析」看频谱

---

## 目录结构

```
.
├── app/
│   ├── main.js                 Electron 主进程
│   ├── src/backend/            DSP / 编排 / 工具 / 设备检测
│   │   ├── sdr.js              原生 SDR 引擎（FFT/FM/NFM/AM/CTCSS/扫描）
│   │   ├── orchestrator.js     GNSS 欺骗状态机
│   │   ├── env.js              内置环境管理器
│   │   ├── selftest.js         环回自检
│   │   ├── pluto_duplex.py     单进程双流引擎
│   │   ├── droneid_capture.py  DroneID 采集+解码
│   │   ├── df.js / dmr.js / signalgen.js / iqanalyze.js
│   │   └── tools.js            CLI 工具目录 + 检测
│   ├── src/frontend/           UI（工具集首页 / 各工具视图）
│   └── flowgraphs/             GNU Radio 流图（独立进程）
├── LICENSE                     AGPL-3.0 全文
├── NOTICE                      第三方组件许可证清单
└── RESEARCH.md                 研究与验证笔记
```

---

## 硬件边界（诚实说明）

| 能力 | 限制 | 解决 |
|---|---|---|
| DroneID 解码 | 算法要求 ≥25 MSPS；Pluto USB 约 6 MSPS | 换 HackRF / USRP |
| 相位干涉测向 | Pluto 只有 1 路 RX（TX+RX 天线 ≠ 2 路 RX） | USRP / LimeSDR 双通道 SDR |
| DMR/PDT | 实现的是 4FSK 信号检测，非完整语音编解码 | 需要协议级工程 |
| 5.8 GHz 图传 | 超出 Pluto 频率范围（325 MHz–3.8 GHz） | 外部下变频 / 其他 SDR |

---

## 开发 / 测试

核心算法（测向、4FSK 检测、信号发生器、IQ 分析、星座图 / EVM、频谱测量、SigMF 读写、WAV I/O、SSB、DCS、APRS、RTTY、DTMF、脉冲、POCSAG、Morse、LoRa、IQ 转换、ACARS、RDS、FIR、AIS）共 **36 项不依赖硬件**的自动化测试（含 13 项独立黄金向量：CRC-16/X-25 0x906E、ITU Morse 码表、ITA2 表、EBU RDS 偏移字、Golay(23,12) 码字、解析 sinc 系数、固定 AX.25/AIS 帧、手建脉冲/IQ/FSK 信号），可直接运行：

```bash
node --test tests/*.test.js
# 或
cd app && npm test
```

GitHub Actions 在每次 push / PR 时自动跑同一套测试（见 `.github/workflows/test.yml`）。硬件相关能力（GNSS 锁定、RF 环回、CTCSS）请使用工具内的「环回自检」按钮在运行现场验证——它们必须有 PlutoSDR + 天线才能跑。

---

## 许可证

**本项目采用 GNU Affero General Public License v3.0（AGPL-3.0）**，见 `LICENSE`。

Bundled 第三方组件遵循各自许可证，清单见 `NOTICE`。GNU Radio、SatDump、multimon-ng 等为 GPL；droneid-native 为 AGPLv3；libiio 为 LGPL；Leaflet 为 BSD。分发时请一并遵守。

---

## 免责声明

本项目用于**授权的安全研究、教学与防御性测试**。GPS/GNSS 信号的发射与干扰在几乎所有司法辖区都受无线电法规约束；未经授权对航空、导航、通信或公共基础设施进行干扰是违法行为。使用者须自行确保具备相应资质与许可，并承担全部法律后果。作者与贡献者不对任何滥用行为负责。
