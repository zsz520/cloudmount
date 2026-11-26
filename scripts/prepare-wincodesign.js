'use strict';
// 预先解压 electron-builder 所需的 winCodeSign 工具包（内含 rcedit，用于写入 exe 图标与版本信息）。
// 原因：该压缩包里有两个 macOS 符号链接，普通 Windows 账户没有“创建符号链接”权限，
// electron-builder 自带的解压会因此失败。这里解压时跳过 darwin 目录（Windows 打包用不到），
// 并放到 electron-builder 的缓存位置，之后打包会直接使用缓存，无需管理员权限或开发者模式。
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NAME = 'winCodeSign-2.6.0';
const cacheRoot = process.env.ELECTRON_BUILDER_CACHE
  || path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache');
const baseDir = path.join(cacheRoot, 'winCodeSign');
const finalDir = path.join(baseDir, NAME);
const marker = path.join(finalDir, 'rcedit-x64.exe');

function get(url, redirects = 8) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'CloudMount-Builder' }, timeout: 60000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

(async () => {
  if (fs.existsSync(marker)) { console.log(`[winCodeSign] 已就绪：${finalDir}`); return; }
  fs.mkdirSync(baseDir, { recursive: true });

  const mirror = (process.env.ELECTRON_BUILDER_BINARIES_MIRROR || '').replace(/\/?$/, '/');
  const urls = [
    mirror && mirror !== '/' ? `${mirror}${NAME}/${NAME}.7z` : null,
    `https://npmmirror.com/mirrors/electron-builder-binaries/${NAME}/${NAME}.7z`,
    `https://github.com/electron-userland/electron-builder-binaries/releases/download/${NAME}/${NAME}.7z`,
  ].filter(Boolean);

  let buf = null;
  for (const u of [...new Set(urls)]) {
    try { console.log('[winCodeSign] 下载', u); buf = await get(u); if (buf.length > 1024 * 1024) break; buf = null; }
    catch (e) { console.log('  失败：', e.message); }
  }
  if (!buf) throw new Error('无法下载 winCodeSign');

  const archive = path.join(baseDir, `${NAME}.download.7z`);
  const tmpDir = path.join(baseDir, `${NAME}.tmp`);
  fs.writeFileSync(archive, buf);
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const sevenZip = require('7zip-bin').path7za;
  try {
    // -xr!darwin：跳过 macOS 文件（含符号链接）
    execFileSync(sevenZip, ['x', archive, `-o${tmpDir}`, '-y', '-bd', '-xr!darwin'], { stdio: ['ignore', 'ignore', 'inherit'] });
  } catch (e) {
    // 7-Zip 返回 2 表示部分文件出错；只要 Windows 所需文件完整即可
    if (!fs.existsSync(path.join(tmpDir, 'rcedit-x64.exe'))) throw new Error('解压失败：' + e.message);
  }
  if (!fs.existsSync(path.join(tmpDir, 'rcedit-x64.exe'))) throw new Error('解压结果不完整，缺少 rcedit-x64.exe');

  fs.rmSync(finalDir, { recursive: true, force: true });
  fs.renameSync(tmpDir, finalDir);
  fs.rmSync(archive, { force: true });
  console.log(`[winCodeSign] 完成：${finalDir}`);
})().catch((e) => {
  console.error('[winCodeSign] 预处理失败：', e.message);
  console.error('可改用以下任一方式后重新打包：① 以管理员身份运行 build.bat；② 开启 Windows“开发者模式”（设置 → 系统 → 开发者选项）。');
  process.exit(1);
});
