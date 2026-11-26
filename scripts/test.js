'use strict';
// npm test：不需要先安装依赖（不加载 Electron）
//   1. 对 src / scripts / test 下全部 .js 文件做语法检查（node --check）
//   2. 逐个运行 test/*.test.js
//   3. 检查版本号与更新记录、页面引用的脚本是否存在
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
let failed = 0;
const fail = (msg) => { failed++; console.log(`  ✗ ${msg}`); };

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

console.log('[1/3] 语法检查');
const files = ['src', 'scripts', 'test'].flatMap(d => (fs.existsSync(path.join(ROOT, d)) ? walk(path.join(ROOT, d)) : []));
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) fail(`${rel(f)}\n${(r.stderr || '').trim()}`);
}
console.log(`  ${files.length} 个文件`);

console.log('[2/3] 单元测试');
const tests = files.filter(f => f.endsWith('.test.js')).sort();
for (const f of tests) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [f], { encoding: 'utf8', cwd: ROOT });
  if (r.status === 0) console.log(`  ✓ ${rel(f)}（${Date.now() - t0} ms）`);
  else fail(`${rel(f)}\n${((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-25).join('\n')}`);
}

console.log('[3/3] 一致性检查');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
for (const name of ['CHANGELOG.md', 'CHANGELOG.en.md']) {
  const p = path.join(ROOT, name);
  if (!fs.existsSync(p)) { fail(`缺少 ${name}`); continue; }
  if (!fs.readFileSync(p, 'utf8').includes(`## [${pkg.version}]`)) fail(`${name} 中没有版本 ${pkg.version} 的记录（标题格式：## [${pkg.version}]）`);
}
const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
for (const m of html.matchAll(/<script src="([^"]+)"/g)) {
  if (!fs.existsSync(path.join(ROOT, 'src/renderer', m[1]))) fail(`index.html 引用的脚本不存在：${m[1]}`);
}
const preload = fs.readFileSync(path.join(ROOT, 'src/main/preload.js'), 'utf8');
const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
const handled = new Set([...main.matchAll(/ipcMain\.handle\('([\w:]+)'/g)].map(m => m[1]));
for (const m of preload.matchAll(/invoke\('([\w:]+)'/g)) if (!handled.has(m[1])) fail(`preload.js 调用的通道在 main.js 中没有处理：${m[1]}`);

// Windows 脚本必须是 CRLF；NSIS 脚本必须是 UTF-8 BOM，否则安装界面中文乱码
for (const f of fs.readdirSync(ROOT).filter(n => /\.(bat|cmd)$/i.test(n)).map(n => path.join(ROOT, n)).concat([path.join(ROOT, 'build/installer.nsh')])) {
  if (!fs.existsSync(f)) continue;
  const buf = fs.readFileSync(f);
  const s = buf.toString('utf8');
  if (/(^|[^\r])\n/.test(s)) fail(`${rel(f)} 必须使用 CRLF 换行（见 .gitattributes）`);
  if (f.endsWith('.nsh') && !(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF)) fail(`${rel(f)} 必须保存为 UTF-8 BOM`);
}

if (failed) { console.log(`\n失败 ${failed} 项`); process.exit(1); }
console.log('\n全部通过');
