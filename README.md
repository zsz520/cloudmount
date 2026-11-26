<div align="center">

<img src="build/icon.png" width="96" alt="CloudMount">

# CloudMount

**把 WebDAV / FTP / FTPS / SFTP 服务器挂载成 Windows 本地磁盘，并把本地文件夹与服务器保持同步。**

简体中文 | [English](README.en.md)

[![CI](https://github.com/Chen-hash30/cloudmount/actions/workflows/ci.yml/badge.svg)](https://github.com/Chen-hash30/cloudmount/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Chen-hash30/cloudmount?include_prereleases)](https://github.com/Chen-hash30/cloudmount/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078d4)

</div>

挂载后，远程目录在资源管理器里显示为一个普通盘符（例如 `Z:`），Office、Photoshop、播放器等任何软件都可以像访问本地硬盘一样直接打开和保存文件。CloudMount 底层使用成熟的 [rclone](https://rclone.org/) 和 [WinFsp](https://winfsp.dev/)，在它们之上提供图形界面、传输控制、流量统计、限速、配额和文件夹同步。

<!-- 截图：发布前把截图放到 docs/images/ 下，再取消下面这行的注释
![CloudMount 概览](docs/images/overview.png)
-->

## 目录
- [功能](#功能)
- [下载安装](#下载安装)
- [快速上手](#快速上手)
- [从源码运行与打包](#从源码运行与打包)
- [常见问题](#常见问题)
- [数据与隐私](#数据与隐私)
- [已知局限](#已知局限)
- [参与贡献](#参与贡献)
- [协议与致谢](#协议与致谢)
- [作者](#作者)

## 功能

### 挂载
- 支持 WebDAV（Nextcloud / ownCloud / 群晖 / 威联通 / 坚果云 / Alist 等）、FTP、FTPS（显式 / 隐式 TLS）、SFTP（密码或 SSH 私钥）
- 盘符可在 D–Z 中自选，自动避开系统已占用的盘符；默认显示为本地磁盘，也可以显示为网络驱动器
- 三种传输模式，每个连接单独设置，挂载中也可以一键切换：
  - **本地优先**（推荐）：完整读写缓存，后台上传，上传延迟可调（立即 / 2 秒 … 5 分钟）
  - **即时同步**：读取直接走网络，只临时缓存正在编辑的文件，关闭后立即上传
  - **直连**：不使用本机缓存，读写全部直接走网络（不支持原位修改已有文件）
- 上传队列控制：暂停 / 继续（整体或单个文件）、立即上传、中断正在进行的上传；卸载前检测未上传完的文件
- 防卡顿：缩短网络空闲超时；可选“慢速网络优化”（减少预读、延长目录缓存、降低并发）
- 自动识别保存失败的原因（直连模式不支持修改、服务器拒绝、上传失败等），弹出通知并给出解决办法
- 断线自动重连、启动时自动挂载、开机自启（后台托盘运行）

### 文件夹同步
- 把本地文件夹与**远程连接中的目录**，或**另一个本地文件夹**（另一块硬盘、U 盘、局域网共享）保持同步，不需要挂载磁盘
- 五种同步方式：**双向同步**、**克隆到目标 / 克隆到本地**（镜像，会删除多余文件）、**备份到目标 / 下载到本地**（只增不删）
- **自动同步可按任务开关**：实时监视本地文件夹、定时检查远程变化、启动时同步；托盘中可一键暂停全部自动同步
- **比对**：同步前预览每个文件的差异和将要执行的动作，可以逐个或批量修改后再执行，也可以只同步一个文件
- **文件差异查看**：文本文件左右对照、行内高亮、上一处 / 下一处（F7）、忽略空白和大小写，自动识别 UTF-8 / GBK / UTF-16 编码；二进制或大文件可按 MD5 比较；可调用 WinMerge、Beyond Compare 等外部工具
- **冲突处理**：列出由我处理 / 较新者覆盖 / 以本地为准 / 以目标为准 / 保留两者（另存为“冲突副本”）
- **安全措施**：覆盖或删除前保留历史版本（`.cloudmount\versions`）；一次删除过多文件时暂停并等待确认；本地文件夹或远程目录不可访问时自动停止

### 流量、限速与配额
- 每秒采样，上行和下行分开统计；实时曲线、按小时 / 天的历史（今日、近 7 天、近 30 天、近 12 个月），可导出 CSV
- 每个连接单独设置上传和下载限速，修改后立即生效；支持按时段和星期限速（可跨零点）
- 月度流量配额：80% 和 100% 时通知，达到上限后可自动卸载

### 监控与管理
- 网络延迟、远程容量、缓存占用、上传队列、传输队列、运行日志（可按连接、级别、关键字筛选）
- 连接配置导入 / 导出（导出文件不含密码），可复制连接
- 密码使用 Windows DPAPI 加密保存，通过环境变量传给 rclone，不出现在命令行
- 深色 / 浅色主题跟随系统

## 下载安装

1. 在 [Releases](https://github.com/Chen-hash30/cloudmount/releases) 页面下载最新的 `CloudMount-Setup-<版本>.exe`。
2. 运行安装包。安装时会自动安装 WinFsp 文件系统驱动（如果电脑上还没有），因此需要管理员权限。
3. 安装包目前**没有代码签名**，Windows 可能提示“Windows 已保护你的电脑”。点击“更多信息 → 仍要运行”即可。可以用 Release 中附带的 `SHA256SUMS.txt` 核对安装包。

系统要求：Windows 10 / 11 x64。

## 快速上手

**挂载一个服务器**
1. 打开 CloudMount，点击“新建连接”，选择协议，填写服务器地址、用户名和密码。
2. 点击“测试连接”，成功后保存。
3. 点击“挂载”，资源管理器中就会出现对应的盘符。

**同步一个文件夹**
1. 进入“文件夹同步”，点击“新建同步任务”。
2. 选择本地文件夹，以及要同步到的连接和远程目录（或另一个本地文件夹），再选择同步方式。
3. 点击“保存并比对”，确认将要发生的变化后点“执行同步”。之后可以手动同步，也可以打开“自动同步”。

> 第一次同步时，两边内容不同的同名文件会被列为冲突，不会自动覆盖。可以在比对结果中点开查看差异，再决定保留哪一份。

## 从源码运行与打包

需要 Windows 10 / 11 x64 和 [Node.js](https://nodejs.org/) 18 或更高版本。

```bat
git clone https://github.com/Chen-hash30/cloudmount.git
cd cloudmount
dev.bat          :: 安装依赖、下载 rclone，然后以开发模式启动（F12 打开开发者工具）
build.bat        :: 打包安装包，输出到 dist\CloudMount-Setup-<版本>.exe
npm test         :: 语法检查和单元测试，不需要先安装依赖
```

- `dev.bat` 和 `build.bat` 默认使用国内镜像。海外网络请先执行 `set USE_CN_MIRROR=0`；GitHub 下载较慢时可以设置 `set GH_PROXY=https://ghfast.top/`。
- 第三方组件 `rclone.exe` 和 `winfsp.msi` 不放在仓库里，脚本会自动下载到 `vendor\`，也可以按 [vendor/README.txt](vendor/README.txt) 手动下载。
- 代码结构、核心机制和二次开发指南见 [开发者文档](docs/ARCHITECTURE.md)。

## 常见问题

<details>
<summary><b>提示“未检测到 WinFsp”</b></summary>

点击界面顶部的“安装驱动”，或者到 [winfsp.dev](https://winfsp.dev/rel/) 下载安装。
</details>

<details>
<summary><b>服务器使用自签名证书，连接失败</b></summary>

在连接的“高级”选项中勾选“忽略证书错误”。请只对你信任的服务器这样做。
</details>

<details>
<summary><b>直连模式下 Word、记事本保存时提示权限不足</b></summary>

WebDAV、FTP、SFTP 都不支持修改文件的一部分，没有本地缓存时无法“打开 → 修改 → 保存”。切换为“即时同步”或“本地优先”即可。
</details>

<details>
<summary><b>别人在服务器上改了文件，盘符里看不到</b></summary>

目录有缓存（默认 1 分钟，慢速网络优化时 10 分钟）。可以在连接的菜单中点“刷新目录缓存”立即更新。
</details>

<details>
<summary><b>文件夹同步提示“删除保护”</b></summary>

本次同步要删除的文件超过了设定比例（默认 50%），或者某一侧看起来被整体清空了，例如移动硬盘没插好、远程目录被改名。请先检查原因；确认无误后在提示中点“仍然同步”。
</details>

<details>
<summary><b>打包时报 <code>Cannot create symbolic link</code> 或 <code>rcedit ... Unable to commit changes</code></b></summary>

`build.bat` 已经自动处理这两个问题。若仍出现：前者请用管理员身份运行或开启 Windows“开发者模式”；后者通常是杀毒软件锁定了刚生成的 exe，请把项目的 `dist` 文件夹加入杀毒软件的排除列表。
</details>

## 数据与隐私

- CloudMount **不收集任何使用数据**，除了你配置的服务器外不连接其他网络服务。只有在打包或开发时，脚本才会下载 rclone、WinFsp、Electron 等组件。
- 所有配置、统计和日志都保存在本机 `%APPDATA%\CloudMount\`。
- 密码使用 Windows DPAPI 加密，只有同一台电脑上的同一个 Windows 用户能解密；导出的连接配置不包含密码。
- 日志中可能包含文件名和服务器地址，提交 Issue 前请检查并去掉敏感信息。

## 已知局限

- 只支持 Windows 10 / 11 x64；界面目前只有简体中文。
- 文件修改后整个文件重新上传，不做块级差量。
- 多人同时编辑同一个挂载中的文件时没有锁，后上传的版本会覆盖先上传的版本（文件夹同步有冲突检测，挂载没有）。
- 服务器上的变化无法实时推送：挂载需要等目录缓存过期，文件夹同步需要等定时检查。
- 文件夹同步的流量不计入“流量统计”，但遵守连接的限速和配额。
- 如果 CloudMount 被强制结束，rclone 子进程可能残留，盘符也会保留。

更多设计取舍见 [开发者文档 · 已知限制](docs/ARCHITECTURE.md#12-已知限制与设计取舍)。

## 参与贡献

欢迎提交 Issue 和 Pull Request。开始之前请阅读 [贡献指南](CONTRIBUTING.md) 和 [行为准则](CODE_OF_CONDUCT.md)。发现安全问题请按 [安全策略](SECURITY.md) 私下报告，不要公开提交 Issue。

更新记录见 [CHANGELOG.md](CHANGELOG.md)。

## 协议与致谢

CloudMount 以 [MIT 协议](LICENSE) 开源。

CloudMount 依赖以下开源项目，详见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)：

| 组件 | 用途 | 协议 |
|---|---|---|
| [rclone](https://rclone.org/) | 远程存储引擎：协议、缓存、传输 | MIT |
| [WinFsp](https://winfsp.dev/) | Windows 用户态文件系统驱动 | GPLv3 + FLOSS 例外 |
| [Electron](https://www.electronjs.org/) | 桌面应用框架 | MIT |

> **关于 WinFsp**：安装包附带的是 WinFsp 官方发布的未修改版本。根据其 FLOSS 例外，以开源协议发布的项目可以随附 WinFsp。如果你基于本项目做**闭源**分发，需要向 WinFsp 作者获取商业授权，或改为让用户自行安装 WinFsp。具体以 [WinFsp 的授权条款](https://github.com/winfsp/winfsp/blob/master/License.txt) 为准。

## 作者

**橙子陈** · GitHub [@Chen-hash30](https://github.com/Chen-hash30)

如果 CloudMount 对你有帮助，欢迎点个 Star。
