# GNSS 欺骗研究：开源项目与工具调研 (RESEARCH.md)

项目目标：用 PlutoSDR (ADALM-Pluto) 通过 USB 对 u-blox M8 接收机 (COM5, 9600 NMEA)
进行一键式 GPS 欺骗。本文档记录支撑本项目选型的全部开源项目、协议文档与工具链。

## 1. 信号仿真（IQ 生成）

### gps-sdr-sim — 本项目的核心
- 仓库: https://github.com/bt0/gps-sdr-sim （作者 Takashi Ohtsuki，东京科学大学）
- 本机副本: `F:\pluto\gps-sdr-sim\`（含社区添加的 `player/` 目录，支持
  ADALM-Pluto / HackRF / USRP / bladeRF 播放）
- 能力：
  - 输入 RINEX 2 广播星历（`-e`），静态位置（`-l lat,lon,alt`）或 10 Hz 动态
    轨迹文件（`-x`，`t,lat,lon,alt` CSV，动态模式 ≤300 s，静态 ≤86400 s）
  - 输出 int16 交织 I/Q，2.6 MSfs（`-s`），30 秒滚动更新导航电文与星历集
  - `-t`/`-T`：场景起始时间；`-T` 会把所有 TOC/TOE 平移到场景时间（本项目
    用它让 3 天前的 CORS 星历在"现在"可用 —— 见 §4 星历）
  - `-v` 打印可见卫星表（az/el/range/多普勒），本项目用它解析卫星数
- 本机已构建: `gps-sdr-sim.exe`（2026/6/5，MSVC），`player/plutoplayer.exe`
  （libiio USB 流播放，`-t <iq> -u usb: -a <attenuation dB> -b <bandwidth MHz>`，
  固定 2.6 MSfs + 1575.42 MHz LO；不循环 —— 连续发射需外部重启，
  见 `app/src/backend/transmitter.js`）
- 关键源码（本机 `F:\pluto\gps-sdr-sim\gpssim.c`）：
  - `codegen()` L134：C/A 码（G1 x^10+x^3+1，G2 六抽头 10 位，32 项时延表）
  - `satpos()` L381：轨道根数 → 位置/速度/钟差
  - `eph2sbf()` L492：星历 → 导航字（注意 TLM 用 `0x8B0000UL<<6`，
    首 8 位 = 10001011，与教科书 10111001 不同 —— 接收机按同构解码，无影响）
  - `readRinexNavAll()` L828：RINEX 2 逐 8 行解析；按"距上条 >1 h 开新集"
    分组星历集（`eph` 数组**未初始化** —— 本项目已黑盒验证：空槽垃圾值
    会导致 -T 场景下集合选择行为与源码注释不完全一致，详见
    `app/cache/make_probe*.js` 探测记录）
  - `-T` 块 L2089-2126：`dsec = gtmp - gmin`（gmin=第一集首个有效 SV 的 TOC，
    gtmp=场景时间整小时），全体 TOC/TOE 平移；集合选择 L2152-2178：
    首个 TOC ∈ [g0-1h, g0+1h) 的集合

### gnss-sdr — 开源接收机软件栈（参考/对照）
- 仓库: https://github.com/sdr-gate/gnss-sdr
- 用途：本项目未直接依赖，但它是 BDS B1I 代码生成/相关表的最权威开源参考
  （BeiDou 子任务用它核对 ICD 表）；其信号模拟器 (gnss-sdr-sim) 与
  gps-sdr-sim 同源思路
- 文档: https://gnss-sdr.org/

## 2. SDR 硬件与驱动

### PlutoSDR (ADALM-Pluto, AD9361)
- 官方: https://wiki.analog.com/university/tools/pluto
- USB 复合设备 0456:B673，含 IIO 接口 MI_05（WinUSB 流传输）与 CDC 控制台
- 驱动: 官方 WinUSB 驱动需 pnputil 安装（本项目已自制签名驱动包
  `tools/winusb-driver/stage/`：makecat + signtool 自签
  "PlutoSDR WinUSB Driver 2026"，`install_driver.ps1` 一键安装）

### libiio (IIO)
- 仓库: https://github.com/analogdevicesinc/libiio
- 本机 Windows 构建: `tools/libiio-win/`（iio_info / iio_attr / plutoplayer 依赖）
- `iio_info -s usb:` 验证 Pluto 连接
- 文档: https://analogdevicesinc.github.io/libiio/

### HackRF（备选发射机，未采购）
- 仓库: https://github.com/mossmann/hackrf ；工具 `hackrf_transfer` 可回放 IQ
- gps-sdr-sim 的 player 目录同时提供 hackrf 支持；本项目主链路用 Pluto

## 3. 受害接收机（u-blox M8）

- 文档: https://www.u-blox.com/en/en-product-geospatial-m8n
- 协议: NMEA 0183（$GPGGA/$GPRMC），u-blox 7/8 二进制协议
  https://www.u-blox.com/en/en-technical-resource-center
- M8 = GPS+GLONASS（无 BDS —— 故 BDS 为附加研究项）
- 本项目监听 COM5 @ 9600 解析 GGA/RMC 做"欺骗成功"判定
  （`app/src/backend/victim.js`）
- u-blox 冷启动典型 27-32 s（FFR），欺骗场景下热启动可 <1 s 锁定

## 4. 星历数据源

| 源 | 说明 | 本项目用法 |
|---|---|---|
| NOAA CORS S3 (主) | `https://noaa-cors-pds.s3.amazonaws.com/rinex/{y}/{doy}/brdc{doy}0.{yy}n.gz` | RINEX 2.11，1-3 h 更新，`app/src/backend/ephemeris.js` 首选 |
| BKG (备) | `https://igs.bkg.bund.de/root_YYYY/MM/YYYYDDD0OPS.rnx.gz` | RINEX 3 多系统，降级路径 |
| 本机缓存 | `app/cache/brdc3180.26n`（100 条，4 个 epoch：11/13 22:00 / 11/14 10:00 / 12:00 / 14:00 UTC，全 :00:00.0） | 离线可用；`-T` 平移到当前时间 |

- 星历时效：广播星历 TOC 后 ~2 h 内精度最佳；`-T` 平移后轨道外推，
  数小时内定位仍可用（已实测 3 天前星历 + -T → 13 颗卫星可见）

## 5. GPS 信号规范

- IS-GPS-200 (ICD)：https://www.gps.gov/content/files/documents/2013-05/IS-GPS-200VolumeII-RevNMay2013.pdf
  - L1 C/A：1575.42 MHz，码率 1.023 MHz，1023 chip Gold 码（32 个 PRN 相位表）
  - 导航电文：50 bps，30 bit/字，24 bit+6 bit 奇偶/校验，5 子帧/30 s
    （sf1 健康+UTC+电离层，sf2/3 星历，sf4 星历+电离层，sf5  Almanac）
- 本项目已逐行移植 gpssim.c 为纯 Node 引擎 `app/src/backend/gps_sim.js`
  （自测全过：RINEX 解析 / IQ 生成 / C/A 码族特性 / TLM 位型；
  与 exe 在同场景输出同 5 颗卫星集合，交叉验证一致）

## 6. 北斗 (BDS) B1I（附加研究）

- 官方 ICD: 《北斗卫星导航系统公开服务信号在轨接口控制文件》
  https://www.beidou.gov.cn/ （开源版 PDF，含 B1I 码生成多项式
  x^10+x^3+1 与 x^12+x^6+x^4+x^3+x+1、PRN 相位表、导航电文结构 50 bps）
- 开源参考：gnss-sdr B1I 模块；`app/src/backend/bds/`（PROTOCOL.md +
  bds_sim.js，子任务产出，--selftest 验证码特性与子帧构建）
- 注意：u-blox M8 不接收 BDS —— B1I 发射需 BDS 接收机验证（如 u-blox M9+ /
  和星/北斗终端），或做信号级验证（频谱+码相关）

## 7. 欺骗/仿真相关项目（调研记录）

| 项目 | 链接 | 备注 |
|---|---|---|
| gps-sdr-sim | https://github.com/bt0/gps-sdr-sim | **主用**；IQ 生成事实标准 |
| gnss-sdr | https://github.com/sdr-gate/gnss-sdr | 接收机栈 + B1I 参考 |
| gpsd | https://github.com/gpsd/gpsd | NMEA/二进制解析参考 |
| SDRangel | https://github.com/AlexanderGybel/SDRangel | SDR 分析/播放工具（对照用） |
| pluto / libiio | https://github.com/analogdevicesinc/libiio | Pluto USB 流传输 |
| HackRF | https://github.com/mossmann/hackrf | 备选发射平台 |
| GPSsim (T. Ohtsuki 组) | http://www.satlab.titech.ac.jp/ | gps-sdr-sim 学术来源 |
| 欺骗研究综述 | 见各会议 (IET/IEEE PIMRC) "GNSS spoofing" 检索 | 场景：连续欺骗 vs 间歇欺骗；本项目=连续 |

## 8. 本项目技术决策（摘要）

1. **主链路**：NOAA CORS RINEX → gps-sdr-sim.exe (`-t -T` 同值) →
   plutoplayer.exe (IIO USB) → Pluto → 空口 1575.42 MHz → u-blox M8
2. **连续发射**：plutoplayer 不循环 → `transmitter.js` 监测 EOF 自动重启
   （loop 模式），重启间隙 ~0.5-1 s，M8 保持锁定
3. **纯 Node 引擎** `gps_sim.js`：与 exe 同语义（含 -T 平移 + 最近集回退），
   作为自包含后备与教学/调试路径；自测 ALL PASS
4. **星历 -T 平移**：已黑盒穷举验证（probe3-10），exe 行为=源码模型
   + 未初始化 eph[] 垃圾槽辅助选择；Node 引擎用确定性的"最近集"回退
5. **驱动**：自制签名 WinUSB 驱动包 + 一键安装脚本（待用户 UAC 批准后生效）
