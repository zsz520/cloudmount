'use strict';
// 下载打包所需的第三方组件：rclone.exe（MIT）与 WinFsp 安装包（GPLv3 + FLOSS 例外）
// 网络受限时可设置环境变量 GH_PROXY，例如：set GH_PROXY=https://ghfast.top/
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const VENDOR = path.join(__dirname, '..', 'vendor');
const GH_PROXY = process.env.GH_PROXY || '';
fs.mkdirSync(VENDOR, { recursive: true });

function get(url, { json = false, redirects = 8 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'CloudMount-Builder', Accept: json ? 'application/vnd.github+json' : '*/*' }, timeout: 60000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), { json, redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} ${url}`)); }
      const total = Number(res.headers['content-length'] || 0);
      const chunks = []; let got = 0, last = 0;
      res.on('data', (c) => {
        chunks.push(c); got += c.length;
        if (!json && total && Date.now() - last > 500) { last = Date.now(); process.stdout.write(`\r  下载中 ${(got / total * 100).toFixed(0)}%  `); }
      });
      res.on('end', () => {
        if (!json && total) process.stdout.write('\r  下载完成 100%   \n');
        const buf = Buffer.concat(chunks);
        if (json) { try { resolve(JSON.parse(buf.toString('utf8'))); } catch (e) { reject(e); } } else resolve(buf);
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时 ' + url)));
    req.on('error', reject);
  });
}

async function tryUrls(urls) {
  let lastErr;
  for (const u of urls) {
    try { console.log('  ->', u); return await get(u); } catch (e) { lastErr = e; console.log('  失败：', e.message); }
  }
  throw lastErr;
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { const r = findFile(p, name); if (r) return r; }
    else if (entry.name.toLowerCase() === name) return p;
  }
  return null;
}

async function fetchRclone() {
  const target = path.join(VENDOR, 'rclone.exe');
  if (fs.existsSync(target)) return console.log('[rclone] 已存在，跳过');
  console.log('[rclone] 下载挂载引擎…');
  const urls = ['https://downloads.rclone.org/rclone-current-windows-amd64.zip'];
  try {
    const rel = await get('https://api.github.com/repos/rclone/rclone/releases/latest', { json: true });
    const asset = (rel.assets || []).find(a => /windows-amd64\.zip$/i.test(a.name));
    if (asset) {
      if (GH_PROXY) urls.push(GH_PROXY.replace(/\/?$/, '/') + asset.browser_download_url);
      urls.push(asset.browser_download_url);
    }
  } catch (e) { console.log('  无法访问 GitHub API：', e.message); }
  const zipBuf = await tryUrls(urls);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-rclone-'));
  const zip = path.join(tmp, 'rclone.zip');
  fs.writeFileSync(zip, zipBuf);
  // 不能用 Expand-Archive：在 pwsh 下运行时 powershell.exe 会继承 PS7 的模块路径，加载到不兼容的版本后解压直接失败。
  // 也不能直接调 tar：PATH 里的 Git tar（GNU tar）不认 zip，且会把 C: 当远程主机。这里指定 Windows 自带的 bsdtar。
  const bsdtar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(bsdtar, ['-xf', zip, '-C', tmp], { stdio: 'inherit' });
  const exe = findFile(tmp, 'rclone.exe');
  if (!exe) throw new Error('压缩包中未找到 rclone.exe');
  fs.copyFileSync(exe, target);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('[rclone] 完成');
}

async function fetchWinfsp() {
  const target = path.join(VENDOR, 'winfsp.msi');
  if (fs.existsSync(target)) return console.log('[WinFsp] 已存在，跳过');
  console.log('[WinFsp] 获取最新稳定版…');
  const urls = [];
  try {
    const rel = await get('https://api.github.com/repos/winfsp/winfsp/releases/latest', { json: true });
    const asset = (rel.assets || []).find(a => /\.msi$/i.test(a.name));
    if (asset) { console.log('  最新版本：', rel.tag_name, asset.name); urls.push(asset.browser_download_url); }
  } catch (e) { console.log('  无法访问 GitHub API：', e.message); }
  urls.push('https://github.com/winfsp/winfsp/releases/download/v2.0/winfsp-2.0.23075.msi');
  const all = [];
  for (const u of urls) { if (GH_PROXY) all.push(GH_PROXY.replace(/\/?$/, '/') + u); all.push(u); }
  const buf = await tryUrls(all);
  fs.writeFileSync(target, buf);
  console.log('[WinFsp] 完成');
}

(async () => {
  try {
    await fetchRclone();
    await fetchWinfsp();
    console.log('\n依赖准备完毕。');
  } catch (e) {
    console.error('\n[错误] 依赖下载失败：', e.message);
    console.error('请参考 vendor/README.txt 手动下载 rclone.exe 与 winfsp.msi 放入 vendor 目录后重试。');
    process.exit(1);
  }
})();
