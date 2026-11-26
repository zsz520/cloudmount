'use strict';
// electron-builder afterPack 钩子：为 CloudMount.exe 写入图标与版本信息。
// 替代 electron-builder 自带的 rcedit 步骤（package.json 中 signAndEditExecutable=false），原因：
// 刚生成的 exe 常被杀毒软件（Windows Defender / 360 / 火绒等）扫描锁定，自带步骤会立即失败
// （Fatal error: Unable to commit changes）。这里先复制到临时目录修改，再带递增延迟重试写回。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { windowsHide: true, timeout: 60000 }, (err, stdout, stderr) => {
    if (err) reject(new Error((stderr || stdout || err.message).toString().trim()));
    else resolve();
  });
});

function findRcedit() {
  const cacheRoot = process.env.ELECTRON_BUILDER_CACHE
    || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache');
  const base = path.join(cacheRoot, 'winCodeSign');
  const candidates = [path.join(base, 'winCodeSign-2.6.0', 'rcedit-x64.exe')];
  try {
    for (const d of fs.readdirSync(base)) candidates.push(path.join(base, d, 'rcedit-x64.exe'));
  } catch { /* ignore */ }
  return candidates.find(p => fs.existsSync(p)) || null;
}

async function copyWithRetry(src, dst, tries = 10) {
  for (let i = 1; ; i++) {
    try { fs.copyFileSync(src, dst); return; }
    catch (e) { if (i >= tries) throw e; await sleep(1000 * i); }
  }
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const appInfo = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${appInfo.productFilename}.exe`);
  const projectDir = context.packager.projectDir || process.cwd();
  const icon = path.join(projectDir, 'build', 'icon.ico');
  const rcedit = findRcedit();
  if (!rcedit) {
    console.warn('  • [CloudMount] 未找到 rcedit-x64.exe，跳过写入图标和版本信息（请先运行 node scripts\\prepare-wincodesign.js）');
    return;
  }

  const v = String(appInfo.version).split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
  while (v.length < 3) v.push(0);
  const ver4 = [...v, 0].join('.');
  const args = [
    '--set-version-string', 'FileDescription', appInfo.productName,     // 任务管理器中显示的名称
    '--set-version-string', 'ProductName', appInfo.productName,
    '--set-version-string', 'CompanyName', appInfo.companyName || appInfo.productName,
    '--set-version-string', 'LegalCopyright', appInfo.copyright || '',
    '--set-version-string', 'InternalName', appInfo.productFilename,
    '--set-version-string', 'OriginalFilename', `${appInfo.productFilename}.exe`,
    '--set-file-version', ver4,
    '--set-product-version', ver4,
  ];
  if (fs.existsSync(icon)) args.push('--set-icon', icon);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmount-rcedit-'));
  const tmpExe = path.join(tmpDir, 'app.exe');
  const MAX = 8;
  let lastErr = null;
  try {
    for (let attempt = 1; attempt <= MAX; attempt++) {
      try {
        await copyWithRetry(exe, tmpExe);
        await run(rcedit, [tmpExe, ...args]);
        await copyWithRetry(tmpExe, exe);
        console.log(`  • [CloudMount] 已写入图标与版本信息 ${ver4}${attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}`);
        return;
      } catch (e) {
        lastErr = e;
        console.log(`  • [CloudMount] 写入图标与版本信息失败（${e.message}），${attempt < MAX ? `${attempt * 2} 秒后重试…` : '已放弃'}`);
        if (attempt < MAX) await sleep(attempt * 2000);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.warn('');
  console.warn('  ⚠ [CloudMount] 多次尝试仍无法写入 exe 的图标与版本信息，安装包会继续生成，但程序图标将是 Electron 默认图标。');
  console.warn('    常见原因是杀毒软件锁定了文件：请把本项目的 dist 文件夹加入杀毒软件的信任 / 排除列表后重新打包。');
  console.warn('    详细错误：' + (lastErr && lastErr.message));
  console.warn('');
};
