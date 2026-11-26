'use strict';
// 文件夹同步：纯逻辑部分（任务配置清洗、排除规则、同步计划、文本差异）
// 不依赖 Electron，可以直接用 node 做单元测试（见 docs/ARCHITECTURE.md 16 节）

const META_DIR = '.cloudmount';                     // 每个同步根目录下的元数据目录（历史版本），永远不参与同步
const PARTIAL_RE = /\.[0-9a-f]{8}\.partial$/i;      // rclone 传输中的临时文件，永远不参与同步
const MODES = ['two-way', 'mirror-r', 'mirror-l', 'update-r', 'update-l'];
const CONFLICTS = ['ask', 'newer', 'local', 'target', 'keepBoth'];
const COMPARES = ['mtime', 'hash'];
const DEFAULT_EXCLUDES = ['Thumbs.db', 'desktop.ini', '.DS_Store', '~$*', '*.tmp', '$RECYCLE.BIN/', 'System Volume Information/'].join('\n');
// 需要读写文件的动作
const IO_ACTS = new Set(['toR', 'toL', 'delL', 'delR', 'keepBoth', 'mkL', 'mkR', 'rmL', 'rmR']);

const pad = (n) => String(n).padStart(2, '0');
const int = (v, min, max, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : d; };

/* ================= 任务配置 ================= */
const isAbsWin = (p) => /^[a-zA-Z]:\\/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p);
function normLocal(p) {
  let s = String(p || '').trim().replace(/\//g, '\\');
  if (/^[a-zA-Z]:$/.test(s)) s += '\\';
  s = s.slice(0, 2) + s.slice(2).replace(/\\{2,}/g, '\\');
  if (s.length > 3) s = s.replace(/\\+$/, '');
  return s;
}
const normRemoteSub = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
const withSep = (p) => (p.endsWith('\\') ? p : p + '\\').toLowerCase();

function sanitizeJob(input = {}) {
  const t = input.target || {};
  return {
    name: String(input.name || '').trim().slice(0, 40),
    localPath: normLocal(input.localPath),
    target: t.type === 'local'
      ? { type: 'local', localPath: normLocal(t.localPath) }
      : { type: 'remote', connId: String(t.connId || '').replace(/[^a-z0-9]/gi, '').slice(0, 16), remotePath: normRemoteSub(t.remotePath) },
    mode: MODES.includes(input.mode) ? input.mode : 'two-way',
    conflict: CONFLICTS.includes(input.conflict) ? input.conflict : 'ask',
    compare: COMPARES.includes(input.compare) ? input.compare : 'mtime',
    auto: !!input.auto,                                   // 自动同步总开关
    watch: input.watch !== false,                         // 实时监视本地文件夹
    delaySec: int(input.delaySec, 2, 600, 10),            // 检测到变化后等待多久再同步
    intervalMin: int(input.intervalMin, 0, 1440, 5),      // 定时检查（主要用于发现远程变化），0 = 不定时
    runOnStart: input.runOnStart !== false,
    excludes: String(input.excludes ?? DEFAULT_EXCLUDES).slice(0, 4000),
    maxSizeMB: int(input.maxSizeMB, 0, 1024 * 1024, 0),   // 0 = 不限
    versioning: input.versioning !== false,               // 覆盖 / 删除前保留旧版本
    keepDays: int(input.keepDays, 1, 3650, 30),
    deleteGuard: input.deleteGuard !== false,             // 大量删除时暂停并等待确认
    deleteGuardPct: int(input.deleteGuardPct, 5, 100, 50),
    concurrency: int(input.concurrency, 1, 16, 4),
  };
}

function validateJob(j) {
  if (!j.name) return '请填写任务名称';
  if (!isAbsWin(j.localPath)) return '请选择本地文件夹';
  if (j.target.type === 'local') {
    if (!isAbsWin(j.target.localPath)) return '请选择目标文件夹';
    const a = withSep(j.localPath), b = withSep(j.target.localPath);
    if (a.startsWith(b) || b.startsWith(a)) return '本地文件夹和目标文件夹不能相同，也不能互相包含';
  } else {
    if (!j.target.connId) return '请选择目标连接';
    if (j.target.remotePath.split('/').includes('..')) return '远程目录不能包含 ..';
  }
  return null;
}

/* ================= 排除规则 ================= */
// 语法（类似 .gitignore，不区分大小写）：
//   *.tmp        任意位置的文件或文件夹名匹配        ~$*        Office 临时文件
//   node_modules/ 以 / 结尾只匹配文件夹（及其全部内容）
//   /build/      以 / 开头或中间含 / 时，从同步根目录开始匹配
//   **           跨多级目录，例如 docs/**/*.bak     # 开头为注释
function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'i');
}

function compileFilters(text) {
  const rules = [];
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.trim().replace(/\\/g, '/');
    if (!line || line.startsWith('#')) continue;
    let dirOnly = false, anchored = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.replace(/\/+$/, ''); }
    if (line.startsWith('/')) { anchored = true; line = line.replace(/^\/+/, ''); } else if (line.includes('/')) anchored = true;
    if (line) rules.push({ re: globToRe(line), dirOnly, anchored });
  }
  const hit = (p, name, isDir) => rules.some(r => (!r.dirOnly || isDir) && r.re.test(r.anchored ? p : name));
  const dirCache = new Map();
  const dirExcluded = (dir) => {
    let v = dirCache.get(dir);
    if (v !== undefined) return v;
    const i = dir.lastIndexOf('/');
    v = (i >= 0 && dirExcluded(dir.slice(0, i))) || (i < 0 && dir.toLowerCase() === META_DIR) || hit(dir, dir.slice(i + 1), true);
    dirCache.set(dir, v);
    return v;
  };
  const fn = (p, isDir = false) => {
    if (!p) return false;
    const i = p.lastIndexOf('/');
    if (i >= 0 && dirExcluded(p.slice(0, i))) return true;
    if (isDir) return dirExcluded(p);
    return PARTIAL_RE.test(p) || hit(p, p.slice(i + 1), false);
  };
  fn.count = rules.length;
  return fn;
}

/* ================= 同步计划 ================= */
// 元数据：文件 { s: 大小, m: 修改时间(ms), h?: 校验和 }，文件夹 { d: 1 }
// 同步记录（基线）B[path] = { l: 本地元数据, r: 目标元数据 } 或 { d: 1 }
// 每一侧只和“自己上次的状态”比较来判断是否变化，所以即使服务器不保留修改时间也能正确识别

function changed(cur, base, win) {
  if (!base) return true;
  if (cur.s !== base.s) return true;
  if (cur.h && base.h) return cur.h !== base.h;
  return Math.abs((cur.m || 0) - (base.m || 0)) > win;
}
function sameContent(a, b, win) {
  if (a.s !== b.s) return false;
  if (a.h && b.h) return a.h === b.h;
  return Math.abs((a.m || 0) - (b.m || 0)) <= win;
}

// 状态 st：same 一致 / equal 内容相同 / newL newR 新增 / modL modR 已修改 / goneL goneR 已删除 /
//          diff 内容不同（无同步记录） / conflict 冲突 / case 仅大小写不同 / gone 两边都已删除
// 动作 act：none / base 仅更新记录 / forget 删除记录 / toR 复制到目标 / toL 复制到本地 / delL delR 删除 /
//          keepBoth 保留两者 / mkL mkR 建文件夹 / rmL rmR 删文件夹 / keep 保留不动 / skip 跳过
function mk(p, d, l, r, b, st, act, cf = '') { return { p, d: !!d, l, r, b: !!b, st, act, cf }; }

function resolveConflict(policy, l, r) {
  switch (policy) {
    case 'local': return l ? 'toR' : 'delR';
    case 'target': return r ? 'toL' : 'delL';
    case 'newer': return l && r ? (l.m >= r.m ? 'toR' : 'toL') : (l ? 'toR' : 'toL');
    case 'keepBoth': return l && r ? 'keepBoth' : (l ? 'toR' : 'toL');   // 修改与删除冲突时保留修改过的文件
    default: return 'skip';
  }
}

function planFile(p, l, r, b, o) {
  const fb = b && !b.d ? b : null;
  const lCh = l ? changed(l, fb && fb.l, o.winL) : false;
  const rCh = r ? changed(r, fb && fb.r, o.winR) : false;
  const conflict = (cf) => mk(p, false, l, r, b, 'conflict', resolveConflict(o.conflict, l, r), cf);
  if (o.mode === 'two-way') {
    if (l && r) {
      if (fb && !lCh && !rCh) return mk(p, false, l, r, b, 'same', 'none');
      if (sameContent(l, r, o.crossWin)) return mk(p, false, l, r, b, 'equal', 'base');
      if (!fb) return conflict('both-new');
      if (lCh && !rCh) return mk(p, false, l, r, b, 'modL', 'toR');
      if (!lCh && rCh) return mk(p, false, l, r, b, 'modR', 'toL');
      return conflict('both-mod');
    }
    if (l) {
      if (!fb) return mk(p, false, l, r, b, 'newL', 'toR');
      return lCh ? conflict('mod-del') : mk(p, false, l, r, b, 'goneR', 'delL');
    }
    if (!fb) return mk(p, false, l, r, b, 'newR', 'toL');
    return rCh ? conflict('del-mod') : mk(p, false, l, r, b, 'goneL', 'delR');
  }
  // 单向：mirror-* 克隆（会删除多余文件），update-* 只复制新增和修改
  const toR = o.mode.endsWith('-r'), del = o.mode.startsWith('mirror');
  const [src, dst, sCh] = toR ? [l, r, lCh] : [r, l, rCh];
  const copy = toR ? 'toR' : 'toL';
  if (src && dst) {
    if (fb && !lCh && !rCh) return mk(p, false, l, r, b, 'same', 'none');
    if (sameContent(l, r, o.crossWin)) return mk(p, false, l, r, b, 'equal', 'base');
    const st = !fb ? 'diff' : sCh ? (toR ? 'modL' : 'modR') : (toR ? 'modR' : 'modL');
    return mk(p, false, l, r, b, st, copy);
  }
  if (src) return mk(p, false, l, r, b, fb ? (toR ? 'goneR' : 'goneL') : (toR ? 'newL' : 'newR'), copy);
  return mk(p, false, l, r, b, fb ? (toR ? 'goneL' : 'goneR') : (toR ? 'newR' : 'newL'), del ? (toR ? 'delR' : 'delL') : 'keep');
}

function planDir(p, l, r, b, o) {
  const had = !!(b && b.d);
  if (l && r) return mk(p, true, l, r, b, 'same', 'none');
  if (o.mode === 'two-way') {
    if (l) return had ? mk(p, true, l, r, b, 'goneR', 'rmL') : mk(p, true, l, r, b, 'newL', 'mkR');
    return had ? mk(p, true, l, r, b, 'goneL', 'rmR') : mk(p, true, l, r, b, 'newR', 'mkL');
  }
  const toR = o.mode.endsWith('-r'), del = o.mode.startsWith('mirror');
  if (toR) return l ? mk(p, true, l, r, b, had ? 'goneR' : 'newL', 'mkR') : mk(p, true, l, r, b, had ? 'goneL' : 'newR', del ? 'rmR' : 'keep');
  return r ? mk(p, true, l, r, b, had ? 'goneL' : 'newR', 'mkL') : mk(p, true, l, r, b, had ? 'goneR' : 'newL', del ? 'rmL' : 'keep');
}

function plan({ L, R, B = {}, mode = 'two-way', conflict = 'ask', filter = () => false, winL = 1000, winR = 1000, crossWin = 2000, maxSize = 0 }) {
  const o = { mode, conflict, winL, winR, crossWin };
  const paths = new Set([...L.keys(), ...R.keys(), ...Object.keys(B)]);
  const items = [];
  const lower = new Map();
  for (const p of paths) {
    const l = L.get(p) || null, r = R.get(p) || null, b = B[p] || null;
    const isDir = !!((l && l.d) || (r && r.d) || (!l && !r && b && b.d));
    if (filter(p, isDir)) continue;           // 被排除的路径不参与同步，也不会因为记录里有它而被当作“已删除”
    if (maxSize && ((l && !l.d && l.s > maxSize) || (r && !r.d && r.s > maxSize))) continue;
    if (!l && !r) { items.push(mk(p, isDir, null, null, b, 'gone', 'forget')); continue; }
    let it;
    if (l && r && !!l.d !== !!r.d) it = mk(p, false, l, r, b, 'conflict', 'skip', 'type');   // 一边是文件一边是文件夹
    else it = isDir ? planDir(p, l, r, b, o) : planFile(p, l, r, b, o);
    items.push(it);
    const k = p.toLowerCase();
    const arr = lower.get(k);
    if (arr) arr.push(it); else lower.set(k, [it]);
  }
  // Windows 不区分大小写：只差大小写的两个路径无法安全同步，全部跳过并提示手动处理
  for (const arr of lower.values()) {
    if (arr.length < 2) continue;
    for (const it of arr) { it.st = 'case'; it.act = 'skip'; it.cf = ''; }
  }
  items.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  return { items, summary: summarize(items) };
}

// 用户在比对结果里可以为每一项选择的动作
function allowedActs(it) {
  if (it.st === 'case' || it.st === 'gone') return [];
  if (it.d) {
    if (it.l && it.r) return [];
    return it.l ? ['mkR', 'rmL', 'skip'] : ['mkL', 'rmR', 'skip'];
  }
  if (it.st === 'conflict' && it.cf === 'type') return ['skip'];
  const a = [];
  if (it.l) a.push('toR');
  if (it.r) a.push('toL');
  if (it.l && it.r) a.push('keepBoth');
  if (it.l && !it.r) a.push('delL');
  if (!it.l && it.r) a.push('delR');
  a.push('skip');
  return a;
}

function applyOverrides(items, overrides) {
  if (!overrides) return items;
  for (const it of items) {
    const want = overrides[it.p];
    if (want && allowedActs(it).includes(want)) { it.act = want; it.user = true; }
  }
  return items;
}

function summarize(items) {
  const s = { total: 0, files: 0, same: 0, changes: 0, toR: 0, toL: 0, delL: 0, delR: 0, keepBoth: 0, dirs: 0, conflicts: 0, conflictsAll: 0, skipped: 0, keep: 0, bytesToR: 0, bytesToL: 0 };
  for (const it of items) {
    if (it.st === 'gone') continue;
    s.total++;
    if (!it.d) s.files++;
    if (it.st === 'conflict') { s.conflictsAll++; if (it.act === 'skip') s.conflicts++; }
    if (it.act === 'none' || it.act === 'base') { s.same++; continue; }
    if (it.act === 'keep') { s.keep++; continue; }
    if (it.act === 'skip') { if (it.st !== 'conflict') s.skipped++; continue; }
    s.changes++;
    if (it.d) { s.dirs++; continue; }
    if (it.act === 'toR') { s.toR++; s.bytesToR += it.l.s; }
    else if (it.act === 'toL') { s.toL++; s.bytesToL += it.r.s; }
    else if (it.act === 'keepBoth') { s.keepBoth++; s.bytesToR += it.l.s; s.bytesToL += it.r.s; }
    else if (it.act === 'delL') s.delL++;
    else if (it.act === 'delR') s.delR++;
  }
  return s;
}

// 删除保护：一次要删除的文件过多时返回统计信息（返回 null 表示允许）
function deleteGuard(items, baseFiles, pct) {
  let delL = 0, delR = 0;
  for (const it of items) { if (it.d) continue; if (it.act === 'delL') delL++; else if (it.act === 'delR') delR++; }
  const n = delL + delR;
  if (!n) return null;
  const total = Math.max(1, baseFiles);
  // 一侧看起来被整体清空（例如移动硬盘未插好、远程目录被改名）时总是拦截
  const wiped = baseFiles >= 3 && (delL >= baseFiles || delR >= baseFiles);
  if (wiped || (n >= 10 && (n / total) * 100 >= pct)) return { delL, delR, total: baseFiles, pct: Math.round((n / total) * 100) };
  return null;
}

/* ================= 工具 ================= */
function parseTime(s) {
  if (!s) return 0;
  const t = Date.parse(String(s).replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(t) ? t : 0;
}
function stamp(t) {
  const d = new Date(t);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function parseStamp(s) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(String(s));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}
// a/b/报告.docx → a/b/报告 (冲突副本 远程 2026-11-25 210830).docx
function conflictName(p, label, t) {
  const d = new Date(t);
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const i = p.lastIndexOf('/');
  const dir = p.slice(0, i + 1), name = p.slice(i + 1);
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${dir}${stem} (冲突副本 ${label} ${ts})${ext}`;
}

/* ================= 文本差异 ================= */
function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}
function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return { text: buf.subarray(3).toString('utf8'), enc: 'UTF-8 BOM' };
  try {
    if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), enc: 'UTF-16 LE' };
    if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), enc: 'UTF-16 BE' };
  } catch { /* 不支持的编码按二进制处理 */ return null; }
  if (isBinary(buf)) return null;
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), enc: 'UTF-8' }; } catch { /* 不是 UTF-8 */ }
  try { return { text: new TextDecoder('gb18030').decode(buf), enc: 'GBK' }; } catch { /* 没有 ICU */ }
  return { text: buf.toString('latin1'), enc: 'ANSI' };
}
function eolOf(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  return crlf && lf ? '混合' : crlf ? 'CRLF' : lf ? 'LF' : '—';
}
function splitLines(text) {
  if (!text) return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// Myers O(ND) 差异算法；差异过多（编辑距离超过 maxD）时返回 null
function myers(a, b, maxD) {
  const n = a.length, m = b.length;
  if (!n) return Array.from({ length: m }, (_, j) => ['+', -1, j]);
  if (!m) return Array.from({ length: n }, (_, i) => ['-', i, -1]);
  const max = n + m, off = max, limit = Math.min(max, maxD);
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m);
    }
  }
  return null;
}
function backtrack(trace, n, m) {
  let x = n, y = m;
  const out = [];
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d];
    const get = (k) => v[k + d];
    const k = x - y;
    let px = 0, py = 0;
    if (d > 0) {
      const pk = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
      px = get(pk); py = px - pk;
    }
    while (x > px && y > py) { out.push(['=', x - 1, y - 1]); x--; y--; }
    if (d > 0) out.push(x === px ? ['+', -1, y - 1] : ['-', x - 1, -1]);
    x = px; y = py;
  }
  return out.reverse();
}

function diffLines(a, b, { ignoreWs = false, ignoreCase = false, maxD = 3000 } = {}) {
  const ids = new Map();
  const id = (s) => {
    let k = s;
    if (ignoreWs) k = k.replace(/\s+/g, ' ').trim();
    if (ignoreCase) k = k.toLowerCase();
    let v = ids.get(k);
    if (v === undefined) { v = ids.size; ids.set(k, v); }
    return v;
  };
  const A = Int32Array.from(a, id), Bv = Int32Array.from(b, id);
  let pre = 0;
  while (pre < A.length && pre < Bv.length && A[pre] === Bv[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < Bv.length - pre && A[A.length - 1 - suf] === Bv[Bv.length - 1 - suf]) suf++;
  const mid = myers(A.subarray(pre, A.length - suf), Bv.subarray(pre, Bv.length - suf), maxD);
  if (!mid) return null;
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push(['=', i, i]);
  for (const [t, i, j] of mid) ops.push([t, i < 0 ? -1 : i + pre, j < 0 ? -1 : j + pre]);
  for (let k = 0; k < suf; k++) ops.push(['=', A.length - suf + k, Bv.length - suf + k]);
  return ops;
}

// 转为左右对照的行：[类型, 左行号, 右行号]，类型 0 相同 / 1 仅左侧 / 2 仅右侧 / 3 已修改
function toRows(ops) {
  const rows = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i][0] === '=') { rows.push([0, ops[i][1], ops[i][2]]); i++; continue; }
    const dels = [], ins = [];
    while (i < ops.length && ops[i][0] !== '=') { if (ops[i][0] === '-') dels.push(ops[i][1]); else ins.push(ops[i][2]); i++; }
    const n = Math.max(dels.length, ins.length);
    for (let k = 0; k < n; k++) {
      const x = k < dels.length ? dels[k] : -1, y = k < ins.length ? ins[k] : -1;
      rows.push([x >= 0 && y >= 0 ? 3 : x >= 0 ? 1 : 2, x, y]);
    }
  }
  return rows;
}

module.exports = {
  META_DIR, PARTIAL_RE, MODES, CONFLICTS, COMPARES, DEFAULT_EXCLUDES, IO_ACTS,
  sanitizeJob, validateJob, normLocal, normRemoteSub, isAbsWin,
  compileFilters, plan, allowedActs, applyOverrides, summarize, deleteGuard, changed, sameContent,
  parseTime, stamp, parseStamp, conflictName,
  isBinary, decodeText, eolOf, splitLines, diffLines, toRows,
};
