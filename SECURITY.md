# 安全策略 / Security Policy

简体中文 | [English](#english)

## 支持的版本

只有最新发布的版本会收到安全修复。

| 版本 | 是否支持 |
|---|---|
| 1.4.x（最新） | ✅ |
| 更早的版本 | ❌ |

## 报告漏洞

**请不要通过公开的 Issue 报告安全问题。**

请使用 GitHub 的私密漏洞报告功能：打开仓库的 [Security → Report a vulnerability](https://github.com/Chen-hash30/cloudmount/security/advisories/new)。请尽量提供：

- 受影响的版本和 Windows 版本
- 问题描述和可能造成的影响
- 复现步骤或概念验证（请不要在其中包含真实的密码或服务器地址）

维护者会尽快确认收到并评估。修复发布后，会在 Release 说明中致谢报告人（如果你愿意）。

## 重点关注的范围

- 已保存密码的泄露（DPAPI 加密存储、通过环境变量传给 rclone）
- rclone RC 接口（应只监听 `127.0.0.1` 且需要随机口令）被其他程序或网页访问
- 渲染进程通过 IPC 读写任意文件、启动任意程序，或打开非 http(s) 链接
- 文件夹同步删除或覆盖了同步目录以外的文件（路径穿越）
- 远程服务器返回的内容导致界面执行脚本（XSS）

使用“忽略证书错误”选项、在不可信的电脑上运行等用户主动选择的风险不在此列。

---

<a id="english"></a>

## Supported versions

Only the latest release receives security fixes.

| Version | Supported |
|---|---|
| 1.4.x (latest) | ✅ |
| Older | ❌ |

## Reporting a vulnerability

**Please do not report security issues in public issues.**

Use GitHub's private vulnerability reporting: open [Security → Report a vulnerability](https://github.com/Chen-hash30/cloudmount/security/advisories/new) in the repository. Please include where possible:

- The affected CloudMount version and Windows version
- A description of the issue and its potential impact
- Steps to reproduce or a proof of concept (without real passwords or server addresses)

The maintainer will acknowledge and assess the report as soon as possible. Once a fix is released, reporters are credited in the release notes if they wish.

## Areas of particular interest

- Disclosure of stored passwords (DPAPI-encrypted storage, passed to rclone via environment variables)
- Access to the rclone RC API (which must listen only on `127.0.0.1` and require a random password) by other programs or web pages
- The renderer reading or writing arbitrary files, launching programs, or opening non-http(s) links through IPC
- Folder sync deleting or overwriting files outside the synced directories (path traversal)
- Content returned by a remote server causing script execution in the UI (XSS)

Risks the user explicitly opts into — such as the "ignore certificate errors" option or running on an untrusted computer — are out of scope.
