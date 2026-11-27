# GNSS Forge — PlutoSDR GPS 欺骗工作台

本地 Electron 桌面应用：通过 PlutoSDR 射频板卡向 u-blox M8 接收机**一键 GPS 欺骗**。
中文界面，支持地图选点、轨迹规划、实时 NMEA 监控。

## 功能

- **一键欺骗**：点击「开始欺骗」自动完成 星历下载 → 基带信号合成（gps-sdr-sim）→ PlutoSDR 发射（plutoplayer），全程状态机驱动，日志可见
- **地图选点**：Leaflet 地图点击设定欺骗位置（默认北京 39.9042, 116.4074），支持海拔设置
- **轨迹规划**：多航点航线 + 速度控制，按时间生成 RINEX 轨迹，循环发射
- **受害接收机监控**：实时读取 COM5（9600 NMEA），GGA/RMC 解析显示，验证 M8 是否锁定欺骗位置
- **星历管理**：NOAA brdc RINEX 2 自动下载（含本地回退），epoch 计数、卫星可见性
- **发射控制**：衰减（dB）、时长、循环开关，停止/状态查询
- 后端纯 Node（CommonJS），无外部服务依赖

## 硬件

| 设备 | 用途 | 连接 |
|---|---|---|
| Analog Devices ADALM-PlutoSDR (0456:B673) | 发射欺骗信号 | USB（IIO 接口 MI_05 需 WinUSB 驱动） |
| u-blox M8 (GPS+GLONASS) | 受害接收机 | COM5, 9600 NMEA |

## 快速开始

```powershell
cd F:\gps\app
npm install        # 已装过可跳过
npx electron .     # 启动应用
```

### 驱动安装（PlutoSDR IIO → WinUSB）

**首选：ADI 官方安装包**（ADI 公共证书签名，任何 Windows 都信任，无需信任本地证书）。

```powershell
# 1. 下载官方安装包（GitHub releases，Inno Setup 格式）
$url = 'https://github.com/analogdevicesinc/plutosdr-m2k-drivers-win/releases/download/v0.9/PlutoSDR-M2k-USB-Drivers.exe'
Invoke-WebRequest -Uri $url -OutFile "$env:TEMP\PlutoDrv.exe" -UseBasicParsing

# 2. 静默安装（需 UAC「是」；配合 uac_monitor.ps1 可全程零点击）
Start-Process "$env:TEMP\PlutoDrv.exe" -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=$env:TEMP\pluto_drv_install.log' -Verb RunAs -Wait
```

安装到 `C:\Program Files\Analog Devices\PlutoSDR-M2K\`，注册 4 个 ADI 官方驱动包
（pluto-usbd / rndis / cdc-acm / dfu，签名者 "Analog Devices International UC"）。
dpinst 子阶段退出码 259 无害（设备已绑定即可）。

验证（必须看到 6 个 IIO 设备，含 `ad9361-phy`、`cf-ad9361-dds-core-lpc`）：

```powershell
& F:\gps\tools\libiio-win\Windows-VS-2022-x64\Release\iio_info.exe -u usb:
# 0456:b673 (Analog Devices Inc. PlutoSDR) ... IIO context has 6 devices
```

**备选：自签名驱动包**（官方包不可用时）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File F:\gps\tools\winusb-driver\install_driver.ps1
```

包在 `tools\winusb-driver\stage\`；证书链（C40D 根 / 65D1 叶子）需先进 LocalMachine 库。
已知坑：`signtool sign /c`（CryptSignCatalog/CAPI 路径）拒绝 CNG 密钥证书，
文件模式签名（BCrypt 路径）正常 —— 需要时改用「生成 .cat CDF 后按文件签名」。

## 架构

```
app/
├── main.js                  # Electron 主进程（IPC、窗口）
├── src/frontend/            # 渲染进程：index.html / app.js / map.js / styles.css / vendor/leaflet
└── src/backend/
    ├── orchestrator.js      # 一键欺骗状态机（下载→合成→发射→循环）
    ├── gps_sim.js           # Node 版 gps-sdr-sim（-T 时移星历、32 PRN C/A 码、RINEX 2 解析）
    ├── gps_sim_tables.js    # sin/cos 混频表
    ├── ephemeris.js         # NOAA RINEX 2 下载 + 本地回退
    ├── transmitter.js       # plutoplayer 进程管理（-t <iq> -u usb: -a <att>）
    ├── victim.js            # COM5 NMEA 监听（GGA/RMC 解析）
    ├── devices.js           # 设备探测（COM 口、USB 0456:B673）
    ├── geodesy.js           # WGS84 ↔ ECEF
    ├── api.js               # IPC API 层
    ├── pluto_tx.py          # 通用 PlutoSDR 发射器（任意 LO，ctypes+本地 libiio 1.x）
    └── bds/                 # 北斗 B1I 研究 + 模拟器（附加）
        ├── bds_sim.js       #   B1I D1 信号合成（6/6 自检通过）
        └── PROTOCOL.md      #   B1I 工程参考（ICD v3.0）
tools/
├── winusb-driver/           # 驱动包 + 安装脚本
└── libiio-win/              # iio_info（USB 连通性检查，用 -u usb:）
```

**发射链路**：RINEX 2 星历 → `gps-sdr-sim.exe`（`-t` 时移，32 PRN）→ int16 IQ
（2.6 MSfs，`(t×10−1)×260000×4` 字节）→ `plutoplayer.exe -t <iq> -u usb: -a <att>`
（LO 1575.42 MHz 固定）。plutoplayer 不循环，transmitter 模块负责续播。
**BDS B1I 发射**：`pluto_tx.py --freq 1561098000`（ctypes 直驱本地 libiio 1.x DLL，
属性配置序列与 plutoplayer.c 一致，`iio_block_enqueue/dequeue` 流式 TX，免安装）。

## 关键约定 / 坑

- 星历用 `-T` 时移到「现在」：date2gps 不加闰秒；首个 TOC ∈ [g0−1h, g0+1h) 的 epoch 集合优先
- **星历有效期窗口**：brdc 文件只在发布窗口内有效（约 24h）。模拟时间超出窗口时
  gps-sdr-sim 报 `ERROR: Invalid start time`；orchestrator 恒传 `-t <t> -T <t>`
  （`-T` = timeoverwrite，用模拟时间覆盖 TOE，旧星历也能跑），并支持 `simTimeUtc`
  参数把模拟时间钉在窗口内（如 `2026/11/18,19:55:00`）。实测：窗口外 80 分钟 + `-T`
  仍正常锁定
- **星历批次窗口（几何悬崖）**：brdc RINEX 2 的 epoch 按 ~2h 一批到达（实测
  11/18 22:00 →13 星、11/19 00:00 →31、02:00 →31），每批仅在其 TOE+4h 内可用。
  批次边界一过，过期星历的卫星被 gps-sdr-sim 丢弃：实测 05:55 还有 10 颗 ≥10° →
  06:00 骤降到 3 颗。**模拟起始时间与文件结束时间必须同落在一个批次的有效窗口内**
  （任务前用 `gps-sdr-sim -v` 扫描目标时刻的卫星几何），否则发射中途卫星数崩塌、
  M8 失去定位
- **IQ 文件时长 ≥250 s**：120 s 文件截断 150 s 的 GPS 导航消息（5 子帧 × 30 s），
  plutoplayer 循环重启后 M8 失锁（实测 120 s 循环在 03:51:39 掉 fix）；
  250 s（2.6 GB，生成 ~27 s）完整包含导航消息，循环重启后 M8 数秒内重新锁定
- **M8 冷启动时间搜索窗口（实测）**：模拟时间与 M8 时钟的偏差决定能否锁定——
  偏差 ~65 min → 45 s 锁定 ✓；偏差 ~75.5 min → 信号开始 ~4min15s 后（恰在首个循环重启之后）锁定 ✓；
  偏差 3h21m（仍满足 4h 星历窗口）→ 连续发射 12 min 无锁定 ✗。
  窗口介于 75 min 与 3h21m 之间，**经验值：模拟时间应与 M8 时钟偏差 < 30 min 以快速锁定**。
  **重要**：任务之间 M8 时钟从上次被捕获的（模拟）时间自由运行，且会缓慢向真实时间收敛
  （实测：真实 07:05 时落后 63 min → 真实 07:53 时落后 48 min，推测 1-2 颗真实卫星经
  Pluto 直通路径被时间跟踪）——**每次任务前必须从 NMEA 流重读 M8 时钟来锚定模拟时间**，
  不能假设 M8 时钟 = 真实 UTC
- **GSV/GSA 诊断输出**：M8 默认只发 RMC+GGA。发
  `$PUBXCONFIG,00,00,00,00,3,1,0,0*17`（GSV 1Hz）+ `$PUBXCONFIG,00,00,00,00,1,1,0,0*15`
  （GSA 1Hz）后，NMEA 流会带出「可见星 PRN/仰角/SNR」与「解算所用星列表」——
  区分「没捕获到欺骗星」（GSV 少星/低 SNR）与「捕获了但 PVT 解不出来」（GSV 多星但
  GSA 为 0/1）的关键证据。应用已提供 `victim:send` IPC（前端 NMEA 流现在也显示
  GSV/GSA 行）。**注意：M8 的 NMEA 配置只在 RAM，断电即失，每次上电后需重发**
- **串口分配**：COM5 = M8 接收机（USB 串口设备）；**COM6 = PlutoSDR 自带串口控制台**
  （IIO console，不是受害接收机！）。注意 victim.js 的 `open()` 对已打开的端口返回
  `already:true` 而不校验路径——UI 显示的端口名可能与实际监听端口不一致（数据仍来自
  先打开的那个）
- **8 min 偏移异常（诊断中）**：模拟时间与 M8 时钟偏差 ~8 min 的两轮（sim 09:00 /
  09:20，各 11-14 颗好星）M8 时钟完全跟踪了模拟时间（feed 里可见 09:02→09:04 /
  09:20→09:23 的连续模拟时间戳），但 4 min + 3.5 min 内始终 V 状态无定位；而
  75.5 min 偏移（45-55 s 锁定）与 ~2 min 偏移（43 min 持续锁定）均正常。
  嫌疑：星历一致性（08:00 批次在 09:00+ 已近 4h 边缘）、卫星钟漂移（af2）、
  或 M8 PVT 收敛行为——用 GSV/GSA 输出定位
- 本机 Node `fetch` 可能被 SSL 代理拦（`fetch failed`），`curl.exe` / `Invoke-WebRequest`
  正常；ephemeris.js 失败时自动回退本地最新 `brdc*.n`（按 mtime）
- 冷启动 + 弱信号下 M8 先出 **2D 定位**（fix=1，HDOP<1，7-9 星），约 20-50s 后出现；
  判成功看 `fix>=1 && |Δlat|,|Δlon| < 0.01°`（≈1.1km）
- iio_info 用 `-u usb:`（不是 `-s`）
- pnputil 按 LocalMachine 证书库验证驱动包签名（不是 CurrentUser）
- **驱动包必须自带 `[SourceDisksFiles]` 里声明的二进制**（WinUsb.sys 要复制进 INF 同目录），
  否则 PnP 服务报「系统找不到指定的文件」（setupapi.dev.log 可定位）
- `.cat` 必须是 CDF 复合文件（头 `D0 CF 11 E0`）；`30 82 ...` 开头的是 PKCS#7 签名数据，不是 cat。
  生成：`signtool sign /fd SHA256 /sha1 <叶子> /c <dir> <包>.cdf`（/fd 必须在 /c 前；/sha1 只搜
  CodeSigning 库且拒绝 CA:TRUE 证书 → 用两级证书：根 CA 进 Root 库 + 叶子签名证书进 CodeSigning 库）
- 北斗 B1I：1561.098 MHz、2.046 Mcps BOC(1,1) 码、2046 chip（2047 LFSR 截断，非 GPS 式 1023）、
  50 bps D1 导航（BCH(15,11,1)+交织）——见 `app/src/backend/bds/PROTOCOL.md`
  （M8 无 BDS 通道，实机验证是 GPS；BDS 用 pluto_tx.py 发 1561.098 MHz）
- 本机 `powershell` 命令 = Windows PowerShell 5.1（GBK 读无 BOM 的 .ps1）；shell 工具自身是 pwsh 7

## 研究文档

- `RESEARCH.md` — GPS C/A 码族测量（32 PRN 自/互相关、TLM 位 10001011）、-T 语义、IQ 布局
- `app/src/backend/bds/PROTOCOL.md` — BDS B1I 信号结构
