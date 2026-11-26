# CloudMount 开发者文档

> 简体中文 | [English](ARCHITECTURE.en.md)
>
> 版本：1.4.2　｜　平台：Windows 10/11 x64　｜　技术栈：Electron 33 + rclone + WinFsp + 原生 HTML/CSS/JS
>
> 本文写给想参与开发或二次开发的人。读完应能回答：这是什么、怎么跑起来、怎么打包、代码是怎么组织的、核心机制如何实现、改功能该动哪里、有哪些坑。参与贡献的流程见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

---

## 目录

1. [项目是什么](#1-项目是什么)
2. [五分钟跑起来](#2-五分钟跑起来)
3. [整体架构](#3-整体架构)
4. [目录与文件说明](#4-目录与文件说明)
5. [核心机制详解](#5-核心机制详解)
6. [数据存储](#6-数据存储)
7. [主进程与界面的接口（IPC）](#7-主进程与界面的接口ipc)
8. [界面层（渲染进程）结构](#8-界面层渲染进程结构)
9. [构建与发布](#9-构建与发布)
10. [二次开发指南](#10-二次开发指南)
11. [调试与排错](#11-调试与排错)
12. [已知限制与设计取舍](#12-已知限制与设计取舍)
13. [回归测试清单](#13-回归测试清单)
14. [版本历史](#14-版本历史)
15. [后续路线建议](#15-后续路线建议)
16. [文件夹同步（1.4）](#16-文件夹同步14)

---

## 1. 项目是什么

CloudMount 是一个 Windows 桌面软件：把 **WebDAV / FTP / FTPS / SFTP** 服务器上的目录挂载成 Windows 的一个盘符（如 `Z:`）。挂载后资源管理器和任何软件都能像操作本地硬盘一样读写远程文件。

**它不自己实现文件系统和网络协议**，而是把两个成熟组件组合起来，再加一层产品化的界面和管理逻辑：

| 组件 | 作用 | 协议 |
|---|---|---|
| **WinFsp** | Windows 用户态文件系统驱动，让普通程序能“变出”一个盘符 | GPLv3 + FLOSS 例外（商用闭源需授权，见第 12 节） |
| **rclone** | 远程存储引擎：负责连接服务器、读写文件、本地缓存（VFS）、限速、统计 | MIT |
| **CloudMount（本项目）** | 连接管理、挂载进程管理、传输模式、流量计、限速调度、配额、上传队列控制、日志诊断、托盘、安装包 | — |

一句话：**CloudMount = rclone mount 的专业图形外壳 + 一套运行时控制器。** 每个已挂载的盘符对应一个独立的 `rclone.exe mount` 子进程，CloudMount 通过 rclone 内置的 HTTP 远程控制接口（RC API）实时控制和采集它。

### 功能清单

- 连接：WebDAV（可选服务端类型：通用 / Nextcloud / ownCloud / SharePoint / rclone）、FTP、FTPS（显式 / 隐式 TLS）、SFTP（密码或私钥）；连接测试；导入导出；复制
- 挂载：自选盘符 D–Z（自动避开已占用的）；本地磁盘或网络驱动器；只读；断线自动重连；启动时自动挂载；开机自启
- 传输模式：本地优先 / 即时同步 / 直连；上传延迟可调；慢速网络优化
- 上传队列控制：暂停 / 继续（整体或单个文件）、立即上传、中断正在进行的上传
- 流量计：每秒采样、上下行分开、实时曲线（5 分钟）、小时 / 天历史、按连接统计、CSV 导出
- 限速：按连接设置上 / 下行上限，支持时段与星期，修改后立即生效
- 配额：按月流量上限，80% / 100% 通知，可自动卸载并阻止再次挂载
- 诊断：延迟、远程容量、缓存占用、上传队列、错误识别（保存失败原因、服务器拒绝等）、日志查看器
- 其他：系统托盘、单实例、深浅色主题、密码 DPAPI 加密

---

## 2. 五分钟跑起来

### 环境要求
- Windows 10/11 x64
- Node.js 18 及以上（LTS 即可）
- 运行挂载需要安装 WinFsp（安装包会自动装；开发时可运行 `vendor\winfsp.msi` 手动安装）

### 开发运行
```bat
双击 dev.bat
```
`dev.bat` 会做三件事：使用国内镜像安装依赖、若缺少 `vendor\rclone.exe` 则下载、执行 `electron .`。开发模式下按 **F12** 或 **Ctrl+Shift+I** 打开开发者工具。

### 打包安装包
```bat
双击 build.bat
```
输出：`dist\CloudMount-Setup-<版本>.exe`。具体步骤和常见问题见第 9 节。

### 手动命令（等价）
```bat
npm install --registry=https://registry.npmmirror.com
node scripts\fetch-deps.js          :: 下载 rclone.exe、winfsp.msi 到 vendor\
node scripts\prepare-wincodesign.js :: 预解压打包工具（避免符号链接权限错误）
npx electron .                      :: 开发运行
npx electron-builder --win nsis --x64  :: 打包
```

---

## 3. 整体架构

```
┌────────────────────────── CloudMount.exe（Electron） ──────────────────────────┐
│                                                                                 │
│  渲染进程（界面，沙箱）            preload.js              主进程（Node.js）          │
│  ┌───────────────────┐   contextBridge   ┌──────────────────────────────────┐  │
│  │ index.html         │  window.api.xxx() │ main.js       窗口 / 托盘 / IPC     │  │
│  │ app.js  视图与交互  │ ───────────────▶ │ store.js      连接与设置持久化      │  │
│  │ charts.js Canvas图表│ ◀─────────────── │ mountManager  挂载进程生命周期      │  │
│  │ styles.css         │   事件推送        │               上传队列控制 / 日志扫描│  │
│  └───────────────────┘                   │ traffic.js    流量采样 / 统计 / 配额 │  │
│                                          │ bandwidth.js  限速时段计算          │  │
│                                          │ rclone.js     rclone 调用与错误翻译 │  │
│                                          │ syncManager   文件夹同步（rclone rcd）│  │
│                                          │ syncCore      同步计划 / 过滤 / 差异 │  │
│                                          └───────────────┬──────────────────┘  │
└──────────────────────────────────────────────────────────┼─────────────────────┘
                     spawn（每个盘符一个进程）               │ HTTP RC API（127.0.0.1 随机端口 + 随机口令）
                                                          ▼
                     ┌──────────────── rclone.exe mount ────────────────┐
                     │ 远程后端（webdav/ftp/sftp） ◀── 网络 ──▶ 服务器      │
                     │ VFS 层（目录缓存 / 文件缓存 / 上传队列 / 限速）       │
                     └────────────────────┬─────────────────────────────┘
                                          │ FUSE（cgofuse）
                                    WinFsp 驱动 ──▶  Z:\  （资源管理器、Office、任何程序）
```

### 设计原则
1. **重活交给 rclone**：协议、缓存、断点续传都由 rclone 负责，CloudMount 不碰文件内容。
2. **一个盘符一个进程**：互相隔离，一个连接崩溃不影响其他连接；每个进程有自己的 RC 端口。
3. **运行时控制只走 RC API**：限速（`core/bwlimit`）、统计（`core/stats`、`vfs/stats`）、队列（`vfs/queue`、`vfs/queue-set-expiry`）、刷新目录（`vfs/forget`）、容量（`operations/about`）、退出（`core/quit`）。
4. **密钥不落地**：密码用 DPAPI 加密保存；传给 rclone 时先 `rclone obscure`，再通过**环境变量**注入，不写入配置文件，也不出现在命令行（任务管理器里看不到）。
5. **界面零框架**：原生 JS + 手写 Canvas 图表，启动快、无构建步骤，改完刷新即可看到效果。

---

## 4. 目录与文件说明

```
cloudmount/
├─ README.md / README.en.md     项目说明（中文 / 英文）
├─ CONTRIBUTING*.md             贡献指南        CHANGELOG*.md   更新记录
├─ LICENSE                      MIT 协议（随安装包分发）
├─ THIRD_PARTY_NOTICES.txt      第三方许可声明（随安装包分发）
├─ CODE_OF_CONDUCT.md / SECURITY.md
├─ docs/ARCHITECTURE*.md        本文档
├─ .github/                     Issue / PR 模板，CI（npm test）与 Release 自动打包流程
├─ package.json                 依赖、脚本、electron-builder 打包配置
├─ build.bat                    一键打包（4 步）
├─ dev.bat                      一键开发运行
├─ build/
│  ├─ icon.ico / icon.png       应用与安装包图标
│  └─ installer.nsh             NSIS 自定义脚本：安装时静默安装 WinFsp（UTF-8 BOM 编码，勿改编码）
├─ scripts/
│  ├─ test.js                   npm test：全部 JS 语法检查 + 单元测试（不需要先安装依赖）
│  ├─ fetch-deps.js             下载 rclone.exe（官网或 GitHub）、winfsp.msi（GitHub 最新版）到 vendor/
│  ├─ prepare-wincodesign.js    预解压 electron-builder 的 winCodeSign 工具包（跳过 macOS 符号链接）
│  └─ after-pack.js             打包钩子：在临时目录用 rcedit 写入 exe 图标和版本信息，带重试
├─ vendor/                      第三方二进制（不入库，由 fetch-deps 下载）
│  ├─ rclone.exe
│  └─ winfsp.msi
└─ src/
   ├─ assets/                   icon.png（窗口、通知）、tray.png（托盘）
   ├─ main/                     主进程（Node.js）
   │  ├─ main.js                入口：单实例、窗口、托盘菜单、IPC 注册、事件转发、退出流程
   │  ├─ preload.js             安全桥：把有限的 API 暴露为 window.api
   │  ├─ store.js               connections.json / settings.json 读写、字段清洗与校验、密码加解密、导入导出
   │  ├─ rclone.js              rclone 路径、obscure、通过环境变量定义远程、连接测试、错误信息中文化
   │  ├─ mountManager.js        挂载 / 卸载 / 重连、挂载参数生成（传输模式）、延迟与容量探测、
   │  │                         日志扫描与错误识别、上传队列暂停 / 继续 / 中断、缓存清理
   │  ├─ traffic.js             每秒采样、上下行区分、按小时 / 天累计、配额、限速调度、CSV 导出
   │  ├─ bandwidth.js           限速规则 → rclone 带宽字符串（含跨零点时段）
   │  ├─ syncManager.js         文件夹同步：rcd 进程、扫描、执行、历史版本、自动同步、差异读取（见 16 节）
   │  └─ syncCore.js            文件夹同步纯逻辑：任务配置清洗、排除规则、同步计划、删除保护、文本差异（无 Electron 依赖）
   └─ renderer/                 界面
      ├─ index.html             骨架：标题栏、侧边导航、主区域、弹窗 / 菜单 / 提示容器
      ├─ styles.css             扁平化样式；CSS 变量定义浅色 / 深色主题
      ├─ charts.js              LineChart（实时上下行）、BarChart（历史流量），带悬停提示
      ├─ app.js                 全部视图与交互（约 1200 行，按区块注释分段）
      └─ sync.js                文件夹同步的视图（列表 / 详情 / 比对 / 差异 / 历史 / 编辑器），在 app.js 之后加载
test/
   ├─ syncCore.test.js          同步纯逻辑单元测试
   └─ bandwidth.test.js         限速时段计算单元测试（两者都由 npm test 运行）
```

---

## 5. 核心机制详解

### 5.1 挂载流程（`mountManager.mount`）

1. 前置检查：配额是否阻止（`guard`）→ WinFsp 是否安装 → rclone.exe 是否存在 → 盘符是否被其他连接或系统占用（PowerShell `GetLogicalDrives`）。
2. 准备：`rclone obscure` 处理密码；取一个空闲端口作为 RC 端口；生成随机 RC 口令；日志超过 8 MB 时轮转为 `.log.1`。
3. 生成参数：`modeArgs(conn)`（见 5.3）+ 并发数 + 当前限速 + 缓存目录 + 日志 + RC 地址 + 只读 / 证书 / 网络驱动器 + 用户自定义参数。
4. 把完整命令写入该连接的日志（不含任何密钥），然后 `spawn` rclone，密钥通过环境变量传入。
5. 每 400 ms 检查盘符是否出现，最多等 30 秒；出现即为挂载成功，随后立即测一次延迟、读取一次远程容量。
6. 失败：从 stderr 和日志末尾提取原因，经 `rclone.humanize` 翻译成中文。

**远程的定义方式**：不写 rclone.conf，而是用 `RCLONE_CONFIG_CM<ID>_TYPE / _URL / _HOST / _USER / _PASS ...` 环境变量（`rclone.buildEnv`），远程名为 `cm<连接id>`。同时把 `RCLONE_CONFIG` 指向 CloudMount 数据目录里的空 `rclone.conf`，避免读取用户机器上已有的 rclone 配置。

**断线重连**：进程意外退出时，如果开启了自动重连，按 2s、4s、8s … 最长 60s 的间隔重试，最多 6 次（`_scheduleRetry`）。

**卸载**：先查 `vfs/stats` 是否还有未上传的文件（有则询问用户）→ 调 `core/quit` → 等 8 秒，不退出就强制结束进程。

### 5.2 RC 接口安全
RC 只监听 `127.0.0.1`，端口随机，用户名固定为 `cm`，口令每次挂载随机生成（16 字节十六进制），通过 `RCLONE_RC_USER / RCLONE_RC_PASS` 环境变量传入。RC 接口等同于该用户的 shell 权限，**不要改成监听其他地址，也不要去掉认证。**

### 5.3 三种传输模式（`modeArgs`）

| 模式 | rclone 关键参数 | 行为 |
|---|---|---|
| `cached` 本地优先 | `--vfs-cache-mode full`、`--vfs-write-back <延迟>`、`--vfs-cache-max-age 24h` | 读写都经过本机缓存；文件关闭并静置“上传延迟”后后台上传；期间再次修改会重新计时 |
| `instant` 即时同步 | `--vfs-cache-mode writes`、`--vfs-write-back 1s`、`--vfs-cache-max-age 2m` | 读取直接走网络；只缓存正在写的文件，关闭后约 1 秒开始上传，传完约 2 分钟后清除 |
| `direct` 直连 | `--vfs-cache-mode off` | 不用缓存。**不能原位修改已有文件**（协议限制，见第 12 节）；非流式服务器写大文件时，关闭文件会阻塞到上传完成 |

所有模式共有的参数（1.3 起）：
- `--contimeout 10s --timeout 30s --low-level-retries 3`：`--timeout` 是“空闲超时”（连续没有数据才算断开），慢速但还在传的连接不受影响。旧版的 `5m × 10 次重试` 会让资源管理器的一次读取阻塞几十分钟，是“卡死”的主要原因之一。
- `--dir-cache-time 1m --attr-timeout 1s`（慢速网络优化时为 `10m / 5s`）。

**慢速网络优化（`slowNet`）**：预读缓冲 32M → 2M，读取分块 4M 起、最大 64M，目录缓存 10 分钟，属性缓存 5 秒，并发上限 2，开启 `--vfs-fast-fingerprint`。原理：资源管理器生成缩略图时会同时打开大量文件，每个文件都会触发后台预读，慢速网络下预读会占满带宽，所有读取都在排队。

**上传延迟最少 1 秒**（`effWriteBack`）：给 5.5 里的暂停控制循环留出拦截时间。界面上的“立即”实际是 1 秒。

**旧数据迁移**：1.1 及以前的连接只有 `cacheMode` 字段，`store.sanitize` 会自动映射：`writes` → `instant`，`minimal/off` → `direct`，其他 → `cached`。

### 5.4 流量计（`traffic.js`）

- **采样**：每秒对每个已挂载的连接并行调用 `core/stats`、`vfs/queue`、`core/transferred`。
- **总量**：`core/stats.bytes` 与上次的差值即为这一秒的流量（rclone 计数器重置时按新值算）。
- **上下行区分**（优先级从高到低）：
  1. 传输记录里的 `dstFs` 以远程名 `cm<id>` 开头 → 上传；`srcFs` 以远程名开头 → 下载；
  2. 文件名在最近 3 分钟内出现过的上传队列里 → 上传；
  3. 都不是 → 下载。
  
  每个正在传输的文件的字节增量按方向累加；上行量不超过总量，剩余部分计为下行。
- **持久化**：`traffic.json` 按 `日期 → 连接 → {u, d, hu[24], hd[24]}` 存储（总量与每小时），每 30 秒写一次盘，退出时也会写。超过保留期（默认 400 天）的数据会被清理。
- **实时曲线**：内存中保留每个连接和总计最近 300 个点；界面通过 `traffic:tick` 事件每秒收到增量。
- **查询**：`summary()`（今日 / 本月 / 累计 / 配额状态）、`series(range, id)`（today 按小时，7d / 30d 按天，12m 按月）。

### 5.5 上传队列控制（暂停 / 继续 / 立即上传 / 中断）

rclone 没有“暂停上传”接口。CloudMount 用 `vfs/queue-set-expiry` 修改队列项的“到期时间”（距可上传还有多少秒）来实现：

| 操作 | 实现 |
|---|---|
| 暂停（整体） | `m.paused = true`；控制循环每 400 ms 读取 `vfs/queue`，把所有**未开始上传**的项的 expiry 设为 `1e9` |
| 暂停（单个） | 把该项 id 加入 `m.pausedItems`，同样设为 `1e9` |
| 继续 | 清除暂停标记，把 expiry 大于 `1e8` 的项改回 `0` |
| 立即上传 | 把 expiry 设为 `-1e9`（排到最前面） |
| 中断正在上传的 | rclone 不允许修改已开始上传的项。只能**重新挂载**：先置为暂停 → 卸载（中止上传，文件留在缓存）→ 用 `--vfs-write-back 600s` 重新挂载（rclone 启动时恢复的待上传文件不会立刻开始）→ 控制循环把它们设为暂停。用户点“继续”后从头上传；这期间新写入的文件会被重新设回正常延迟（`wbOverride` 和 `normalized`） |

- 直连模式没有队列，暂停不可用；“中断”会直接重新挂载，正在写的文件会写入失败。
- 控制循环（`_controlTick`）只在有暂停、单项暂停或延迟覆盖时才请求 RC，平时几乎没有开销。
- 暂停状态只保存在内存里：CloudMount 重启后会恢复正常上传。

### 5.6 限速（`bandwidth.js` + `traffic.applyBandwidth`）
- 规则：`mode = off | always | schedule`，`up/down` 单位 KiB/s（0 表示不限），`start/end`（HH:MM，结束早于开始表示跨零点），`days`（0 = 周日）。
- 换算成 rclone 格式 `"上传:下载"`，例如 `2048k:off`。
- 挂载时通过 `--bwlimit` 传入；之后每 20 秒检查一次是否进入或离开限速时段，变化时调用 `core/bwlimit`；用户保存设置时立即调用一次。

### 5.7 配额
- 周期：每月第 `resetDay` 日（1–28）开始（`periodOf`）。
- 统计方式：上传 + 下载 / 仅下载 / 仅上传。
- 每次有流量计入时检查：达到 80% 和 100% 时各通知一次（按周期去重，记录在 `traffic.json.alerts`）。
- 设置为 `action = unmount` 时：达到 100% 自动卸载，`mm.guard` 阻止再次挂载；用户可以临时解除本周期限制（`overrides`）。

### 5.8 日志扫描与错误识别（`_scanLogs` / `classifyLogLine`）
每 2 秒增量读取各连接日志新增的部分，按规则分类：

| 类别 | 匹配 | 处理 |
|---|---|---|
| `mode` | `without --vfs-cache-mode`、`can't seek` | 系统通知 + 详情页红色提示 + “切换为即时同步”按钮 |
| `server` | 401/403/405/409/423/550/553、permission denied、locked | 通知“服务器拒绝了此操作” |
| `upload` | upload failed、Failed to copy | 通知“上传失败” |
| `nostream` | `can't stream` 提示 | 标记 `noStream`，直连模式下提示改用即时同步 |
| 忽略 | `symlinks not supported`、`no hashes in common` | 无影响，日志查看器里标注“可忽略” |

同一文件的同类错误 30 秒内只提示一次。要新增识别规则，修改 `classifyLogLine` 即可。

### 5.9 其他探测
- 延迟：每 15 秒对服务器端口做一次 TCP 握手计时（`tcpLatency`），超时 5 秒。
- 容量：挂载后和之后每 10 分钟调用一次 `operations/about`；服务器不支持时显示“服务器未提供”。

---

## 6. 数据存储

全部数据在 `%APPDATA%\CloudMount\`（即 Electron 的 `userData`；目录名由 `productName` 决定，**改品牌名会换目录**）。

| 文件 / 目录 | 内容 |
|---|---|
| `connections.json` | 连接列表 |
| `settings.json` | 全局设置 |
| `traffic.json` | 流量统计、配额提醒记录、配额临时解除记录 |
| `rclone.conf` | 空文件，只用于隔离用户自己的 rclone 配置 |
| `logs\<连接id>.log` | 每个连接的 rclone 日志（INFO 级别，8 MB 轮转一次） |
| `cache\vfs\cm<id>\`、`cache\vfsMeta\cm<id>\` | rclone 文件缓存（缓存目录可在设置里修改） |

### connections.json 单条记录
```jsonc
{
  "id": "a1b2c3d4",                 // 8 位十六进制，同时用于远程名 cm<id>
  "name": "公司 NAS",
  "protocol": "webdav",             // webdav | ftp | ftps | sftp
  "url": "https://...",             // 仅 webdav
  "host": "", "port": "",           // ftp / ftps / sftp
  "username": "admin",
  "password": "enc:...",            // enc: DPAPI 加密（base64）；b64: 系统不支持加密时的降级
  "remotePath": "/data",
  "driveLetter": "Z",
  "vendor": "other",                // webdav 服务端类型
  "tlsMode": "explicit",            // ftps：explicit | implicit
  "keyFile": "",                    // sftp 私钥路径
  "transferMode": "cached",         // cached | instant | direct
  "writeBack": 5,                   // 秒，仅 cached 模式
  "cacheSizeGB": 10,
  "slowNet": false,
  "transfers": 4,
  "readOnly": false, "networkMode": false, "insecureTls": false,
  "autoMount": false, "autoReconnect": true,
  "extraFlags": "",                 // 追加的 rclone 参数；CloudMount 自己管理的参数禁止手动指定（BLOCKED_FLAGS）
  "bw": { "mode": "off", "up": 0, "down": 0, "start": "09:00", "end": "18:00", "days": [1,2,3,4,5] },
  "quota": { "enabled": false, "limitGB": 0, "resetDay": 1, "count": "both", "action": "notify" },
  "createdAt": 0, "updatedAt": 0
}
```
**所有写入都要经过 `store.sanitize` + `store.validate`**，新增字段必须加到 `FIELDS` 白名单里，否则会被丢弃。

### settings.json
`openAtLogin`、`closeToTray`、`trayHintShown`、`cacheDir`、`trafficRetentionDays`、`notifyDisconnect`、`notifyQuota`，以及文件夹同步的 `diffTool`、`notifySync`、`notifySyncIssue`、`syncAutoPaused`。默认值在 `store.js` 的 `DEFAULT_SETTINGS`。

### 文件夹同步
| 文件 | 内容 |
|---|---|
| `sync-jobs.json` | 同步任务列表（字段见 `syncCore.sanitizeJob`） |
| `sync\<任务id>.base.json` | 同步记录（基线），见 16.1 |
| `sync\<任务id>.history.json` | 最近 40 次同步的结果和明细 |
| `logs\sync<任务id>.log` | 同步引擎（rclone rcd）日志 |
| 同步根目录下的 `.cloudmount\versions\` | 被覆盖 / 删除文件的历史版本（两侧各自保存） |

### traffic.json
```jsonc
{
  "days": { "2026-11-24": { "<连接id>": { "u": 0, "d": 0, "hu": [24 个数], "hd": [24 个数] } } },
  "alerts": { "<连接id>": { "period": "2026-11-01", "w80": true, "w100": false } },
  "overrides": { "<连接id>": "2026-11-01" }
}
```

> 密码使用 Windows DPAPI 加密，**只有同一台电脑的同一个 Windows 用户能解密**。换电脑或换用户后需要重新填写密码；导出的配置文件不包含密码。

---

## 7. 主进程与界面的接口（IPC）

界面只能通过 `window.api`（在 `preload.js` 中定义）调用主进程。返回 `{ ok, data, error, code }` 的接口由主进程的 `wrap()` 统一包装；没有包装的接口直接返回数据。

| window.api 方法 | IPC 通道 | 说明 |
|---|---|---|
| `listConnections()` | `connections:list` | 连接列表 + 每个连接的挂载状态 `mount` |
| `saveConnection(c)` | `connections:save` | 新建或编辑（已挂载时禁止编辑）；`password` 为空表示不修改 |
| `patchConnection(id, p)` | `connections:patch` | 只允许修改 `autoMount / bw / quota`，立即生效 |
| `patchRemount(id, p)` | `connections:patchRemount` | 修改 `transferMode / slowNet / networkMode`，已挂载时自动重新挂载 |
| `switchMode(id, mode)` | `connections:switchMode` | 等同于 `patchRemount(id, {transferMode})` |
| `deleteConnection / duplicateConnection` | `connections:delete / duplicate` | |
| `testConnection(c)` | `connections:test` | `rclone lsf` 列出第一层目录，返回耗时和示例文件名 |
| `importConnections / exportConnections` | `connections:import / export` | 弹出系统文件对话框 |
| `mount / unmount(id, {force})` | `mount:mount / unmount` | 卸载时有未上传文件且未传 `force` 时，返回 `{unmounted:false, pending}` |
| `mountAll / unmountAll` | `mount:mountAll / unmountAll` | |
| `refreshDir / clearCache / stats` | `mount:refresh / clearCache / stats` | |
| `pauseUploads(id?) / resumeUploads(id?)` | `uploads:pause / resume` | 不传 id 表示所有已挂载的连接 |
| `queueItem(id, itemId, action)` | `uploads:item` | `action`：`pause / resume / now` |
| `interruptUploads(id)` | `uploads:interrupt` | 重新挂载以中断正在进行的上传 |
| `letters(forId)` | `drives:letters` | D–Z 每个盘符是否空闲、分配给了哪个连接 |
| `trafficSummary / trafficSeries / trafficRealtime` | `traffic:*` | |
| `exportTraffic / resetTraffic / quotaOverride` | `traffic:export / reset / override` | |
| `transfers()` | `transfers:get` | `{active, queue, history}` |
| `readLog / clearLog` | `logs:read / clear` | 读取日志末尾 256 KB |
| `systemInfo / installWinfsp / chooseKeyFile` | `system:*` | |
| `openDrive / openLogs / openCache` | `shell:*` | |
| `getSettings / setSettings / chooseCacheDir / clearAllCache` | `settings:*` | `setSettings` 有白名单 |
| `openUrl(url)` | `shell:openUrl` | 用系统浏览器打开链接，只允许 http / https |
| `syncList / syncGet / syncSave / syncDelete` | `sync:list / get / save / delete` | 同步任务的增删改查 |
| `syncSetAuto(id, on) / syncPauseAll(paused)` | `sync:setAuto / pauseAll` | 单个任务的自动同步开关 / 全局暂停 |
| `syncRun(id, {usePlan, force, overrides, only}) / syncCancel(id)` | `sync:run / cancel` | 执行同步：复用比对结果、确认删除保护、按路径覆盖动作、只同步部分路径 |
| `syncCompare(id)` | `sync:compare` | 只扫描比较，不修改文件 |
| `syncDiff(id, p, opts) / syncHashCompare / syncExternal` | `sync:diff / hashCompare / external` | 文本差异、MD5 比较、调用外部比较工具 |
| `syncHistory / syncBaseCount / syncReset / syncOpen` | `sync:*` | 历史、记录数、重置记录、打开文件夹 / 文件 / 版本目录 |
| `syncChooseFolder / syncChooseTool / syncBrowseRemote / syncMkdirRemote` | `sync:*` | 新建任务时选择文件夹、浏览和新建远程目录 |

**主进程推送给界面的事件**：

| 订阅方法 | 通道 | 时机 |
|---|---|---|
| `onMountChanged` | `mount:changed` | 挂载状态变化、暂停状态变化 |
| `onMetrics` | `mount:metrics` | 延迟、容量、文件错误更新 |
| `onTrafficTick` | `traffic:tick` | 每秒：各连接与总计的上下行速度、传输中和排队的数量 |
| `onToast` | `app:toast` | 主进程要求界面弹出提示（配额、文件错误） |
| `onNavigate` | `app:navigate` | 托盘菜单要求切换页面 |
| `onSyncChanged` | `sync:changed` | 同步任务配置或状态变化 |
| `onSyncProgress` | `sync:progress` | 扫描 / 同步进度（最多每 300 毫秒一次） |

---

## 8. 界面层（渲染进程）结构

`app.js` 是一个无框架的单页应用，按注释分区：

- **工具函数**：`esc`（HTML 转义，所有动态文本必须经过它）、格式化函数、`statusHtml`、`capHtml`、`toast`、`confirmDialog`、`openMenu`。
- **全局状态 `state`**：`conns`（含 `mount` 状态）、`view`、`summary`、`rt`（实时曲线数据）、`transfers` 等。
- **操作函数 `doXxx`**：所有用户动作（挂载、卸载、切换模式、暂停、中断……）都集中在这里，执行完调用 `afterChange()` 重新拉取数据并刷新当前视图。
- **路由**：`VIEWS = { overview, connections, detail, traffic, transfers, logs, settings }`，`go(view, params)` 切换页面。
- **视图控制器约定**：每个 `viewXxx()` 渲染 DOM 后返回一个对象，可选方法：
  - `update()`：连接或状态变化时调用
  - `tick(payload)`：每秒流量推送时调用
  - `onSummary()`：流量汇总每 5 秒刷新后调用
  - `onMetrics()`：延迟、容量、错误更新时调用
  - `leave()`：离开页面时调用（销毁图表等）
- **详情页**内部又有子标签页（info / traffic / limits / transfers / logs），遵循同样的约定。
- **事件委托**：`data-a`（全局动作）、`data-act + data-id`（行内动作）、`data-qa`（传输面板动作）。
- **样式**：`styles.css` 顶部的 CSS 变量定义浅色主题，`@media (prefers-color-scheme: dark)` 覆盖为深色。改主题色只需改 `--accent` 等变量。界面风格是扁平化（无渐变、无阴影、1px 描边、4px 圆角），二次开发请保持一致。
- **安全**：渲染进程开启了 `sandbox`、`contextIsolation`，关闭了 `nodeIntegration`，CSP 禁止外部脚本。**不要在界面里引入远程资源。**

---

## 9. 构建与发布

### build.bat 的四个步骤
1. `npm install`（默认使用 npmmirror；设置 `USE_CN_MIRROR=0` 可改用官方源）
2. `scripts/fetch-deps.js`：下载 `vendor/rclone.exe`、`vendor/winfsp.msi`（已存在则跳过；可设置 `GH_PROXY` 加速 GitHub）
3. `scripts/prepare-wincodesign.js`：把 winCodeSign 解压到 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`，跳过 darwin 目录
4. 清理 `dist\win-unpacked` → `electron-builder --win nsis --x64` → `after-pack.js` 写入图标和版本信息

### 打包配置要点（package.json → build）
- `extraResources`：rclone.exe → `resources\bin\`，winfsp.msi 和第三方声明 → `resources\`
- `win.signAndEditExecutable: false` + `afterPack`：关闭 electron-builder 自带的 rcedit 步骤，改用 `after-pack.js`（避开杀毒软件锁定文件导致的 `Unable to commit changes`）
- `nsis.perMachine: true`：安装到 Program Files，需要管理员权限（WinFsp 驱动安装也需要）
- `nsis.include: build/installer.nsh`：检测到没有 WinFsp 时执行 `msiexec /i winfsp.msi /qn INSTALLLEVEL=1000`；卸载 CloudMount 时**保留** WinFsp（它是系统级共享组件）

### 打包过的坑（已解决，但升级依赖时可能复发）
| 现象 | 原因 | 解决方式 |
|---|---|---|
| `Cannot create symbolic link` | winCodeSign 压缩包里有 macOS 符号链接，普通账户没有创建权限 | `prepare-wincodesign.js` 预解压时跳过 darwin |
| `rcedit ... Unable to commit changes` | 杀毒软件正在扫描刚生成的 exe | `after-pack.js` 在临时目录修改并重试；仍失败就把 `dist` 加入杀毒软件白名单 |
| 命令行里的中文显示为重复的字 | cmd 在 UTF-8 代码页下回显中文的问题 | build.bat 的提示全部改为英文 |
| 安装界面中文乱码 | NSIS 读取无 BOM 的 UTF-8 脚本 | installer.nsh 保存为 UTF-8 BOM |

### 用 GitHub Actions 发布
推送 `v*` 标签（例如 `git tag v1.4.1 && git push origin v1.4.1`）后，`.github/workflows/release.yml` 会在 Windows 上执行测试和打包，并创建一个 **Release 草稿**，附带安装包和 SHA256 校验文件。检查无误后在 GitHub 上点“Publish release”。标签必须和 `package.json` 的 `version` 一致，否则流程会失败。

### 发布前清单
- [ ] 修改 `package.json` 的 `version`，在 `CHANGELOG.md` / `CHANGELOG.en.md` 中记录本次变化
- [ ] `npm test` 通过
- [ ] 代码签名（见 10.8），否则 SmartScreen 会提示“未知发布者”
- [ ] 确认 WinFsp 授权（见 12 节）
- [ ] 在干净的 Windows 虚拟机上安装测试（未安装 WinFsp 的环境）
- [ ] 跑一遍第 13 节的回归清单

---

## 10. 二次开发指南

### 10.1 给连接新增一个配置项（以“重新挂载才生效”的选项为例）
1. `store.js`：加入 `FIELDS` 白名单；在 `sanitize` 里规范化类型和默认值；需要时在 `validate` 里加校验。
2. `mountManager.js`：在 `modeArgs` 或 `mount()` 的参数列表里使用它。
3. `app.js`：在 `openEditor` 的表单里加控件，在 `collect()` 里收集；在 `tabInfo` 的配置列表里展示。
4. 如果希望挂载中也能切换：把字段名加到 `main.js` 中 `connections:patchRemount` 的允许列表里，界面调用 `doPatchRemount(id, {字段: 值}, '提示文字')`。
5. 不需要重新挂载、可以通过 RC 即时生效的选项：参考 `bw`，走 `connections:patch`，并在主进程里调用相应的 RC 命令。

### 10.2 新增一种协议（例如 S3）
1. `store.js`：`PROTOCOLS` 加入 `s3`；`validate` 中加入必填项校验。
2. `rclone.js`：`buildEnv` 中加入 `case 's3'`，设置 `TYPE=s3`、`PROVIDER`、`ACCESS_KEY_ID`、`SECRET_ACCESS_KEY`、`ENDPOINT` 等（参考 rclone 对应后端的文档）。密钥类字段同样需要走 obscure 或保持在环境变量里。
3. `mountManager.js`：`endpointOf` 中加入解析主机和端口的逻辑（用于延迟探测）。
4. `app.js`：`PROTO` 中加入显示名；编辑器中加入该协议的专用字段（参考 `p-webdav / p-host / p-sftp` 的显示切换写法）；`address()` 和 `hostOf()` 也要加。
5. 测试连接、挂载、流量统计各走一遍。

### 10.3 新增一个 IPC 接口
1. `main.js` 的 `registerIpc()` 中：`ipcMain.handle('模块:动作', (_e, ...) => wrap(async () => { ... }))`。
2. `preload.js` 中：`名称: (...) => invoke('模块:动作', ...)`。
3. 界面里：`const r = await api.名称(...); if (!r.ok) toast(r.error, 'err');`

**原则**：主进程必须校验所有入参（白名单、类型），不要信任界面传来的数据。

### 10.4 新增一个页面
1. `index.html` 的 `#nav` 中加一个 `<button data-view="xxx">`。
2. `app.js` 中写 `function viewXxx() { $('#view').innerHTML = ...; return { tick() {}, leave() {} }; }`。
3. 把它注册到 `VIEWS`。

### 10.5 新增全局设置
`store.js` 的 `DEFAULT_SETTINGS` → `main.js` 中 `settings:set` 的允许列表 → `app.js` 的 `viewSettings` 中加控件。

### 10.6 新增日志错误识别规则
在 `mountManager.js` 的 `classifyLogLine` 中加正则，返回 `{file, kind, message}`。`main.js` 中的 `mm.on('fileError')` 负责通知；需要特殊提示时在 `app.js` 的 `viewDetail → head()` 里按 `kind` 处理。

### 10.7 升级 rclone / Electron
- **rclone**：删除 `vendor/rclone.exe` 后重新运行 `fetch-deps.js`（默认下载最新版）。升级后重点检查：本项目用到的参数（见 5.3）和 RC 命令（`core/stats`、`core/transferred`、`core/bwlimit`、`core/quit`、`vfs/stats`、`vfs/queue`、`vfs/queue-set-expiry`、`vfs/forget`、`operations/about`）是否仍然存在。`vfs/queue-set-expiry` 需要 rclone 1.68 及以上。如需固定版本，修改 `fetch-deps.js` 中的下载地址。
- **Electron / electron-builder**：如果 winCodeSign 的版本号变了，需要同步修改 `prepare-wincodesign.js` 的 `NAME` 常量（`after-pack.js` 会自动查找缓存目录里的 rcedit）。

### 10.8 代码签名
推荐在 `afterPack` 写完图标之后、生成安装包之前签名。也可以在 `win` 下配置 `signtoolOptions` / `azureSignOptions`（electron-builder 25 的写法）。如果改回 `signAndEditExecutable: true`，可能重新遇到 9 节里的杀毒软件锁文件问题，需要同时处理。安装包本身也要签名。

### 10.9 修改品牌（名称 / 图标 / 主题色）
- 名称：`package.json` 的 `productName / appId / build.productName / nsis.shortcutName / uninstallDisplayName`，以及界面中的 `CloudMount` 字样。**注意 `productName` 决定数据目录，修改后老用户的数据不会自动迁移。**
- 图标：替换 `build/icon.ico`（多尺寸）、`build/icon.png`、`src/assets/icon.png`、`src/assets/tray.png`。
- 主题色：`styles.css` 中的 `--accent / --accent-hover / --accent-bg`（浅色和深色各一组）。

### 10.10 多语言
目前界面文字直接写在 `app.js` 和 `main.js` 里（中文）。如需国际化，建议先把文字抽取到 `src/renderer/i18n/zh-CN.js` 一类的字典里，用 `t('key')` 替换，再加英文字典；主进程的通知文字同理。

---

## 11. 调试与排错

| 需求 | 方法 |
|---|---|
| 查看界面报错 | `dev.bat` 启动后按 F12 |
| 查看主进程日志 | 在命令行运行 `npx electron .`，`console.log` 会输出到命令行 |
| 查看某个盘符的 rclone 日志 | 界面 → 运行日志；或打开 `%APPDATA%\CloudMount\logs\<id>.log` |
| 复现挂载命令 | 日志中每次挂载开头都有一行 `CloudMount x.y.z 启动挂载: rclone mount ...`。手动执行时需要自己设置 `RCLONE_CONFIG_CM<ID>_*` 环境变量（密码要先 `rclone obscure`） |
| 手动调用 RC | RC 口令只存在于内存中，调试时可以在 `mountManager.mount` 里临时打印 `rcPort / rcPass`，再用 `rclone rc --url http://127.0.0.1:<端口>/ --user cm --pass <口令> vfs/queue` 调用 |
| 盘符被占用但 CloudMount 里显示未挂载 | 上次 CloudMount 异常退出，留下了孤儿 rclone 进程。在任务管理器中结束 `rclone.exe` 即可（见 12 节） |
| 资源管理器卡顿 | 依次尝试：开启“慢速网络优化” → 开启“显示为网络驱动器” → 不要在直连模式下写大文件 → 检查是否有杀毒软件在扫描该盘符 |

---

## 12. 已知限制与设计取舍

1. **没有差量同步**：WebDAV、FTP 协议本身不支持只修改文件的一部分，rclone 也不做差量传输。文件改动后整个文件重新上传。Office、zip、图片、视频这类压缩格式即使能做差量也省不了多少。可行方案见 15 节。
2. **直连模式不能编辑已有文件**：没有本地缓存时，软件无法对远程文件做“打开 → 随机写 → 保存”。这是协议限制，不是 bug。需要编辑请使用即时同步或本地优先。
3. **多数 WebDAV 服务器不支持边写边传**：直连模式写入时，rclone 会先把数据写到系统临时目录，关闭文件时才上传，关闭操作会一直阻塞到上传完成。资源管理器表现为停在 100%。
4. **正在上传的单个文件不能单独取消**：rclone 不支持。只能通过重新挂载来中断（会影响该盘符上正在打开的文件）。
5. **资源管理器卡顿的根源**：WinFsp 的文件操作是同步的，网络慢时任何一次读取都会阻塞调用它的程序。1.3 已经缩短超时并加入慢速网络优化；挂载为网络驱动器时，Windows 不会为它生成缩略图，卡顿会进一步减少。
6. **目录变化有延迟**：别人在服务器上新增或删除的文件，最多要等“目录缓存时间”（1 分钟，慢速模式 10 分钟）才会显示；可以点“刷新目录”立即更新。WebDAV、FTP 不支持变更推送。
7. **多人同时编辑没有冲突处理**：后上传的版本会覆盖先上传的版本，没有文件锁。
8. **孤儿进程**：如果 CloudMount 被强制结束（任务管理器结束进程或崩溃），rclone 子进程会继续运行，盘符也会保留。正常退出时会先卸载所有盘符。改进方法：用 Windows Job Object 绑定子进程的生命周期（见 15 节）。
9. **暂停状态不持久**：CloudMount 重启后会恢复正常上传。
10. **授权**：
    - **CloudMount 本身**采用 MIT 协议。
    - **WinFsp** 采用 GPLv3 + FLOSS 例外：以开源协议（MIT 在其认可的列表中）发布的项目可以使用并随附 WinFsp，安装包中附带的是 WinFsp 官方未修改的 msi，源码见 https://github.com/winfsp/winfsp 。**如果你基于本项目做闭源分发**，需要向 WinFsp 作者购买商业授权，或者改为让用户自己去官网下载安装（删除 `extraResources` 中的 msi 和 installer.nsh 中的安装逻辑，界面中已有“安装驱动”入口）。具体以 WinFsp 的授权条款为准。
    - **rclone** 为 MIT 协议，需要保留许可声明（已放在 `THIRD_PARTY_NOTICES.txt` 并随安装包分发）。
11. **未签名**：当前安装包没有代码签名，首次运行会出现 SmartScreen 提示。
12. **只支持 Windows x64**：没有 ARM64 构建（需要 ARM64 版 rclone 和 Electron，WinFsp 支持 ARM64）。

---

## 13. 回归测试清单

每次发版前请在真实服务器上逐项验证（建议准备一台 WebDAV 和一台 SFTP 服务器）：

**连接与挂载**
- [ ] 四种协议各新建一个连接，测试连接通过
- [ ] 挂载、打开盘符、卸载；资源管理器中显示为本地磁盘，卷标为连接名称
- [ ] 输错密码、错误端口、不存在的目录时，提示为对应的中文原因
- [ ] 断网后自动重连；恢复网络后盘符恢复可用
- [ ] 开机自启 + 启动时自动挂载

**三种传输模式**
- [ ] 本地优先：记事本和 Word 编辑并保存，延迟到期后服务器上的文件更新
- [ ] 即时同步：编辑保存后约 1–2 秒开始上传
- [ ] 直连：复制新文件可以上传；编辑已有文件时出现“直连模式不支持修改”的通知，并且“切换为即时同步”按钮有效
- [ ] 挂载状态下通过菜单切换模式，自动重新挂载

**上传控制**
- [ ] 复制多个大文件进去，在传输队列中：单个暂停 / 继续、立即上传、暂停全部 / 继续全部
- [ ] 中断正在上传的文件 → 重新挂载后队列为已暂停 → 继续上传后完成
- [ ] 卸载时如果有未上传的文件，会出现提示

**流量、限速与配额**
- [ ] 上传和下载分别计入上行和下行（三种模式都验证）
- [ ] 设置上传 1 MB/s，实际速度符合；修改后立即生效
- [ ] 按时段限速：进入和离开时段时自动切换
- [ ] 配额设置为很小的值：80% 和 100% 时有通知，自动卸载后无法再挂载，临时解除后可以挂载
- [ ] 导出 CSV 用 Excel 打开中文不乱码

**稳定性**
- [ ] 慢速网络（可以用限速模拟）下浏览包含大量图片和视频的文件夹，资源管理器不会长时间无响应
- [ ] 同时挂载 3 个以上盘符，互不影响
- [ ] 托盘菜单的各项功能可用；关闭窗口后最小化到托盘；退出时自动卸载所有盘符

---

## 14. 版本历史

| 版本 | 主要内容 |
|---|---|
| 1.0.0 | 基础功能：四种协议、盘符挂载、VFS 缓存、托盘、密码加密、NSIS 安装包、自动安装 WinFsp |
| 1.1.0 | 扁平化界面重写；流量计（实时 / 历史 / 按连接 / CSV）；限速（含时段）；配额；延迟与容量；传输队列；日志查看器；导入导出 |
| 1.1.x | 打包修复：winCodeSign 符号链接问题；build.bat 中文乱码 |
| 1.2.0 | 三种传输模式（本地优先 / 即时同步 / 直连）；上传延迟可调；日志错误识别与保存失败提示；上下行判断改用 srcFs / dstFs |
| 1.2.1 | 打包修复：改用 afterPack 写入 exe 图标和版本信息，避开杀毒软件锁定 |
| 1.3.0 | 上传队列控制（暂停 / 继续 / 立即上传 / 中断）；防资源管理器卡顿（缩短超时、慢速网络优化）；直连模式非流式服务器提示；挂载命令写入日志；开发模式开发者工具；开发者文档 |
| 1.4.0 | 文件夹同步：本地文件夹 ⇄ 远程连接 / 本地文件夹，双向同步、克隆、备份；可选自动同步（实时监视 + 定时检查）；比对与逐项调整动作；文本差异查看、MD5 内容比较、外部比较工具；冲突处理；历史版本、删除保护；同步历史与日志 |
| 1.4.1 | 开源发布：MIT 协议；设置中新增“关于”（作者、项目源码、反馈问题）；`npm test`；GitHub 模板与自动打包流程 |
| 1.4.2 | 打包修复：下载 rclone 后改用 Windows 自带的 bsdtar 解压，修复 Expand-Archive 在 pwsh 下报错 |

完整的更新记录见 [CHANGELOG.md](../CHANGELOG.md)。

---

## 15. 后续路线建议

> 文件夹同步见第 16 节。

按投入产出比排序：

1. **孤儿进程治理**：用 Windows Job Object（例如通过一个很小的原生模块或启动器）把 rclone 子进程绑定到 CloudMount 进程，主进程退出时子进程自动结束；启动时检测残留的 `rclone.exe` 并接管或清理。
2. **代码签名 + 自动更新**：接入 `electron-updater` 和签名证书。
3. **SFTP 差量上传**：服务器能登录 SSH 且有 rsync 时，对大的、非压缩的文件改用 rsync 差量上传（需要打包 Windows 版 rsync，注意 GPL）。
4. **自动化测试（部分完成）**：文件夹同步的纯逻辑已有单元测试（`test/syncCore.test.js`）。限速时段计算也已覆盖（`test/bandwidth.test.js`）。其余 `store.sanitize / validate`、`classifyLogLine`、`modeArgs`、`_controlTick` 都是纯逻辑，很容易写单元测试（其中 `classifyLogLine`、`modeArgs`、`_controlTick` 在开发时已用模拟数据验证过，但仓库里还没有正式的测试用例）。可以再用一个本地的 `rclone serve webdav` 做集成测试。
5. **多语言**：见 10.10。
6. **按文件夹选择传输模式**：例如在同一个盘符里让 `/视频` 直连、`/文档` 本地优先，需要拆成多个 rclone 进程或使用 union 远程。
7. **服务端配合的差量同步**：在服务器上部署一个小服务，实现块级差量，同时让服务器上保持普通文件（工作量大）。


---

## 16. 文件夹同步（1.4）

### 16.1 概念
- **同步任务**：本地文件夹（L）⇄ 目标（R）。R 可以是某个连接下的远程目录（`cm<连接id>:<连接远程目录>/<子目录>`），也可以是另一个本地文件夹。
- **同步方式** `mode`：`two-way` 双向；`mirror-r` / `mirror-l` 克隆（镜像，删除多余文件）；`update-r` / `update-l` 只增不删。
- **同步记录（基线）** `userData/sync/<id>.base.json`：`files[路径] = { l: {s,m,h}, r: {s,m,h} }` 或 `{ d: 1 }`（文件夹），记录上次同步完成时两侧的大小、修改时间（ms）、校验和。
- **三方比较**：每一侧只和“自己上次的状态”比较是否变化（`changed`），所以即使服务器不保留修改时间（上传后 mtime 变成上传时间）也能正确判断；只有首次同步（没有记录）时才跨两侧比较（`sameContent`，时间容差取两侧精度，至少 2 秒）。

### 16.2 进程与接口
- 每个任务按需启动一个 `rclone rcd`（127.0.0.1 随机端口 + 随机口令，密码同样经环境变量注入），空闲 3 分钟退出。日志：`userData/logs/sync<id>.log`。
- 用到的 RC 命令：`operations/fsinfo`（修改时间精度、支持的校验和）、`operations/list`（递归列目录）、`operations/stat`、`operations/copyfile`、`operations/movefile`、`operations/deletefile`、`operations/mkdir`、`operations/rmdir`、`operations/purge`（清理过期历史版本）、`core/stats`（进度）、`core/bwlimit`（沿用连接的限速设置，时段切换时更新）。
- 取消同步 = 结束该任务的 rcd 进程；已完成的文件会写入同步记录，中断的传输留下的 `*.partial` 临时文件被永久排除。
- 同时最多运行 2 个同步任务，其余排队。

### 16.3 执行流程（`SyncManager._execute`）
1. 流量配额检查（复用 `traffic.quotaBlock`）→ 启动 / 复用 rcd → 重置统计、设置限速。
2. 扫描：`fsinfo` → 两侧并行 `list` →（校验和模式下本地文件现场计算 MD5/SHA1，大小和时间没变的沿用记录）→ `syncCore.plan`。
   - 本地文件夹不存在：报错停止。目标目录不存在：同步记录里有该侧文件时报错停止（防止 U 盘没插好、远程目录被改名导致把另一侧全部删掉），否则视为空目录。
3. 应用用户在“比对”中的手动设置（`overrides`，按路径；不在 `allowedActs` 中的动作会被忽略）、`only`（只同步部分路径）。
4. 删除保护（`syncCore.deleteGuard`）：删除数 ≥ 10 且占记录中文件数的比例 ≥ 阈值，或某一侧被整体清空 → 结果为 `blocked`，界面确认后带 `force` 重新执行。
5. 执行顺序：新建文件夹（由浅到深）→ 文件操作（并发数 = `concurrency`）→ 删除文件夹（由深到浅，非空时保留）。
   - 覆盖 / 删除前，若开启历史版本，把旧文件 `movefile` 到该侧根目录 `.cloudmount/versions/<YYYYMMDD-HHMMSS>/<路径>`；复制失败时移回原处。未开启时，本地删除进回收站（`shell.trashItem`），远程删除不可恢复。
   - 每个成功的文件立即更新内存中的同步记录：源端用扫描时的元数据，目的端用复制后 `stat` 的实际值（若传输期间源文件又被修改，下次扫描会再次发现变化）。冲突（未处理）、失败、跳过的文件保留旧记录，下次继续识别。
6. 保存同步记录、写入历史（`<id>.history.json`，最近 40 次；没有变化的自动检查不记录）、通知、刷新已挂载磁盘的目录缓存（`onRemoteChanged` → `vfs/forget`）。

### 16.4 冲突与特殊情况
| 情况 | 处理 |
|---|---|
| 两边都改了（`both-mod`）、首次同步两边都有且内容不同（`both-new`）、一边改一边删（`mod-del` / `del-mod`） | 按 `conflict` 策略：`ask` 跳过并列出；`newer`；`local`；`target`；`keepBoth`（目标版本改名为“xxx (冲突副本 远程 时间).ext”并复制到本地，再上传本地版本）。修改与删除冲突时，`newer` / `keepBoth` 都保留修改过的文件 |
| 一边是文件一边是文件夹 | 总是跳过，需手动处理 |
| 只差大小写的路径（`A.txt` 与 `a.txt`） | 总是跳过（Windows 不区分大小写，强行同步可能互相覆盖） |
| 被排除的路径 | 完全不参与，即使同步记录中有它也不会被当作“已删除” |

### 16.5 自动同步
- `fs.watch(recursive)` 监视本地文件夹（目标也是本地文件夹时同时监视目标）；变化后等待 `delaySec`，期间再变化重新计时。同步自己写入的路径（`run.touched`，含上级目录）不会再次触发；同步期间用户的其他修改会在结束后再触发一次。
- 定时检查 `intervalMin`（远程变化只能靠它发现）；启动时同步 `runOnStart`（错开 5 秒依次启动）。
- 全局暂停：`settings.syncAutoPaused`（托盘和页面都能切换）。

### 16.6 界面（`sync.js`）
- 视图：`sync`（任务列表）、`syncDetail`（标签页：比对 / 同步历史 / 概况 / 日志），注册到 `VIEWS`；事件 `sync:changed`、`sync:progress`。
- 比对结果和手动设置保存在渲染进程 `SY.cmp` / `SY.ov`；执行时传 `usePlan: true` 复用主进程缓存的计划（30 分钟内有效，过期自动重新扫描，手动设置按路径仍然有效）。
- 差异：主进程读取两侧文件（远程文件经 `copyfile` 下载到临时目录 `%TEMP%\CloudMount-compare`，读完即删；外部工具使用的临时文件在退出时清理），`syncCore.decodeText` 识别编码，`diffLines`（Myers，编辑距离上限 3000）+ `toRows` 生成左右对照行；单文件上限 4 MB。

### 16.7 二次开发
- 新增同步方式或冲突策略：`syncCore.MODES / CONFLICTS` + `planFile / planDir / resolveConflict`，然后补 `test/syncCore.test.js`，界面在 `sync.js` 的 `SYNC_MODE / CONFLICT_TXT`。
- 新增任务配置项：`syncCore.sanitizeJob`（白名单 + 默认值）→ `syncManager` 中使用 → `sync.js` 编辑器 `collect()` 与概况页。
- 纯逻辑都在 `syncCore.js`，`npm test` 即可验证；涉及 rclone 的部分可以用 `rclone serve webdav` 本地起一个服务做集成测试。

### 16.8 已知限制
- 远程服务器的变化没有推送，只能靠定时检查发现。
- 同步的流量不计入“流量统计”（流量计只采样挂载进程），但遵守连接的限速设置和配额拦截。
- 不做块级差量：文件修改后整个文件重新传输。
- 只同步文件内容和文件夹结构；不同步文件夹的修改时间、符号链接、文件权限和 NTFS 备用数据流。
- 同一个文件夹不要同时配置多个双向同步任务指向不同目标，以免互相放大冲突。

### 16.9 回归测试清单（补充）
- [ ] 双向：本地新增 / 修改 / 删除、远程新增 / 修改 / 删除各一次，结果正确，历史版本中有被覆盖和删除的旧文件
- [ ] 两边同时修改同一文件：列为冲突；在差异窗口中查看行内差异；分别选“保留两者”“用本地覆盖”后执行
- [ ] 克隆到目标 / 克隆到本地 / 备份 / 下载 四种单向方式
- [ ] 删除本地全部文件后同步：触发删除保护；确认后执行
- [ ] 拔掉移动硬盘（本地文件夹不存在）、远程目录改名：同步停止且不删除另一侧
- [ ] 开启自动同步：保存文件后约“等待时间”秒自动上传；远程新增文件在定时检查后下载；同步自身写入不会引发循环
- [ ] 校验和模式：只改修改时间不重复传输；服务器不支持校验和时出现提示
- [ ] 同步过程中取消、退出程序：再次同步能继续，不产生冲突
- [ ] 中文、GBK 编码文本的差异显示；二进制文件 MD5 比较；外部比较工具
