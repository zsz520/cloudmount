'use strict';
const EventEmitter = require('events');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { app } = require('electron');
const rclone = require('./rclone');
const store = require('./store');
const { effectiveRate } = require('./bandwidth');

const LETTERS = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const ACTIVE = ['mounted', 'mounting'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 三种传输模式对应的 rclone VFS 参数
// 上传延迟最小 1 秒：给“暂停上传”控制循环留出拦截时间（见 _controlTick）
const effWriteBack = (conn) => (conn.transferMode === 'instant' ? 1 : Math.max(1, conn.writeBack ?? 5));

function modeArgs(conn, { writeBackOverride = null } = {}) {
  const size = `${conn.cacheSizeGB || 10}G`;
  const slow = !!conn.slowNet;
  const wb = `${writeBackOverride ?? effWriteBack(conn)}s`;
  // 预读缓冲：每个打开的文件都会在后台预读这么多数据。资源管理器生成缩略图时会同时打开很多文件，
  // 慢速网络下预读会把带宽占满，导致所有读取都排队，表现为资源管理器“卡死”
  const buffer = slow ? '2M' : (conn.transferMode === 'direct' ? '16M' : '32M');
  const chunk = slow ? ['--vfs-read-chunk-size', '4M', '--vfs-read-chunk-size-limit', '64M'] : ['--vfs-read-chunk-size', '16M'];
  let args;
  switch (conn.transferMode) {
    case 'direct':   // 直连：不使用本机缓存，读写直接走网络
      args = ['--vfs-cache-mode', 'off'];
      break;
    case 'instant':  // 即时同步：只临时缓存正在写入的文件，关闭后立即上传，读取直接走网络
      args = ['--vfs-cache-mode', 'writes', '--vfs-write-back', wb, '--vfs-cache-max-age', '2m',
        '--vfs-cache-poll-interval', '30s', '--vfs-cache-max-size', size];
      break;
    default:         // 本地优先：完整读写缓存，按设定的延迟后台上传
      args = ['--vfs-cache-mode', 'full', '--vfs-cache-max-size', size, '--vfs-cache-max-age', '24h', '--vfs-write-back', wb];
  }
  args.push('--buffer-size', buffer, ...chunk);
  // 网络超时：--timeout 是“空闲超时”（连续这么久没有任何数据才判定断开），慢速但仍在传输的连接不受影响。
  // 旧值 5m × 默认 10 次底层重试，最坏会让资源管理器的一次读取阻塞数十分钟
  args.push('--contimeout', '10s', '--timeout', '30s', '--low-level-retries', '3');
  // 目录与属性缓存：减少资源管理器频繁刷新时的网络请求
  args.push('--dir-cache-time', slow ? '10m' : '1m', '--attr-timeout', slow ? '5s' : '1s');
  if (slow && conn.transferMode !== 'direct') args.push('--vfs-fast-fingerprint');
  return args;
}

// 从 rclone 日志中识别文件级错误，转成用户能看懂的提示
const LOG_ERR = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2} ERROR : (.+?): (.*)$/;
function classifyLogLine(line) {
  if (/cache-mode writes or full is recommended for this remote as it can't stream/i.test(line)) {
    return { file: '', kind: 'nostream', message: '此服务器不支持流式上传' };
  }
  if (/symlinks not supported|no hashes in common/i.test(line)) return null; // 无影响的提示
  const m = LOG_ERR.exec(line);
  if (!m) return null;
  const [, file, msg] = m;
  if (/without --vfs-cache-mode|can't seek in file|Can't open for Read and Write/i.test(msg)) {
    return { file, kind: 'mode', message: '“直连”模式不支持在原位置修改已有文件，保存被拒绝' };
  }
  if (/\b(401|403|405|409|423|550|553)\b|permission denied|forbidden|access denied|locked/i.test(msg)) {
    return { file, kind: 'server', message: '服务器拒绝了此操作（无权限或文件被锁定）：' + msg.slice(0, 140) };
  }
  if (/upload failed|Failed to copy|failed to upload/i.test(msg)) {
    return { file, kind: 'upload', message: '上传失败：' + msg.slice(0, 140) };
  }
  return null;
}
const fileSize = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };

function winfspInstalled() {
  const bases = [process.env['ProgramFiles(x86)'], process.env['ProgramFiles'], 'C:\\Program Files (x86)'].filter(Boolean);
  return bases.some(b => fs.existsSync(path.join(b, 'WinFsp', 'bin', 'winfsp-x64.dll')));
}
const driveExists = (L) => { try { fs.accessSync(L + ':\\'); return true; } catch { return false; } };

function systemUsedLetters() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetLogicalDrives() -join ","'],
      { windowsHide: true, timeout: 8000 }, (err, stdout) => {
        const used = err || !stdout || !stdout.trim()
          ? LETTERS.filter(driveExists)
          : stdout.trim().split(',').map(s => s.trim().charAt(0).toUpperCase()).filter(Boolean);
        resolve(new Set(['A', 'B', 'C', ...used]));
      });
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

// 调用挂载进程内置的 rclone 远程控制接口（仅监听 127.0.0.1，随机端口 + 随机口令）
function rcCall(m, command, body = {}, timeout = 4000) {
  return new Promise((resolve, reject) => {
    if (!m || !m.rcPort) return reject(new Error('未挂载'));
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: m.rcPort, path: '/' + command, method: 'POST',
      auth: `${m.rcUser}:${m.rcPass}`, timeout,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let s = '';
      res.on('data', d => { s += d; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(s || '{}'); } catch { /* ignore */ }
        if (res.statusCode !== 200) reject(new Error(j.error || 'HTTP ' + res.statusCode));
        else resolve(j);
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('rc timeout')));
    req.end(data);
  });
}

function waitExit(proc, ms) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    proc.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}

function tail(file, maxBytes = 6000) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

function dirSize(p) {
  let total = 0;
  try {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) total += dirSize(f);
      else { try { total += fs.statSync(f).size; } catch { } }
    }
  } catch { }
  return total;
}

function endpointOf(conn) {
  if (conn.protocol === 'webdav') {
    try { const u = new URL(conn.url); return { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) }; }
    catch { return null; }
  }
  const def = conn.protocol === 'sftp' ? 22 : (conn.protocol === 'ftps' && conn.tlsMode === 'implicit' ? 990 : 21);
  return { host: conn.host, port: Number(conn.port) || def };
}

// TCP 握手耗时，作为网络延迟
function tcpLatency(conn) {
  const ep = endpointOf(conn);
  if (!ep || !ep.host) return Promise.resolve(-1);
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const s = net.connect({ host: ep.host, port: ep.port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(5000);
    s.once('connect', () => done(Math.max(1, Math.round(Number(process.hrtime.bigint() - t0) / 1e6))));
    s.once('timeout', () => done(-1));
    s.once('error', () => done(-1));
  });
}

class MountManager extends EventEmitter {
  constructor() {
    super();
    this.mounts = new Map();
    this.guard = null; // (id) => 错误信息 | null，用于流量配额拦截
    setInterval(() => this._probeAll(), 15000).unref();
    setInterval(() => this._aboutAll(), 10 * 60000).unref();
    setInterval(() => this._scanLogs(), 2000).unref();
    setInterval(() => this._controlTick(), 400).unref();
  }

  logsDir() { const d = path.join(app.getPath('userData'), 'logs'); fs.mkdirSync(d, { recursive: true }); return d; }
  logFile(id) { return path.join(this.logsDir(), `${id}.log`); }
  cacheDir() { return store.getSettings().cacheDir || path.join(app.getPath('userData'), 'cache'); }
  get(id) { return this.mounts.get(id); }

  info(id) {
    const m = this.mounts.get(id);
    if (!m) return { id, status: 'unmounted' };
    return {
      id, status: m.status, letter: m.letter, error: m.error || '', startedAt: m.startedAt || 0,
      retries: m.retries || 0, latency: m.latency ?? null, about: m.about || null,
      lastFileError: m.lastFileError || null, noStream: !!m.noStream,
      paused: !!m.paused, pausedItems: m.pausedItems ? m.pausedItems.size : 0, cacheMode: m.cacheMode || '',
    };
  }

  _set(id, patch, silent = false) {
    const m = this.mounts.get(id) || {};
    Object.assign(m, patch);
    this.mounts.set(id, m);
    if (!silent) this.emit('changed', this.info(id));
  }

  async letters(forId) {
    const used = await systemUsedLetters();
    const own = forId && this.mounts.get(forId);
    const assigned = {};
    for (const c of store.listConnections()) if (c.id !== forId && c.driveLetter) assigned[c.driveLetter] = c.name;
    return LETTERS.map(L => ({
      letter: L,
      free: !used.has(L) || (own && own.letter === L && own.status === 'mounted'),
      assignedTo: assigned[L] || '',
    }));
  }

  async mount(id, { isRetry = false, keepPaused = false, writeBackOverride = null } = {}) {
    const conn = store.getConnection(id, true);
    if (!conn) throw new Error('连接不存在');
    const cur = this.mounts.get(id);
    if (cur && ACTIVE.includes(cur.status)) return this.info(id);
    if (cur && cur.retryTimer) { clearTimeout(cur.retryTimer); cur.retryTimer = null; }

    if (this.guard) { const msg = this.guard(id); if (msg) throw new Error(msg); }
    if (!winfspInstalled()) { const e = new Error('未检测到 WinFsp 文件系统驱动，请先安装'); e.code = 'WINFSP_MISSING'; throw e; }
    if (!fs.existsSync(rclone.rclonePath())) throw new Error('缺少挂载组件 rclone.exe，请重新安装软件');
    const L = conn.driveLetter;
    if (!L) throw new Error('请先为该连接分配盘符');
    for (const [oid, m] of this.mounts) {
      if (oid !== id && m.letter === L && ACTIVE.includes(m.status)) throw new Error(`盘符 ${L}: 正被其他连接使用`);
    }
    if ((await systemUsedLetters()).has(L)) throw new Error(`盘符 ${L}: 已被系统占用，请在编辑中更换盘符`);

    const pauseState = keepPaused && cur ? { paused: !!cur.paused, pausedItems: cur.pausedItems || new Set() } : { paused: false, pausedItems: new Set() };
    this._set(id, { status: 'mounting', letter: L, error: '', stopping: false, latency: null, about: null, lastFileError: null, errSeen: new Map(),
      noStream: false, writeBack: effWriteBack(conn), wbOverride: writeBackOverride != null, normalized: new Set(), ...pauseState,
      retries: isRetry ? (cur?.retries || 0) : 0 });
    try {
      const obscured = await rclone.obscure(conn.password);
      const rcPort = await freePort();
      const rcUser = 'cm', rcPass = crypto.randomBytes(16).toString('hex');
      const logFile = this.logFile(conn.id);
      try { if (fs.statSync(logFile).size > 8 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1'); } catch { }
      const cacheDir = this.cacheDir();
      fs.mkdirSync(cacheDir, { recursive: true });

      const args = ['mount', rclone.remoteSpec(conn), `${L}:`,
        '--volname', (conn.name || 'CloudMount').replace(/[\\/:*?"<>|]/g, '').slice(0, 32),
        ...modeArgs(conn, { writeBackOverride }),
        '--transfers', String(conn.slowNet ? Math.min(conn.transfers || 4, 2) : (conn.transfers || 4)),
        '--bwlimit', effectiveRate(conn),
        '--cache-dir', cacheDir,
        '--log-file', logFile, '--log-level', 'INFO',
        '--rc', '--rc-addr', `127.0.0.1:${rcPort}`,
      ];
      if (conn.readOnly) args.push('--read-only');
      if (conn.insecureTls) args.push('--no-check-certificate');
      if (conn.networkMode) args.push('--network-mode');
      args.push(...store.parseExtraFlags(conn.extraFlags));

      // 记录本次挂载命令，便于排查与二次开发（密码与 RC 口令通过环境变量传递，不会出现在这里）
      try {
        const ts = new Date().toISOString().replace('T', ' ').slice(0, 19).replace(/-/g, '/');
        fs.appendFileSync(logFile, `${ts} INFO  : CloudMount ${require('electron').app.getVersion()} 启动挂载（${conn.transferMode}${conn.slowNet ? ', slowNet' : ''}）: rclone ${args.join(' ')}\n`);
      } catch { /* ignore */ }
      const env = { ...process.env, ...rclone.buildEnv(conn, obscured), RCLONE_RC_USER: rcUser, RCLONE_RC_PASS: rcPass };
      const proc = spawn(rclone.rclonePath(), args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      proc.stderr.on('data', d => { stderr = (stderr + d).slice(-8000); });
      proc.on('error', (e) => { stderr += e.message; });
      proc.on('exit', () => this._onExit(id, proc, () => stderr));
      this._set(id, { proc, rcPort, rcUser, rcPass, logFile }, true);

      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        if (proc.exitCode !== null) break;
        if (driveExists(L)) {
          this._set(id, { status: 'mounted', startedAt: Date.now(), retries: 0, error: '', rate: effectiveRate(conn), logPos: fileSize(logFile), cacheMode: conn.transferMode });
          this._probe(id);
          this._about(id);
          return this.info(id);
        }
        await sleep(400);
      }
      if (proc.exitCode === null) { this.mounts.get(id).abandoned = proc; try { proc.kill(); } catch { } }
      throw new Error(rclone.humanize(stderr + '\n' + tail(logFile)) || '挂载超时');
    } catch (e) {
      const m = this.mounts.get(id);
      if (m) { m.status = 'error'; m.error = e.message; this.emit('changed', this.info(id)); }
      throw e;
    }
  }

  _scheduleRetry(id) {
    const m = this.mounts.get(id);
    const conn = store.getConnection(id);
    if (!m || m.stopping || !conn || conn.autoReconnect === false || (m.retries || 0) >= 6) return false;
    const n = (m.retries || 0) + 1;
    m.retries = n;
    const delay = Math.min(60000, 2000 * 2 ** (n - 1));
    m.retryTimer = setTimeout(() => {
      m.retryTimer = null;
      this.mount(id, { isRetry: true }).catch(() => this._scheduleRetry(id));
    }, delay);
    this.emit('reconnecting', { id, attempt: n, delay });
    return true;
  }

  _onExit(id, proc, getStderr) {
    const m = this.mounts.get(id);
    if (!m || m.proc !== proc) return;
    m.proc = null;
    m.rcPort = null;
    if (m.abandoned === proc) { m.abandoned = null; return; }
    if (m.stopping) { this._set(id, { status: 'unmounted', error: '', startedAt: 0 }); return; }
    if (m.status === 'mounting') return;
    const reason = rclone.humanize(getStderr() + '\n' + tail(m.logFile)) || '挂载进程意外退出';
    this._set(id, { status: 'error', error: reason, startedAt: 0 });
    this.emit('lost', { id, reason });
    this._scheduleRetry(id);
  }

  async pendingUploads(id) {
    const m = this.mounts.get(id);
    if (!m || m.status !== 'mounted') return 0;
    try {
      const dc = (await rcCall(m, 'vfs/stats')).diskCache || {};
      return (dc.uploadsInProgress || 0) + (dc.uploadsQueued || 0);
    } catch { return 0; }
  }

  async unmount(id, { force = false } = {}) {
    const m = this.mounts.get(id);
    if (!m) return { unmounted: true };
    if (m.retryTimer) { clearTimeout(m.retryTimer); m.retryTimer = null; }
    if (!m.proc || m.proc.exitCode !== null) {
      this._set(id, { status: 'unmounted', error: '', stopping: true, proc: null });
      return { unmounted: true };
    }
    if (!force) {
      const pending = await this.pendingUploads(id);
      if (pending > 0) return { unmounted: false, pending };
    }
    const proc = m.proc;
    m.stopping = true;
    this._set(id, { status: 'unmounting' });
    try { await rcCall(m, 'core/quit', {}); } catch { }
    if (!(await waitExit(proc, 8000))) { try { proc.kill(); } catch { } await waitExit(proc, 3000); }
    this._set(id, { status: 'unmounted', error: '', startedAt: 0, proc: null, rcPort: null });
    return { unmounted: true };
  }

  async unmountAll() {
    await Promise.all([...this.mounts.keys()].map(id => this.unmount(id, { force: true }).catch(() => { })));
  }

  async stats(id) {
    const m = this.mounts.get(id);
    if (!m || m.status !== 'mounted') return null;
    try {
      const [core, vfs] = await Promise.all([rcCall(m, 'core/stats', { short: true }), rcCall(m, 'vfs/stats').catch(() => ({}))]);
      const dc = vfs.diskCache || {};
      return {
        bytes: core.bytes || 0, transfers: core.transfers || 0, errors: core.errors || 0, lastError: core.lastError || '',
        deletes: core.deletes || 0, renames: core.renames || 0, listed: core.listed || 0,
        cacheBytes: dc.bytesUsed || 0, cacheFiles: dc.files || 0, erroredFiles: dc.erroredFiles || 0, outOfSpace: !!dc.outOfSpace,
        uploading: dc.uploadsInProgress || 0, queued: dc.uploadsQueued || 0,
        dirs: (vfs.metadataCache || {}).dirs || 0, files: (vfs.metadataCache || {}).files || 0,
      };
    } catch { return null; }
  }

  async refreshDir(id) {
    const m = this.mounts.get(id);
    if (!m || m.status !== 'mounted') throw new Error('未挂载');
    await rcCall(m, 'vfs/forget', {});
    return true;
  }

  clearCache(id) {
    const m = this.mounts.get(id);
    if (m && ACTIVE.includes(m.status)) throw new Error('请先卸载该连接再清理缓存');
    const name = rclone.remoteName({ id });
    let freed = 0;
    for (const sub of ['vfs', 'vfsMeta']) {
      const p = path.join(this.cacheDir(), sub, name);
      freed += dirSize(p);
      fs.rmSync(p, { recursive: true, force: true });
    }
    return freed;
  }

  clearAllCache() {
    if (this.anyMounted()) throw new Error('请先卸载所有磁盘再清理缓存');
    const dir = this.cacheDir();
    const freed = dirSize(dir);
    for (const sub of ['vfs', 'vfsMeta']) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
    return freed;
  }

  cacheSize() { return dirSize(this.cacheDir()); }

  async _probe(id) {
    const m = this.mounts.get(id);
    const conn = store.getConnection(id);
    if (!m || m.status !== 'mounted' || !conn) return;
    const latency = await tcpLatency(conn);
    if (m.status === 'mounted') this._set(id, { latency }, true), this.emit('metrics', this.info(id));
  }
  _probeAll() { for (const [id, m] of this.mounts) if (m.status === 'mounted') this._probe(id); }

  async _about(id) {
    const m = this.mounts.get(id);
    const conn = store.getConnection(id);
    if (!m || m.status !== 'mounted' || !conn) return;
    try {
      const r = await rcCall(m, 'operations/about', { fs: rclone.remoteSpec(conn) }, 20000);
      const about = (r.total || r.used || r.free) ? { total: r.total || 0, used: r.used || 0, free: r.free || 0 } : { unsupported: true };
      this._set(id, { about }, true);
    } catch { this._set(id, { about: { unsupported: true } }, true); }
    this.emit('metrics', this.info(id));
  }
  _aboutAll() { for (const [id, m] of this.mounts) if (m.status === 'mounted') this._about(id); }

  /* ---------------- 上传暂停 / 继续 / 立即上传 / 中断 ----------------
   * rclone 没有“暂停上传”接口，这里用 vfs/queue-set-expiry 实现：
   *   暂停 = 把队列中尚未开始的文件的到期时间推到 1e9 秒之后；继续 = 改回 0（立即可上传）。
   * 正在上传的文件 rclone 不允许修改到期时间，要中断只能重新挂载（interrupt）。
   */
  _canQueue(m) { return m && m.status === 'mounted' && m.rcPort && m.cacheMode !== 'direct'; }

  async _setExpiry(m, itemId, expiry) {
    try { await rcCall(m, 'vfs/queue-set-expiry', { id: itemId, expiry }, 2000); } catch { /* 条目可能已开始上传或已完成 */ }
  }

  async _controlTick() {
    if (this._ctlBusy) return;
    this._ctlBusy = true;
    try {
      for (const [, m] of this.mounts) {
        if (!this._canQueue(m)) continue;
        const items = m.pausedItems || new Set();
        if (!m.paused && !items.size && !m.wbOverride && !m.releasePending) continue;
        let q;
        try { q = await rcCall(m, 'vfs/queue', {}, 2000); } catch { continue; }
        const queue = q.queue || [];
        const ids = new Set(queue.map(it => it.id));
        for (const pid of [...items]) if (!ids.has(pid)) items.delete(pid);   // 已完成或已删除
        let held = 0;
        for (const it of queue) {
          if (it.uploading) continue;
          const hold = m.paused || items.has(it.id);
          if (hold) { held++; if (it.expiry < 1e8) await this._setExpiry(m, it.id, 1e9); }
          else if (it.expiry > 1e8) await this._setExpiry(m, it.id, 0);
          else if (m.wbOverride && !m.normalized.has(it.id) && it.expiry > m.writeBack + 1) {
            // 中断后重新挂载时临时使用了较长的上传延迟；继续上传后，新写入的文件恢复为正常延迟
            m.normalized.add(it.id);
            await this._setExpiry(m, it.id, m.writeBack);
          }
        }
        if (!held) m.releasePending = false;
      }
    } finally { this._ctlBusy = false; }
  }

  setPaused(id, paused) {
    const m = this.mounts.get(id);
    if (!m || m.status !== 'mounted') throw new Error('未挂载');
    if (m.cacheMode === 'direct') throw new Error('直连模式没有上传队列，无法暂停；可在资源管理器中直接取消复制');
    m.paused = !!paused;
    if (!paused) { m.pausedItems = new Set(); m.releasePending = true; }
    this.emit('changed', this.info(id));
    this._controlTick();
    return this.info(id);
  }

  async queueItem(id, itemId, action) {
    const m = this.mounts.get(id);
    if (!this._canQueue(m)) throw new Error('未挂载或当前模式没有上传队列');
    m.pausedItems = m.pausedItems || new Set();
    if (action === 'pause') { m.pausedItems.add(itemId); await this._setExpiry(m, itemId, 1e9); }
    else if (action === 'resume') { m.pausedItems.delete(itemId); m.releasePending = true; await this._setExpiry(m, itemId, 0); }
    else if (action === 'now') {
      m.pausedItems.delete(itemId);
      if (m.paused) throw new Error('整体上传已暂停，请先点击“继续上传”');
      await this._setExpiry(m, itemId, -1e9);
    } else throw new Error('未知操作');
    this.emit('changed', this.info(id));
    return true;
  }

  // 中断正在上传的文件：rclone 无法单独取消进行中的上传，只能重新挂载。
  // 文件仍保存在本机缓存中，重新挂载后处于“已暂停”状态，点击“继续上传”会从头重新上传。
  async interrupt(id) {
    const m = this.mounts.get(id);
    if (!m || m.status !== 'mounted') throw new Error('未挂载');
    const direct = m.cacheMode === 'direct';
    if (!direct) { m.paused = true; m.pausedItems = m.pausedItems || new Set(); }
    await this.unmount(id, { force: true });
    await this.mount(id, { keepPaused: !direct, writeBackOverride: direct ? null : 600 });
    return this.info(id);
  }

  _scanLogs() {
    for (const [id, m] of this.mounts) {
      if (m.status !== 'mounted' || !m.logFile) continue;
      const size = fileSize(m.logFile);
      if (m.logPos == null || size < m.logPos) { m.logPos = size; continue; }
      if (size === m.logPos) continue;
      const len = Math.min(size - m.logPos, 256 * 1024);
      let text = '';
      try {
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(m.logFile, 'r');
        fs.readSync(fd, buf, 0, len, size - len);
        fs.closeSync(fd);
        text = buf.toString('utf8');
      } catch { /* 下次再读 */ }
      m.logPos = size;
      for (const line of text.split(/\r?\n/)) {
        const ev = classifyLogLine(line);
        if (!ev) continue;
        if (ev.kind === 'nostream') {
          if (!m.noStream) { m.noStream = true; this.emit('metrics', this.info(id)); }
          continue;
        }
        const key = ev.kind + '|' + ev.file;
        const now = Date.now();
        if (!m.errSeen) m.errSeen = new Map();
        if (now - (m.errSeen.get(key) || 0) < 30000) continue;   // 同一文件同类错误 30 秒内只提示一次
        m.errSeen.set(key, now);
        m.lastFileError = { ...ev, t: now };
        this.emit('fileError', { id, ...ev });
        this.emit('metrics', this.info(id));
      }
    }
  }

  anyMounted() { return [...this.mounts.values()].some(m => ACTIVE.includes(m.status)); }
  mountedIds() { return [...this.mounts.entries()].filter(([, m]) => m.status === 'mounted' && m.rcPort).map(([id]) => id); }
}

module.exports = { MountManager, winfspInstalled, rcCall, modeArgs, classifyLogLine, effWriteBack };
