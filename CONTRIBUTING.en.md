# Contributing

[简体中文](CONTRIBUTING.md) | English

Thank you for helping improve CloudMount! Issues, documentation fixes, bug fixes and new features are all welcome. By taking part you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Opening an issue

- **Bugs**: use the "Bug report" template and include the CloudMount version (Settings → About), Windows version, protocol and server type, transfer mode, and the steps to reproduce. Attach the relevant log if you can (connection details → Logs, or Settings → About → open log folder).
- **Check logs before posting**: they may contain file names, server addresses and user names, so remove anything sensitive. CloudMount never writes passwords to logs.
- **Feature requests**: use the "Feature request" template. Describing your use case and the problem you want solved helps more than describing an implementation.
- **Security issues**: please don't open a public issue; report them privately as described in [SECURITY.md](SECURITY.md).

## Development setup

- Windows 10 / 11 x64 (mounting depends on WinFsp, so CloudMount only runs on Windows)
- Node.js 18 or later
- A test server helps. For example, serve a local folder over WebDAV with rclone:
  ```bat
  vendor\rclone.exe serve webdav D:\cm-test --addr 127.0.0.1:8080 --user test --pass test
  ```
  then add a connection in CloudMount with the address `http://127.0.0.1:8080/`.

```bat
git clone https://github.com/Chen-hash30/cloudmount.git
cd cloudmount
set USE_CN_MIRROR=0   :: use official download servers (the scripts default to mirrors in China)
dev.bat               :: install dependencies and start in development mode; F12 opens DevTools
npm test              :: syntax check + unit tests
```

The [developer documentation](docs/ARCHITECTURE.en.md) explains the code structure and what each module does. The full Chinese version ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)) has step-by-step guides for common changes (new connection options, protocols, IPC calls, pages) in section 10.

## Pull requests

1. Fork the repository and create a branch from `main`, e.g. `fix/webdav-timeout` or `feat/s3`.
2. Keep each PR focused on one change. For larger changes, please open an issue to discuss the approach first.
3. Run `npm test` and test the affected features manually against a real server. The full pre-release checklist is in sections 13 and 16.9 of the developer documentation.
4. For user-visible changes, add a line under `[Unreleased]` / `[未发布]` in both `CHANGELOG.en.md` and `CHANGELOG.md`. If you can't write Chinese, add the English line and mention it in the PR; a maintainer will translate it.
5. If you change a feature or its behaviour, update the README and developer documentation too.
6. Fill in the PR template, including how you tested.

Commit messages may use a short prefix: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `build:`. English or Chinese is fine.

## Code conventions

- **No front-end frameworks and no build step.** The UI is plain HTML / CSS / JS; reload to see your changes.
- **Security boundaries**:
  - Keep the renderer sandboxed with `contextIsolation`, never enable `nodeIntegration`, never load remote resources.
  - The main process must validate every IPC argument (allow-lists, types, no `..` in paths).
  - Every piece of dynamic text inserted into HTML must go through `esc()`.
  - Passwords reach rclone only through environment variables — never files, logs or command-line arguments.
  - rclone's RC API listens on `127.0.0.1` only and always requires a random password.
- **UI style**: flat (no gradients or shadows, 1px borders, 4px corners); use the CSS variables in `styles.css` and check both light and dark themes.
- **UI text** is currently Simplified Chinese. Make it clear what the user can do; error messages should give the cause and a fix. Help with internationalisation is welcome — please open an issue to agree on an approach first.
- **Put pure logic in testable modules** (such as `syncCore.js` and `bandwidth.js`) and add `*.test.js` files under `test/`. Tests run directly with Node, without Electron, and exit with a non-zero status on failure.
- Two-space indentation, single quotes and semicolons, matching the existing code. `.bat` and `.nsh` files must use CRLF line endings, and `installer.nsh` must be saved as UTF-8 with BOM.

## Third-party components

- Please discuss new dependencies first. They must use an MIT-compatible open-source license and be listed in `THIRD_PARTY_NOTICES.txt`.
- Never commit binaries such as `rclone.exe` or `winfsp.msi`; `scripts/fetch-deps.js` downloads them.

## Releasing (maintainers)

1. Update `version` in `package.json` and move the `[Unreleased]` entries in both changelogs under a new heading (format: `## [1.4.2] - 2026-12-01`).
2. Once `npm test` passes, commit, tag and push: `git tag v1.4.2 && git push origin v1.4.2`.
3. GitHub Actions builds the installer and creates a draft release. Try the installer on a clean Windows machine before publishing.

## License

Contributions are released under the project's [MIT License](LICENSE).
