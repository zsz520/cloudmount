# 参与贡献

简体中文 | [English](CONTRIBUTING.en.md)

感谢你愿意改进 CloudMount！提交 Issue、改进文档、修复 Bug、增加功能都非常欢迎。参与本项目即表示你同意遵守 [行为准则](CODE_OF_CONDUCT.md)。

## 提交 Issue

- **Bug**：请使用 “Bug 报告” 模板，写清 CloudMount 版本（设置 → 关于）、Windows 版本、协议和服务器类型、传输模式、复现步骤。尽量附上相关日志（连接详情 → 日志，或“设置 → 关于 → 打开日志目录”）。
- **提交日志前请检查**：日志里可能有文件名、服务器地址和用户名，请先删去敏感信息。CloudMount 不会把密码写进日志。
- **功能建议**：请使用 “功能建议” 模板，说明使用场景和想解决的问题，比直接描述实现方式更有帮助。
- **安全问题**：请不要公开提交，按 [SECURITY.md](SECURITY.md) 私下报告。

## 开发环境

- Windows 10 / 11 x64（挂载依赖 WinFsp，只能在 Windows 上运行）
- Node.js 18 或更高版本
- 建议准备一台测试服务器，例如用 rclone 在本机起一个 WebDAV 服务：
  ```bat
  vendor\rclone.exe serve webdav D:\cm-test --addr 127.0.0.1:8080 --user test --pass test
  ```
  然后在 CloudMount 中新建连接，地址填 `http://127.0.0.1:8080/`。

```bat
git clone https://github.com/Chen-hash30/cloudmount.git
cd cloudmount
dev.bat        :: 安装依赖并以开发模式启动，F12 打开开发者工具
npm test       :: 语法检查 + 单元测试
```

海外网络请先执行 `set USE_CN_MIRROR=0`。代码结构和各模块的职责见 [开发者文档](docs/ARCHITECTURE.md)，第 10 节是常见改动（新增配置项、协议、接口、页面）的步骤。

## 提交 Pull Request

1. Fork 仓库，从 `main` 新建分支，例如 `fix/webdav-timeout`、`feat/s3`。
2. 一个 PR 只做一件事；改动较大时，建议先开 Issue 讨论方案。
3. 提交前运行 `npm test`，并在真实服务器上手动验证改动涉及的功能。发版前的完整回归清单见开发者文档第 13 节和 16.9 节。
4. 用户能感知到的变化，请在 `CHANGELOG.md` 和 `CHANGELOG.en.md` 的 `[未发布]` / `[Unreleased]` 下各写一行。
5. 改了功能或行为时，同步更新 README 和开发者文档中对应的说明。
6. 按 PR 模板填写说明和测试情况。

提交说明建议使用简短的前缀：`feat:` 新功能、`fix:` 修复、`docs:` 文档、`refactor:` 重构、`test:` 测试、`build:` 构建。中英文都可以。

## 代码约定

- **不引入前端框架和构建步骤**。界面是原生 HTML / CSS / JS，改完刷新即可看到效果。
- **安全边界**：
  - 渲染进程保持 `sandbox`、`contextIsolation`，不开启 `nodeIntegration`，不加载远程资源。
  - 主进程必须校验 IPC 传来的所有参数（白名单、类型、路径中不能有 `..`）。
  - 所有插入 HTML 的动态文本都必须经过 `esc()`。
  - 密码只通过环境变量传给 rclone，不写入文件、日志或命令行参数。
  - rclone 的 RC 接口只监听 `127.0.0.1`，必须带随机口令。
- **界面风格**：扁平化（无渐变、无阴影、1px 描边、4px 圆角），颜色使用 `styles.css` 中的 CSS 变量，同时检查浅色和深色主题。
- **界面文字**：目前为简体中文。新增文字请写清楚用户能做什么，报错信息说明原因和解决办法。
- **纯逻辑优先放进可测试的模块**（例如 `syncCore.js`、`bandwidth.js`），并在 `test/` 下补充 `*.test.js`。测试文件直接用 Node 运行，不依赖 Electron，失败时以非零状态退出即可。
- 缩进 2 个空格，使用单引号和分号，与现有代码保持一致。`.bat` 和 `.nsh` 文件必须是 CRLF 换行，`installer.nsh` 必须保存为 UTF-8 BOM。

## 第三方组件

- 新增依赖前请先讨论。依赖必须是与 MIT 兼容的开源协议，并在 `THIRD_PARTY_NOTICES.txt` 中登记。
- `rclone.exe`、`winfsp.msi` 等二进制文件不要提交到仓库，由 `scripts/fetch-deps.js` 下载。

## 发布（维护者）

1. 更新 `package.json` 的 `version`，把 CHANGELOG 中 `[未发布]` 的内容移到新版本标题下（格式：`## [1.4.2] - 2026-12-01`）。
2. `npm test` 通过后提交，然后打标签并推送：`git tag v1.4.2 && git push origin v1.4.2`。
3. GitHub Actions 会自动打包并创建 Release 草稿。下载安装包在干净的 Windows 上试装，确认无误后发布。

## 协议

你提交的贡献将以本项目的 [MIT 协议](LICENSE) 发布。
