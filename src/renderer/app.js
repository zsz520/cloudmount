'use strict';
/* global api, Charts */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtBytes = Charts.fmtBytes;
const fmtRate = (n) => fmtBytes(n) + '/s';
const pad2 = (n) => String(n).padStart(2, '0');

// 作者与项目信息（显示在“设置 → 关于”）
const ABOUT = {
  author: '橙子陈', handle: 'Chen-hash30',
  authorUrl: 'https://github.com/Chen-hash30',
  repoUrl: 'https://github.com/Chen-hash30/cloudmount',
  issuesUrl: 'https://github.com/Chen-hash30/cloudmount/issues',
  license: 'MIT',
};

const PROTO = {
  webdav: { label: 'WebDAV', port: '' },
  ftp: { label: 'FTP', port: 21 },
  ftps: { label: 'FTPS', port: 21 },
  sftp: { label: 'SFTP', port: 22 },
};
const STATUS = {
  mounted: ['已挂载', 'ok'], mounting: ['挂载中', 'busy'], unmounting: ['卸载中', 'busy'],
  error: ['异常', 'err'], unmounted: ['未挂载', ''],
};
const MODE = { cached: '本地优先', instant: '即时同步', direct: '直连' };
const MODE_DESC = {
  cached: '先保存到本机缓存，再在后台上传。打开、保存最快，兼容所有软件，断网不丢数据。',
  instant: '读取直接走网络；只临时缓存正在编辑的文件，关闭后立即上传，传完自动清除。Word、记事本等可正常保存。',
  direct: '不使用本机缓存，读写全部直接走网络。注意：多数 WebDAV 服务器不支持边写边传，直连写入大文件时资源管理器会停在 100% 直到上传完成。',
};
const WB = [[0, '立即（约 1 秒）'], [2, '2 秒'], [5, '5 秒'], [10, '10 秒'], [30, '30 秒'], [60, '1 分钟'], [120, '2 分钟'], [300, '5 分钟']];
const wbText = (s) => (WB.find(x => x[0] === s) || [0, `${s} 秒`])[1];
function modeText(c) {
  if (c.transferMode === 'cached') return `本地优先 · 上传延迟 ${wbText(c.writeBack ?? 5)} · 缓存上限 ${c.cacheSizeGB || 10} GB`;
  if (c.transferMode === 'instant') return `即时同步 · 编辑时临时缓存上限 ${c.cacheSizeGB || 10} GB`;
  return '直连 · 不使用本机缓存（不支持原位修改已有文件）';
}
const slowText = (c) => (c.slowNet ? ' · 慢速网络优化' : '');
const DAYS = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [0, '日']];
const RANGES = [['today', '今日'], ['7d', '近 7 天'], ['30d', '近 30 天'], ['12m', '近 12 个月']];
const I = (d) => `<svg viewBox="0 0 16 16">${d}</svg>`;
const ICON = {
  plus: I('<path d="M8 2.5v11M2.5 8h11"/>'),
  play: I('<path d="M4.5 2.5v11l9-5.5z"/>'),
  eject: I('<path d="M3 13h10M8 3l5 6H3z"/>'),
  folder: I('<path d="M1.5 3.5h5l1.5 1.5h6.5v8h-13z"/>'),
  refresh: I('<path d="M13.5 8A5.5 5.5 0 1 1 11.8 4M13.5 2v3h-3"/>'),
  edit: I('<path d="M2.5 13.5l.6-3L10.8 2.8l2.4 2.4-7.7 7.7zM9.5 4l2.5 2.5"/>'),
  more: I('<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.4"/>'),
  search: I('<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5l3.5 3.5"/>'),
  importI: I('<path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 13.5h11"/>'),
  exportI: I('<path d="M8 10V2M4.5 5.5 8 2l3.5 3.5M2.5 13.5h11"/>'),
  eye: I('<path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z"/><circle cx="8" cy="8" r="2"/>'),
  close: I('<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>'),
  up: I('<path d="M8 13V3M4 7l4-4 4 4"/>'),
  down: I('<path d="M8 3v10M4 9l4 4 4-4"/>'),
  test: I('<path d="M2 8h3l2-4 2 8 2-4h3"/>'),
  pause: I('<path d="M5.5 3v10M10.5 3v10" stroke-width="1.8"/>'),
  stop: I('<rect x="3.5" y="3.5" width="9" height="9"/>'),
};

const state = {
  conns: [], view: 'overview', detailId: null, tab: 'info', sys: {}, settings: {}, summary: null,
  rt: { per: {}, total: [] }, busy: new Set(), search: '',
  trafficRange: '30d', trafficConn: '', detailRange: '30d',
  logConn: '', logLevel: 'all', logQuery: '', logAuto: true,
  transfers: { active: [], queue: [], history: [] },
};
let V = null;          // 当前视图控制器
let tickCount = 0;

/* ================= 工具函数 ================= */
const conn = (id) => state.conns.find(c => c.id === id);
const mountedOf = (c) => c && c.mount && c.mount.status === 'mounted';
function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}
function fmtTime(ts) { const d = new Date(ts); return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; }
function fmtEta(s) { if (s == null || !isFinite(s)) return '—'; if (s < 60) return `${Math.round(s)} 秒`; if (s < 3600) return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`; return `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分`; }
function fmtLatency(ms) {
  if (ms == null) return '<span class="muted">—</span>';
  if (ms < 0) return '<span class="err-t">超时</span>';
  return `<span class="${ms > 300 ? 'warn-t' : ''}">${ms} ms</span>`;
}
function address(c) {
  if (c.protocol === 'webdav') return c.url;
  const port = c.port || PROTO[c.protocol].port;
  return `${c.protocol}://${c.username ? c.username + '@' : ''}${c.host}${port ? ':' + port : ''}`;
}
function hostOf(c) {
  if (c.protocol === 'webdav') { try { return new URL(c.url).host; } catch { return c.url; } }
  return c.host + (c.port ? ':' + c.port : '');
}
function rateText(kb) { return kb ? (kb >= 1024 && kb % 1024 === 0 ? `${kb / 1024} MB/s` : `${kb} KB/s`) : '不限'; }
function bwText(c, compact = false) {
  const b = c.bw || {};
  if (b.mode === 'off' || !b.mode || (!b.up && !b.down)) return compact ? '<span class="muted">不限</span>' : '不限速';
  const s = compact ? `↑${rateText(b.up)} ↓${rateText(b.down)}` : `上传 ${rateText(b.up)} · 下载 ${rateText(b.down)}`;
  return b.mode === 'schedule' ? `${s}（${b.start}–${b.end}）` : s;
}
function bwActiveNow(b, now = new Date()) {
  if (b.mode === 'always') return true;
  if (b.mode !== 'schedule') return false;
  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const cur = now.getHours() * 60 + now.getMinutes(), s = toMin(b.start), e = toMin(b.end);
  const cross = s > e;
  const inT = cross ? (cur >= s || cur < e) : (cur >= s && cur < e);
  let day = now.getDay(); if (cross && cur < e) day = (day + 6) % 7;
  return inT && (b.days || []).includes(day);
}
function statusHtml(c) {
  const m = c.mount || { status: 'unmounted' };
  const [t, cls] = STATUS[m.status] || STATUS.unmounted;
  const extra = m.status === 'error' && m.retries ? `（重试 ${m.retries}）` : (m.status === 'mounted' && m.paused ? '<span class="tag" style="margin-left:6px">上传已暂停</span>' : '');
  return `<span class="st ${cls}" title="${esc(m.error || '')}"><i></i>${t}${extra}</span>`;
}
function capHtml(c) {
  if (!mountedOf(c)) return '<span class="muted">—</span>';
  const a = c.mount.about;
  if (!a) return '<span class="muted">读取中…</span>';
  if (a.unsupported || !a.total) return a.used ? `已用 ${fmtBytes(a.used)}` : '<span class="muted">服务器未提供</span>';
  const pct = Math.min(100, (a.used / a.total) * 100);
  return `<div class="cap"><div class="bar ${pct > 90 ? 'err' : pct > 75 ? 'warn' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>
    <span class="muted">${fmtBytes(a.used)} / ${fmtBytes(a.total)}</span></div>`;
}
function lastRate(id) { const a = state.rt.per[id]; return a && a.length ? a[a.length - 1] : { u: 0, d: 0 }; }
function sumUD(x) { return x ? x.u + x.d : 0; }

function toast(text, type = 'info', ms = 3600) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function confirmDialog(title, message, okText = '确定', danger = false) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `<div class="backdrop"><div class="modal small"><header><h2>${esc(title)}</h2></header>
      <div class="body sec">${esc(message)}</div>
      <footer><span class="flex"></span><button class="btn" data-x="0">取消</button>
      <button class="btn ${danger ? 'danger-solid' : 'primary'}" data-x="1">${esc(okText)}</button></footer></div></div>`;
    const close = (v) => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(false); if (e.key === 'Enter') close(true); };
    document.addEventListener('keydown', onKey);
    $$('[data-x]', root).forEach(b => b.onclick = () => close(b.dataset.x === '1'));
  });
}

function openMenu(anchor, items) {
  const root = $('#menu-root');
  root.innerHTML = `<div class="menu">${items.map((it, i) => it === '-' ? '<hr>' :
    `<button data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled style="opacity:.4"' : ''}>${esc(it.label)}</button>`).join('')}</div>`;
  const m = root.firstChild;
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
  m.style.top = (r.bottom + 4 + h > innerHeight ? r.top - h - 4 : r.bottom + 4) + 'px';
  const close = () => { root.innerHTML = ''; document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', key); };
  const outside = (e) => { if (!m.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', key); });
  m.onclick = (e) => {
    const b = e.target.closest('button[data-i]'); if (!b || b.disabled) return;
    const it = items[Number(b.dataset.i)]; close(); it.run();
  };
}

/* ================= 数据 ================= */
async function reload() {
  state.conns = await api.listConnections();
  updateSideMeter();
}
async function refreshSummary() {
  try { state.summary = await api.trafficSummary(); } catch { return; }
  if (V && V.onSummary) V.onSummary();
}
function pushRt(p) {
  for (const [id, v] of Object.entries(p.per)) {
    const a = state.rt.per[id] || (state.rt.per[id] = []);
    a.push({ t: p.t, u: v.u, d: v.d });
    if (a.length > 300) a.splice(0, a.length - 300);
  }
  state.rt.total.push({ t: p.t, u: p.total.u, d: p.total.d });
  if (state.rt.total.length > 300) state.rt.total.splice(0, state.rt.total.length - 300);
}
function updateSideMeter(p) {
  const last = state.rt.total[state.rt.total.length - 1] || { u: 0, d: 0 };
  $('#sm-down').textContent = fmtRate(last.d);
  $('#sm-up').textContent = fmtRate(last.u);
  $('#sm-count').textContent = `${state.conns.filter(mountedOf).length} / ${state.conns.length}`;
  if (p) {
    const n = p.active + p.queued;
    const b = $('#nav-badge'); b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('show', n > 0);
  }
}

/* ================= 操作 ================= */
async function afterChange() { await reload(); if (V && V.update) V.update(); }

async function doMount(id) {
  const c = conn(id); if (!c) return;
  state.busy.add(id); if (V && V.update) V.update();
  const r = await api.mount(id);
  state.busy.delete(id);
  if (!r.ok) {
    if (r.code === 'WINFSP_MISSING') {
      if (await confirmDialog('需要安装驱动', '挂载磁盘需要 WinFsp 文件系统驱动。是否现在安装？安装完成后重新挂载即可。', '安装驱动')) api.installWinfsp();
    } else toast(`${c.name}：${r.error}`, 'err', 6000);
  } else toast(`${c.name} 已挂载到 ${c.driveLetter}:`, 'ok');
  await afterChange();
}
async function doUnmount(id) {
  const c = conn(id); if (!c) return;
  state.busy.add(id); if (V && V.update) V.update();
  let r = await api.unmount(id);
  if (r.ok && r.data && r.data.unmounted === false) {
    const ok = await confirmDialog('仍有文件正在上传', `还有 ${r.data.pending} 个文件尚未上传到服务器。现在卸载，这些文件会保留在本地缓存，下次挂载时继续上传。`, '仍然卸载', true);
    if (ok) r = await api.unmount(id, { force: true });
  }
  state.busy.delete(id);
  if (!r.ok) toast(r.error, 'err');
  await afterChange();
}
async function doDelete(id) {
  const c = conn(id); if (!c) return;
  if (!await confirmDialog('删除连接', `确定删除“${c.name}”吗？若已挂载会先卸载。服务器上的文件不受影响，流量统计记录会保留。`, '删除', true)) return;
  const r = await api.deleteConnection(id);
  if (!r.ok) return toast(r.error, 'err');
  toast('连接已删除', 'ok', 2000);
  await reload();
  if (state.view === 'detail') go('connections'); else if (V && V.update) V.update();
}
async function doDuplicate(id) {
  const r = await api.duplicateConnection(id);
  if (!r.ok) return toast(r.error, 'err');
  toast(`已复制为“${r.data.name}”，盘符 ${r.data.driveLetter}:`, 'ok');
  await afterChange();
}
async function doRefresh(id) {
  const r = await api.refreshDir(id);
  toast(r.ok ? '目录缓存已刷新' : r.error, r.ok ? 'ok' : 'err', 2200);
}
async function doPatchRemount(id, patch, okText) {
  const c = conn(id); if (!c) return;
  const mounted = mountedOf(c);
  state.busy.add(id); if (V && V.update) V.update();
  const r = await api.patchRemount(id, patch);
  state.busy.delete(id);
  if (!r.ok) toast(r.error, 'err', 6000); else toast(okText + (mounted ? '，已重新挂载' : ''), 'ok');
  await afterChange();
}
async function doSwitchMode(id, mode) {
  const c = conn(id); if (!c) return;
  const mounted = mountedOf(c);
  if (mode === 'direct' && !await confirmDialog('切换为直连模式', '直连模式不使用本机缓存，读写都直接走网络。注意：此模式下 Word、记事本等软件无法保存对已有文件的修改（会提示权限不足），只适合浏览、读取和拷入新文件。确定切换吗？', '切换', false)) return;
  state.busy.add(id); if (V && V.update) V.update();
  const r = await api.switchMode(id, mode);
  state.busy.delete(id);
  if (!r.ok) toast(r.error, 'err', 6000);
  else toast(`已切换为“${MODE[mode]}”模式${mounted ? '，并已重新挂载' : ''}`, 'ok');
  await afterChange();
}
async function doClearCache(id) {
  const c = conn(id);
  if (!await confirmDialog('清理缓存', `将删除“${c.name}”在本机的全部缓存文件。尚未上传的文件也会被删除，确定继续吗？`, '清理', true)) return;
  const r = await api.clearCache(id);
  toast(r.ok ? `已释放 ${fmtBytes(r.data)}` : r.error, r.ok ? 'ok' : 'err');
}
async function doMountAll() {
  const r = await api.mountAll();
  if (r.ok && r.data.errors.length) toast(r.data.errors.join('\n'), 'err', 7000);
  await afterChange();
}
async function doUnmountAll() {
  if (!state.conns.some(mountedOf)) return toast('当前没有已挂载的磁盘');
  if (!await confirmDialog('全部卸载', '将卸载所有磁盘，未上传完成的文件会在下次挂载时继续上传。', '全部卸载', true)) return;
  await api.unmountAll();
  await afterChange();
}
async function doImport() {
  const r = await api.importConnections();
  if (!r.ok) return toast(r.error, 'err');
  if (!r.data) return;
  toast(`已导入 ${r.data.added} 个连接${r.data.skipped ? `，跳过 ${r.data.skipped} 个无效项` : ''}。导入的连接需重新填写密码。`, 'ok', 6000);
  await afterChange();
}
async function doExport() {
  const r = await api.exportConnections();
  if (!r.ok) return toast(r.error, 'err');
  if (r.data) toast(`已导出 ${r.data.count} 个连接（不含密码）`, 'ok');
}
async function doExportTraffic() {
  const r = await api.exportTraffic();
  if (!r.ok) return toast(r.error, 'err');
  if (r.data) toast(`已导出 ${r.data.rows} 条流量记录`, 'ok');
}

function connMenu(c) {
  const mounted = mountedOf(c);
  return [
    { label: '打开磁盘', disabled: !mounted, run: () => api.openDrive(c.driveLetter) },
    { label: '刷新目录缓存', disabled: !mounted, run: () => doRefresh(c.id) },
    { label: '编辑连接', run: () => (mounted ? toast('请先卸载该连接再编辑') : openEditor(c)) },
    { label: '复制连接', run: () => doDuplicate(c.id) },
    '-',
    ...['cached', 'instant', 'direct'].filter(m => m !== c.transferMode).map(m => ({ label: `切换为“${MODE[m]}”模式`, run: () => doSwitchMode(c.id, m) })),
    { label: c.slowNet ? '关闭慢速网络优化' : '开启慢速网络优化', run: () => doPatchRemount(c.id, { slowNet: !c.slowNet }, c.slowNet ? '已关闭慢速网络优化' : '已开启慢速网络优化') },
    ...(mounted && c.transferMode !== 'direct' ? [c.mount.paused
      ? { label: '继续上传', run: async () => { const r = await api.resumeUploads(c.id); if (!r.ok) toast(r.error, 'err'); afterChange(); } }
      : { label: '暂停上传', run: async () => { const r = await api.pauseUploads(c.id); if (!r.ok) toast(r.error, 'err'); afterChange(); } }] : []),
    ...(mounted ? [{ label: '中断正在进行的上传', run: () => doInterrupt(c.id) }] : []),
    '-',
    { label: '流量详情', run: () => go('detail', { detailId: c.id, tab: 'traffic' }) },
    { label: '查看日志', run: () => go('detail', { detailId: c.id, tab: 'logs' }) },
    { label: '清理本地缓存', disabled: mounted, run: () => doClearCache(c.id) },
    '-',
    { label: '删除连接', danger: true, run: () => doDelete(c.id) },
  ];
}

const GLOBAL_ACTIONS = {
  new: () => openEditor(), mountAll: doMountAll, unmountAll: doUnmountAll, import: doImport, export: doExport,
  back: () => go('connections'), exportTraffic: doExportTraffic,
};
function rowAction(act, id, el) {
  const c = conn(id); if (!c) return;
  switch (act) {
    case 'mount': return doMount(id);
    case 'unmount': return doUnmount(id);
    case 'open': return api.openDrive(c.driveLetter);
    case 'refresh': return doRefresh(id);
    case 'edit': return mountedOf(c) || c.mount?.status === 'mounting' ? toast('请先卸载该连接再编辑') : openEditor(c);
    case 'more': return openMenu(el, connMenu(c));
  }
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-a]');
  if (a && GLOBAL_ACTIONS[a.dataset.a]) { GLOBAL_ACTIONS[a.dataset.a](a); return; }
  const r = e.target.closest('[data-act]');
  if (r && r.dataset.id) { e.stopPropagation(); rowAction(r.dataset.act, r.dataset.id, r); return; }
  const tr = e.target.closest('tr.click[data-id]');
  if (tr && !e.target.closest('button, input, select, a, .link')) go('detail', { detailId: tr.dataset.id, tab: 'info' });
});
document.addEventListener('dblclick', (e) => {
  const tr = e.target.closest('tr.click[data-id]');
  if (!tr) return;
  const c = conn(tr.dataset.id);
  if (mountedOf(c)) api.openDrive(c.driveLetter);
});

function mountBtn(c, sm = true) {
  const st = c.mount?.status || 'unmounted';
  const busy = state.busy.has(c.id) || st === 'mounting' || st === 'unmounting';
  const cls = sm ? 'btn sm' : 'btn';
  if (busy) return `<button class="${cls}" disabled><span class="spin"></span>${st === 'unmounting' ? '卸载中' : '挂载中'}</button>`;
  if (st === 'mounted') return `<button class="${cls}" data-act="unmount" data-id="${c.id}">${ICON.eject}卸载</button>`;
  return `<button class="${cls} ${sm ? '' : 'primary'}" data-act="mount" data-id="${c.id}">${ICON.play}挂载</button>`;
}

/* ================= 视图：概览 ================= */
function driveRows(list, cols) {
  if (!list.length) {
    return `<tr class="empty-row"><td colspan="${cols}">还没有连接。<span class="link" data-a="new">新建连接</span>，添加 WebDAV、FTP、FTPS 或 SFTP 服务器。</td></tr>`;
  }
  return '';
}

function viewOverview() {
  $('#view').innerHTML = `
    <div class="page-head"><h1>概览</h1><div class="toolbar">
      <button class="btn" data-a="mountAll">${ICON.play}全部挂载</button>
      <button class="btn" data-a="unmountAll">${ICON.eject}全部卸载</button>
      <button class="btn primary" data-a="new">${ICON.plus}新建连接</button></div></div>
    <div class="kpis">
      <div class="kpi"><div class="k">已挂载磁盘</div><div class="v" id="k-mounted">0</div><div class="s" id="k-mounted-s">—</div></div>
      <div class="kpi"><div class="k"><i class="sw down"></i>下行速度</div><div class="v" id="k-down">0 B/s</div><div class="s" id="k-down-s">5 分钟峰值 0 B/s</div></div>
      <div class="kpi"><div class="k"><i class="sw up"></i>上行速度</div><div class="v" id="k-up">0 B/s</div><div class="s" id="k-up-s">5 分钟峰值 0 B/s</div></div>
      <div class="kpi"><div class="k">今日流量</div><div class="v" id="k-today">—</div><div class="s" id="k-today-s">—</div></div>
      <div class="kpi"><div class="k">本月流量</div><div class="v" id="k-month">—</div><div class="s" id="k-month-s">—</div></div>
    </div>
    <section class="panel"><div class="panel-head"><h2>实时流量</h2>
      <div class="legend"><span><i class="sw down"></i>下行</span><span><i class="sw up"></i>上行</span><span class="muted">最近 5 分钟，每秒采样</span></div></div>
      <div class="chart"><canvas></canvas></div></section>
    <section class="panel"><div class="panel-head"><h2>磁盘</h2><span class="muted" id="ov-count"></span></div>
      <table class="table"><colgroup><col style="width:66px"><col><col style="width:80px"><col style="width:110px"><col style="width:76px"><col style="width:96px"><col style="width:96px"><col style="width:170px"><col style="width:150px"></colgroup>
      <thead><tr><th>盘符</th><th>名称</th><th>协议</th><th>状态</th><th>延迟</th><th class="r">下行</th><th class="r">上行</th><th>远程容量</th><th class="r">操作</th></tr></thead>
      <tbody id="ov-rows"></tbody></table></section>`;
  const chart = new Charts.LineChart($('#view canvas'));
  chart.setData(state.rt.total);

  const rows = () => {
    $('#ov-rows').innerHTML = driveRows(state.conns, 9) || state.conns.map(c => {
      const r = lastRate(c.id), m = mountedOf(c);
      return `<tr class="click" data-id="${c.id}">
        <td><span class="drv ${m ? 'on' : ''}">${esc(c.driveLetter || '-')}:</span></td>
        <td class="two">${esc(c.name)}<small>${esc(hostOf(c))}${c.remotePath ? ' · ' + esc(c.remotePath) : ''}</small></td>
        <td><span class="tag">${PROTO[c.protocol].label}</span></td>
        <td>${statusHtml(c)}</td>
        <td>${m ? fmtLatency(c.mount.latency) : '<span class="muted">—</span>'}</td>
        <td class="r num" id="ov-d-${c.id}">${m ? fmtRate(r.d) : '<span class="muted">—</span>'}</td>
        <td class="r num" id="ov-u-${c.id}">${m ? fmtRate(r.u) : '<span class="muted">—</span>'}</td>
        <td>${capHtml(c)}</td>
        <td><div class="acts">${mountBtn(c)}
          <button class="btn sm icon" data-act="open" data-id="${c.id}" title="打开磁盘" ${m ? '' : 'disabled'}>${ICON.folder}</button>
          <button class="btn sm icon" data-act="more" data-id="${c.id}" title="更多">${ICON.more}</button></div></td></tr>`;
    }).join('');
    const mounted = state.conns.filter(mountedOf).length;
    const errs = state.conns.filter(c => c.mount?.status === 'error').length;
    $('#k-mounted').innerHTML = `${mounted}<small>/ ${state.conns.length}</small>`;
    $('#k-mounted-s').innerHTML = errs ? `<span class="err-t">${errs} 个连接异常</span>` : (state.conns.length ? '全部正常' : '暂无连接');
    $('#ov-count').textContent = `${state.conns.length} 个连接`;
  };
  const summary = () => {
    const s = state.summary; if (!s) return;
    $('#k-today').textContent = fmtBytes(sumUD(s.today));
    $('#k-today-s').textContent = `下载 ${fmtBytes(s.today.d)} · 上传 ${fmtBytes(s.today.u)}`;
    $('#k-month').textContent = fmtBytes(sumUD(s.month));
    $('#k-month-s').textContent = `下载 ${fmtBytes(s.month.d)} · 上传 ${fmtBytes(s.month.u)}`;
  };
  rows(); summary();
  return {
    update: rows, onMetrics: rows, onSummary: summary,
    tick() {
      chart.setData(state.rt.total);
      const last = state.rt.total[state.rt.total.length - 1] || { u: 0, d: 0 };
      let pu = 0, pd = 0; for (const p of state.rt.total) { pu = Math.max(pu, p.u); pd = Math.max(pd, p.d); }
      $('#k-down').textContent = fmtRate(last.d); $('#k-up').textContent = fmtRate(last.u);
      $('#k-down-s').textContent = `5 分钟峰值 ${fmtRate(pd)}`; $('#k-up-s').textContent = `5 分钟峰值 ${fmtRate(pu)}`;
      for (const c of state.conns) {
        if (!mountedOf(c)) continue;
        const r = lastRate(c.id), d = $('#ov-d-' + c.id), u = $('#ov-u-' + c.id);
        if (d) d.textContent = fmtRate(r.d); if (u) u.textContent = fmtRate(r.u);
      }
    },
    leave() { chart.destroy(); },
  };
}

/* ================= 视图：连接管理 ================= */
function viewConnections() {
  $('#view').innerHTML = `
    <div class="page-head"><h1>连接管理</h1><div class="toolbar">
      <div class="search">${ICON.search}<input class="inp" id="c-search" placeholder="搜索名称或服务器" value="${esc(state.search)}"></div>
      <span class="sep"></span>
      <button class="btn" data-a="import">${ICON.importI}导入</button>
      <button class="btn" data-a="export">${ICON.exportI}导出</button>
      <span class="sep"></span>
      <button class="btn" data-a="mountAll">全部挂载</button>
      <button class="btn" data-a="unmountAll">全部卸载</button>
      <button class="btn primary" data-a="new">${ICON.plus}新建连接</button></div></div>
    <section class="panel">
      <table class="table"><colgroup><col style="width:66px"><col style="width:18%"><col style="width:80px"><col><col style="width:14%"><col style="width:150px"><col style="width:76px"><col style="width:100px"><col style="width:150px"></colgroup>
      <thead><tr><th>盘符</th><th>名称</th><th>协议</th><th>服务器</th><th>远程目录</th><th>限速</th><th>自动挂载</th><th>状态</th><th class="r">操作</th></tr></thead>
      <tbody id="c-rows"></tbody></table></section>
    <div class="muted" style="font-size:12px">提示：单击行查看详情，双击已挂载的行直接打开磁盘。</div>`;
  const rows = () => {
    const q = state.search.trim().toLowerCase();
    const list = state.conns.filter(c => !q || [c.name, c.url, c.host, c.remotePath, c.driveLetter].join(' ').toLowerCase().includes(q));
    $('#c-rows').innerHTML = (state.conns.length ? '' : driveRows([], 9)) || (list.length ? list.map(c => `
      <tr class="click" data-id="${c.id}">
        <td><span class="drv ${mountedOf(c) ? 'on' : ''}">${esc(c.driveLetter || '-')}:</span></td>
        <td class="two">${esc(c.name)}<small>${MODE[c.transferMode] || ''}</small></td>
        <td><span class="tag">${PROTO[c.protocol].label}</span></td>
        <td class="mono" style="font-size:12px" title="${esc(address(c))}">${esc(address(c))}</td>
        <td class="mono" style="font-size:12px">${esc(c.remotePath || '/')}</td>
        <td style="font-size:12px">${bwText(c, true)}</td>
        <td>${c.autoMount ? '是' : '<span class="muted">否</span>'}</td>
        <td>${statusHtml(c)}</td>
        <td><div class="acts">${mountBtn(c)}
          <button class="btn sm icon" data-act="edit" data-id="${c.id}" title="编辑">${ICON.edit}</button>
          <button class="btn sm icon" data-act="more" data-id="${c.id}" title="更多">${ICON.more}</button></div></td></tr>`).join('')
      : '<tr class="empty-row"><td colspan="9">没有匹配的连接</td></tr>');
  };
  $('#c-search').oninput = (e) => { state.search = e.target.value; rows(); };
  rows();
  return { update: rows, onMetrics: () => { } };
}

/* ================= 视图：连接详情 ================= */
function viewDetail() {
  const id = state.detailId;
  $('#view').innerHTML = `
    <div class="page-head"><div class="crumb"><a data-a="back">连接管理</a><span class="muted">›</span><span class="cur" id="d-name"></span></div></div>
    <div id="d-head"></div><div id="d-alert"></div>
    <div class="tabs" id="d-tabs">
      <button data-t="info">概况</button><button data-t="traffic">流量</button><button data-t="limits">限速与配额</button>
      <button data-t="transfers">传输</button><button data-t="logs">日志</button></div>
    <div id="d-body"></div>`;
  let sub = null;
  const head = () => {
    const c = conn(id); if (!c) return;
    const m = c.mount || { status: 'unmounted' };
    const mounted = m.status === 'mounted';
    $('#d-name').textContent = c.name;
    $('#d-head').innerHTML = `<div class="dhead">
      <span class="drv lg ${mounted ? 'on' : ''}">${esc(c.driveLetter || '-')}:</span>
      <div class="info"><div class="t">${esc(c.name)} <span class="tag">${PROTO[c.protocol].label}</span> ${statusHtml(c)}</div>
        <div class="a mono" style="font-size:12px">${esc(address(c))}${c.remotePath ? '  →  ' + esc(c.remotePath) : ''}</div></div>
      <div class="toolbar">
        ${mounted ? `<button class="btn" data-act="open" data-id="${id}">${ICON.folder}打开磁盘</button>
          <button class="btn" data-act="refresh" data-id="${id}">${ICON.refresh}刷新目录</button>` : ''}
        ${mountBtn(c, false).replace('挂载</button>', `挂载到 ${esc(c.driveLetter)}:</button>`)}
        <button class="btn icon" data-act="edit" data-id="${id}" title="编辑">${ICON.edit}</button>
        <button class="btn icon" data-act="more" data-id="${id}" title="更多">${ICON.more}</button></div></div>`;
    const q = state.summary?.quota?.[id];
    let alert = '';
    const fe = m.lastFileError && Date.now() - m.lastFileError.t < 10 * 60000 ? m.lastFileError : null;
    if (m.status === 'mounted' && fe && fe.kind === 'mode' && c.transferMode === 'direct') {
      alert = `<div class="alert err"><div class="grow"><b>保存失败</b>${esc(fe.file)}：直连模式不支持在原位置修改已有文件。切换为“即时同步”后可正常编辑保存，读取仍直接走网络。</div>
        <button class="btn sm primary" data-switch="instant">切换为即时同步</button></div>`;
    } else if (m.status === 'mounted' && fe) {
      alert = `<div class="alert err"><div class="grow"><b>文件操作失败</b>${esc(fe.file)}：${esc(fe.message)}</div><button class="btn sm" data-t-go="logs">查看日志</button></div>`;
    }
    if (!alert && m.status === 'mounted' && m.paused) {
      alert = `<div class="alert warn"><div class="grow"><b>上传已暂停</b>新的修改会保存在本机，暂不上传到服务器${m.pausedItems ? '' : ''}。</div><button class="btn sm primary" data-resume>继续上传</button></div>`;
    }
    if (!alert && m.status === 'mounted' && c.transferMode === 'direct' && m.noStream) {
      alert = `<div class="alert warn"><div class="grow"><b>此服务器不支持边写边传</b>直连模式下写入大文件时，资源管理器会停在 100% 直到整个文件上传完成，看起来像卡死。建议改用“即时同步”：写入先落到本机，关闭后立即后台上传。</div>
        <button class="btn sm primary" data-switch="instant">切换为即时同步</button></div>`;
    }
    if (!alert && m.status === 'mounted' && !c.slowNet && m.latency > 250) {
      alert = `<div class="alert info"><div class="grow"><b>网络延迟较高（${m.latency} ms）</b>如果资源管理器打开此磁盘时卡顿，建议开启“慢速网络优化”。</div>
        <button class="btn sm" data-slownet>开启并重新挂载</button></div>`;
    }
    if (alert) { /* 已有提示 */ }
    else if (m.status === 'error' && m.error) alert = `<div class="alert err"><div class="grow"><b>挂载异常</b>${esc(m.error)}</div><button class="btn sm" data-t-go="logs">查看日志</button></div>`;
    else if (q && q.enabled && q.blocked) alert = `<div class="alert err"><div class="grow"><b>流量配额已用尽</b>本周期已暂停挂载，${esc(q.periodEnd)} 后自动恢复。</div><button class="btn sm" data-t-go="limits">管理配额</button></div>`;
    else if (q && q.enabled && q.pct >= 0.8) alert = `<div class="alert warn"><div class="grow"><b>流量配额提醒</b>本周期已使用 ${Math.round(q.pct * 100)}%（${fmtBytes(q.used)} / ${fmtBytes(q.limit)}）。</div></div>`;
    $('#d-alert').innerHTML = alert;
    $$('[data-t-go]').forEach(b => b.onclick = () => openTab(b.dataset.tGo));
    $$('[data-switch]').forEach(b => b.onclick = () => doSwitchMode(id, b.dataset.switch));
    $$('[data-resume]').forEach(b => b.onclick = async () => { const r = await api.resumeUploads(id); if (!r.ok) toast(r.error, 'err'); afterChange(); });
    $$('[data-slownet]').forEach(b => b.onclick = () => doPatchRemount(id, { slowNet: true }, '已开启慢速网络优化'));
  };
  const openTab = (t) => {
    if (sub && sub.leave) sub.leave();
    state.tab = t;
    $$('#d-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    const body = $('#d-body');
    sub = ({ info: tabInfo, traffic: tabTraffic, limits: tabLimits, transfers: (b, i) => transfersPanel(b, i), logs: (b, i) => logsPanel(b, i, true) })[t](body, id);
  };
  $$('#d-tabs button').forEach(b => b.onclick = () => openTab(b.dataset.t));
  head();
  openTab(state.tab || 'info');
  return {
    update() { if (!conn(id)) { go('connections'); return; } head(); if (sub && sub.update) sub.update(); },
    onMetrics() { head(); sub && sub.update && sub.update(); },
    onSummary() { head(); sub && sub.onSummary && sub.onSummary(); },
    tick(p) { sub && sub.tick && sub.tick(p); },
    leave() { sub && sub.leave && sub.leave(); },
  };
}

function tabInfo(body, id) {
  body.innerHTML = `<div class="grid-2">
    <section class="panel"><div class="panel-head"><h2>连接配置</h2><button class="btn sm" data-act="edit" data-id="${id}">${ICON.edit}编辑</button></div><div class="kv" id="i-cfg"></div></section>
    <section class="panel"><div class="panel-head"><h2>运行状态</h2></div><div class="kv" id="i-rt"></div></section></div>`;
  let stats = null;
  const cfg = () => {
    const c = conn(id); if (!c) return;
    const auth = c.protocol === 'sftp' && c.keyFile ? `SSH 私钥（${esc(c.keyFile)}）` : c.hasPassword ? '用户名 + 密码' : (c.username ? '用户名（无密码）' : '匿名');
    const kv = [
      ['协议', PROTO[c.protocol].label + (c.protocol === 'ftps' ? (c.tlsMode === 'implicit' ? '（隐式 TLS）' : '（显式 TLS）') : '')],
      ['服务器', `<span class="mono">${esc(address(c))}</span>`],
      ['远程目录', `<span class="mono">${esc(c.remotePath || '/')}</span>`],
      ['用户名', esc(c.username || '—')],
      ['认证方式', auth],
      ['盘符', `${esc(c.driveLetter)}:（${c.networkMode ? '网络驱动器' : '本地磁盘'}）`],
      ['传输模式', esc(modeText(c) + slowText(c))],
      ['并发传输', `${c.transfers || 4} 个文件`],
      ['访问模式', c.readOnly ? '只读' : '读写'],
      ['带宽限制', bwText(c)],
      ['自动挂载', c.autoMount ? '启动时自动挂载' : '否'],
      ['断线重连', c.autoReconnect !== false ? '开启' : '关闭'],
      ['证书校验', c.insecureTls ? '<span class="warn-t">已忽略证书错误</span>' : '正常'],
      ['自定义参数', c.extraFlags ? `<span class="mono">${esc(c.extraFlags)}</span>` : '—'],
    ];
    $('#i-cfg').innerHTML = kv.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('');
  };
  const rt = () => {
    const c = conn(id); if (!c) return;
    const m = c.mount || {};
    const mounted = m.status === 'mounted';
    const s = stats || {};
    const kv = [
      ['状态', statusHtml(c)],
      ['已运行', mounted ? fmtDuration(Date.now() - m.startedAt) : '—'],
      ['网络延迟', mounted ? fmtLatency(m.latency) : '—'],
      ['远程容量', capHtml(c)],
      ['本地缓存', c.transferMode === 'direct' ? '不使用' : mounted && stats ? `${fmtBytes(s.cacheBytes)} · ${s.cacheFiles} 个文件${s.outOfSpace ? ' <span class="err-t">磁盘空间不足</span>' : ''}` : '—'],
      ['上传队列', mounted && stats ? `上传中 ${s.uploading} · 等待 ${s.queued}${s.erroredFiles ? ` · <span class="err-t">失败 ${s.erroredFiles}</span>` : ''}` : '—'],
      ['目录缓存', mounted && stats ? `${s.dirs} 个目录 · ${s.files} 个文件` : '—'],
      ['本次传输', mounted && stats ? `${s.transfers} 个文件 · ${fmtBytes(s.bytes)}` : '—'],
      ['错误', mounted && stats ? (s.errors ? `<span class="err-t" title="${esc(s.lastError)}">${s.errors} 次 · ${esc(s.lastError).slice(0, 80)}</span>` : '0') : '—'],
      ['当前限速', mounted ? (bwActiveNow(c.bw || {}) ? bwText(c) : '不限速' + ((c.bw || {}).mode === 'schedule' ? '（不在限速时段）' : '')) : '—'],
    ];
    $('#i-rt').innerHTML = kv.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('');
  };
  const pull = async () => { stats = mountedOf(conn(id)) ? await api.stats(id) : null; rt(); };
  cfg(); rt(); pull();
  return { update() { cfg(); rt(); }, tick() { if (tickCount % 2 === 0) pull(); } };
}

function rangeSeg(cur, idAttr) {
  return `<div class="seg" id="${idAttr}">${RANGES.map(([k, v]) => `<button data-r="${k}" class="${cur === k ? 'on' : ''}">${v}</button>`).join('')}</div>`;
}

function tabTraffic(body, id) {
  body.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="k"><i class="sw down"></i>实时下行</div><div class="v" id="t-d">0 B/s</div></div>
      <div class="kpi"><div class="k"><i class="sw up"></i>实时上行</div><div class="v" id="t-u">0 B/s</div></div>
      <div class="kpi"><div class="k">今日</div><div class="v" id="t-today">—</div><div class="s" id="t-today-s"></div></div>
      <div class="kpi"><div class="k">本月</div><div class="v" id="t-month">—</div><div class="s" id="t-month-s"></div></div>
      <div class="kpi"><div class="k">累计</div><div class="v" id="t-total">—</div><div class="s" id="t-total-s"></div></div>
    </div>
    <section class="panel"><div class="panel-head"><h2>实时流量</h2><div class="legend"><span><i class="sw down"></i>下行</span><span><i class="sw up"></i>上行</span></div></div>
      <div class="chart" style="height:190px"><canvas id="t-rt"></canvas></div></section>
    <section class="panel"><div class="panel-head"><h2>历史流量</h2><span class="muted" id="t-sum"></span>${rangeSeg(state.detailRange, 't-range')}</div>
      <div class="chart" style="height:230px"><canvas id="t-bar"></canvas></div></section>`;
  const line = new Charts.LineChart($('#t-rt'));
  const bar = new Charts.BarChart($('#t-bar'));
  line.setData(state.rt.per[id] || []);
  const loadBar = async () => {
    const s = await api.trafficSeries(state.detailRange, id);
    bar.setData(s.labels, s.down, s.up);
    const d = s.down.reduce((a, b) => a + b, 0), u = s.up.reduce((a, b) => a + b, 0);
    $('#t-sum').textContent = `下载 ${fmtBytes(d)} · 上传 ${fmtBytes(u)} · 合计 ${fmtBytes(d + u)}`;
  };
  $$('#t-range button').forEach(b => b.onclick = () => { state.detailRange = b.dataset.r; $$('#t-range button').forEach(x => x.classList.toggle('on', x === b)); loadBar(); });
  const summary = () => {
    const p = state.summary?.per?.[id]; if (!p) return;
    const set = (k, v) => { $('#t-' + k).textContent = fmtBytes(sumUD(v)); $('#t-' + k + '-s').textContent = `下载 ${fmtBytes(v.d)} · 上传 ${fmtBytes(v.u)}`; };
    set('today', p.today); set('month', p.month); set('total', p.total);
  };
  summary(); loadBar();
  return {
    onSummary: summary,
    tick() {
      line.setData(state.rt.per[id] || []);
      const r = lastRate(id); $('#t-d').textContent = fmtRate(r.d); $('#t-u').textContent = fmtRate(r.u);
      if (tickCount % 30 === 0) loadBar();
    },
    leave() { line.destroy(); bar.destroy(); },
  };
}

function tabLimits(body, id) {
  const c = conn(id);
  const bw = { ...c.bw }, q = { ...c.quota };
  const unitOf = (kb) => (kb >= 1024 && kb % 1024 === 0 ? 'MB' : 'KB');
  const valOf = (kb) => (!kb ? '' : unitOf(kb) === 'MB' ? kb / 1024 : kb);
  body.innerHTML = `
    <section class="panel"><div class="panel-head"><h2>带宽限制</h2><span class="muted" id="l-now"></span></div>
      <div class="panel-body">
        <div class="f" style="margin-bottom:14px"><span>限速模式</span>
          <div class="seg" id="l-mode"><button data-m="off">不限速</button><button data-m="always">始终限速</button><button data-m="schedule">按时段限速</button></div></div>
        <div class="form" id="l-rates">
          <div class="f"><span>上传上限</span><div class="inp-unit"><input class="inp" id="l-up" inputmode="numeric" placeholder="不限" value="${valOf(bw.up)}">
            <select class="inp" id="l-up-u" style="width:84px"><option value="KB">KB/s</option><option value="MB">MB/s</option></select></div></div>
          <div class="f"><span>下载上限</span><div class="inp-unit"><input class="inp" id="l-down" inputmode="numeric" placeholder="不限" value="${valOf(bw.down)}">
            <select class="inp" id="l-down-u" style="width:84px"><option value="KB">KB/s</option><option value="MB">MB/s</option></select></div></div>
          <div class="f l-sch"><span>限速时段</span><div class="inp-unit"><input class="inp" type="time" id="l-start" value="${bw.start}" style="width:110px"><span class="muted">至</span><input class="inp" type="time" id="l-end" value="${bw.end}" style="width:110px"></div>
            <span class="hint">结束时间早于开始时间表示跨越零点</span></div>
          <div class="f l-sch"><span>生效日</span><div class="days">${DAYS.map(([d, t]) => `<label><input type="checkbox" value="${d}" ${bw.days.includes(d) ? 'checked' : ''}>${t}</label>`).join('')}</div></div>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center"><button class="btn primary" id="l-save-bw">保存并应用</button>
          <span class="muted" style="font-size:12px">已挂载时立即生效，无需重新挂载。留空或填 0 表示该方向不限速。</span></div>
      </div></section>
    <section class="panel"><div class="panel-head"><h2>流量配额</h2>
        <label class="toggle"><input type="checkbox" id="q-on" ${q.enabled ? 'checked' : ''}><i></i></label></div>
      <div class="panel-body">
        <div id="q-usage" style="margin-bottom:14px"></div>
        <div class="form">
          <div class="f"><span>每周期流量上限</span><div class="inp-unit"><input class="inp" id="q-limit" inputmode="decimal" value="${q.limitGB || ''}" placeholder="例如 100"><span>GB</span></div></div>
          <div class="f"><span>统计方式</span><select class="inp" id="q-count">
            <option value="both">上传 + 下载</option><option value="down">仅下载</option><option value="up">仅上传</option></select></div>
          <div class="f"><span>每月重置日</span><select class="inp" id="q-reset">${Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}">每月 ${i + 1} 日</option>`).join('')}</select></div>
          <div class="f"><span>达到上限后</span><select class="inp" id="q-action">
            <option value="notify">仅发送提醒</option><option value="unmount">自动卸载并暂停挂载</option></select></div>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center"><button class="btn primary" id="q-save">保存</button>
          <span class="muted" style="font-size:12px">使用量达到 80% 和 100% 时会发送系统通知。</span></div>
      </div></section>`;
  $('#l-up-u').value = unitOf(bw.up); $('#l-down-u').value = unitOf(bw.down);
  $('#q-count').value = q.count; $('#q-reset').value = String(q.resetDay); $('#q-action').value = q.action;
  let mode = bw.mode;
  const applyMode = () => {
    $$('#l-mode button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
    $('#l-rates').style.display = mode === 'off' ? 'none' : '';
    $$('.l-sch').forEach(e => e.style.display = mode === 'schedule' ? '' : 'none');
  };
  $$('#l-mode button').forEach(b => b.onclick = () => { mode = b.dataset.m; applyMode(); });
  applyMode();
  const nowText = () => {
    const cc = conn(id); if (!cc) return;
    $('#l-now').textContent = mountedOf(cc) ? `当前：${bwActiveNow(cc.bw) ? bwText(cc) : '不限速'}` : '';
  };
  const usage = () => {
    const s = state.summary?.quota?.[id];
    const el = $('#q-usage');
    if (!s || !s.enabled) { el.innerHTML = '<span class="muted">未启用配额。启用后可按月限制此连接的流量，适合按流量计费的服务器。</span>'; return; }
    const pct = Math.min(100, s.pct * 100);
    el.innerHTML = `<div style="display:flex;justify-content:space-between;margin-bottom:6px"><span>本周期 ${esc(s.periodStart)} 至 ${esc(s.periodEnd)}</span>
      <span class="num">${fmtBytes(s.used)} / ${fmtBytes(s.limit)}（${pct.toFixed(1)}%）</span></div>
      <div class="bar ${pct >= 100 ? 'err' : pct >= 80 ? 'warn' : ''}" style="height:6px"><i style="width:${pct}%"></i></div>
      ${s.blocked ? `<div class="alert err" style="margin:12px 0 0"><div class="grow">配额已用尽，挂载已暂停。</div><button class="btn sm" id="q-override">临时解除本周期限制</button></div>` : ''}
      ${s.overridden ? '<div class="muted" style="margin-top:8px;font-size:12px">本周期已临时解除限制。</div>' : ''}`;
    const ob = $('#q-override');
    if (ob) ob.onclick = async () => { await api.quotaOverride(id); await refreshSummary(); toast('已解除本周期限制', 'ok'); };
  };
  const kb = (inp, unit) => { const v = parseFloat($(inp).value) || 0; return Math.round($(unit).value === 'MB' ? v * 1024 : v); };
  $('#l-save-bw').onclick = async () => {
    const days = $$('.days input:checked').map(i => Number(i.value));
    const next = { mode, up: kb('#l-up', '#l-up-u'), down: kb('#l-down', '#l-down-u'), start: $('#l-start').value || '09:00', end: $('#l-end').value || '18:00', days };
    if (mode !== 'off' && !next.up && !next.down) return toast('请至少填写一个方向的限速值', 'err');
    if (mode === 'schedule' && !days.length) return toast('请至少选择一个生效日', 'err');
    const r = await api.patchConnection(id, { bw: next });
    if (!r.ok) return toast(r.error, 'err');
    await reload(); nowText();
    toast(mountedOf(conn(id)) ? '限速已保存并立即生效' : '限速已保存，挂载后生效', 'ok');
  };
  $('#q-save').onclick = async () => {
    const next = { enabled: $('#q-on').checked, limitGB: parseFloat($('#q-limit').value) || 0, count: $('#q-count').value, resetDay: Number($('#q-reset').value), action: $('#q-action').value };
    const r = await api.patchConnection(id, { quota: next });
    if (!r.ok) return toast(r.error, 'err');
    await reload(); await refreshSummary();
    toast('配额设置已保存', 'ok');
  };
  $('#q-on').onchange = () => $('#q-save').click();
  nowText(); usage();
  return { onSummary: usage, update: nowText };
}

/* ================= 传输面板（全局 / 单连接） ================= */
function transfersPanel(container, filterId) {
  const showConn = !filterId;
  container.innerHTML = `
    <div id="x-pause"></div>
    <section class="panel"><div class="panel-head"><h2>正在传输</h2><span class="muted" id="x-a-n"></span></div>
      <table class="table"><colgroup>${showConn ? '<col style="width:130px">' : ''}<col><col style="width:70px"><col style="width:140px"><col style="width:170px"><col style="width:96px"><col style="width:84px"><col style="width:96px"></colgroup>
      <thead><tr>${showConn ? '<th>连接</th>' : ''}<th>文件</th><th>方向</th><th>进度</th><th>已传输 / 大小</th><th class="r">速度</th><th class="r">剩余</th><th class="r">操作</th></tr></thead><tbody id="x-a"></tbody></table></section>
    <section class="panel"><div class="panel-head"><h2>上传队列</h2><span class="muted" id="x-q-n"></span><div class="toolbar" id="x-q-tools"></div></div>
      <table class="table"><colgroup>${showConn ? '<col style="width:130px">' : ''}<col><col style="width:100px"><col style="width:170px"><col style="width:60px"><col style="width:150px"></colgroup>
      <thead><tr>${showConn ? '<th>连接</th>' : ''}<th>文件</th><th>大小</th><th>状态</th><th class="r">重试</th><th class="r">操作</th></tr></thead><tbody id="x-q"></tbody></table></section>
    <section class="panel"><div class="panel-head"><h2>最近完成</h2><span class="muted" id="x-h-n"></span></div>
      <table class="table"><colgroup><col style="width:130px">${showConn ? '<col style="width:130px">' : ''}<col><col style="width:70px"><col style="width:110px"><col style="width:22%"></colgroup>
      <thead><tr><th>时间</th>${showConn ? '<th>连接</th>' : ''}<th>文件</th><th>方向</th><th>大小</th><th>结果</th></tr></thead><tbody id="x-h"></tbody></table></section>
    <div class="muted" style="font-size:12px;line-height:1.7">说明：暂停只对尚未开始上传的文件生效；正在上传的文件需点“中断”，CloudMount 会重新连接该磁盘来停止上传（文件保留在本机，之后可继续上传）。
      下载由打开文件的程序发起，在该程序中取消即可（例如资源管理器复制窗口的“取消”）。</div>`;
  const cols = showConn ? 1 : 0;
  const cname = (cid) => { const c = conn(cid); return c ? `${esc(c.driveLetter)}: ${esc(c.name)}` : '<span class="muted">已删除</span>'; };
  const dir = (d) => d === 'up' ? `<span class="dir" style="color:var(--up)">${ICON.up}上传</span>` : `<span class="dir" style="color:var(--down)">${ICON.down}下载</span>`;
  const empty = (n, t) => `<tr class="empty-row"><td colspan="${n}" style="height:64px">${t}</td></tr>`;
  const queueConns = () => state.conns.filter(c => mountedOf(c) && c.transferMode !== 'direct' && (!filterId || c.id === filterId));
  let lastHist = '';
  const render = (data) => {
    const f = (arr) => filterId ? arr.filter(x => x.connId === filterId) : arr;
    const a = f(data.active), q = f(data.queue), h = f(data.history).slice(0, 100);
    const qc = queueConns();
    const paused = qc.filter(c => c.mount.paused);
    $('#x-pause').innerHTML = paused.length ? `<div class="alert warn"><div class="grow"><b>上传已暂停</b>${paused.map(c => esc(c.driveLetter + ': ' + c.name)).join('、')} 的新修改会保存在本机，暂不上传到服务器。</div>
      <button class="btn sm primary" data-qa="resume-all">继续上传</button></div>` : '';
    $('#x-q-tools').innerHTML = qc.length ? (paused.length === qc.length
      ? `<button class="btn sm" data-qa="resume-all">${ICON.play}继续上传</button>`
      : `<button class="btn sm" data-qa="pause-all">${ICON.pause}${showConn ? '暂停全部上传' : '暂停上传'}</button>`) : '';
    $('#x-a-n').textContent = a.length ? `${a.length} 个文件` : '';
    $('#x-q-n').textContent = q.length ? `${q.length} 个文件` : '';
    $('#x-h-n').textContent = h.length ? `最近 ${h.length} 条` : '';
    $('#x-a').innerHTML = a.length ? a.map(x => `<tr>${showConn ? `<td>${cname(x.connId)}</td>` : ''}
      <td title="${esc(x.name)}">${esc(x.name)}</td><td>${dir(x.dir)}</td>
      <td><div style="display:flex;gap:8px;align-items:center"><div class="bar" style="flex:1"><i style="width:${x.percentage}%"></i></div><span class="num" style="width:34px;text-align:right">${x.percentage}%</span></div></td>
      <td class="num">${fmtBytes(x.bytes)} / ${fmtBytes(x.size)}</td>
      <td class="r num">${fmtRate(x.speed)}</td><td class="r num">${fmtEta(x.eta)}</td>
      <td class="r">${x.dir === 'up' ? `<button class="btn sm danger" data-qa="interrupt" data-cid="${x.connId}">${ICON.stop}中断</button>` : '<span class="muted" title="在打开此文件的程序中取消即可" style="font-size:12px">由程序控制</span>'}</td></tr>`).join('')
      : empty(7 + cols, '当前没有正在传输的文件');
    $('#x-q').innerHTML = q.length ? q.map(x => {
      const st = x.uploading ? '<span class="st busy"><i></i>上传中</span>'
        : x.paused ? '<span class="st"><i></i>已暂停</span>'
        : x.expiry > 0 ? `等待写入完成（${Math.ceil(x.expiry)} 秒）` : '排队中';
      const acts = x.uploading ? `<button class="btn sm danger" data-qa="interrupt" data-cid="${x.connId}">${ICON.stop}中断</button>`
        : x.paused ? `<button class="btn sm" data-qa="resume" data-cid="${x.connId}" data-qid="${x.id}">${ICON.play}继续</button>`
        : `<button class="btn sm" data-qa="now" data-cid="${x.connId}" data-qid="${x.id}" title="跳过等待，立即上传">立即上传</button>
           <button class="btn sm icon" data-qa="pause" data-cid="${x.connId}" data-qid="${x.id}" title="暂停">${ICON.pause}</button>`;
      return `<tr>${showConn ? `<td>${cname(x.connId)}</td>` : ''}
      <td title="${esc(x.name)}">${esc(x.name)}</td><td class="num">${fmtBytes(x.size)}</td><td>${st}</td>
      <td class="r num">${x.tries || 0}</td><td><div class="acts">${acts}</div></td></tr>`;
    }).join('') : empty(5 + cols, '上传队列为空，所有修改均已同步到服务器');
    const key = h.length ? h[0].timestamp + h[0].name + h.length : '';
    if (key !== lastHist) {
      lastHist = key;
      $('#x-h').innerHTML = h.length ? h.map(x => `<tr><td class="num">${fmtTime(x.timestamp)}</td>${showConn ? `<td>${cname(x.connId)}</td>` : ''}
        <td title="${esc(x.name)}">${esc(x.name)}</td><td>${dir(x.dir)}</td><td class="num">${fmtBytes(x.size || x.bytes)}</td>
        <td>${x.error ? `<span class="err-t" title="${esc(x.error)}">失败：${esc(x.error)}</span>` : '<span class="ok-t">完成</span>'}</td></tr>`).join('') : empty(5 + cols, '暂无记录');
    }
  };
  const pull = async () => { state.transfers = await api.transfers(); render(state.transfers); };
  container.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-qa]'); if (!b) return;
    e.stopPropagation();
    const act = b.dataset.qa, cid = b.dataset.cid, qid = b.dataset.qid;
    let r;
    if (act === 'pause-all') r = await api.pauseUploads(filterId || null);
    else if (act === 'resume-all') r = await api.resumeUploads(filterId || null);
    else if (act === 'interrupt') return doInterrupt(cid);
    else r = await api.queueItem(cid, qid, act);
    if (r && !r.ok) toast(r.error, 'err');
    await reload(); pull();
  });
  render(state.transfers); pull();
  return { tick: pull, update: () => render(state.transfers) };
}

async function doInterrupt(id) {
  const c = conn(id); if (!c) return;
  const direct = c.transferMode === 'direct';
  const msg = direct
    ? `将重新连接 ${c.driveLetter}: 来停止正在进行的传输。正在写入的文件会写入失败，需要重新复制；已打开该磁盘文件的程序可能提示文件不可用。`
    : `将重新连接 ${c.driveLetter}: 来停止正在上传的文件。文件仍保存在本机缓存，不会丢失；重新连接后上传处于“已暂停”状态，点“继续上传”会从头重新上传。\n\n请先保存并关闭正在使用该磁盘文件的程序，否则这些程序可能提示文件不可用。`;
  if (!await confirmDialog('中断上传', msg, '中断', true)) return;
  state.busy.add(id); if (V && V.update) V.update();
  const r = await api.interruptUploads(id);
  state.busy.delete(id);
  toast(r.ok ? (direct ? '已中断传输' : '已中断上传，上传队列已暂停') : r.error, r.ok ? 'ok' : 'err', 5000);
  await afterChange();
}

/* ================= 日志面板 ================= */
const LOG_RE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+(DEBUG|INFO|NOTICE|ERROR|CRITICAL)\s*:\s?(.*)$/;
const LEVELS = { all: ['DEBUG', 'INFO', 'NOTICE', 'ERROR', 'CRITICAL'], info: ['INFO', 'NOTICE', 'ERROR', 'CRITICAL'], notice: ['NOTICE', 'ERROR', 'CRITICAL'], error: ['ERROR', 'CRITICAL'] };
const LEVEL_TEXT = { DEBUG: '调试', INFO: '信息', NOTICE: '警告', ERROR: '错误', CRITICAL: '严重' };
function logsPanel(container, fixedId, short = false) {
  if (!fixedId && !conn(state.logConn)) state.logConn = state.conns[0]?.id || '';
  container.innerHTML = `<section class="panel"><div class="panel-head" style="gap:8px">
      ${fixedId ? '<h2>运行日志</h2>' : `<select class="inp" id="g-conn" style="width:220px">${state.conns.map(c => `<option value="${c.id}">${esc(c.driveLetter)}: ${esc(c.name)}</option>`).join('')}</select><span style="flex:1"></span>`}
      <select class="inp" id="g-level" style="width:130px"><option value="all">全部级别</option><option value="info">信息及以上</option><option value="notice">警告及以上</option><option value="error">仅错误</option></select>
      <div class="search">${ICON.search}<input class="inp" id="g-q" placeholder="筛选日志" value="${esc(state.logQuery)}" style="width:180px"></div>
      <label class="chk"><input type="checkbox" id="g-auto" ${state.logAuto ? 'checked' : ''}>自动滚动</label>
      <button class="btn sm" id="g-clear">清空</button><button class="btn sm" id="g-open">打开目录</button></div>
    <div class="logbox ${short ? 'short' : ''}" id="g-box"></div></section>`;
  const sel = $('#g-conn');
  if (sel) { sel.value = state.logConn; sel.onchange = () => { state.logConn = sel.value; last = ''; pull(); }; }
  $('#g-level').value = state.logLevel;
  $('#g-level').onchange = (e) => { state.logLevel = e.target.value; draw(); };
  $('#g-q').oninput = (e) => { state.logQuery = e.target.value; draw(); };
  $('#g-auto').onchange = (e) => { state.logAuto = e.target.checked; };
  $('#g-open').onclick = () => api.openLogs();
  const id = () => fixedId || state.logConn;
  $('#g-clear').onclick = async () => { if (!id()) return; await api.clearLog(id()); last = ''; pull(); };
  let text = '', last = '';
  const draw = () => {
    const box = $('#g-box'); if (!box) return;
    if (!id()) { box.innerHTML = '<div class="muted">暂无连接</div>'; return; }
    const allow = LEVELS[state.logLevel] || LEVELS.all;
    const q = state.logQuery.trim().toLowerCase();
    const lines = text.split(/\r?\n/).filter(Boolean).slice(-1500);
    const out = [];
    for (const ln of lines) {
      const m = LOG_RE.exec(ln);
      if (m && !allow.includes(m[2])) continue;
      if (!m && state.logLevel !== 'all') continue;
      if (q && !ln.toLowerCase().includes(q)) continue;
      if (!m) { out.push(`<div>${esc(ln)}</div>`); continue; }
      let lv = m[2], note = '';
      if (lv === 'ERROR' && /symlinks not supported|no hashes in common/i.test(m[3])) { lv = 'INFO'; note = '（无影响，可忽略）'; }
      else if (/without --vfs-cache-mode|can't seek in file/i.test(m[3])) note = '（直连模式不支持修改已有文件，请切换为“即时同步”）';
      else if (/cache-mode writes or full is recommended/i.test(m[3])) note = '（此服务器不支持流式上传，直连模式下上传会先暂存到临时文件）';
      out.push(`<div><span class="t">${m[1].slice(5)}</span><span class="l lv-${lv}">${LEVEL_TEXT[lv]}</span>${esc(m[3])}${note ? `<span class="muted">${note}</span>` : ''}</div>`);
    }
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    box.innerHTML = out.length ? out.join('') : '<div class="muted">暂无日志。挂载后，连接、传输与错误信息会记录在这里。</div>';
    if (state.logAuto || atBottom) box.scrollTop = box.scrollHeight;
  };
  const pull = async () => {
    if (!id()) return draw();
    const r = await api.readLog(id());
    const sig = r.size + ':' + r.text.length;
    if (sig === last) return;
    last = sig; text = r.text; draw();
  };
  pull();
  return { tick() { if (tickCount % 2 === 0) pull(); } };
}

/* ================= 视图：流量统计 ================= */
function viewTraffic() {
  $('#view').innerHTML = `
    <div class="page-head"><h1>流量统计</h1><div class="toolbar">
      <select class="inp" id="tr-conn" style="width:200px"><option value="">全部连接</option>${state.conns.map(c => `<option value="${c.id}">${esc(c.driveLetter)}: ${esc(c.name)}</option>`).join('')}</select>
      ${rangeSeg(state.trafficRange, 'tr-range')}
      <button class="btn" data-a="exportTraffic">${ICON.exportI}导出 CSV</button></div></div>
    <div class="kpis">
      <div class="kpi"><div class="k"><i class="sw down"></i>下载</div><div class="v" id="tr-d">—</div></div>
      <div class="kpi"><div class="k"><i class="sw up"></i>上传</div><div class="v" id="tr-u">—</div></div>
      <div class="kpi"><div class="k">合计</div><div class="v" id="tr-t">—</div></div>
      <div class="kpi"><div class="k" id="tr-avg-k">日均</div><div class="v" id="tr-avg">—</div></div>
      <div class="kpi"><div class="k">峰值</div><div class="v" id="tr-peak">—</div><div class="s" id="tr-peak-s"></div></div>
    </div>
    <section class="panel"><div class="panel-head"><h2 id="tr-title">流量趋势</h2><div class="legend"><span><i class="sw down"></i>下载</span><span><i class="sw up"></i>上传</span></div></div>
      <div class="chart" style="height:280px"><canvas></canvas></div></section>
    <section class="panel"><div class="panel-head"><h2>按连接统计</h2></div>
      <table class="table"><colgroup><col><col style="width:120px"><col style="width:120px"><col style="width:120px"><col style="width:200px"><col style="width:220px"></colgroup>
      <thead><tr><th>连接</th><th class="r">下载</th><th class="r">上传</th><th class="r">合计</th><th>占比</th><th>本周期配额</th></tr></thead><tbody id="tr-rows"></tbody></table></section>`;
  const bar = new Charts.BarChart($('#view canvas'));
  $('#tr-conn').value = state.trafficConn;
  $('#tr-conn').onchange = (e) => { state.trafficConn = e.target.value; load(); };
  $$('#tr-range button').forEach(b => b.onclick = () => { state.trafficRange = b.dataset.r; $$('#tr-range button').forEach(x => x.classList.toggle('on', x === b)); load(); });
  const load = async () => {
    const s = await api.trafficSeries(state.trafficRange, state.trafficConn || null);
    bar.setData(s.labels, s.down, s.up);
    const d = s.down.reduce((a, b) => a + b, 0), u = s.up.reduce((a, b) => a + b, 0);
    $('#tr-d').textContent = fmtBytes(d); $('#tr-u').textContent = fmtBytes(u); $('#tr-t').textContent = fmtBytes(d + u);
    const unit = state.trafficRange === 'today' ? '时均' : state.trafficRange === '12m' ? '月均' : '日均';
    $('#tr-avg-k').textContent = unit;
    const now = new Date();
    const elapsed = state.trafficRange === 'today' ? now.getHours() + 1 : s.labels.length;
    $('#tr-avg').textContent = fmtBytes((d + u) / Math.max(1, elapsed));
    let pi = 0; s.labels.forEach((_, i) => { if (s.down[i] + s.up[i] > s.down[pi] + s.up[pi]) pi = i; });
    $('#tr-peak').textContent = fmtBytes((s.down[pi] || 0) + (s.up[pi] || 0));
    $('#tr-peak-s').textContent = d + u ? s.labels[pi] : '';
    $('#tr-title').textContent = `流量趋势 · ${RANGES.find(r => r[0] === state.trafficRange)[1]}`;
    const total = d + u || 1;
    const ids = new Set([...Object.keys(s.per), ...(state.trafficConn ? [] : state.conns.map(c => c.id))]);
    const rows = [...ids].map(cid => ({ cid, c: conn(cid), u: s.per[cid]?.u || 0, d: s.per[cid]?.d || 0 }))
      .filter(r => !state.trafficConn || r.cid === state.trafficConn).sort((a, b) => (b.u + b.d) - (a.u + a.d));
    $('#tr-rows').innerHTML = rows.length ? rows.map(r => {
      const q = state.summary?.quota?.[r.cid];
      const pct = ((r.u + r.d) / total) * 100;
      const qh = q && q.enabled
        ? `<div class="cap"><div class="bar ${q.pct >= 1 ? 'err' : q.pct >= 0.8 ? 'warn' : ''}"><i style="width:${Math.min(100, q.pct * 100)}%"></i></div><span class="muted">${fmtBytes(q.used)} / ${fmtBytes(q.limit)}</span></div>`
        : '<span class="muted">未设置</span>';
      return `<tr ${r.c ? `class="click" data-id="${r.cid}"` : ''}><td>${r.c ? `<span class="drv">${esc(r.c.driveLetter)}:</span>&nbsp; ${esc(r.c.name)}` : '<span class="muted">已删除的连接</span>'}</td>
        <td class="r num">${fmtBytes(r.d)}</td><td class="r num">${fmtBytes(r.u)}</td><td class="r num">${fmtBytes(r.u + r.d)}</td>
        <td><div style="display:flex;gap:8px;align-items:center"><div class="bar" style="flex:1"><i style="width:${pct.toFixed(1)}%"></i></div><span class="num" style="width:44px;text-align:right">${pct.toFixed(1)}%</span></div></td>
        <td>${qh}</td></tr>`;
    }).join('') : '<tr class="empty-row"><td colspan="6">暂无流量数据</td></tr>';
  };
  load();
  return { tick() { if (tickCount % 10 === 0) load(); }, onSummary() { }, leave() { bar.destroy(); }, update() { } };
}

/* ================= 视图：传输队列 ================= */
function viewTransfers() {
  $('#view').innerHTML = `<div class="page-head"><h1>传输队列</h1><span class="muted">数据每秒刷新</span></div>
    <div class="kpis">
      <div class="kpi"><div class="k">正在传输</div><div class="v" id="xs-a">0</div></div>
      <div class="kpi"><div class="k">等待上传</div><div class="v" id="xs-q">0</div></div>
      <div class="kpi"><div class="k"><i class="sw down"></i>下行</div><div class="v" id="xs-d">0 B/s</div></div>
      <div class="kpi"><div class="k"><i class="sw up"></i>上行</div><div class="v" id="xs-u">0 B/s</div></div>
      <div class="kpi"><div class="k">最近失败</div><div class="v" id="xs-e">0</div></div>
    </div><div id="xs-body"></div>`;
  const panel = transfersPanel($('#xs-body'), null);
  const kpi = () => {
    const t = state.transfers;
    const last = state.rt.total[state.rt.total.length - 1] || { u: 0, d: 0 };
    $('#xs-a').textContent = t.active.length; $('#xs-q').textContent = t.queue.filter(x => !x.uploading).length;
    $('#xs-d').textContent = fmtRate(last.d); $('#xs-u').textContent = fmtRate(last.u);
    const e = t.history.filter(x => x.error).length;
    $('#xs-e').innerHTML = e ? `<span class="err-t">${e}</span>` : '0';
  };
  kpi();
  return { async tick() { await panel.tick(); kpi(); } };
}

/* ================= 视图：日志 ================= */
function viewLogs() {
  $('#view').innerHTML = `<div class="page-head"><h1>运行日志</h1></div><div id="lg-body"></div>`;
  if (!state.conns.length) { $('#lg-body').innerHTML = '<section class="panel"><div class="empty-block"><h3>暂无连接</h3><p>新建连接并挂载后，这里会显示运行日志。</p></div></section>'; return {}; }
  return logsPanel($('#lg-body'), null, false);
}

/* ================= 视图：设置 ================= */
async function viewSettings() {
  state.settings = await api.getSettings();
  state.sys = await api.systemInfo();
  const s = state.settings, sys = state.sys;
  const toggle = (id, on) => `<label class="toggle"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><i></i></label>`;
  $('#view').innerHTML = `<div class="page-head"><h1>设置</h1></div>
    <section class="panel"><div class="panel-head"><h2>常规</h2></div>
      <div class="row-line"><div><div>开机自动启动</div><div class="d">登录 Windows 后在后台启动，并挂载已开启“自动挂载”的连接</div></div>${toggle('s-login', s.openAtLogin)}</div>
      <div class="row-line"><div><div>关闭窗口时最小化到托盘</div><div class="d">磁盘保持挂载，不影响正在使用的文件</div></div>${toggle('s-tray', s.closeToTray)}</div></section>
    <section class="panel"><div class="panel-head"><h2>通知</h2></div>
      <div class="row-line"><div><div>连接中断时通知</div><div class="d">挂载进程意外退出或网络断开时发送系统通知</div></div>${toggle('s-ndis', s.notifyDisconnect)}</div>
      <div class="row-line"><div><div>流量配额提醒</div><div class="d">使用量达到 80% 和 100% 时发送系统通知</div></div>${toggle('s-nq', s.notifyQuota)}</div></section>
    <section class="panel"><div class="panel-head"><h2>缓存</h2></div>
      <div class="row-line"><div style="min-width:0"><div>缓存目录</div><div class="d mono" style="overflow:hidden;text-overflow:ellipsis">${esc(sys.cacheDir)}</div></div>
        <div class="ctl"><button class="btn" id="s-copen">打开</button><button class="btn" id="s-cdir">更改…</button></div></div>
      <div class="row-line"><div><div>缓存占用</div><div class="d">${fmtBytes(sys.cacheSize)}（各连接上限可在连接的高级选项中设置）</div></div>
        <div class="ctl"><button class="btn danger" id="s-cclear">清理全部缓存</button></div></div></section>
    <section class="panel"><div class="panel-head"><h2>流量统计</h2></div>
      <div class="row-line"><div><div>统计数据保留时长</div><div class="d">超过保留时长的按日统计数据会被自动清理</div></div>
        <div class="ctl"><select class="inp" id="s-ret" style="width:120px"><option value="90">90 天</option><option value="180">180 天</option><option value="400">13 个月</option><option value="730">2 年</option><option value="1825">5 年</option></select></div></div>
      <div class="row-line"><div><div>导出流量数据</div><div class="d">按日、按连接导出 CSV，可用 Excel 打开</div></div><div class="ctl"><button class="btn" data-a="exportTraffic">导出 CSV</button></div></div>
      <div class="row-line"><div><div>重置流量统计</div><div class="d">清空全部历史流量与配额使用记录</div></div><div class="ctl"><button class="btn danger" id="s-treset">重置</button></div></div></section>
    <section class="panel"><div class="panel-head"><h2>文件夹同步</h2></div>
      <div class="row-line"><div style="min-width:0"><div>外部比较工具</div><div class="d mono" style="overflow:hidden;text-overflow:ellipsis" id="s-dtool">${s.diffTool ? esc(s.diffTool) : '未设置（可选择 WinMerge、Beyond Compare 等，比对时可一键用它打开两侧文件）'}</div></div>
        <div class="ctl">${s.diffTool ? '<button class="btn" id="s-dclear">清除</button>' : ''}<button class="btn" id="s-dchoose">选择…</button></div></div>
      <div class="row-line"><div><div>同步出现问题时通知</div><div class="d">有冲突等待处理、文件同步失败、触发删除保护或无法连接时发送系统通知</div></div>${toggle('s-nsi', s.notifySyncIssue)}</div>
      <div class="row-line"><div><div>同步完成时通知</div><div class="d">每次同步有文件变化时发送系统通知（自动同步频繁时可能较多）</div></div>${toggle('s-ns', s.notifySync)}</div></section>
    <section class="panel"><div class="panel-head"><h2>连接配置</h2></div>
      <div class="row-line"><div><div>导入 / 导出</div><div class="d">导出文件不含密码，可用于备份或迁移到其他电脑</div></div>
        <div class="ctl"><button class="btn" data-a="import">${ICON.importI}导入</button><button class="btn" data-a="export">${ICON.exportI}导出</button></div></div></section>
    <section class="panel"><div class="panel-head"><h2>关于</h2></div>
      <div class="about">
        <img src="../assets/icon.png" alt="">
        <div class="grow"><div class="t">CloudMount <span class="muted num">${esc(sys.version)}</span></div>
          <div class="d">开源软件 · ${esc(ABOUT.license)} 协议 · 作者 <span class="link" data-url="${esc(ABOUT.authorUrl)}">${esc(ABOUT.author)} @${esc(ABOUT.handle)}</span></div></div>
        <div class="ctl"><button class="btn" data-url="${esc(ABOUT.authorUrl)}">作者 GitHub 主页</button><button class="btn" data-url="${esc(ABOUT.repoUrl)}">项目源码</button><button class="btn" data-url="${esc(ABOUT.issuesUrl)}">反馈问题</button></div></div>
      <div class="kv" style="border-top:1px solid var(--border)">
        <div>版本</div><div>CloudMount ${esc(sys.version)}（Electron ${esc(sys.electron)}）</div>
        <div>文件系统驱动</div><div>${sys.winfsp ? '<span class="ok-t">WinFsp 已安装</span>' : '<span class="err-t">WinFsp 未安装</span> &nbsp;<span class="link" id="s-winfsp">安装</span>'}</div>
        <div>挂载引擎</div><div>${sys.rclone ? '<span class="ok-t">rclone 正常</span>' : '<span class="err-t">rclone.exe 缺失，请重新安装</span>'}</div>
        <div>数据目录</div><div class="mono" style="font-size:12px">${esc(sys.dataDir)}</div>
        <div>日志</div><div><span class="link" id="s-logs">打开日志目录</span></div>
      </div></section>`;
  const set = (id, key) => { $(id).onchange = (e) => api.setSettings({ [key]: e.target.checked }); };
  set('#s-login', 'openAtLogin'); set('#s-tray', 'closeToTray'); set('#s-ndis', 'notifyDisconnect'); set('#s-nq', 'notifyQuota');
  set('#s-nsi', 'notifySyncIssue'); set('#s-ns', 'notifySync');
  $('#s-dchoose').onclick = async () => {
    const p = await api.syncChooseTool(); if (!p) return;
    const r = await api.setSettings({ diffTool: p });
    if (r && r.error) return toast(r.error, 'err');
    toast('已设置外部比较工具', 'ok'); go('settings');
  };
  if ($('#s-dclear')) $('#s-dclear').onclick = async () => { await api.setSettings({ diffTool: '' }); go('settings'); };
  $('#s-ret').value = String(s.trafficRetentionDays || 400);
  $('#s-ret').onchange = (e) => { api.setSettings({ trafficRetentionDays: Number(e.target.value) }); toast('已保存', 'ok', 1500); };
  $('#s-copen').onclick = () => api.openCache();
  $('#s-cdir').onclick = async () => { const r = await api.chooseCacheDir(); if (r && r.error) return toast(r.error, 'err'); if (r) { toast('缓存目录已更新', 'ok'); go('settings'); } };
  $('#s-cclear').onclick = async () => {
    if (!await confirmDialog('清理全部缓存', '将删除所有连接的本地缓存文件，尚未上传的修改也会丢失。', '清理', true)) return;
    const r = await api.clearAllCache(); toast(r.ok ? `已释放 ${fmtBytes(r.data)}` : r.error, r.ok ? 'ok' : 'err'); if (r.ok) go('settings');
  };
  $('#s-treset').onclick = async () => {
    if (!await confirmDialog('重置流量统计', '将清空全部历史流量数据和配额使用记录，此操作不可恢复。', '重置', true)) return;
    const r = await api.resetTraffic(); toast(r.ok ? '流量统计已重置' : r.error, r.ok ? 'ok' : 'err'); refreshSummary();
  };
  $('#s-logs').onclick = () => api.openLogs();
  $$('[data-url]').forEach(b => b.onclick = async () => { const r = await api.openUrl(b.dataset.url); if (r && !r.ok) toast(r.error, 'err'); });
  const wf = $('#s-winfsp'); if (wf) wf.onclick = () => api.installWinfsp();
  return {};
}

/* ================= 新建 / 编辑连接 ================= */
async function openEditor(existing) {
  const isNew = !existing;
  const c = existing ? structuredClone(existing) : { protocol: 'webdav', transferMode: 'cached', writeBack: 5, cacheSizeGB: 10, vendor: 'other', tlsMode: 'explicit', autoReconnect: true, transfers: 4 };
  const letters = await api.letters(c.id);
  if (isNew) { const pick = [...letters].reverse().find(l => l.free && !l.assignedTo); c.driveLetter = pick ? pick.letter : ''; }
  const letterOpts = letters.map(l => {
    const note = !l.free ? '（已被系统占用）' : l.assignedTo ? `（已分配给“${l.assignedTo}”）` : '';
    return `<option value="${l.letter}" ${l.letter === c.driveLetter ? 'selected' : ''} ${!l.free && l.letter !== c.driveLetter ? 'disabled' : ''}>${l.letter}:${esc(note)}</option>`;
  }).join('');
  const root = $('#modal-root');
  root.innerHTML = `<div class="backdrop"><div class="modal">
    <header><h2>${isNew ? '新建连接' : '编辑连接'}</h2><button class="btn icon" data-close style="border:0">${ICON.close}</button></header>
    <div class="body">
      <div class="seg" id="e-proto" style="margin-bottom:12px">${Object.entries(PROTO).map(([k, v]) => `<button data-p="${k}">${v.label}</button>`).join('')}</div>
      <div class="tabs" id="e-tabs" style="margin-bottom:14px"><button data-t="basic" class="on">基本</button><button data-t="adv">高级</button></div>
      <form id="e-form" autocomplete="off" onsubmit="return false">
      <div class="form" data-pane="basic">
        <div class="f s2"><label>连接名称</label><input class="inp" name="name" maxlength="40" placeholder="例如：公司 NAS" value="${esc(c.name)}"></div>
        <div class="f s2 p-webdav"><label>WebDAV 地址</label><input class="inp mono" name="url" placeholder="https://dav.example.com/remote.php/dav/files/user/" value="${esc(c.url)}">
          <span class="hint">支持 Nextcloud、ownCloud、群晖 / 威联通 NAS、坚果云、Alist、IIS 等标准 WebDAV 服务</span></div>
        <div class="f p-host" style="grid-column:span 1"><label>服务器地址</label><input class="inp mono" name="host" placeholder="ftp.example.com 或 192.168.1.10" value="${esc(c.host)}"></div>
        <div class="f p-host"><label>端口</label><input class="inp mono" name="port" inputmode="numeric" value="${esc(c.port)}"></div>
        <div class="f"><label>用户名</label><input class="inp" name="username" placeholder="留空表示匿名" value="${esc(c.username)}"></div>
        <div class="f"><label>密码</label><div class="inp-group"><input class="inp" name="password" type="password" placeholder="${c.hasPassword ? '已保存，不修改请留空' : ''}"><button type="button" class="btn icon" id="e-eye" title="显示密码">${ICON.eye}</button></div></div>
        <div class="f s2 p-sftp"><label>SSH 私钥（可选）</label><div class="inp-group"><input class="inp mono" name="keyFile" placeholder="例如 C:\\Users\\me\\.ssh\\id_ed25519" value="${esc(c.keyFile)}"><button type="button" class="btn" id="e-key">浏览…</button></div>
          <span class="hint">指定私钥后优先使用密钥认证；私钥需为未加密的 OpenSSH / PEM 格式</span></div>
        <div class="f"><label>远程目录</label><input class="inp mono" name="remotePath" placeholder="留空表示根目录，例如 /data/share" value="${esc(c.remotePath)}"></div>
        <div class="f"><label>本地盘符</label><select class="inp" name="driveLetter">${letterOpts}</select></div>
        <div class="f s2"><label>传输模式</label><div class="modes">
          ${['cached', 'instant', 'direct'].map(m => `<label class="mode"><input type="radio" name="transferMode" value="${m}" ${(c.transferMode || 'cached') === m ? 'checked' : ''}>
            <div><b>${MODE[m]}${m === 'cached' ? '（推荐）' : ''}</b><span>${MODE_DESC[m]}${m === 'direct' ? '<em>不支持在原位置修改已有文件：Word、记事本等保存时会提示权限不足，适合浏览、读取和拷入新文件。</em>' : ''}</span></div></label>`).join('')}
        </div></div>
        <div class="f p-cached"><label>上传延迟</label><select class="inp" name="writeBack">${WB.map(([v, t]) => `<option value="${v}" ${(c.writeBack ?? 5) === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <span class="hint">文件关闭后等待多久再上传；期间再次保存会重新计时。频繁保存大文件时可调长以节省流量</span></div>
        <div class="f p-cachesize"><label>缓存上限</label><div class="inp-unit"><input class="inp" name="cacheSizeGB" inputmode="numeric" value="${esc(c.cacheSizeGB || 10)}"><span>GB</span></div></div>
      </div>
      <div class="form" data-pane="adv" style="display:none">
        <div class="f"><label>并发传输数</label><input class="inp" name="transfers" inputmode="numeric" value="${esc(c.transfers || 4)}"><span class="hint">同时上传 / 下载的文件数，1–32</span></div>
        <div class="f p-webdav"><label>服务端类型</label><select class="inp" name="vendor">${[['other', '通用 WebDAV'], ['nextcloud', 'Nextcloud'], ['owncloud', 'ownCloud'], ['sharepoint', 'SharePoint'], ['rclone', 'rclone serve']].map(([k, v]) => `<option value="${k}" ${c.vendor === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="f p-ftps"><label>TLS 模式</label><select class="inp" name="tlsMode"><option value="explicit" ${c.tlsMode !== 'implicit' ? 'selected' : ''}>显式 TLS（端口 21）</option><option value="implicit" ${c.tlsMode === 'implicit' ? 'selected' : ''}>隐式 TLS（端口 990）</option></select></div>
        <div class="f s2" style="gap:9px;margin-top:4px">
          <label class="chk"><input type="checkbox" name="readOnly" ${c.readOnly ? 'checked' : ''}>只读挂载</label>
          <label class="chk"><input type="checkbox" name="slowNet" ${c.slowNet ? 'checked' : ''}>慢速网络优化（减少预读、延长目录缓存、降低并发，防止资源管理器卡顿）</label>
          <label class="chk"><input type="checkbox" name="networkMode" ${c.networkMode ? 'checked' : ''}>显示为网络驱动器（默认显示为本地磁盘；网速很慢时推荐，资源管理器不会为网络驱动器生成缩略图）</label>
          <label class="chk p-tls"><input type="checkbox" name="insecureTls" ${c.insecureTls ? 'checked' : ''}>忽略证书错误（仅用于自签名证书）</label>
          <label class="chk"><input type="checkbox" name="autoReconnect" ${c.autoReconnect !== false ? 'checked' : ''}>断线后自动重连</label>
          <label class="chk"><input type="checkbox" name="autoMount" ${c.autoMount ? 'checked' : ''}>CloudMount 启动时自动挂载</label>
        </div>
        <div class="f s2"><label>自定义 rclone 参数</label><textarea class="inp" name="extraFlags" placeholder="例如 --vfs-read-ahead 128M --no-modtime">${esc(c.extraFlags)}</textarea>
          <span class="hint">高级用户使用，参数会追加到挂载命令中</span></div>
      </div></form>
      <div class="test-out" id="e-test"></div>
    </div>
    <footer><button class="btn" id="e-test-btn">${ICON.test}测试连接</button><span class="flex"></span>
      <button class="btn" data-close>取消</button><button class="btn primary" id="e-save">${isNew ? '创建' : '保存'}</button></footer></div></div>`;
  const form = $('#e-form');
  const E = form.elements;
  let proto = c.protocol;
  const apply = () => {
    $$('#e-proto button').forEach(b => b.classList.toggle('on', b.dataset.p === proto));
    const show = (sel, on) => $$(sel, form).forEach(el => el.style.display = on ? '' : 'none');
    show('.p-webdav', proto === 'webdav'); show('.p-host', proto !== 'webdav'); show('.p-sftp', proto === 'sftp');
    show('.p-ftps', proto === 'ftps'); show('.p-tls', proto === 'webdav' || proto === 'ftps');
    const tm = (form.querySelector('input[name=transferMode]:checked') || {}).value || 'cached';
    show('.p-cached', tm === 'cached'); show('.p-cachesize', tm !== 'direct');
    E.port.placeholder = proto === 'ftps' && E.tlsMode.value === 'implicit' ? '990' : String(PROTO[proto].port || '');
    $('#e-test').className = 'test-out';
  };
  $$('#e-proto button').forEach(b => b.onclick = () => { proto = b.dataset.p; apply(); });
  $$('#e-tabs button').forEach(b => b.onclick = () => {
    $$('#e-tabs button').forEach(x => x.classList.toggle('on', x === b));
    $$('[data-pane]', form).forEach(p => p.style.display = p.dataset.pane === b.dataset.t ? '' : 'none');
    apply();
  });
  E.tlsMode.onchange = apply;
  $$('input[name=transferMode]', form).forEach(r => r.onchange = apply);
  apply();
  $('#e-eye').onclick = () => { E.password.type = E.password.type === 'password' ? 'text' : 'password'; };
  $('#e-key').onclick = async () => { const p = await api.chooseKeyFile(); if (p) E.keyFile.value = p; };
  const collect = () => ({
    id: c.id, protocol: proto, name: E.name.value, url: E.url.value, host: E.host.value,
    port: E.port.value ? Number(E.port.value) : '', username: E.username.value, password: E.password.value,
    keyFile: E.keyFile.value, remotePath: E.remotePath.value, driveLetter: E.driveLetter.value,
    transferMode: (form.querySelector('input[name=transferMode]:checked') || {}).value || 'cached', writeBack: Number(E.writeBack.value),
    cacheSizeGB: Number(E.cacheSizeGB.value) || 10, transfers: Number(E.transfers.value) || 4,
    vendor: E.vendor.value, tlsMode: E.tlsMode.value, readOnly: E.readOnly.checked, networkMode: E.networkMode.checked, slowNet: E.slowNet.checked,
    insecureTls: E.insecureTls.checked, autoReconnect: E.autoReconnect.checked, autoMount: E.autoMount.checked,
    extraFlags: E.extraFlags.value,
  });
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  $$('[data-close]', root).forEach(b => b.onclick = close);
  $('#e-test-btn').onclick = async (ev) => {
    const btn = ev.currentTarget, out = $('#e-test');
    const data = collect(); if (!data.name) data.name = 'test';
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>正在测试';
    const r = await api.testConnection(data);
    btn.disabled = false; btn.innerHTML = `${ICON.test}测试连接`;
    if (r.ok) {
      out.className = 'test-out ok';
      out.innerHTML = `<b class="ok-t">连接成功</b>　耗时 ${r.ms} ms，目录下共 ${r.count} 项${r.sample.length ? `<div class="mono muted" style="margin-top:4px;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${r.sample.map(esc).join('  ')}</div>` : ''}`;
    } else { out.className = 'test-out err'; out.textContent = '连接失败：' + r.error; }
  };
  $('#e-save').onclick = async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    const r = await api.saveConnection(collect());
    btn.disabled = false;
    if (!r.ok) return toast(r.error, 'err');
    close();
    toast(isNew ? `已创建“${r.data.name}”` : '已保存', 'ok');
    await reload();
    if (isNew) go('detail', { detailId: r.data.id, tab: 'info' }); else V && V.update && V.update();
  };
  setTimeout(() => E.name.focus(), 30);
}

/* ================= 路由与初始化 ================= */
function renderBanner() {
  const b = $('#banner'), s = state.sys;
  if (s.winfsp === false) {
    b.innerHTML = `<div class="alert warn" style="margin-top:8px"><div class="grow"><b>需要安装 WinFsp 文件系统驱动</b>CloudMount 通过 WinFsp 把远程目录虚拟为本地磁盘，只需安装一次。</div>
      <button class="btn sm" id="bn-install">安装驱动</button><button class="btn sm" id="bn-check">重新检测</button></div>`;
    $('#bn-install').onclick = async () => { const r = await api.installWinfsp(); if (!r.ok) toast(r.error, 'err'); };
    $('#bn-check').onclick = async () => { state.sys = await api.systemInfo(); renderBanner(); if (state.sys.winfsp) toast('驱动已就绪', 'ok'); };
  } else if (s.rclone === false) {
    b.innerHTML = '<div class="alert err" style="margin-top:8px"><div class="grow"><b>缺少挂载组件</b>未找到 rclone.exe，请重新安装 CloudMount。</div></div>';
  } else b.innerHTML = '';
}

const VIEWS = { overview: viewOverview, connections: viewConnections, detail: viewDetail, traffic: viewTraffic, transfers: viewTransfers, logs: viewLogs, settings: viewSettings };
async function go(view, params = {}) {
  if (V && V.leave) V.leave();
  V = null;
  Object.assign(state, params);
  if (view === 'detail' && !conn(state.detailId)) view = 'connections';
  state.view = VIEWS[view] ? view : 'overview';
  const navOf = { detail: 'connections', syncDetail: 'sync' };
  $$('#nav button, .nav-bottom button').forEach(b => b.classList.toggle('on', b.dataset.view === (navOf[state.view] || state.view)));
  $('#main').scrollTop = 0;
  $('#menu-root').innerHTML = '';
  V = (await VIEWS[state.view]()) || {};
}
$$('.sidebar [data-view]').forEach(b => b.onclick = () => go(b.dataset.view));

api.onMountChanged(async (info) => {
  const c = conn(info.id);
  if (!c) { await reload(); }
  else {
    const prev = c.mount?.status;
    c.mount = info;
    if (prev !== info.status && info.status === 'error' && info.error && !state.busy.has(info.id)) toast(`${c.name}：${info.error}`, 'err', 6000);
  }
  updateSideMeter();
  if (V && V.update) V.update();
});
api.onMetrics((info) => {
  const c = conn(info.id); if (!c) return;
  c.mount = info;
  if (V && V.onMetrics) V.onMetrics(info); else if (V && V.update) V.update();
});
api.onTrafficTick((p) => {
  tickCount++;
  pushRt(p);
  updateSideMeter(p);
  if (V && V.tick) V.tick(p);
  if (tickCount % 5 === 0) refreshSummary();
});
api.onNavigate((v) => go(v));
api.onToast((t) => toast(t.text, t.type, 6000));

(async function init() {
  state.sys = await api.systemInfo();
  const rt = await api.trafficRealtime();
  state.rt.per = rt.per || {}; state.rt.total = rt.total || [];
  await reload();
  await refreshSummary();
  renderBanner();
  go('overview');
})();
