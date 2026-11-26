<div align="center">

<img src="build/icon.png" width="96" alt="CloudMount">

# CloudMount

**Mount WebDAV / FTP / FTPS / SFTP servers as local Windows drives, and keep local folders in sync with them.**

[简体中文](README.md) | English

[![CI](https://github.com/Chen-hash30/cloudmount/actions/workflows/ci.yml/badge.svg)](https://github.com/Chen-hash30/cloudmount/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Chen-hash30/cloudmount?include_prereleases)](https://github.com/Chen-hash30/cloudmount/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078d4)

</div>

Once mounted, a remote directory shows up in File Explorer as an ordinary drive letter (for example `Z:`), and any program — Office, Photoshop, media players — can open and save files on it as if it were a local disk. CloudMount is built on the proven [rclone](https://rclone.org/) and [WinFsp](https://winfsp.dev/), and adds a graphical interface, transfer control, traffic statistics, bandwidth limits, quotas and folder sync on top of them.

> **Note:** the user interface is currently available in Simplified Chinese only. Contributions of translations are welcome (see [CONTRIBUTING.en.md](CONTRIBUTING.en.md)).

<!-- Screenshot: put images in docs/images/ before publishing, then uncomment the line below
![CloudMount overview](docs/images/overview.png)
-->

## Contents
- [Features](#features)
- [Download and install](#download-and-install)
- [Getting started](#getting-started)
- [Run and build from source](#run-and-build-from-source)
- [FAQ](#faq)
- [Data and privacy](#data-and-privacy)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License and credits](#license-and-credits)
- [Author](#author)

## Features

### Mounting
- WebDAV (Nextcloud, ownCloud, Synology, QNAP, Jianguoyun, Alist and others), FTP, FTPS (explicit / implicit TLS) and SFTP (password or SSH key)
- Choose any drive letter from D to Z; letters already in use are skipped automatically. Mounts appear as local disks by default, or optionally as network drives
- Three transfer modes, set per connection and switchable while mounted:
  - **Local first** (recommended): full read/write cache with background upload and an adjustable upload delay (immediate, 2 s … 5 min)
  - **Instant sync**: reads go straight to the network; only files being edited are cached temporarily and uploaded as soon as they are closed
  - **Direct**: no local cache at all; every read and write goes over the network (editing existing files in place is not supported)
- Upload queue control: pause / resume (everything or a single file), upload now, interrupt running uploads; warns about pending uploads before unmounting
- Anti-freeze measures: shorter idle timeouts and an optional "slow network" profile (less read-ahead, longer directory cache, fewer parallel transfers)
- Recognises why a save failed (direct mode can't modify files, server refused, upload failed…) and shows a notification with a fix
- Automatic reconnect, mount on startup, start with Windows (runs in the tray)

### Folder sync
- Keep a local folder in sync with **a directory on a remote connection** or with **another local folder** (another disk, a USB drive, a network share). No mounted drive needed
- Five modes: **two-way sync**, **clone to target / clone to local** (mirror, removes extra files), **back up to target / download to local** (adds and updates, never deletes)
- **Auto-sync is optional, per task**: watch the local folder in real time, check the remote side on a schedule, sync at startup. Pause all auto-sync from the tray in one click
- **Compare first**: preview every difference and the action that will be taken; change actions one by one or in bulk before running, or sync a single file
- **Diff viewer**: side-by-side text diff with in-line highlights, previous / next change (F7), ignore whitespace and case, automatic UTF-8 / GBK / UTF-16 detection. Binary or large files can be compared by MD5, and external tools such as WinMerge or Beyond Compare can be launched
- **Conflict handling**: let me decide / newer wins / local wins / target wins / keep both (saved as a "conflict copy")
- **Safety**: old versions are kept before anything is overwritten or deleted (`.cloudmount\versions`); syncing pauses for confirmation when too many files would be deleted; syncing stops if the local folder or remote directory can't be reached

### Traffic, bandwidth limits and quotas
- Samples every second with separate upload and download figures; live chart, hourly / daily history (today, 7 days, 30 days, 12 months), CSV export
- Per-connection upload and download limits that apply immediately; time-of-day and day-of-week schedules (including across midnight)
- Monthly traffic quota with notifications at 80% and 100%, optionally unmounting when the limit is reached

### Monitoring and management
- Latency, remote capacity, cache usage, upload queue, transfer list and a log viewer with filters by connection, level and keyword
- Import / export connections (exports never contain passwords), duplicate connections
- Passwords are encrypted with Windows DPAPI and passed to rclone through environment variables, never on the command line
- Light and dark themes follow the system setting

## Download and install

1. Download the latest `CloudMount-Setup-<version>.exe` from [Releases](https://github.com/Chen-hash30/cloudmount/releases).
2. Run the installer. It installs the WinFsp file system driver if it isn't already present, so it needs administrator rights.
3. The installer is **not code-signed** yet, so Windows SmartScreen may show "Windows protected your PC". Click "More info → Run anyway". You can verify the download against the `SHA256SUMS.txt` attached to each release.

Requirements: Windows 10 / 11 x64.

## Getting started

**Mount a server**
1. Open CloudMount, click 新建连接 (New connection), choose the protocol, and enter the server address, user name and password.
2. Click 测试连接 (Test connection), then save.
3. Click 挂载 (Mount). The drive letter appears in File Explorer.

**Sync a folder**
1. Go to 文件夹同步 (Folder sync) and click 新建同步任务 (New sync task).
2. Choose the local folder, the connection and remote directory (or another local folder) to sync with, and the sync mode.
3. Click 保存并比对 (Save and compare), review the planned changes, then click 执行同步 (Run sync). From then on you can sync manually or turn on 自动同步 (Auto-sync).

> On the first sync, files that exist on both sides with different content are listed as conflicts and are never overwritten automatically. Open one in the comparison list to see the diff and decide which version to keep.

## Run and build from source

You need Windows 10 / 11 x64 and [Node.js](https://nodejs.org/) 18 or later.

```bat
git clone https://github.com/Chen-hash30/cloudmount.git
cd cloudmount
set USE_CN_MIRROR=0   :: use the official npm / Electron download servers (the scripts default to mirrors in China)
dev.bat               :: install dependencies, download rclone, start in development mode (F12 opens DevTools)
build.bat             :: build the installer into dist\CloudMount-Setup-<version>.exe
npm test              :: syntax check and unit tests; no dependencies needed
```

- `rclone.exe` and `winfsp.msi` are not stored in the repository. The scripts download them into `vendor\`; see [vendor/README.txt](vendor/README.txt) to download them manually.
- Code structure, core mechanisms and an extension guide are in the [developer documentation](docs/ARCHITECTURE.en.md).

## FAQ

<details>
<summary><b>"WinFsp not detected"</b></summary>

Click 安装驱动 (Install driver) at the top of the window, or download it from [winfsp.dev](https://winfsp.dev/rel/).
</details>

<details>
<summary><b>The server uses a self-signed certificate and connecting fails</b></summary>

Tick 忽略证书错误 (Ignore certificate errors) in the connection's 高级 (Advanced) tab. Only do this for servers you trust.
</details>

<details>
<summary><b>In direct mode, Word or Notepad says permission denied when saving</b></summary>

WebDAV, FTP and SFTP can't modify part of a file, so without a local cache a file can't be opened, edited and saved in place. Switch the connection to instant sync or local first.
</details>

<details>
<summary><b>Someone changed a file on the server, but the drive doesn't show it</b></summary>

Directory listings are cached (1 minute by default, 10 minutes with the slow network profile). Use 刷新目录缓存 (Refresh directory cache) in the connection's menu to update immediately.
</details>

<details>
<summary><b>Folder sync stopped with "delete protection"</b></summary>

The sync would delete more files than the configured share (50% by default), or one side looks completely empty — for example a USB drive that isn't plugged in, or a renamed remote directory. Check the cause first; if everything is as expected, click 仍然同步 (Sync anyway).
</details>

<details>
<summary><b>Build fails with <code>Cannot create symbolic link</code> or <code>rcedit ... Unable to commit changes</code></b></summary>

`build.bat` already works around both. If they still occur: for the first, run it as administrator or enable Windows Developer Mode; the second usually means antivirus software has locked the freshly built exe, so add the project's `dist` folder to its exclusions.
</details>

## Data and privacy

- CloudMount **collects no usage data** and contacts no network services other than the servers you configure. Only the development and build scripts download components such as rclone, WinFsp and Electron.
- All settings, statistics and logs are stored locally in `%APPDATA%\CloudMount\`.
- Passwords are encrypted with Windows DPAPI and can only be decrypted by the same Windows user on the same computer. Exported connection files contain no passwords.
- Logs may contain file names and server addresses. Please review them and remove anything sensitive before attaching them to an issue.

## Known limitations

- Windows 10 / 11 x64 only; the interface is in Simplified Chinese only.
- A modified file is re-uploaded in full; there is no block-level delta transfer.
- Mounted drives have no file locking: when several people edit the same file, the last upload wins. (Folder sync detects conflicts; mounting does not.)
- Server-side changes are not pushed: mounts pick them up when the directory cache expires, folder sync at the next scheduled check.
- Folder sync traffic is not counted in the traffic statistics, although it does respect each connection's bandwidth limits and quota.
- If CloudMount is killed, rclone child processes and their drive letters may be left behind.

More design trade-offs are described in the [developer documentation](docs/ARCHITECTURE.en.md#known-limitations).

## Contributing

Issues and pull requests are welcome. Please read the [contributing guide](CONTRIBUTING.en.md) and the [code of conduct](CODE_OF_CONDUCT.md) first. Report security issues privately as described in the [security policy](SECURITY.md) rather than in a public issue.

See [CHANGELOG.en.md](CHANGELOG.en.md) for release notes.

## License and credits

CloudMount is released under the [MIT License](LICENSE).

It depends on the following open-source projects; see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt):

| Component | Purpose | License |
|---|---|---|
| [rclone](https://rclone.org/) | Remote storage engine: protocols, caching, transfers | MIT |
| [WinFsp](https://winfsp.dev/) | User-mode file system driver for Windows | GPLv3 with FLOSS exception |
| [Electron](https://www.electronjs.org/) | Desktop application framework | MIT |

> **About WinFsp:** the installer ships the unmodified official WinFsp release. Under its FLOSS exception, projects released under an approved open-source license may distribute WinFsp with them. If you build a **closed-source** product from this project, you need a commercial license from the WinFsp author, or you must let users install WinFsp themselves. The [WinFsp license terms](https://github.com/winfsp/winfsp/blob/master/License.txt) are authoritative.

## Author

**橙子陈 (Orange Chen)** · GitHub [@Chen-hash30](https://github.com/Chen-hash30)

If CloudMount is useful to you, a star is appreciated.
