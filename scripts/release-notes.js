'use strict';
// 从 CHANGELOG.md / CHANGELOG.en.md 中取出当前版本的内容，生成 GitHub Release 说明（输出到标准输出）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function section(file) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  const start = text.indexOf(`## [${version}]`);
  if (start < 0) return '';
  const body = text.slice(text.indexOf('\n', start) + 1);
  const end = body.search(/^## \[|^\[[^\]]+\]: /m);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

const zh = section('CHANGELOG.md');
const en = section('CHANGELOG.en.md');
const out = [
  '## 更新内容',
  zh || `见 CHANGELOG.md`,
  '',
  '## What\'s changed',
  en || `See CHANGELOG.en.md`,
  '',
  '---',
  '下载 `CloudMount-Setup-' + version + '.exe` 安装（需要管理员权限，会自动安装 WinFsp 驱动）。安装包没有代码签名，Windows 可能提示“已保护你的电脑”，点击“更多信息 → 仍要运行”。可用 `SHA256SUMS.txt` 核对文件。',
  '',
  'Download and run `CloudMount-Setup-' + version + '.exe` (requires administrator rights; installs the WinFsp driver if needed). The installer is not code-signed, so SmartScreen may warn you — click "More info → Run anyway". Verify the download with `SHA256SUMS.txt`.',
];
const text = out.join('\n') + '\n';
// node scripts/release-notes.js [输出文件]，不带参数时输出到标准输出
if (process.argv[2]) fs.writeFileSync(process.argv[2], text, 'utf8'); else process.stdout.write(text);
