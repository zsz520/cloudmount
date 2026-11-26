'use strict';
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const cache = new Map();
const dataDir = () => app.getPath('userData');
const fileOf = (name) => path.join(dataDir(), name);

function readJSON(name, fallback) {
  if (!cache.has(name)) {
    let v;
    try { v = JSON.parse(fs.readFileSync(fileOf(name), 'utf8')); } catch { v = fallback; }
    cache.set(name, v);
  }
  return structuredClone(cache.get(name));
}
function writeJSON(name, data) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const target = fileOf(name);
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  cache.set(name, structuredClone(data));
}

// 密码使用 Windows DPAPI (safeStorage) 加密，仅当前 Windows 用户可解密
function encrypt(plain) {
  if (!plain) return '';
  if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(plain).toString('base64');
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
}
function decrypt(value) {
  if (!value) return '';
  try {
    if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    if (value.startsWith('b64:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
  } catch { /* 换了 Windows 用户等情况无法解密 */ }
  return '';
}

const PROTOCOLS = ['webdav', 'ftp', 'ftps', 'sftp'];
const FIELDS = ['name', 'protocol', 'url', 'host', 'port', 'username', 'remotePath', 'driveLetter',
  'vendor', 'tlsMode', 'cacheMode', 'cacheSizeGB', 'readOnly', 'insecureTls', 'autoMount', 'autoReconnect',
  'keyFile', 'networkMode', 'transfers', 'extraFlags', 'bw', 'quota', 'transferMode', 'writeBack', 'slowNet'];
const MODES = ['cached', 'instant', 'direct'];
const BLOCKED_FLAGS = /^--(rc|config|log-file|log-level|cache-dir|volname|bwlimit|daemon|password-command)/i;

const int = (v, min, max, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : d; };
const hhmm = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : d);

function parseExtraFlags(s) {
  const tokens = String(s || '').match(/"[^"]*"|\S+/g) || [];
  return tokens.map(t => t.replace(/^"(.*)"$/, '$1'));
}

function sanitize(input) {
  const out = {};
  for (const k of FIELDS) if (input[k] !== undefined) out[k] = input[k];
  out.name = String(out.name || '').trim().slice(0, 40);
  out.protocol = PROTOCOLS.includes(out.protocol) ? out.protocol : 'webdav';
  out.url = String(out.url || '').trim();
  out.host = String(out.host || '').trim();
  out.port = out.port ? Number(out.port) : '';
  out.username = String(out.username || '').trim();
  out.remotePath = String(out.remotePath || '').trim();
  out.driveLetter = String(out.driveLetter || '').toUpperCase().slice(0, 1);
  out.vendor = String(out.vendor || 'other');
  out.tlsMode = out.tlsMode === 'implicit' ? 'implicit' : 'explicit';
  out.cacheMode = ['off', 'minimal', 'writes', 'full'].includes(out.cacheMode) ? out.cacheMode : 'full';
  out.cacheSizeGB = int(out.cacheSizeGB, 1, 2048, 10);
  // 传输模式：cached 本地优先 / instant 即时同步 / direct 直连。旧版本只有 cacheMode，按其值迁移
  if (!MODES.includes(out.transferMode)) {
    const cm = input.cacheMode;
    out.transferMode = cm === 'writes' ? 'instant' : (cm === 'minimal' || cm === 'off') ? 'direct' : 'cached';
  }
  out.writeBack = int(out.writeBack, 0, 3600, 5);
  out.slowNet = !!out.slowNet;
  out.readOnly = !!out.readOnly;
  out.insecureTls = !!out.insecureTls;
  out.autoMount = !!out.autoMount;
  out.autoReconnect = out.autoReconnect !== false;
  out.keyFile = String(out.keyFile || '').trim();
  out.networkMode = !!out.networkMode;
  out.transfers = int(out.transfers, 1, 32, 4);
  out.extraFlags = String(out.extraFlags || '').trim().slice(0, 600);
  const bw = out.bw || {};
  out.bw = {
    mode: ['off', 'always', 'schedule'].includes(bw.mode) ? bw.mode : 'off',
    up: int(bw.up, 0, 100 * 1024 * 1024, 0),     // KB/s，0 = 不限
    down: int(bw.down, 0, 100 * 1024 * 1024, 0),
    start: hhmm(bw.start, '09:00'),
    end: hhmm(bw.end, '18:00'),
    days: Array.isArray(bw.days) ? [...new Set(bw.days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : [1, 2, 3, 4, 5],
  };
  const q = out.quota || {};
  out.quota = {
    enabled: !!q.enabled,
    limitGB: Math.max(0, Math.round((Number(q.limitGB) || 0) * 100) / 100),
    resetDay: int(q.resetDay, 1, 28, 1),
    count: ['both', 'down', 'up'].includes(q.count) ? q.count : 'both',
    action: q.action === 'unmount' ? 'unmount' : 'notify',
  };
  return out;
}

function validate(c) {
  if (!c.name) return '请填写连接名称';
  if (c.protocol === 'webdav') {
    if (!/^https?:\/\/.+/i.test(c.url)) return 'WebDAV 地址需以 http:// 或 https:// 开头';
  } else {
    if (!c.host) return '请填写服务器地址';
    if (c.port && (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535)) return '端口范围应为 1-65535';
  }
  if (!/^[D-Z]$/.test(c.driveLetter)) return '请选择一个盘符（D-Z）';
  if (c.quota.enabled && !(c.quota.limitGB > 0)) return '请填写有效的流量配额';
  for (const t of parseExtraFlags(c.extraFlags)) {
    if (BLOCKED_FLAGS.test(t)) return `自定义参数 ${t} 由 CloudMount 管理，不能手动指定`;
  }
  return null;
}

const DEFAULT_SETTINGS = {
  openAtLogin: false, closeToTray: true, trayHintShown: false, cacheDir: '',
  trafficRetentionDays: 400, notifyDisconnect: true, notifyQuota: true,
  // 文件夹同步
  diffTool: '', notifySync: false, notifySyncIssue: true, syncAutoPaused: false,
};

const publicView = (c) => { const { password, ...rest } = c; return { ...rest, ...sanitize(c), hasPassword: !!password }; };

const store = {
  validate, sanitize, parseExtraFlags,
  listConnections() { return readJSON('connections.json', []).map(publicView); },
  getConnection(id, withSecret = false) {
    const c = readJSON('connections.json', []).find(x => x.id === id);
    if (!c) return null;
    if (!withSecret) return publicView(c);
    return { ...c, ...sanitize(c), password: decrypt(c.password) };
  },
  saveConnection(input) {
    const list = readJSON('connections.json', []);
    const existing = input.id ? list.find(x => x.id === input.id) : null;
    const clean = sanitize({ ...(existing || {}), ...input });
    const err = validate(clean);
    if (err) throw new Error(err);
    const record = { ...(existing || {}), ...clean, id: existing ? existing.id : crypto.randomBytes(4).toString('hex') };
    if (typeof input.password === 'string' && input.password.length) record.password = encrypt(input.password);
    else if (input.clearPassword) record.password = '';
    else record.password = existing ? (existing.password || '') : '';
    record.updatedAt = Date.now();
    if (existing) list[list.indexOf(existing)] = record;
    else { record.createdAt = Date.now(); list.push(record); }
    writeJSON('connections.json', list);
    return store.getConnection(record.id);
  },
  patchConnection(id, patch) {
    const list = readJSON('connections.json', []);
    const i = list.findIndex(x => x.id === id);
    if (i < 0) throw new Error('连接不存在');
    const merged = sanitize({ ...list[i], ...patch });
    const err = validate(merged);
    if (err) throw new Error(err);
    list[i] = { ...list[i], ...merged, id, password: list[i].password, updatedAt: Date.now() };
    writeJSON('connections.json', list);
    return store.getConnection(id);
  },
  deleteConnection(id) {
    writeJSON('connections.json', readJSON('connections.json', []).filter(x => x.id !== id));
  },
  duplicateConnection(id, letter) {
    const list = readJSON('connections.json', []);
    const src = list.find(x => x.id === id);
    if (!src) throw new Error('连接不存在');
    const copy = { ...structuredClone(src), id: crypto.randomBytes(4).toString('hex'), name: (src.name + ' 副本').slice(0, 40),
      driveLetter: letter, autoMount: false, createdAt: Date.now(), updatedAt: Date.now() };
    list.push(copy);
    writeJSON('connections.json', list);
    return store.getConnection(copy.id);
  },
  exportConnections() {
    return readJSON('connections.json', []).map(c => { const { password, id, createdAt, updatedAt, ...rest } = c; return rest; });
  },
  importConnections(items, freeLetters) {
    const list = readJSON('connections.json', []);
    const used = new Set(list.map(c => c.driveLetter));
    const pool = freeLetters.filter(l => !used.has(l));
    let added = 0, skipped = 0;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') { skipped++; continue; }
      const c = sanitize(raw);
      if (!c.driveLetter || used.has(c.driveLetter) || !freeLetters.includes(c.driveLetter)) c.driveLetter = pool.pop() || '';
      if (validate(c)) { skipped++; continue; }
      used.add(c.driveLetter);
      list.push({ ...c, id: crypto.randomBytes(4).toString('hex'), password: '', autoMount: false, createdAt: Date.now(), updatedAt: Date.now() });
      added++;
    }
    writeJSON('connections.json', list);
    return { added, skipped };
  },
  getSettings() { return { ...DEFAULT_SETTINGS, ...readJSON('settings.json', {}) }; },
  setSettings(patch) {
    const next = { ...store.getSettings(), ...patch };
    writeJSON('settings.json', next);
    return next;
  },
  readJSON, writeJSON,
};

module.exports = store;
