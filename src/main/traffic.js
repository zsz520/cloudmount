'use strict';
// 流量计：每秒采样各挂载进程的传输统计，区分上行/下行，按小时/天持久化，并负责限速调度与流量配额
const EventEmitter = require('events');
const fs = require('fs');
const store = require('./store');
const { rcCall } = require('./mountManager');
const rclone = require('./rclone');
const { effectiveRate } = require('./bandwidth');

const RT_WINDOW = 300;              // 实时曲线保留 300 秒
const HISTORY_MAX = 500;            // 最近完成的传输记录条数
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const GB = 1024 ** 3;

function periodOf(resetDay, now = new Date()) {
  let y = now.getFullYear(), m = now.getMonth();
  if (now.getDate() < resetDay) { m -= 1; if (m < 0) { m = 11; y -= 1; } }
  const start = new Date(y, m, resetDay);
  const end = new Date(y, m + 1, resetDay - 1);
  return { start: dayKey(start), end: dayKey(end) };
}

class Traffic extends EventEmitter {
  constructor(mm) {
    super();
    this.mm = mm;
    this.data = store.readJSON('traffic.json', null) || {};
    this.data.days = this.data.days || {};
    this.data.alerts = this.data.alerts || {};
    this.data.overrides = this.data.overrides || {};
    this.prune();
    this.rt = new Map();          // id -> [{t,u,d}]
    this.rtTotal = [];
    this.last = new Map();        // id -> 采样状态
    this.active = [];
    this.queue = [];
    this.history = [];
    this.dirty = false;
    this.ticking = false;
  }

  start() {
    this.timer = setInterval(() => this.tick(), 1000);
    this.saveTimer = setInterval(() => this.save(), 30000);
    this.bwTimer = setInterval(() => this.applyBandwidthAll(), 20000);
  }

  save() {
    if (!this.dirty) return;
    try { store.writeJSON('traffic.json', this.data); this.dirty = false; } catch { /* 下次再试 */ }
  }

  prune() {
    const keep = store.getSettings().trafficRetentionDays || 400;
    const cutoff = dayKey(new Date(Date.now() - keep * 86400000));
    for (const k of Object.keys(this.data.days)) if (k < cutoff) delete this.data.days[k];
  }

  reset() {
    this.data = { days: {}, alerts: {}, overrides: {} };
    this.dirty = true;
    this.save();
  }

  /* ---------------- 采样 ---------------- */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    const now = Date.now();
    const per = {};
    const active = [], queue = [];
    try {
      await Promise.all(this.mm.mountedIds().map(async (id) => {
        const r = await this.sample(id, now).catch(() => null);
        if (!r) return;
        per[id] = r.rate;
        active.push(...r.active);
        queue.push(...r.queue);
      }));
    } finally { this.ticking = false; }
    this.active = active;
    this.queue = queue;
    let tu = 0, td = 0;
    for (const c of store.listConnections()) {
      const v = per[c.id] || { u: 0, d: 0 };
      per[c.id] = v;
      tu += v.u; td += v.d;
      const arr = this.rt.get(c.id) || [];
      arr.push({ t: now, u: v.u, d: v.d });
      if (arr.length > RT_WINDOW) arr.splice(0, arr.length - RT_WINDOW);
      this.rt.set(c.id, arr);
    }
    this.rtTotal.push({ t: now, u: tu, d: td });
    if (this.rtTotal.length > RT_WINDOW) this.rtTotal.splice(0, this.rtTotal.length - RT_WINDOW);
    this.emit('tick', { t: now, per, total: { u: tu, d: td }, active: active.length, queued: queue.length });
  }

  async sample(id, now) {
    const m = this.mm.get(id);
    const [st, q, tr] = await Promise.all([
      rcCall(m, 'core/stats', {}, 2500),
      rcCall(m, 'vfs/queue', {}, 2500).catch(() => ({})),
      rcCall(m, 'core/transferred', {}, 2500).catch(() => ({})),
    ]);
    let L = this.last.get(id);
    const doneKey = (x) => `${x.name}|${x.timestamp || ''}|${x.bytes || 0}|${x.error || ''}`;
    if (!L || L.rcPort !== m.rcPort) {
      L = { rcPort: m.rcPort, bytes: st.bytes || 0, t: now, names: new Map(), queueSeen: new Map(), seenDone: new Set() };
      for (const x of tr.transferred || []) L.seenDone.add(doneKey(x));
      this.last.set(id, L);
    }
    const bytesNow = st.bytes || 0;
    const total = bytesNow >= L.bytes ? bytesNow - L.bytes : bytesNow;   // 计数器重置时
    const dt = Math.max(0.25, (now - L.t) / 1000);
    L.bytes = bytesNow; L.t = now;

    // 上传队列中出现过的文件 → 判定为上行
    const qItems = q.queue || [];
    for (const it of qItems) L.queueSeen.set(it.name, now);
    for (const [n, t] of L.queueSeen) if (now - t > 180000) L.queueSeen.delete(n);
    // 优先用传输记录里的 srcFs/dstFs 判断方向：目标是远程即上传，来源是远程即下载
    const rn = rclone.remoteName({ id });
    const dirOf = (x) => {
      if (x.dstFs && String(x.dstFs).startsWith(rn)) return 'up';
      if (x.srcFs && String(x.srcFs).startsWith(rn)) return 'down';
      return null;
    };
    const isUp = (name) => {
      if (L.queueSeen.has(name)) return true;
      for (const qn of L.queueSeen.keys()) if (name.endsWith('/' + qn) || qn.endsWith('/' + name)) return true;
      return false;
    };

    let up = 0;
    const cur = new Map();
    const active = [];
    for (const t of st.transferring || []) {
      const prev = L.names.get(t.name);
      const dir = prev ? prev.dir : (dirOf(t) || (isUp(t.name) ? 'up' : 'down'));
      const delta = Math.max(0, (t.bytes || 0) - (prev ? prev.bytes : 0));
      if (dir === 'up') up += delta;
      cur.set(t.name, { bytes: t.bytes || 0, dir });
      active.push({ connId: id, name: t.name, size: t.size || 0, bytes: t.bytes || 0, percentage: t.percentage || 0,
        speed: t.speedAvg || t.speed || 0, eta: t.eta ?? null, dir });
    }
    for (const x of tr.transferred || []) {
      const k = doneKey(x);
      if (L.seenDone.has(k)) continue;
      L.seenDone.add(k);
      if (x.checked || (x.what && x.what !== 'transferring')) continue;
      const prev = L.names.get(x.name);
      const dir = prev ? prev.dir : (dirOf(x) || (isUp(x.name) ? 'up' : 'down'));
      const delta = Math.max(0, (x.bytes || 0) - (prev ? prev.bytes : 0));
      if (dir === 'up') up += delta;
      this.history.unshift({ connId: id, name: x.name, size: x.size || 0, bytes: x.bytes || 0, dir, error: x.error || '', timestamp: x.timestamp || now });
    }
    if (this.history.length > HISTORY_MAX) this.history.length = HISTORY_MAX;
    if (L.seenDone.size > 3000) L.seenDone = new Set((tr.transferred || []).map(doneKey));
    L.names = cur;

    up = Math.min(up, total);
    const down = total - up;
    if (total > 0) this.add(id, up, down, new Date(now));
    return {
      rate: { u: Math.round(up / dt), d: Math.round(down / dt) },
      active,
      queue: qItems.map(it => ({ connId: id, id: it.id, name: it.name, size: it.size || 0, uploading: !!it.uploading, tries: it.tries || 0,
        expiry: it.expiry ?? 0, paused: !it.uploading && (it.expiry ?? 0) > 1e8 })),
    };
  }

  add(id, u, d, now) {
    const k = dayKey(now), h = now.getHours();
    const day = this.data.days[k] || (this.data.days[k] = {});
    const e = day[id] || (day[id] = { u: 0, d: 0, hu: new Array(24).fill(0), hd: new Array(24).fill(0) });
    e.u += u; e.d += d; e.hu[h] += u; e.hd[h] += d;
    this.dirty = true;
    this.checkQuota(id);
  }

  /* ---------------- 统计查询 ---------------- */
  sumRange(id, fromKey, toKey) {
    let u = 0, d = 0;
    for (const [k, day] of Object.entries(this.data.days)) {
      if (k < fromKey || k > toKey) continue;
      if (id) { const e = day[id]; if (e) { u += e.u; d += e.d; } }
      else for (const e of Object.values(day)) { u += e.u; d += e.d; }
    }
    return { u, d };
  }

  quotaStatus(id, conn = store.getConnection(id)) {
    const q = conn && conn.quota;
    if (!q || !q.enabled || !q.limitGB) return { enabled: false };
    const p = periodOf(q.resetDay);
    const s = this.sumRange(id, p.start, dayKey(new Date()));
    const used = q.count === 'down' ? s.d : q.count === 'up' ? s.u : s.u + s.d;
    const limit = q.limitGB * GB;
    const overridden = this.data.overrides[id] === p.start;
    return {
      enabled: true, used, limit, pct: used / limit, periodStart: p.start, periodEnd: p.end,
      count: q.count, action: q.action, overridden,
      blocked: q.action === 'unmount' && used >= limit && !overridden,
    };
  }

  checkQuota(id) {
    const conn = store.getConnection(id);
    const s = this.quotaStatus(id, conn);
    if (!s.enabled) return;
    const a = this.data.alerts[id] || (this.data.alerts[id] = {});
    if (a.period !== s.periodStart) { a.period = s.periodStart; a.w80 = false; a.w100 = false; }
    if (s.pct >= 0.8 && !a.w80) { a.w80 = true; this.emit('quota', { id, level: 80, status: s, name: conn.name }); }
    if (s.pct >= 1 && !a.w100) { a.w100 = true; this.emit('quota', { id, level: 100, status: s, name: conn.name }); }
  }

  quotaBlock(id) {
    const s = this.quotaStatus(id);
    if (!s.enabled || !s.blocked) return null;
    return `本周期流量配额已用尽（${(s.used / GB).toFixed(2)} / ${(s.limit / GB).toFixed(2)} GB），已暂停挂载。可在“限速与配额”中临时解除。`;
  }

  override(id) {
    const s = this.quotaStatus(id);
    if (!s.enabled) return;
    this.data.overrides[id] = s.periodStart;
    this.dirty = true;
    this.save();
  }

  summary() {
    const now = new Date();
    const today = dayKey(now);
    const monthStart = `${monthKey(now)}-01`;
    const per = {}, quota = {};
    for (const c of store.listConnections()) {
      per[c.id] = {
        today: this.sumRange(c.id, today, today),
        month: this.sumRange(c.id, monthStart, today),
        total: this.sumRange(c.id, '0000', '9999'),
      };
      quota[c.id] = this.quotaStatus(c.id, c);
    }
    return {
      today: this.sumRange(null, today, today),
      month: this.sumRange(null, monthStart, today),
      total: this.sumRange(null, '0000', '9999'),
      per, quota,
    };
  }

  series(range, id) {
    const now = new Date();
    const labels = [], up = [], down = [];
    const per = {};
    const addPer = (cid, e) => { const p = per[cid] || (per[cid] = { u: 0, d: 0 }); p.u += e.u; p.d += e.d; };
    const pick = (day) => Object.entries(day || {}).filter(([cid]) => !id || cid === id);
    if (range === 'today') {
      const day = this.data.days[dayKey(now)];
      for (let h = 0; h < 24; h++) {
        labels.push(pad(h) + ':00');
        let u = 0, d = 0;
        for (const [, e] of pick(day)) { u += e.hu[h] || 0; d += e.hd[h] || 0; }
        up.push(u); down.push(d);
      }
      for (const [cid, e] of pick(day)) addPer(cid, e);
    } else if (range === '12m') {
      for (let i = 11; i >= 0; i--) {
        const d0 = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const mk = monthKey(d0);
        labels.push(mk);
        let u = 0, d = 0;
        for (const [k, day] of Object.entries(this.data.days)) {
          if (!k.startsWith(mk)) continue;
          for (const [cid, e] of pick(day)) { u += e.u; d += e.d; addPer(cid, e); }
        }
        up.push(u); down.push(d);
      }
    } else {
      const n = range === '7d' ? 7 : 30;
      for (let i = n - 1; i >= 0; i--) {
        const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const k = dayKey(d0);
        labels.push(k.slice(5));
        let u = 0, d = 0;
        for (const [cid, e] of pick(this.data.days[k])) { u += e.u; d += e.d; addPer(cid, e); }
        up.push(u); down.push(d);
      }
    }
    return { labels, up, down, per };
  }

  realtime() {
    const per = {};
    for (const [id, arr] of this.rt) per[id] = arr;
    return { per, total: this.rtTotal };
  }

  transfers() { return { active: this.active, queue: this.queue, history: this.history.slice(0, 300) }; }

  exportCsv(file) {
    const conns = Object.fromEntries(store.listConnections().map(c => [c.id, c]));
    const rows = [['日期', '连接', '盘符', '下载(字节)', '上传(字节)', '合计(字节)', '下载(GB)', '上传(GB)']];
    for (const k of Object.keys(this.data.days).sort()) {
      for (const [cid, e] of Object.entries(this.data.days[k])) {
        const c = conns[cid];
        rows.push([k, c ? c.name : '已删除的连接', c ? c.driveLetter + ':' : '', e.d, e.u, e.u + e.d, (e.d / GB).toFixed(3), (e.u / GB).toFixed(3)]);
      }
    }
    const csv = rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n');
    fs.writeFileSync(file, '\ufeff' + csv, 'utf8');
    return rows.length - 1;
  }

  /* ---------------- 限速调度 ---------------- */
  async applyBandwidth(id, force = false) {
    const m = this.mm.get(id);
    const conn = store.getConnection(id);
    if (!m || m.status !== 'mounted' || !conn) return null;
    const rate = effectiveRate(conn);
    if (!force && m.rate === rate) return rate;
    try { await rcCall(m, 'core/bwlimit', { rate }); m.rate = rate; } catch { /* 下个周期重试 */ }
    return rate;
  }
  applyBandwidthAll() { for (const id of this.mm.mountedIds()) this.applyBandwidth(id); }
}

module.exports = { Traffic, periodOf };
