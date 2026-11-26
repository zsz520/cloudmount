# CloudMount developer documentation

> [简体中文](ARCHITECTURE.md) | English
>
> Version 1.4.1 · Windows 10/11 x64 · Electron 33 + rclone + WinFsp + plain HTML/CSS/JS
>
> This is a condensed English version. The [Chinese document](ARCHITECTURE.md) is the complete reference: it adds data-format examples, step-by-step extension guides (section 10), troubleshooting tips (section 11) and the full regression checklists (sections 13 and 16.9). See [CONTRIBUTING.en.md](../CONTRIBUTING.en.md) for how to contribute.

## Contents
1. [What it is](#what-it-is)
2. [Running and building](#running-and-building)
3. [Architecture](#architecture)
4. [Repository layout](#repository-layout)
5. [Core mechanisms](#core-mechanisms)
6. [Folder sync](#folder-sync)
7. [Data storage](#data-storage)
8. [IPC between the main process and the UI](#ipc-between-the-main-process-and-the-ui)
9. [UI structure](#ui-structure)
10. [Common changes](#common-changes)
11. [Known limitations](#known-limitations)

## What it is

CloudMount mounts directories on **WebDAV / FTP / FTPS / SFTP** servers as Windows drive letters and keeps local folders in sync with them. It doesn't implement a file system or network protocols itself; it combines two mature components and adds the product layer:

| Component | Role | License |
|---|---|---|
| **WinFsp** | User-mode file system driver that lets a normal program provide a drive letter | GPLv3 with FLOSS exception |
| **rclone** | Storage engine: connects to servers, reads and writes files, local cache (VFS), bandwidth limits, statistics | MIT |
| **CloudMount** | Connection management, mount process lifecycle, transfer modes, traffic meter, bandwidth scheduling, quotas, upload queue control, log diagnostics, folder sync, tray, installer | MIT |

Each mounted drive is a separate `rclone.exe mount` child process. CloudMount controls and samples it at run time through rclone's built-in HTTP remote-control API (RC).

## Running and building

```bat
dev.bat     :: npm install, download vendor\rclone.exe if missing, then electron .   (F12 opens DevTools)
build.bat   :: npm install → fetch-deps → prepare-wincodesign → electron-builder → dist\CloudMount-Setup-<version>.exe
npm test    :: syntax check of all JS files, unit tests, consistency checks (no npm install needed)
```

Both scripts default to download mirrors in China; `set USE_CN_MIRROR=0` uses the official servers. `GH_PROXY` can speed up GitHub downloads.

Build notes:
- `scripts/fetch-deps.js` downloads `vendor/rclone.exe` and `vendor/winfsp.msi` (skipped if present).
- `scripts/prepare-wincodesign.js` pre-extracts electron-builder's winCodeSign package while skipping its macOS symlinks, so building doesn't need administrator rights or Developer Mode.
- `scripts/after-pack.js` writes the exe icon and version info in a temporary copy with retries, instead of electron-builder's own rcedit step, because antivirus software often locks the freshly built exe.
- `build/installer.nsh` silently installs WinFsp if it is missing and leaves it in place on uninstall. It must stay UTF-8 with BOM and CRLF.

**Releases:** pushing a `v*` tag runs `.github/workflows/release.yml` on Windows: tests, build, SHA256 checksums, and a **draft** release whose notes come from both changelogs (`scripts/release-notes.js`). The tag must equal `package.json`'s `version`.

## Architecture

```
Renderer (sandboxed UI)          preload.js              Main process (Node.js)
 index.html                    contextBridge             main.js        windows, tray, IPC, event forwarding, quit flow
 app.js    views & actions  ── window.api.xxx() ──▶     store.js       connections & settings, validation, DPAPI
 sync.js   folder sync views ◀── pushed events ───      mountManager   mount process lifecycle, upload queue, log scanning
 charts.js canvas charts                                 traffic.js     sampling, statistics, quotas, bandwidth scheduling
 styles.css                                              bandwidth.js   schedule → rclone bandwidth string
                                                         rclone.js      rclone calls, env-based remotes, error translation
                                                         syncManager    folder sync engine (rclone rcd)
                                                         syncCore       pure sync logic: plan, filters, diff
                         │ spawn (one process per drive / per sync task)
                         ▼ HTTP RC API on 127.0.0.1, random port + random password
            rclone mount ──▶ WinFsp ──▶ Z:\            rclone rcd ──▶ operations/* for folder sync
```

Design principles:
1. **rclone does the heavy lifting** — protocols, caching and resumable transfers are rclone's job; CloudMount never touches file contents on mounted drives.
2. **One process per drive** — connections are isolated, each with its own RC port.
3. **Run-time control only through RC** — `core/bwlimit`, `core/stats`, `vfs/stats`, `vfs/queue`, `vfs/forget`, `operations/about`, `core/quit`.
4. **Secrets never touch disk** — passwords are DPAPI-encrypted at rest, passed through `rclone obscure` and injected via `RCLONE_CONFIG_<REMOTE>_*` environment variables. An empty isolated `rclone.conf` keeps the user's own rclone configuration out.
5. **No UI framework** — plain JS and hand-written canvas charts, no build step.

## Repository layout

```
src/main/      main process: main.js, preload.js, store.js, rclone.js, mountManager.js, traffic.js,
               bandwidth.js, syncManager.js, syncCore.js
src/renderer/  index.html, app.js (all views except sync), sync.js (folder sync views, loaded after app.js),
               charts.js, styles.css
src/assets/    window / notification icon, tray icon
build/         installer icons, installer.nsh
scripts/       test.js, release-notes.js, fetch-deps.js, prepare-wincodesign.js, after-pack.js
test/          *.test.js unit tests (run with plain Node, no Electron)
vendor/        rclone.exe, winfsp.msi (downloaded, not committed)
docs/          this documentation
.github/       issue / PR templates, CI and release workflows
```

## Core mechanisms

**Mounting** (`mountManager.mount`): check quota guard, WinFsp, rclone and the drive letter → obscure the password, pick a free port and random RC password → spawn `rclone mount` with the transfer-mode arguments, `--bwlimit`, `--cache-dir`, `--log-file`, `--rc` → poll until the drive letter appears (30 s timeout) → probe latency and capacity. Unexpected exits trigger reconnects with exponential back-off (up to 6 tries).

**Transfer modes** (`modeArgs`):
- *Local first* — `--vfs-cache-mode full`, `--vfs-write-back <delay>` (at least 1 s so pausing can intercept uploads).
- *Instant sync* — `--vfs-cache-mode writes`, write-back 1 s, short cache age.
- *Direct* — `--vfs-cache-mode off`.
All modes use a 10 s connect timeout, a 30 s idle timeout and 3 low-level retries so File Explorer doesn't hang for long; the slow network profile reduces read-ahead, lengthens the directory cache and lowers concurrency.

**Traffic meter** (`traffic.js`): samples `core/stats`, `vfs/queue` and `core/transferred` every second and classifies each transfer as upload or download by its source / destination file system; aggregates per hour and per day; checks quotas and applies scheduled bandwidth limits through `core/bwlimit`.

**Upload queue control**: pausing works by raising queue items' expiry (`vfs/queue-set-expiry`) in a 400 ms control loop; interrupting an in-flight upload requires a remount because rclone can't cancel a single upload.

**Log scanning** (`classifyLogLine`): reads new log lines every 2 s and maps known errors (direct mode can't modify, server refused, upload failed, no streaming support) to user-facing notifications, de-duplicated per file for 30 s.

## Folder sync

- A **task** syncs a local folder (L) with a target (R): a directory on a connection (`cm<id>:<connection path>/<sub-path>`) or another local folder.
- **Modes**: `two-way`, `mirror-r` / `mirror-l` (clone, deletes extras), `update-r` / `update-l` (never deletes).
- **Baseline** (`userData/sync/<id>.base.json`): size, mtime and optional checksum of both sides after the last successful sync. Each side is compared only with its own previous state, so servers that don't preserve modification times still work; cross-side comparison is used only when there is no baseline.
- **Engine**: one `rclone rcd` per task on demand (127.0.0.1, random port and password, credentials via environment variables), stopped after 3 idle minutes. File operations use `operations/list`, `stat`, `copyfile`, `movefile`, `deletefile`, `mkdir`, `rmdir` and `purge`; progress comes from `core/stats`; the connection's bandwidth limit is applied with `core/bwlimit`. At most two tasks run at once.
- **Run** (`SyncManager._execute`): quota guard → scan (fsinfo, parallel listings, optional local hashing with cache) → `syncCore.plan` → apply user overrides → delete protection → create folders (shallow first) → file operations (parallel) → remove folders (deep first) → save baseline and history → refresh mounted drives' directory cache.
- **Safety**: overwritten or deleted files are first moved to `.cloudmount/versions/<timestamp>/` on the same side (or, without versioning, local deletions go to the Recycle Bin); a run stops if the local folder is missing or if a previously synced target directory disappears; delete protection blocks runs that would delete ≥10 files and at least the configured share, or empty one side completely; paths differing only in case and file/folder type clashes are skipped.
- **Conflicts**: both modified, both new with different content, modified vs. deleted. Policies: `ask` (skip and list), `newer`, `local`, `target`, `keepBoth` (the target's version is renamed to a "conflict copy" and copied to both sides).
- **Auto-sync**: recursive `fs.watch` with a debounce (`delaySec`), ignoring paths the engine itself just wrote; periodic checks (`intervalMin`); optional sync on startup; global pause stored in `settings.syncAutoPaused`.
- **Diff**: both sides are read (remote files are copied to `%TEMP%\CloudMount-compare` and removed afterwards), decoded by `syncCore.decodeText` (UTF-8, UTF-8 BOM, UTF-16, GBK fallback) and diffed with a Myers line diff (`diffLines`, edit distance capped at 3000) rendered side by side; files over 4 MB are not diffed line by line.
- **Tests**: `test/syncCore.test.js` covers the planner, filters, delete protection and the diff algorithm (including randomised optimality checks).

## Data storage

Everything lives in `%APPDATA%\CloudMount\` (Electron's `userData`; the folder name follows `productName`).

| File | Contents |
|---|---|
| `connections.json` | Connections (passwords DPAPI-encrypted with an `enc:` prefix) |
| `settings.json` | Global settings (defaults in `store.js` `DEFAULT_SETTINGS`) |
| `traffic.json` | Daily / hourly traffic, quota alert state, quota overrides |
| `sync-jobs.json`, `sync\<id>.base.json`, `sync\<id>.history.json` | Sync tasks, baselines, last 40 runs |
| `rclone.conf` | Empty; isolates the user's own rclone configuration |
| `logs\<id>.log`, `logs\sync<id>.log` | rclone logs per connection / sync task (rotated at 8 MB) |
| `cache\` | rclone VFS cache (location configurable) |

## IPC between the main process and the UI

The renderer can only call the main process through `window.api` (defined in `preload.js`). Calls wrapped by `wrap()` return `{ ok, data, error, code }`. Channel groups: `connections:*`, `mount:*`, `uploads:*`, `drives:letters`, `traffic:*`, `transfers:get`, `logs:*`, `system:*`, `shell:*` (`shell:openUrl` accepts http/https only), `settings:*` (allow-listed keys) and `sync:*`. Pushed events: `mount:changed`, `mount:metrics`, `traffic:tick`, `app:toast`, `app:navigate`, `sync:changed`, `sync:progress`. The full table is in section 7 of the Chinese document.

**Rule:** the main process must validate every argument coming from the renderer.

## UI structure

`app.js` is a framework-free single-page app: utilities (`esc` for HTML escaping — use it for every dynamic string), global `state`, action functions `doXxx` that end with `afterChange()`, and a router `VIEWS` / `go(view, params)`. Each view function renders into `#view` and returns a controller with optional `update()`, `tick()`, `onSummary()`, `onMetrics()`, `syncUpdate()`, `syncProgress()` and `leave()`. `sync.js` registers the `sync` and `syncDetail` views. Event delegation uses `data-a`, `data-act` + `data-id`, `data-qa` and `data-sy` attributes. Styling is flat (1px borders, 4px corners) with light and dark themes defined by CSS variables at the top of `styles.css`.

## Common changes

- **New connection option**: `store.js` (`FIELDS`, `sanitize`, `validate`) → use it in `mountManager.js` → editor form and `collect()` in `app.js` → optionally allow it in `connections:patchRemount`.
- **New protocol**: `store.js` `PROTOCOLS` and validation → `rclone.js` `buildEnv` → `mountManager.js` `endpointOf` → `PROTO`, editor fields, `address()` and `hostOf()` in `app.js`.
- **New IPC call**: `ipcMain.handle('module:action', …)` in `main.js` (validate input) → expose it in `preload.js` → call `api.xxx()` in the UI. `npm test` checks that every channel used in `preload.js` has a handler.
- **New page**: a `data-view` button in `index.html` → a view function → register it in `VIEWS`.
- **New sync mode or conflict policy**: `syncCore` (`MODES` / `CONFLICTS`, `planFile`, `planDir`, `resolveConflict`) plus tests → labels in `sync.js`.

## Known limitations

- No block-level delta transfer; WebDAV / FTP can't modify part of a file.
- Direct mode can't edit existing files in place.
- Most WebDAV servers can't stream uploads, so direct-mode writes are staged and closing a file blocks until the upload finishes.
- A single in-flight upload can't be cancelled without remounting.
- Server-side changes appear after the directory cache expires (mounts) or at the next scheduled check (folder sync).
- No file locking on mounts; the last upload wins.
- If CloudMount is killed, rclone child processes may be orphaned (a Windows Job Object would fix this).
- Paused uploads are not persisted across restarts.
- Folder sync traffic is not counted by the traffic meter.
- Windows x64 only; the UI is Simplified Chinese only; the installer is not code-signed.
- Closed-source redistribution that bundles WinFsp requires a commercial WinFsp license.
