'use strict';
// 文件夹同步：本地文件夹 ⇄ 远程连接（或另一个本地文件夹）的双向同步 / 克隆、比对与差异查看
//
// 实现要点（详见 docs/ARCHITECTURE.md 16 节）
// - 每个同步任务按需启动一个 `rclone rcd`（只监听 127.0.0.1，随机端口 + 随机口令），
//   列目录、复制、移动、删除都通过 RC 接口逐个文件完成，便于逐项控制、统计和报错。空闲 3 分钟后自动退出。
// - 同步记录（基线）保存每个文件上次同步完成时两侧的大小 / 修改时间 / 校验和，用“三方比较”判断哪一侧改了，
//   从而区分“新增”和“对方删除”、识别冲突。
// - 安全措施：覆盖或删除前把旧文件移到 .cloudmount/versions/<时间>/；本地文件夹或远程目录不可访问时停止；
//   一次删除过多文件时暂停并等待确认；只差大小写的路径跳过。
const EventEmitter = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const { app, shell } = require('electron');
const rclone = require('./rclone');
const store = require('./store');
const { rcCall } = require('./mountManager');
const { effectiveRate } = require('./bandwidth');
const core = require('./syncCore');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const IDLE_MS = 3 * 60000;          // rcd 空闲多久后退出
const MAX_PARALLEL = 2;             // 同时运行的同步任务数
const PLAN_TTL = 30 * 60000;        // 比对结果的有效期（执行时直接使用，不再重新扫描）
const DIFF_MAX = 4 * 1024 * 1024;   // 文本差异的单文件上限
const LOG_MAX = 1000;               // 每次同步保存的明细条数
const HISTORY_MAX = 40;
const NOT_FOUND = /directory not found|dir not found|doesn't exist|does not exist|no such file|cannot find the (path|file)|404/i;
const COPY_ACTS = new Set(['toR', 'toL', 'keepBoth']);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
function hashFile(file, type = 'md5') {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(type);
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', c => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}
async function pool(list, n, fn, stop) {
  let i = 0;
  const worker = async () => { while (i < list.length && !(stop && stop())) await fn(list[i++]); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, list.length)) }, worker));
}
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}
// 连接的远程根目录 + 任务中的子目录。保留连接根目录开头的 /（SFTP / FTP 中表示绝对路径）
function remoteRoot(conn, sub) {
  const b = String(conn.remotePath || '').trim().replace(/\\/g, '/');
  const s = core.normRemoteSub(sub);
  if (!s) return b;
  return b ? b.replace(/\/+$/, '') + '/' + s : s;
}
// 文件级错误翻译
function itemError(msg) {
  const s = String(msg || '');
  const rules = [
    [/source file is being updated|changed during/i, '文件正在被修改，将在下次同步时重试'],
    [/used by another process|being used|sharing violation|resource busy/i, '文件被其他程序占用'],
    [/\b(423)\b|locked/i, '文件被服务器锁定'],
    [/permission denied|access is denied|\b(401|403|550|553)\b|forbidden/i, '没有权限（服务器拒绝或本地文件只读）'],
    [/no space left|not enough space|disk full|insufficient storage|\b507\b|quota/i, '存储空间不足'],
    [/ECONNREFUSED|ECONNRESET|socket hang up|connection reset|broken pipe|i\/o timeout|timed out|deadline/i, '网络中断或超时'],
    [/name too long|file name too long/i, '文件名或路径过长'],
    [/not found|doesn't exist|no such file/i, '文件不存在（可能刚被移动或删除）'],
  ];
  for (const [re, t] of rules) if (re.test(s)) return t;
  return s.replace(/^.*?error:\s*/i, '').slice(0, 200) || '未知错误';
}

class SyncManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = [];
    this.rt = new Map();          // id -> 运行时状态
    this.daemons = new Map();     // id -> rcd 进程
    this.starting = new Map();
    this.active = new Map();      // id -> 正在执行的同步
    this.scanning = new Map();    // id -> 正在进行的比对
    this.queue = [];
    this.slots = 0;
    this.plans = new Map();       // id -> 最近一次比对结果
    this.watchers = new Map();
    this.paused = false;          // 全部自动同步已暂停
    this.guard = null;            // (connId) => 错误信息 | null，用于流量配额拦截
    this.onRemoteChanged = null;  // (connId) => void，远程有变化时刷新已挂载磁盘的目录缓存
    this.tempDir = path.join(os.tmpdir(), 'CloudMount-compare');
    setInterval(() => this._tickAuto(), 20000).unref();
  }

  /* ================= 配置 ================= */
  start() {
    this.paused = !!store.getSettings().syncAutoPaused;
    try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    this.jobs = store.readJSON('sync-jobs.json', []);
    let delay = 8000;
    for (const j of this.jobs) {
      this._setupAuto(j);
      if (j.auto && j.runOnStart && !this.paused) { setTimeout(() => this.request(j.id, 'start'), delay); delay += 5000; }
    }
  }
  _job(id) { return this.jobs.find(j => j.id === id) || null; }
  _persist() { store.writeJSON('sync-jobs.json', this.jobs); }
  _rt(id) {
    let r = this.rt.get(id);
    if (!r) {
      const h = this.history(id)[0];
      r = { state: 'idle', progress: null, error: '', nextAt: 0, conflicts: null, blocked: null, last: h ? { ...h, log: undefined } : null, lastCleanup: 0, watchErr: '', pending: 0 };
      this.rt.set(id, r);
    }
    return r;
  }
  stateDir() { const d = path.join(app.getPath('userData'), 'sync'); fs.mkdirSync(d, { recursive: true }); return d; }
  logFile(id) { const d = path.join(app.getPath('userData'), 'logs'); fs.mkdirSync(d, { recursive: true }); return path.join(d, `sync${id}.log`); }

  view(j) {
    const rt = this._rt(j.id);
    let target = { label: '', missing: false, proto: '' };
    if (j.target.type === 'local') target.label = j.target.localPath;
    else {
      const c = store.getConnection(j.target.connId);
      target = c ? { label: `${c.name}${j.target.remotePath ? ' / ' + j.target.remotePath : ''}`, name: c.name, proto: c.protocol, letter: c.driveLetter, root: remoteRoot(c, j.target.remotePath) || '/' }
        : { label: '（连接已删除）', missing: true, proto: '' };
    }
    return {
      ...j, targetInfo: target,
      status: { state: rt.state, progress: this._progress(j.id), error: rt.error, nextAt: rt.nextAt, conflicts: rt.conflicts, blocked: rt.blocked,
        last: rt.last, watchErr: rt.watchErr, pending: rt.pending, autoPaused: this.paused, watching: this.watchers.has(j.id) },
    };
  }
  list() { return this.jobs.map(j => this.view(j)); }
  get(id) { const j = this._job(id); return j ? this.view(j) : null; }

  save(input) {
    const clean = core.sanitizeJob(input);
    const err = core.validateJob(clean);
    if (err) throw new Error(err);
    const existing = input.id ? this._job(input.id) : null;
    if (input.id && !existing) throw new Error('同步任务不存在');
    if (existing && (this.active.has(existing.id) || this.scanning.has(existing.id))) throw new Error('正在同步或比对，请稍后再修改');
    if (clean.target.type === 'remote' && !store.getConnection(clean.target.connId)) throw new Error('目标连接不存在');
    // 不要同步 CloudMount 自己挂载出来的盘符：应直接选择“远程连接”作为目标
    const letters = new Set(store.listConnections().map(c => c.driveLetter).filter(Boolean));
    const locals = [clean.localPath, clean.target.type === 'local' ? clean.target.localPath : ''].filter(Boolean);
    for (const p of locals) {
      const L = /^[a-z]:/i.test(p) ? p[0].toUpperCase() : '';
      if (L && letters.has(L)) throw new Error(`${L}: 是 CloudMount 的挂载盘符。请把目标设为对应的“远程连接”，不要同步挂载盘中的文件夹`);
    }
    const key = (j) => [j.localPath.toLowerCase(), j.target.type, j.target.connId || '', (j.target.remotePath || j.target.localPath || '').toLowerCase()].join('|');
    if (this.jobs.some(j => j.id !== input.id && key(j) === key(clean))) throw new Error('已经存在相同文件夹和目标的同步任务');
    for (const p of locals) {
      if (fs.existsSync(p)) { if (!fs.statSync(p).isDirectory()) throw new Error(`不是文件夹：${p}`); continue; }
      if (!fs.existsSync(path.dirname(p))) throw new Error(`文件夹不存在：${p}`);
      fs.mkdirSync(p);   // 上级目录存在时自动创建（常见于“克隆到本地”）
    }
    const id = existing ? existing.id : crypto.randomBytes(4).toString('hex');
    const rec = { ...clean, id, createdAt: existing ? existing.createdAt : Date.now(), updatedAt: Date.now() };
    const moved = existing && key(existing) !== key(rec);
    if (existing) this.jobs[this.jobs.indexOf(existing)] = rec; else this.jobs.push(rec);
    this._persist();
    if (moved) this._clearBase(id);   // 文件夹或目标变了，旧的同步记录不再适用
    this.plans.delete(id);
    this._killDaemon(id);
    this._setupAuto(rec);
    this._emit(id);
    return this.view(rec);
  }

  async remove(id) {
    const j = this._job(id);
    if (!j) return true;
    this.cancel(id);
    for (let i = 0; i < 50 && this.active.has(id); i++) await sleep(100);
    this._stopWatch(id);
    this._killDaemon(id);
    this.jobs = this.jobs.filter(x => x.id !== id);
    this._persist();
    this.plans.delete(id);
    this.rt.delete(id);
    for (const f of [`${id}.base.json`, `${id}.history.json`]) { try { fs.rmSync(path.join(this.stateDir(), f), { force: true }); } catch { /* ignore */ } }
    return true;
  }

  setAuto(id, on) {
    const j = this._job(id);
    if (!j) throw new Error('同步任务不存在');
    j.auto = !!on; j.updatedAt = Date.now();
    this._persist();
    const rt = this._rt(id);
    if (on) rt.blocked = rt.state === 'blocked' ? rt.blocked : null;
    this._setupAuto(j);
    this._emit(id);
    if (on && !this.paused) setTimeout(() => this.request(id, 'auto'), 1500);
    return this.view(j);
  }

  pauseAll(paused) {
    this.paused = !!paused;
    store.setSettings({ syncAutoPaused: this.paused });
    for (const j of this.jobs) {
      const w = this.watchers.get(j.id);
      if (w && w.timer) { clearTimeout(w.timer); w.timer = null; this._rt(j.id).pending = 0; }
      this._emit(j.id);
    }
    if (!this.paused) for (const j of this.jobs) if (j.auto) setTimeout(() => this.request(j.id, 'auto'), 1500);
    return { paused: this.paused };
  }

  reset(id) {
    if (this.active.has(id) || this.scanning.has(id)) throw new Error('正在同步或比对，请稍后再试');
    this._clearBase(id);
    this.plans.delete(id);
    const rt = this._rt(id);
    rt.conflicts = null; rt.blocked = null;
    if (rt.state === 'blocked' || rt.state === 'error') rt.state = 'idle';
    this._emit(id);
    return true;
  }

  // 连接配置变化（密码、地址）后，结束闲置的 rcd，下次使用时按新配置启动
  onConnectionChanged(connId) {
    for (const j of this.jobs) if (j.target.type === 'remote' && j.target.connId === connId && !this.active.has(j.id) && !this.scanning.has(j.id)) this._killDaemon(j.id);
  }

  /* ================= 同步记录与历史 ================= */
  _baseFile(id) { return path.join(this.stateDir(), `${id}.base.json`); }
  _loadBase(id) {
    try {
      const j = JSON.parse(fs.readFileSync(this._baseFile(id), 'utf8'));
      if (j && j.files) return { v: 1, files: Object.assign(Object.create(null), j.files) };
    } catch { /* 首次同步 */ }
    return { v: 1, files: Object.create(null) };
  }
  _saveBase(id, base) { writeAtomic(this._baseFile(id), JSON.stringify({ v: 1, savedAt: Date.now(), files: base.files })); }
  _clearBase(id) { try { fs.rmSync(this._baseFile(id), { force: true }); } catch { /* ignore */ } }
  baseCount(id) { const f = this._loadBase(id).files; let n = 0; for (const k in f) if (!f[k].d) n++; return n; }
  history(id) {
    try { const h = JSON.parse(fs.readFileSync(path.join(this.stateDir(), `${id}.history.json`), 'utf8')); return Array.isArray(h) ? h : []; }
    catch { return []; }
  }
  _addHistory(id, entry) {
    const h = this.history(id);
    h.unshift(entry);
    writeAtomic(path.join(this.stateDir(), `${id}.history.json`), JSON.stringify(h.slice(0, HISTORY_MAX)));
  }

  /* ================= rclone rcd ================= */
  _sides(job) {
    const L = { kind: 'local', fs: job.localPath, root: job.localPath, label: '本地' };
    let R;
    if (job.target.type === 'local') R = { kind: 'local', fs: job.target.localPath, root: job.target.localPath, label: '目标' };
    else {
      const conn = store.getConnection(job.target.connId, true);
      if (!conn) throw new Error('目标连接不存在（可能已被删除），请编辑同步任务重新选择');
      R = { kind: 'remote', conn, fs: `${rclone.remoteName(conn)}:${remoteRoot(conn, job.target.remotePath)}`, label: '远程' };
    }
    return { L, R };
  }

  async _daemon(job) {
    const cur = this.daemons.get(job.id);
    if (cur && !cur.dead) { clearTimeout(cur.idle); cur.idle = null; return cur; }
    if (this.starting.has(job.id)) return this.starting.get(job.id);
    const p = this._spawnDaemon(job).finally(() => this.starting.delete(job.id));
    this.starting.set(job.id, p);
    return p;
  }
  async _spawnDaemon(job) {
    if (!fs.existsSync(rclone.rclonePath())) throw new Error('缺少同步组件 rclone.exe，请重新安装软件');
    let conn = null;
    const env = { ...process.env, RCLONE_CONFIG: rclone.isolatedConfigPath() };
    if (job.target.type === 'remote') {
      conn = store.getConnection(job.target.connId, true);
      if (!conn) throw new Error('目标连接不存在（可能已被删除），请编辑同步任务重新选择');
      Object.assign(env, rclone.buildEnv(conn, await rclone.obscure(conn.password)));
    }
    const rcPort = await freePort();
    const rcUser = 'cm', rcPass = crypto.randomBytes(16).toString('hex');
    env.RCLONE_RC_USER = rcUser; env.RCLONE_RC_PASS = rcPass;
    const logFile = this.logFile(job.id);
    try { if (fs.statSync(logFile).size > 8 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1'); } catch { /* ignore */ }
    const args = ['rcd', '--rc-addr', `127.0.0.1:${rcPort}`, '--log-file', logFile, '--log-level', 'INFO',
      '--contimeout', '15s', '--timeout', '60s', '--low-level-retries', '5', '--bwlimit', conn ? effectiveRate(conn) : 'off'];
    if (conn && conn.insecureTls) args.push('--no-check-certificate');
    try {
      const ts = new Date().toISOString().replace('T', ' ').slice(0, 19).replace(/-/g, '/');
      fs.appendFileSync(logFile, `${ts} INFO  : CloudMount ${app.getVersion()} 启动同步引擎（${job.name}）: rclone ${args.join(' ')}\n`);
    } catch { /* ignore */ }
    const proc = spawn(rclone.rclonePath(), args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const d = { proc, rcPort, rcUser, rcPass, conn, dead: false, idle: null };
    let stderr = '';
    proc.stderr.on('data', x => { stderr = (stderr + x).slice(-4000); });
    proc.on('error', e => { stderr += e.message; d.dead = true; });
    proc.on('exit', () => { d.dead = true; if (this.daemons.get(job.id) === d) this.daemons.delete(job.id); });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !d.dead) {
      try { await rcCall(d, 'rc/noop', {}, 1500); this.daemons.set(job.id, d); return d; } catch { await sleep(250); }
    }
    try { proc.kill(); } catch { /* ignore */ }
    throw new Error('同步引擎启动失败：' + rclone.humanize(stderr || '启动超时'));
  }
  _releaseDaemon(id) {
    const d = this.daemons.get(id);
    if (!d || this.active.has(id) || this.scanning.has(id)) return;
    clearTimeout(d.idle);
    d.idle = setTimeout(() => this._killDaemon(id), IDLE_MS);
  }
  _killDaemon(id, hard = false) {
    const d = this.daemons.get(id);
    if (!d) return;
    this.daemons.delete(id);
    clearTimeout(d.idle);
    d.dead = true;
    if (hard) { try { d.proc.kill(); } catch { /* ignore */ } return; }
    rcCall(d, 'core/quit', {}, 1500).catch(() => { });
    setTimeout(() => { try { d.proc.kill(); } catch { /* ignore */ } }, 2000);
  }
  _rc(d, cmd, body = {}, timeout = 0) {
    if (d.dead) return Promise.reject(new Error('同步引擎已停止'));
    return rcCall(d, cmd, body, timeout);
  }

  /* ================= 扫描与比对 ================= */
  async _list(d, side, hashType) {
    const opt = { recurse: true, noMimeType: true };
    if (hashType && side.kind !== 'local') { opt.showHash = true; opt.hashTypes = [hashType]; }
    let res;
    try { res = await this._rc(d, 'operations/list', { fs: side.fs, remote: '', opt }); }
    catch (e) {
      if (NOT_FOUND.test(e.message)) return { map: new Map(), missing: true };
      throw new Error(`读取${side.label}文件列表失败：${rclone.humanize(e.message)}`);
    }
    const map = new Map();
    for (const it of res.list || []) {
      const p = String(it.Path || '').replace(/\\/g, '/');
      if (!p) continue;
      const meta = it.IsDir ? { d: 1 } : { s: Number(it.Size) || 0, m: core.parseTime(it.ModTime) };
      if (!it.IsDir && hashType && it.Hashes && it.Hashes[hashType]) meta.h = String(it.Hashes[hashType]).toLowerCase();
      map.set(p, meta);
    }
    return { map, missing: false };
  }

  // 本地文件的校验和：大小和修改时间都没变的沿用上次记录，其余现场计算
  async _hashLocal(side, map, base, key, hashType, filter, onProgress, stop) {
    const todo = [];
    for (const [p, m] of map) {
      if (m.d || filter(p, false)) continue;
      const b = base.files[p] && base.files[p][key];
      if (b && b.h && b.s === m.s && Math.abs(b.m - m.m) < 1) m.h = b.h;
      else todo.push([p, m]);
    }
    let done = 0;
    await pool(todo, 4, async ([p, m]) => {
      try { m.h = await hashFile(path.join(side.root, ...p.split('/')), hashType); } catch { /* 读取失败时按时间和大小比较 */ }
      done++;
      if (done % 20 === 0 || done === todo.length) onProgress(done, todo.length);
    }, stop);
  }

  async _scan(job, d, S, base, run) {
    const id = job.id, rt = this._rt(id);
    const stop = () => !!(run && run.cancelled);
    const prog = (text) => { rt.progress = { phase: 'scan', text }; this._emitProgress(id); };
    prog('正在连接…');
    const [infoL, infoR] = await Promise.all([S.L, S.R].map(s => this._rc(d, 'operations/fsinfo', { fs: s.fs }, 60000).catch(() => null)));
    const precMs = (info) => {
      const p = info && Number(info.Precision);
      if (!p) return 1000;
      const ms = p / 1e6;
      return ms > 86400000 ? Infinity : Math.max(1000, ms);
    };
    const winL = precMs(infoL), winR = precMs(infoR);
    const crossWin = Number.isFinite(winL) && Number.isFinite(winR) ? Math.max(2000, winL, winR) : Infinity;
    const warnings = [];
    let hashType = null;
    if (job.compare === 'hash') {
      const hs = (side, info) => (side.kind === 'local' ? ['md5', 'sha1'] : (info && Array.isArray(info.Hashes) ? info.Hashes.map(x => String(x).toLowerCase()) : []));
      const a = hs(S.L, infoL), b = hs(S.R, infoR);
      hashType = ['md5', 'sha1'].find(h => a.includes(h) && b.includes(h)) || null;
      if (!hashType) warnings.push('目标不提供 MD5 / SHA1 校验和，已改为按修改时间和大小比较');
    }
    if (!Number.isFinite(winR) && !hashType) warnings.push('目标不保存文件修改时间，只能按文件大小判断变化');

    prog('正在读取文件列表…');
    const [lst, rst] = await Promise.all([this._list(d, S.L, hashType), this._list(d, S.R, hashType)]);
    if (stop()) throw Object.assign(new Error('已取消'), { cancelled: true });
    const baseHas = (k) => { for (const p in base.files) if (base.files[p][k] || base.files[p].d) return true; return false; };
    if (lst.missing) throw new Error(`本地文件夹不存在或无法访问：${S.L.root}`);
    if (rst.missing) {
      if (baseHas('r')) throw new Error(`${S.R.label}目录不存在或无法访问。之前同步过的文件都在这个目录里，为防止误删本地文件已停止同步；如果确实更换了目录，请在“概况”中重置同步记录`);
      warnings.push(`${S.R.label}目录还不存在，同步时会自动创建`);
    }
    const filter = core.compileFilters(job.excludes);
    if (hashType) {
      for (const [side, map, key] of [[S.L, lst.map, 'l'], [S.R, rst.map, 'r']]) {
        if (side.kind !== 'local') continue;
        await this._hashLocal(side, map, base, key, hashType, filter, (n, t) => prog(`正在计算${side.label}文件校验和… ${n} / ${t}`), stop);
      }
    }
    prog('正在比较…');
    const res = core.plan({ L: lst.map, R: rst.map, B: base.files, mode: job.mode, conflict: job.conflict, filter, winL, winR, crossWin, maxSize: job.maxSizeMB * 1048576 });
    const pl = { at: Date.now(), items: res.items, summary: res.summary, warnings, hashType, rootMissing: rst.missing, counts: { l: lst.map.size, r: rst.map.size } };
    this.plans.set(id, pl);
    rt.conflicts = res.summary.conflicts;
    return pl;
  }

  async compare(id) {
    const job = this._job(id);
    if (!job) throw new Error('同步任务不存在');
    if (this.active.has(id) || this.queue.some(q => q.id === id)) throw new Error('正在同步，请等同步完成后再比对');
    if (this.scanning.has(id)) return this.scanning.get(id);
    const rt = this._rt(id);
    const prev = rt.state;
    const p = (async () => {
      rt.state = 'scanning'; rt.progress = { phase: 'scan', text: '正在连接…' }; this._emit(id);
      try {
        const S = this._sides(job);
        const d = await this._daemon(job);
        const pl = await this._scan(job, d, S, this._loadBase(id), null);
        return this._planView(job, S, pl);
      } finally {
        this.scanning.delete(id);
        rt.state = prev === 'error' || prev === 'blocked' ? prev : 'idle';
        rt.progress = null;
        this._releaseDaemon(id);
        this._emit(id);
      }
    })();
    this.scanning.set(id, p);
    return p;
  }
  _planView(job, S, pl) {
    return { at: pl.at, items: pl.items.filter(it => it.st !== 'gone'), summary: pl.summary, warnings: pl.warnings, hashType: pl.hashType,
      counts: pl.counts, labels: { L: S.L.label, R: S.R.label }, mode: job.mode };
  }

  /* ================= 执行同步 ================= */
  request(id, trigger) {
    const job = this._job(id);
    if (!job || this.paused || !job.auto) return;
    const rt = this._rt(id);
    if (rt.blocked) return;
    const run = this.active.get(id);
    if (run) { run.dirty = true; return; }
    if (this.queue.some(q => q.id === id) || this.scanning.has(id)) return;
    this.run(id, { trigger }).catch(() => { });
  }

  _acquire(id) {
    if (this.slots < MAX_PARALLEL) { this.slots++; return Promise.resolve(); }
    const rt = this._rt(id);
    rt.state = 'queued'; rt.progress = null; this._emit(id);
    return new Promise(res => this.queue.push({ id, res }));
  }
  _releaseSlot() {
    const q = this.queue.shift();
    if (q) q.res(); else this.slots = Math.max(0, this.slots - 1);
  }

  async run(id, opts = {}) {
    const job = this._job(id);
    if (!job) throw new Error('同步任务不存在');
    const trigger = opts.trigger || 'manual';
    if (this.active.has(id) || this.queue.some(q => q.id === id)) throw new Error('该任务正在同步或排队中');
    if (this.scanning.has(id)) throw new Error('正在比对，请稍后再试');
    const got = await this._acquire(id);
    if (got === 'cancel') {
      const rt = this._rt(id); rt.state = 'idle'; this._emit(id);
      return { result: 'cancelled', counts: {} };
    }
    return this._execute(job, { ...opts, trigger });
  }

  cancel(id) {
    const qi = this.queue.findIndex(q => q.id === id);
    if (qi >= 0) { const [q] = this.queue.splice(qi, 1); q.res('cancel'); return true; }
    const run = this.active.get(id);
    if (!run) return false;
    run.cancelled = true;
    this._killDaemon(id, true);   // 结束 rcd 会立即中断正在进行的传输
    return true;
  }

  async _execute(job, opts) {
    const id = job.id, rt = this._rt(id);
    const run = {
      t: Date.now(), trigger: opts.trigger, cancelled: false, dirty: false, touched: new Set(), baseDirty: false,
      counts: { up: 0, down: 0, delL: 0, delR: 0, kept: 0, dirs: 0, conflicts: 0, skipped: 0, errors: 0, bytesUp: 0, bytesDown: 0 },
      log: [], logTotal: 0, opsTotal: 0, opsDone: 0, bytesTotal: 0, bytesDone: 0, inflight: [], inflightBytes: 0, speed: 0, phase: 'scan',
    };
    this.active.set(id, run);
    rt.state = 'scanning'; rt.error = ''; rt.pending = 0;
    rt.progress = { phase: 'scan', text: '正在连接…' };
    this._emit(id);
    let result = 'ok', error = '', guard = null, base = null, S = null, warnings = [];
    try {
      S = this._sides(job);
      if (S.R.conn && this.guard) { const msg = this.guard(S.R.conn.id); if (msg) throw new Error(msg); }
      const d = await this._daemon(job);
      run.d = d;
      await this._rc(d, 'core/stats-reset', {}, 5000).catch(() => { });
      if (S.R.conn) await this._rc(d, 'core/bwlimit', { rate: effectiveRate(S.R.conn) }, 5000).catch(() => { });
      base = this._loadBase(id);
      let pl = this.plans.get(id);
      if (!(opts.usePlan && pl && Date.now() - pl.at < PLAN_TTL)) pl = await this._scan(job, d, S, base, run);
      warnings = pl.warnings || [];
      if (run.cancelled) throw Object.assign(new Error('已取消'), { cancelled: true });
      let items = pl.items.map(it => ({ ...it }));
      if (Array.isArray(opts.only) && opts.only.length) { const only = new Set(opts.only); items = items.filter(it => only.has(it.p)); }
      core.applyOverrides(items, opts.overrides);
      if (job.deleteGuard && !opts.force) {
        let n = 0;
        for (const k in base.files) if (!base.files[k].d) n++;
        guard = core.deleteGuard(items, n, job.deleteGuardPct);
        if (guard) throw Object.assign(new Error(`本次同步将删除 ${guard.delL + guard.delR} 个文件（本地 ${guard.delL}，${S.R.label} ${guard.delR}），超过删除保护阈值，已暂停。请在“比对”中确认后再同步`), { code: 'DELETE_GUARD' });
      }
      rt.state = 'running'; run.phase = 'run';
      this._emit(id);
      await this._apply(job, d, S, items, base, run);
      if (run.cancelled) result = 'cancelled';
      else {
        result = run.counts.errors || run.counts.conflicts ? 'partial' : 'ok';
        await this._cleanupVersions(job, d, S).catch(() => { });
      }
    } catch (e) {
      if (run.cancelled || e.cancelled) result = 'cancelled';
      else if (e.code === 'DELETE_GUARD') { result = 'blocked'; error = e.message; }
      else { result = 'error'; error = e.message || String(e); }
    }
    clearInterval(run.statsTimer);
    if (base && run.baseDirty) { try { this._saveBase(id, base); } catch (e) { if (!error) error = '保存同步记录失败：' + e.message; } }
    this.active.delete(id);
    this.plans.delete(id);
    this._releaseSlot();

    const c = run.counts;
    const changes = c.up + c.down + c.delL + c.delR + c.dirs;
    const entry = { t: run.t, dur: Date.now() - run.t, trigger: run.trigger, result, error, counts: c, changes, warnings,
      log: run.log, logTotal: run.logTotal, guard: guard || undefined };
    // 自动检查且没有任何变化的记录不写入历史，避免刷屏
    if (changes || result !== 'ok' || run.trigger === 'manual' || c.conflicts) this._addHistory(id, entry);
    rt.last = { ...entry, log: undefined };
    rt.state = result === 'error' ? 'error' : result === 'blocked' ? 'blocked' : 'idle';
    rt.error = result === 'error' || result === 'blocked' ? error : '';
    rt.blocked = result === 'blocked' ? guard : null;
    if (result !== 'cancelled') rt.conflicts = c.conflicts;
    rt.progress = null;
    rt.recentTouched = run.touched; rt.recentUntil = Date.now() + 4000;
    const cur = this._job(id);
    rt.nextAt = cur && cur.auto && cur.intervalMin ? Date.now() + (result === 'error' ? Math.min(cur.intervalMin, 5) : cur.intervalMin) * 60000 : 0;
    this._releaseDaemon(id);
    this._emit(id);
    this.emit('finished', { id, name: job.name, entry: rt.last });
    if (S && S.R.conn && (c.up || c.delR || c.dirs || c.kept) && this.onRemoteChanged) { try { this.onRemoteChanged(S.R.conn.id); } catch { /* ignore */ } }
    if (run.dirty && cur && cur.auto && !this.paused && result !== 'blocked' && result !== 'cancelled') setTimeout(() => this.request(id, 'watch'), cur.delaySec * 1000);
    return { ...entry, log: undefined };
  }

  async _apply(job, d, S, items, base, run) {
    const id = job.id;
    const B = base.files;
    const verDir = `${core.META_DIR}/versions/${core.stamp(run.t)}`;
    const C = run.counts;
    const log = (e) => { run.logTotal++; if (run.log.length < LOG_MAX) run.log.push(e); };

    // 不需要读写文件的项目：只更新同步记录
    for (const it of items) {
      if (it.act === 'none' || it.act === 'base') { B[it.p] = it.d ? { d: 1 } : { l: it.l, r: it.r }; run.baseDirty = true; }
      else if (it.act === 'forget') { delete B[it.p]; run.baseDirty = true; }
      else if (it.act === 'skip') {
        if (it.st === 'conflict') { C.conflicts++; log({ p: it.p, act: 'conflict', cf: it.cf }); }
        else { C.skipped++; if (it.st === 'case' || it.user) log({ p: it.p, act: 'skip', why: it.st === 'case' ? 'case' : 'user' }); }
      }
    }
    const io = items.filter(it => core.IO_ACTS.has(it.act));
    run.opsTotal = io.length;
    run.bytesTotal = io.reduce((n, it) => n + (it.act === 'toR' ? it.l.s : it.act === 'toL' ? it.r.s : it.act === 'keepBoth' ? it.l.s + it.r.s : 0), 0);
    this._emitProgress(id);
    if (!io.length) return;

    run.statsTimer = setInterval(async () => {
      try {
        const s = await this._rc(d, 'core/stats', {}, 3000);
        run.speed = s.speed || 0;
        run.inflight = (s.transferring || []).slice(0, 6).map(t => ({ name: t.name, pct: t.percentage || 0, size: t.size || 0, bytes: t.bytes || 0, speed: t.speed || 0 }));
        run.inflightBytes = (s.transferring || []).reduce((n, t) => n + (t.bytes || 0), 0);
        this._emitProgress(id);
      } catch { /* ignore */ }
    }, 1000);

    // 记录本次写入的本地路径，避免实时监视把自己的写入当成新的变化
    const touch = (side, p) => {
      if (side.kind !== 'local') return;
      const k = side.root.toLowerCase() + '|';
      let q = p.toLowerCase();
      run.touched.add(k + q);
      while (q.includes('/')) { q = q.slice(0, q.lastIndexOf('/')); run.touched.add(k + q); }
    };
    const stat = async (side, p) => {
      const r = await this._rc(d, 'operations/stat', { fs: side.fs, remote: p, opt: { noMimeType: true } }, 120000);
      const it = r && r.item;
      if (!it) return null;
      return it.IsDir ? { d: 1 } : { s: Number(it.Size) || 0, m: core.parseTime(it.ModTime) };
    };
    const move = (side, from, to) => this._rc(d, 'operations/movefile', { srcFs: side.fs, srcRemote: from, dstFs: side.fs, dstRemote: to });
    // 覆盖前先把旧文件移到版本目录；复制失败时移回原处
    const copy = async (src, dst, p, dstExists) => {
      let saved = false;
      touch(dst, p);
      if (dstExists && job.versioning) { await move(dst, p, `${verDir}/${p}`); saved = true; }
      try { await this._rc(d, 'operations/copyfile', { srcFs: src.fs, srcRemote: p, dstFs: dst.fs, dstRemote: p }); }
      catch (e) { if (saved && !run.cancelled) await move(dst, `${verDir}/${p}`, p).catch(() => { }); throw e; }
    };
    const remove = async (side, p) => {
      touch(side, p);
      if (job.versioning) return move(side, p, `${verDir}/${p}`);
      if (side.kind === 'local') {
        try { await shell.trashItem(path.join(side.root, ...p.split('/'))); return; } catch { /* 回收站不可用时直接删除 */ }
      }
      return this._rc(d, 'operations/deletefile', { fs: side.fs, remote: p });
    };
    const hashed = (meta, h) => (meta && h ? { ...meta, h } : meta);
    const fileAt = (m) => (m && !m.d ? m : null);

    const doOne = async (it) => {
      const p = it.p;
      switch (it.act) {
        case 'toR':
          await copy(S.L, S.R, p, !!fileAt(it.r));
          B[p] = { l: it.l, r: hashed(await stat(S.R, p), it.l.h) };
          C.up++; C.bytesUp += it.l.s; break;
        case 'toL':
          await copy(S.R, S.L, p, !!fileAt(it.l));
          B[p] = { l: hashed(await stat(S.L, p), it.r.h), r: it.r };
          C.down++; C.bytesDown += it.r.s; break;
        case 'delL': await remove(S.L, p); delete B[p]; C.delL++; break;
        case 'delR': await remove(S.R, p); delete B[p]; C.delR++; break;
        case 'keepBoth': {   // 目标端的版本改名为“冲突副本”并复制到本地，再把本地版本上传
          const cn = core.conflictName(p, S.R.label, run.t);
          touch(S.L, cn);
          await move(S.R, p, cn);
          await this._rc(d, 'operations/copyfile', { srcFs: S.R.fs, srcRemote: cn, dstFs: S.L.fs, dstRemote: cn });
          await this._rc(d, 'operations/copyfile', { srcFs: S.L.fs, srcRemote: p, dstFs: S.R.fs, dstRemote: p });
          B[p] = { l: it.l, r: hashed(await stat(S.R, p), it.l.h) };
          B[cn] = { l: hashed(await stat(S.L, cn), it.r.h), r: hashed(await stat(S.R, cn), it.r.h) };
          C.up++; C.down++; C.kept++; C.bytesUp += it.l.s; C.bytesDown += it.r.s;
          it.note = cn.split('/').pop();
          break;
        }
        case 'mkL': touch(S.L, p); await this._rc(d, 'operations/mkdir', { fs: S.L.fs, remote: p }); B[p] = { d: 1 }; C.dirs++; break;
        case 'mkR': await this._rc(d, 'operations/mkdir', { fs: S.R.fs, remote: p }); B[p] = { d: 1 }; C.dirs++; break;
        case 'rmL': case 'rmR': {
          const side = it.act === 'rmL' ? S.L : S.R;
          touch(side, p);
          delete B[p];
          try { await this._rc(d, 'operations/rmdir', { fs: side.fs, remote: p }); C.dirs++; }
          catch { it.note = '文件夹不为空，已保留'; }   // 里面还有新文件时保留文件夹
          break;
        }
      }
      run.baseDirty = true;
    };
    const exec = async (it) => {
      if (run.cancelled) return;
      try { await doOne(it); log({ p: it.p, act: it.act, ok: 1, note: it.note }); }
      catch (e) {
        if (run.cancelled) return;
        C.errors++;
        log({ p: it.p, act: it.act, err: itemError(e.message) });
      }
      run.opsDone++;
      if (COPY_ACTS.has(it.act)) run.bytesDone += it.act === 'toR' ? it.l.s : it.act === 'toL' ? it.r.s : it.l.s + it.r.s;
      this._emitProgress(id);
    };
    const depth = (p) => p.split('/').length;
    const mkdirs = io.filter(it => it.act === 'mkL' || it.act === 'mkR').sort((a, b) => depth(a.p) - depth(b.p));
    const files = io.filter(it => !it.d);
    const rmdirs = io.filter(it => it.act === 'rmL' || it.act === 'rmR').sort((a, b) => depth(b.p) - depth(a.p));
    for (const it of mkdirs) await exec(it);
    await pool(files, job.concurrency, exec, () => run.cancelled);
    for (const it of rmdirs) await exec(it);
  }

  // 清理超过保留天数的历史版本（每 12 小时最多一次）
  async _cleanupVersions(job, d, S) {
    const rt = this._rt(job.id);
    if (!job.versioning || Date.now() - (rt.lastCleanup || 0) < 12 * 3600000) return;
    rt.lastCleanup = Date.now();
    const cutoff = Date.now() - job.keepDays * 86400000;
    for (const side of [S.L, S.R]) {
      let res;
      try { res = await this._rc(d, 'operations/list', { fs: side.fs, remote: `${core.META_DIR}/versions`, opt: { dirsOnly: true, noModTime: true, noMimeType: true } }, 120000); }
      catch { continue; }
      for (const it of res.list || []) {
        const t = core.parseStamp(it.Name);
        if (t && t < cutoff) await this._rc(d, 'operations/purge', { fs: side.fs, remote: `${core.META_DIR}/versions/${it.Name}` }).catch(() => { });
      }
    }
  }

  /* ================= 差异与文件操作 ================= */
  async _fetch(d, side, p) {
    if (side.kind === 'local') {
      const abs = path.join(side.root, ...p.split('/'));
      if (fs.existsSync(abs)) return { file: abs, temp: false };
    }
    const dir = path.join(this.tempDir, crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    const name = (p.split('/').pop() || 'file').replace(/[\\/:*?"<>|]/g, '_');
    await this._rc(d, 'operations/copyfile', { srcFs: side.fs, srcRemote: p, dstFs: dir, dstRemote: name });
    return { file: path.join(dir, name), temp: true, dir };
  }
  async _statSide(d, side, p, hashType) {
    const opt = { noMimeType: true };
    if (hashType) { opt.showHash = true; opt.hashTypes = [hashType]; }
    const r = await this._rc(d, 'operations/stat', { fs: side.fs, remote: p, opt }, 60000).catch(() => null);
    const it = r && r.item;
    if (!it || it.IsDir) return null;
    return { size: Number(it.Size) || 0, mtime: core.parseTime(it.ModTime), hash: it.Hashes && hashType ? String(it.Hashes[hashType] || '').toLowerCase() : '' };
  }
  async _withDaemon(id, fn) {
    const job = this._job(id);
    if (!job) throw new Error('同步任务不存在');
    const S = this._sides(job);
    const d = await this._daemon(job);
    try { return await fn(job, S, d); } finally { this._releaseDaemon(id); }
  }

  diff(id, p, opts = {}) {
    p = String(p || '');
    return this._withDaemon(id, async (job, S, d) => {
      const read = async (side) => {
        const st = await this._statSide(d, side, p);
        if (!st) return { info: { exists: false } };
        const info = { exists: true, size: st.size, mtime: st.mtime };
        if (st.size > DIFF_MAX) return { info, tooBig: true };
        const f = await this._fetch(d, side, p);
        let buf;
        try { buf = fs.readFileSync(f.file); } finally { if (f.temp) fs.rm(f.dir, { recursive: true, force: true }, () => { }); }
        const dec = core.decodeText(buf);
        if (!dec) return { info: { ...info, enc: '二进制' }, binary: true };
        return { info: { ...info, enc: dec.enc, eol: core.eolOf(dec.text) }, text: dec.text };
      };
      const [a, b] = await Promise.all([read(S.L), read(S.R)]);
      const res = { path: p, left: a.info, right: b.info, labels: { L: S.L.label, R: S.R.label } };
      if (a.tooBig || b.tooBig) { res.tooBig = true; res.limit = DIFF_MAX; return res; }
      if (a.binary || b.binary) { res.binary = true; return res; }
      const la = core.splitLines(a.text || ''), lb = core.splitLines(b.text || '');
      const ops = core.diffLines(la, lb, { ignoreWs: !!opts.ignoreWs, ignoreCase: !!opts.ignoreCase });
      if (!ops) { res.tooMany = true; return res; }
      res.rows = core.toRows(ops);
      res.a = la; res.b = lb;
      res.identical = res.rows.every(r => r[0] === 0);
      res.left.lines = la.length; res.right.lines = lb.length;
      return res;
    });
  }

  // 按内容（MD5）比较两侧文件：服务器能提供 MD5 时直接读取，否则下载到临时目录计算
  hashCompare(id, p) {
    return this._withDaemon(id, async (job, S, d) => {
      const one = async (side) => {
        if (side.kind !== 'local') {
          const st = await this._statSide(d, side, p, 'md5');
          if (!st) throw new Error(`${side.label}文件不存在`);
          if (st.hash) return { hash: st.hash, size: st.size, server: true };
        }
        const f = await this._fetch(d, side, p);
        try { return { hash: await hashFile(f.file, 'md5'), size: fs.statSync(f.file).size, downloaded: f.temp }; }
        finally { if (f.temp) fs.rm(f.dir, { recursive: true, force: true }, () => { }); }
      };
      const [l, r] = await Promise.all([one(S.L), one(S.R)]);
      return { same: l.hash === r.hash, l, r, algo: 'MD5' };
    });
  }

  external(id, p, tool) {
    if (!tool || !fs.existsSync(tool) || !/\.exe$/i.test(tool)) throw new Error('请先在“设置 → 文件夹同步”中指定外部比较工具（例如 WinMerge、Beyond Compare）');
    return this._withDaemon(id, async (job, S, d) => {
      const [a, b] = await Promise.all([this._fetch(d, S.L, p), this._fetch(d, S.R, p)]);
      const child = spawn(tool, [a.file, b.file], { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', () => { });
      child.unref();
      return true;
    });
  }

  localPathOf(id, which, p) {
    const job = this._job(id);
    if (!job) throw new Error('同步任务不存在');
    const roots = { local: job.localPath, target: job.target.type === 'local' ? job.target.localPath : null };
    const root = roots[which] || null;
    if (!root) return null;
    if (!p) return root;
    const rel = String(p).split('/').filter(s => s && s !== '..');
    return path.join(root, ...rel);
  }

  /* ================= 远程目录浏览（新建任务时选择目录） ================= */
  async _remoteCmd(connId, sub, cmdArgs) {
    const conn = store.getConnection(connId, true);
    if (!conn) throw new Error('连接不存在');
    if (!fs.existsSync(rclone.rclonePath())) throw new Error('缺少组件 rclone.exe');
    const ob = await rclone.obscure(conn.password);
    const spec = `${rclone.remoteName(conn)}:${remoteRoot(conn, sub)}`;
    const args = [...cmdArgs(spec), '--contimeout', '10s', '--timeout', '20s', '--retries', '1', '--low-level-retries', '1'];
    if (conn.insecureTls) args.push('--no-check-certificate');
    const r = await rclone.run(args, { env: rclone.buildEnv(conn, ob), timeout: 45000 });
    if (r.code !== 0) throw new Error(rclone.humanize(r.err));
    return r.out;
  }
  async browseRemote(connId, sub) {
    const out = await this._remoteCmd(connId, sub, (spec) => ['lsjson', spec, '--dirs-only', '--no-modtime', '--no-mimetype']);
    let list = [];
    try { list = JSON.parse(out || '[]'); } catch { /* ignore */ }
    return list.filter(x => x.IsDir && x.Name !== core.META_DIR).map(x => x.Name).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }
  async mkdirRemote(connId, sub) {
    await this._remoteCmd(connId, sub, (spec) => ['mkdir', spec]);
    return true;
  }

  /* ================= 自动同步 ================= */
  _setupAuto(job) {
    const rt = this._rt(job.id);
    rt.nextAt = job.auto && job.intervalMin ? Date.now() + job.intervalMin * 60000 : 0;
    this._setupWatch(job);
  }
  _stopWatch(id) {
    const w = this.watchers.get(id);
    if (!w) return;
    this.watchers.delete(id);
    clearTimeout(w.timer); clearTimeout(w.retry);
    for (const fw of w.ws) { try { fw.close(); } catch { /* ignore */ } }
    this._rt(id).pending = 0;
  }
  _setupWatch(job) {
    this._stopWatch(job.id);
    const rt = this._rt(job.id);
    rt.watchErr = '';
    if (!job.auto || !job.watch) return;
    const roots = [job.localPath];
    if (job.target.type === 'local') roots.push(job.target.localPath);
    const filter = core.compileFilters(job.excludes);
    const w = { ws: [], timer: null, retry: null };
    this.watchers.set(job.id, w);
    const fail = (msg) => {
      rt.watchErr = msg;
      for (const fw of w.ws) { try { fw.close(); } catch { /* ignore */ } }
      w.ws = [];
      clearTimeout(w.retry);
      w.retry = setTimeout(() => { const j = this._job(job.id); if (j && this.watchers.get(job.id) === w) this._setupWatch(j); }, 60000);
      this._emit(job.id);
    };
    for (const root of roots) {
      try {
        const fw = fs.watch(root, { recursive: true }, (_ev, name) => this._onFsEvent(job.id, root, name, filter));
        fw.on('error', () => fail('实时监视已中断（文件夹可能被移动或删除），1 分钟后重试'));
        w.ws.push(fw);
      } catch (e) {
        fail(`无法监视文件夹变化：${e.code === 'ENOENT' ? '文件夹不存在' : e.message}，1 分钟后重试`);
        return;
      }
    }
  }
  _onFsEvent(id, root, name, filter) {
    if (this.paused) return;
    const job = this._job(id);
    if (!job || !job.auto) return;
    const rel = String(name || '').replace(/\\/g, '/');
    if (rel) {
      const low = rel.toLowerCase();
      if (low === core.META_DIR || low.startsWith(core.META_DIR + '/') || filter(rel, false)) return;
    }
    const key = root.toLowerCase() + '|' + rel.toLowerCase();
    const run = this.active.get(id);
    if (run) { if (!run.touched.has(key)) run.dirty = true; return; }
    const rt = this._rt(id);
    if (rt.recentTouched && Date.now() < rt.recentUntil && rt.recentTouched.has(key)) return;
    if (rt.blocked) return;
    const w = this.watchers.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    const first = !rt.pending;
    rt.pending = Date.now() + job.delaySec * 1000;
    w.timer = setTimeout(() => { w.timer = null; rt.pending = 0; this.request(id, 'watch'); }, job.delaySec * 1000);
    if (first) this._emit(id);
  }
  _tickAuto() {
    const now = Date.now();
    for (const j of this.jobs) {
      const rt = this._rt(j.id);
      const run = this.active.get(j.id);
      if (run && run.d && j.target.type === 'remote') {   // 按时段限速：运行中同步也随时段切换
        const c = store.getConnection(j.target.connId);
        if (c) this._rc(run.d, 'core/bwlimit', { rate: effectiveRate(c) }, 3000).catch(() => { });
      }
      if (!j.auto || this.paused || !j.intervalMin || !rt.nextAt || now < rt.nextAt) continue;
      if (run || this.scanning.has(j.id) || rt.blocked) continue;
      rt.nextAt = now + j.intervalMin * 60000;
      this.request(j.id, 'interval');
    }
  }

  /* ================= 事件 ================= */
  _progress(id) {
    const run = this.active.get(id);
    const rt = this._rt(id);
    if (run && run.phase === 'run') {
      return { phase: 'run', done: run.opsDone, total: run.opsTotal, bytesDone: run.bytesDone + run.inflightBytes, bytesTotal: run.bytesTotal,
        speed: run.speed, inflight: run.inflight, errors: run.counts.errors };
    }
    return rt.progress;
  }
  _emit(id) { const j = this._job(id); if (j) this.emit('changed', this.view(j)); }
  _emitProgress(id) {
    const rt = this._rt(id);
    const now = Date.now();
    if (now - (rt._pe || 0) < 300) {
      if (!rt._pt) rt._pt = setTimeout(() => { rt._pt = null; this._emitProgress(id); }, 300);
      return;
    }
    rt._pe = now;
    this.emit('progress', { id, state: rt.state, progress: this._progress(id) });
  }

  anyActive() { return this.active.size > 0; }
  // 退出程序：中断所有同步（已完成的文件会写入同步记录），结束 rcd
  async shutdown() {
    for (const q of this.queue.splice(0)) q.res('cancel');
    for (const id of [...this.active.keys()]) this.cancel(id);
    for (let i = 0; i < 30 && this.active.size; i++) await sleep(100);
    for (const id of [...this.daemons.keys()]) this._killDaemon(id, true);
    for (const id of [...this.watchers.keys()]) this._stopWatch(id);
    try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

module.exports = { SyncManager, remoteRoot, itemError };
