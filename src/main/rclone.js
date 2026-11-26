'use strict';
const { app } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function rclonePath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'rclone.exe')
    : path.join(__dirname, '..', '..', 'vendor', 'rclone.exe');
}
function winfspMsiPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'winfsp.msi')
    : path.join(__dirname, '..', '..', 'vendor', 'winfsp.msi');
}
// 使用独立的空配置文件，避免读取用户机器上已有的 rclone 配置
function isolatedConfigPath() {
  const p = path.join(app.getPath('userData'), 'rclone.conf');
  if (!fs.existsSync(p)) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
  return p;
}

function run(args, { input = null, env = {}, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let child;
    try {
      child = spawn(rclonePath(), args, { env: { ...process.env, ...env }, windowsHide: true });
    } catch (e) { return resolve({ code: -1, out, err: e.message }); }
    const timer = setTimeout(() => { err += '\nTIMEOUT'; try { child.kill(); } catch { } }, timeout);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err }); };
    child.on('error', e => { err += e.message; finish(-1); });
    child.on('close', code => finish(code));
    if (input !== null) child.stdin.write(input);
    child.stdin.end();
  });
}

async function obscure(password) {
  if (!password) return '';
  const r = await run(['obscure', '-'], { input: password, timeout: 10000 });
  if (r.code !== 0) throw new Error('密码处理失败：' + humanize(r.err));
  return r.out.trim();
}

const remoteName = (conn) => 'cm' + conn.id;
const remoteSpec = (conn) => `${remoteName(conn)}:${(conn.remotePath || '').trim()}`;

// 通过环境变量定义远程，密码不落盘、不出现在进程命令行
function buildEnv(conn, obscuredPass) {
  const N = remoteName(conn).toUpperCase();
  const k = (key) => `RCLONE_CONFIG_${N}_${key}`;
  const env = { RCLONE_CONFIG: isolatedConfigPath() };
  switch (conn.protocol) {
    case 'webdav':
      env[k('TYPE')] = 'webdav';
      env[k('URL')] = conn.url;
      env[k('VENDOR')] = conn.vendor || 'other';
      break;
    case 'ftp':
    case 'ftps':
      env[k('TYPE')] = 'ftp';
      env[k('HOST')] = conn.host;
      env[k('PORT')] = String(conn.port || (conn.protocol === 'ftps' && conn.tlsMode === 'implicit' ? 990 : 21));
      if (conn.protocol === 'ftps') {
        if (conn.tlsMode === 'implicit') env[k('TLS')] = 'true';
        else env[k('EXPLICIT_TLS')] = 'true';
      }
      if (conn.insecureTls) env[k('NO_CHECK_CERTIFICATE')] = 'true';
      break;
    case 'sftp':
      env[k('TYPE')] = 'sftp';
      env[k('HOST')] = conn.host;
      env[k('PORT')] = String(conn.port || 22);
      if (conn.keyFile) env[k('KEY_FILE')] = conn.keyFile;
      break;
  }
  const user = conn.username || (conn.protocol.startsWith('ftp') ? 'anonymous' : '');
  if (user) env[k('USER')] = user;
  if (obscuredPass) env[k('PASS')] = obscuredPass;
  return env;
}

function humanize(stderr = '') {
  const s = String(stderr);
  const rules = [
    [/TIMEOUT|i\/o timeout|deadline exceeded|timed out/i, '连接超时，请检查服务器地址、端口和网络'],
    [/401|Unauthorized|530|Login incorrect|authentication failed|unable to authenticate|permission denied \(password/i, '用户名或密码错误'],
    [/403|Forbidden/i, '没有访问权限（403）'],
    [/404|directory not found|not found|doesn't exist|no such file/i, '远程目录不存在，请检查“远程目录”'],
    [/no such host|lookup .* failed/i, '无法解析服务器地址，请检查域名'],
    [/connection refused|actively refused/i, '连接被拒绝，请检查端口及服务是否开启'],
    [/x509|certificate|tls: /i, 'TLS 证书校验失败（自签名证书可在高级选项中勾选“忽略证书错误”）'],
    [/cannot find WinFsp|winfsp/i, '未检测到 WinFsp 驱动，请先安装'],
    [/mountpoint .* already|already in use|is in use/i, '盘符已被占用，请更换盘符'],
    [/ENOENT/i, '未找到挂载组件 rclone.exe，请重新安装软件'],
    [/key_file|private key|ssh: no key/i, 'SSH 私钥读取失败，请检查私钥文件路径与格式'],
  ];
  for (const [re, msg] of rules) if (re.test(s)) return msg;
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find(l => /ERROR|Fatal|Failed/i.test(l)) || lines[lines.length - 1] || '未知错误';
  return errLine.replace(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s*/, '').slice(0, 240);
}

async function test(conn) {
  try {
    const ob = await obscure(conn.password);
    const args = ['lsf', remoteSpec(conn), '--max-depth', '1', '--contimeout', '10s', '--timeout', '15s',
      '--retries', '1', '--low-level-retries', '1'];
    if (conn.insecureTls) args.push('--no-check-certificate');
    const r = await run(args, { env: buildEnv(conn, ob), timeout: 30000 });
    if (r.code === 0) {
      const items = r.out.split(/\r?\n/).filter(Boolean);
      return { ok: true, count: items.length, sample: items.slice(0, 6) };
    }
    return { ok: false, error: humanize(r.err) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { rclonePath, winfspMsiPath, isolatedConfigPath, run, obscure, buildEnv, remoteName, remoteSpec, humanize, test };
