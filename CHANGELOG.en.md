# Changelog

[简体中文](CHANGELOG.md) | English

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/). 1.4.2 is the first public release; earlier versions were not published on GitHub.

## [Unreleased]

## [1.4.2] - 2026-11-26

### Fixed
- The build failed to extract the downloaded rclone archive: extraction now uses the bundled Windows `bsdtar` instead of PowerShell `Expand-Archive`, which fails under pwsh because an incompatible module version gets loaded.

## [1.4.1] - 2026-11-26

First open-source release.

### Added
- Open-sourced under the MIT License, with READMEs in Chinese and English, contributing guides, developer documentation, a code of conduct and a security policy.
- Settings → About: shows the version, license and author, with links to the author's GitHub profile, the source code and the issue tracker.
- `npm test`: syntax check of every JS file plus unit tests (folder sync, bandwidth schedules); no dependencies required.
- GitHub issue / PR templates; tests on every push; pushing a `v*` tag builds the installer, generates SHA256 checksums and creates a draft release.
- The installer now includes `LICENSE.txt`, and `THIRD_PARTY_NOTICES.txt` contains the full license text (or where to find it) for rclone, WinFsp and Electron.

### Changed
- `dev.bat`, like `build.bat`, honours `set USE_CN_MIRROR=0` to use the official download servers.
- The developer documentation moved to `docs/ARCHITECTURE.md` and now covers folder sync data files and IPC calls.

### Security
- The UI can only open http / https links in the system browser; any other scheme is refused.

## [1.4.0] - 2026-11-25

### Added
- **Folder sync**: keep a local folder in sync with a directory on a remote connection or with another local folder, without mounting a drive.
  - Five modes: two-way sync, clone to target / clone to local (mirror), back up to target / download to local (never deletes).
  - Optional per-task auto-sync: real-time watching of the local folder, scheduled remote checks, sync at startup; pause all auto-sync from the tray.
  - Compare: preview every difference and action before syncing, change actions individually or in bulk, or sync a single file.
  - Diff viewer: side-by-side text diff, in-line highlights, F7 navigation, ignore whitespace and case, encoding and line-ending detection; MD5 comparison; external diff tools.
  - Conflict handling: let me decide / newer wins / local wins / target wins / keep both.
  - Comparison method (modification time + size, or MD5 / SHA1 checksums), exclude rules, size limit, concurrency.
  - Version history, delete protection, missing-directory protection, case-conflict detection.
  - Sync history with per-file details, engine logs, completion / error notifications; mounted drives refresh their directory cache after a sync changes remote files.

## [1.3.0]

### Added
- Upload queue control: pause / resume (all or per file), upload now, interrupt running uploads; pause all uploads from the tray.
- Slow network profile (less read-ahead, longer directory cache, fewer parallel transfers).
- Detection of servers that can't stream uploads in direct mode, with a warning.
- The mount command is written to the log; DevTools in development mode; developer documentation.

### Changed
- Network timeout changed to a 30-second idle timeout, so File Explorer hangs far less.

## [1.2.1]

### Fixed
- The exe icon and version info are now written in an afterPack hook, avoiding failures when antivirus software locks the file.

## [1.2.0]

### Added
- Three transfer modes: local first / instant sync / direct; adjustable upload delay.
- Save failures are recognised from the log and reported in a notification.

### Changed
- Upload vs. download is now determined from each transfer's source and destination, accurate in all modes.

## [1.1.x]

### Fixed
- winCodeSign symbolic-link permission error during packaging; garbled Chinese output in build.bat.

## [1.1.0]

### Added
- Flat UI redesign; traffic meter (live, history, per connection, CSV export); bandwidth limits (with schedules); monthly quotas.
- Latency and remote capacity; transfer queue; log viewer; connection import / export.

## [1.0.0]

### Added
- WebDAV, FTP, FTPS and SFTP; mounting as local drive letters; VFS cache; system tray; encrypted password storage; NSIS installer; automatic WinFsp installation.

[Unreleased]: https://github.com/Chen-hash30/cloudmount/compare/v1.4.1...HEAD
[1.4.1]: https://github.com/Chen-hash30/cloudmount/releases/tag/v1.4.1
