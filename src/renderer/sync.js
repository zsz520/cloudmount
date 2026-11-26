'use strict';
/* global api, Charts, $, $$, esc, fmtBytes, fmtTime, fmtDuration, pad2, ICON, I, PROTO, state, V, VIEWS, toast, confirmDialog, openMenu, go, mountedOf */
// 文件夹同步界面：任务列表、新建 / 编辑、比对（逐项调整动作）、文本差异、同步历史、日志
// 依赖 app.js 中的工具函数与全局状态；在 index.html 中位于 app.js 之后加载

const SYNC_MODE = {
  'two-way': ['双向同步', '两边的新增、修改和删除都会同步到另一边。两边都改了同一个文件时按“冲突处理”方式处理。'],
  'mirror-r': ['克隆到目标（镜像）', '让目标与本地文件夹完全一致：上传新增和修改，并删除目标中多出来的文件。目标中的改动会被覆盖。'],
  'mirror-l': ['克隆到本地（镜像）', '让本地文件夹与目标完全一致：下载新增和修改，并删除本地多出来的文件。本地的改动会被覆盖。'],
  'update-r': ['备份到目标（只增不删）', '只把本地新增和修改的文件上传到目标，不删除目标中的任何文件。'],
  'update-l': ['下载到本地（只增不删）', '只把目标中新增和修改的文件下载到本地，不删除本地的任何文件。'],
};
const MODE_ARROW = { 'two-way': '⇄', 'mirror-r': '→', 'mirror-l': '←', 'update-r': '→', 'update-l': '←' };
const CONFLICT_TXT = {
  ask: '列出冲突，由我手动处理（推荐）', newer: '修改时间较新的一方覆盖另一方', local: '以本地为准', target: '以目标为准',
  keepBoth: '保留两者（目标端版本另存为“冲突副本”）',
};
const SYNC_STATE = { idle: ['空闲', ''], queued: ['排队中', 'busy'], scanning: ['比对中', 'busy'], running: ['同步中', 'busy'], error: ['异常', 'err'], blocked: ['待确认', 'warn'] };
const ST_TXT = { same: '一致', equal: '内容相同', newL: '本地新增', newR: '{R}新增', modL: '本地已修改', modR: '{R}已修改', goneL: '本地已删除', goneR: '{R}已删除', diff: '内容不同', conflict: '冲突', case: '名称仅大小写不同' };
const CF_TXT = { 'both-new': '两边都新增了同名文件，内容不同', 'both-mod': '两边都修改过', 'mod-del': '本地修改了，{R}删除了', 'del-mod': '本地删除了，{R}修改了', type: '一边是文件，一边是文件夹' };
const ACT_TXT = {
  none: '无需处理', base: '无需处理', toR: '复制到{R}', toL: '复制到本地', delL: '删除本地', delR: '删除{R}', keepBoth: '保留两者',
  mkL: '本地建文件夹', mkR: '{R}建文件夹', rmL: '删除本地文件夹', rmR: '删除{R}文件夹', keep: '保留', skip: '跳过', conflict: '冲突未处理',
};
const ACT_SYM = { toR: '→', toL: '←', delL: '✕', delR: '✕', keepBoth: '⇄', mkL: '＋', mkR: '＋', rmL: '✕', rmR: '✕', skip: '⏸', keep: '·', none: '＝', base: '＝' };
const ACT_CLS = { toR: 'up', toL: 'down', delL: 'del', delR: 'del', rmL: 'del', rmR: 'del', keepBoth: 'both', mkL: 'down', mkR: 'up', skip: 'skip', keep: 'skip', none: 'same', base: 'same' };
const TRIGGER_TXT = { manual: '手动', auto: '开启自动同步', watch: '检测到变化', interval: '定时检查', start: '启动时' };
const RESULT_TXT = { ok: ['完成', 'ok'], partial: ['部分完成', 'busy'], error: ['失败', 'err'], cancelled: ['已取消', ''], blocked: ['删除保护', 'warn'] };
const DELAYS = [[2, '2 秒'], [5, '5 秒'], [10, '10 秒'], [30, '30 秒'], [60, '1 分钟'], [300, '5 分钟']];
const INTERVALS = [[0, '不定时检查'], [1, '每 1 分钟'], [5, '每 5 分钟'], [15, '每 15 分钟'], [30, '每 30 分钟'], [60, '每小时'], [360, '每 6 小时'], [1440, '每天']];
const DEFAULT_EXCLUDES = ['Thumbs.db', 'desktop.ini', '.DS_Store', '~$*', '*.tmp', '$RECYCLE.BIN/', 'System Volume Information/'].join('\n');
const ROW_LIMIT = 1500;
ICON.sync = I('<path d="M2.5 6.5A5.5 5.5 0 0 1 12.6 4M13.5 1.5V4.5h-3M13.5 9.5A5.5 5.5 0 0 1 3.4 12M2.5 14.5v-3h3"/>');
ICON.compare = I('<rect x="1.5" y="2.5" width="5.5" height="11"/><rect x="9" y="2.5" width="5.5" height="11"/><path d="M3 6h2.5M3 8.5h2.5M10.5 6h2.5M10.5 8.5h2.5"/>');
ICON.history = I('<path d="M2.5 8A5.5 5.5 0 1 0 4 4.2M2.5 2v2.5H5M8 5v3.2l2 1.3"/>');

const SY = { jobs: [], cmp: new Map(), ov: new Map(), filter: 'changes', q: '', tab: 'compare', id: null, cmpBusy: new Set() };
const sjob = (id) => SY.jobs.find(j => j.id === id);
const labelR = (j) => (j && j.target.type === 'local' ? '目标' : '远程');
const tR = (s, j) => String(s || '').replace(/\{R\}/g, labelR(j));
const busyState = (st) => ['running', 'scanning', 'queued'].includes(st);

function fmtAgo(ts) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function autoText(j) {
  if (!j.auto) return '手动';
  const parts = [];
  if (j.watch) parts.push('实时');
  if (j.intervalMin) parts.push((INTERVALS.find(x => x[0] === j.intervalMin) || [0, `每 ${j.intervalMin} 分钟`])[1].replace('每 ', '每'));
  return parts.join(' + ') || '仅启动时';
}
function syncStatusHtml(j) {
  const s = j.status || {};
  let [t, cls] = SYNC_STATE[s.state] || SYNC_STATE.idle;
  const p = s.progress;
  if (s.state === 'running' && p && p.total) t = `同步中 ${p.done}/${p.total}`;
  if (s.state === 'idle' && s.pending) t = '即将同步';
  if (s.state === 'idle' && j.auto && s.autoPaused) t = '自动同步已暂停';
  let extra = '';
  if (s.conflicts && !busyState(s.state)) extra += `<span class="tag warn-tag" style="margin-left:6px">${s.conflicts} 个冲突</span>`;
  if (s.state === 'idle' && s.last && s.last.counts && s.last.counts.errors && s.last.result === 'partial') extra += `<span class="tag err-tag" style="margin-left:6px">${s.last.counts.errors} 个失败</span>`;
  return `<span class="st ${cls}" title="${esc(s.error || '')}"><i></i>${esc(t)}${extra}</span>`;
}
function lastHtml(j) {
  const l = j.status && j.status.last;
  if (!l) return '<span class="muted">从未同步</span>';
  const [rt, cls] = RESULT_TXT[l.result] || ['—', ''];
  return `<div class="two">${fmtAgo(l.t)}<small class="${cls === 'err' ? 'err-t' : cls === 'warn' || cls === 'busy' ? 'warn-t' : ''}">${rt}${l.changes ? ` · ${l.changes} 项变化` : ''}</small></div>`;
}
function resultText(j, e) {
  const c = e.counts || {};
  const parts = [c.up ? `上传 ${c.up}` : '', c.down ? `下载 ${c.down}` : '', (c.delL + c.delR) ? `删除 ${c.delL + c.delR}` : '', c.dirs ? `文件夹 ${c.dirs}` : ''].filter(Boolean);
  if (e.result === 'ok') return parts.length ? `${j.name}：同步完成，${parts.join('，')}` : `${j.name}：已是最新，没有需要同步的文件`;
  if (e.result === 'partial') return `${j.name}：同步完成${parts.length ? '（' + parts.join('，') + '）' : ''}，${[c.conflicts ? `${c.conflicts} 个冲突等待处理` : '', c.errors ? `${c.errors} 个文件失败` : ''].filter(Boolean).join('，')}`;
  if (e.result === 'cancelled') return `${j.name}：已取消同步`;
  return `${j.name}：${e.error || '同步失败'}`;
}
function updateSyncBadge() {
  const b = $('#nav-sync');
  if (!b) return;
  const n = SY.jobs.filter(j => j.status && (j.status.conflicts || ['error', 'blocked'].includes(j.status.state))).length;
  const running = SY.jobs.some(j => j.status && busyState(j.status.state));
  b.textContent = n ? String(n) : running ? '●' : '';
  b.classList.toggle('show', !!(n || running));
  b.classList.toggle('warn-badge', !!n);
}
async function syncReload() { SY.jobs = await api.syncList(); updateSyncBadge(); }

/* ================= 操作 ================= */
async function doSyncRun(id, opts = {}) {
  const j = sjob(id);
  if (!j) return null;
  if (j.target.type === 'remote' && !state.conns.some(c => c.id === j.target.connId)) return toast('目标连接已被删除，请编辑任务重新选择', 'err');
  const r = await api.syncRun(id, opts);
  if (!r.ok) { toast(r.error, 'err', 6000); return null; }
  const e = r.data;
  if (e.result === 'blocked' && e.guard) {
    const g = e.guard;
    const ok = await confirmDialog('删除保护',
      `本次同步将删除 ${g.delL + g.delR} 个文件（本地 ${g.delL} 个，${labelR(j)} ${g.delR} 个），占已同步文件的 ${g.pct}%。如果这不在预期之内（例如移动硬盘没有插好、远程目录被改名或清空），请取消并检查。${j.versioning ? '被删除的文件会先移到 .cloudmount\\versions 中保留。' : ''}确定继续同步吗？`,
      '仍然同步', true);
    if (ok) return doSyncRun(id, { ...opts, usePlan: false, force: true });
    return e;
  }
  toast(resultText(j, e), e.result === 'ok' ? 'ok' : e.result === 'partial' ? 'warn' : e.result === 'cancelled' ? 'info' : 'err', 6000);
  return e;
}
async function doSyncCancel(id) {
  const r = await api.syncCancel(id);
  if (!r.ok) toast(r.error, 'err');
}
async function doSyncAuto(id, on) {
  const r = await api.syncSetAuto(id, on);
  if (!r.ok) return toast(r.error, 'err');
  toast(on ? `已开启自动同步：${r.data.name}` : `已关闭自动同步：${r.data.name}`, 'ok', 2200);
}
async function doSyncDelete(id) {
  const j = sjob(id); if (!j) return;
  if (!await confirmDialog('删除同步任务', `确定删除“${j.name}”吗？只删除任务和同步记录，两边的文件都不受影响。`, '删除', true)) return;
  const r = await api.syncDelete(id);
  if (!r.ok) return toast(r.error, 'err');
  SY.cmp.delete(id); SY.ov.delete(id);
  await syncReload();
  toast('同步任务已删除', 'ok', 2000);
  if (state.view === 'syncDetail') go('sync'); else if (V && V.update) V.update();
}
async function doSyncReset(id) {
  const j = sjob(id); if (!j) return;
  if (!await confirmDialog('重置同步记录', `将清除“${j.name}”的同步记录，下次同步会像第一次一样重新比较两边的全部文件：内容相同的文件直接记为一致，两边内容不同的同名文件会被列为冲突。不会修改任何文件。`, '重置', true)) return;
  const r = await api.syncReset(id);
  if (!r.ok) return toast(r.error, 'err');
  SY.cmp.delete(id); SY.ov.delete(id);
  toast('同步记录已重置', 'ok');
  if (V && V.update) V.update();
}
async function doCompare(id, quiet = false) {
  if (SY.cmpBusy.has(id)) return null;
  SY.cmpBusy.add(id);
  if (V && V.syncUpdate) V.syncUpdate(id);
  const r = await api.syncCompare(id);
  SY.cmpBusy.delete(id);
  if (!r.ok) { toast(r.error, 'err', 7000); if (V && V.syncUpdate) V.syncUpdate(id); return null; }
  SY.cmp.set(id, r.data);
  // 已不存在的路径的手动设置作废
  const ov = SY.ov.get(id);
  if (ov) { const has = new Set(r.data.items.map(it => it.p)); for (const k of Object.keys(ov)) if (!has.has(k)) delete ov[k]; }
  if (!quiet && !r.data.summary.changes && !r.data.summary.conflicts) toast('两边一致，没有需要同步的文件', 'ok', 2500);
  if (V && V.syncUpdate) V.syncUpdate(id);
  return r.data;
}
function syncMenu(j) {
  const s = j.status || {};
  const busy = busyState(s.state);
  const conn = j.target.type === 'remote' ? state.conns.find(c => c.id === j.target.connId) : null;
  return [
    busy ? { label: '取消同步', run: () => doSyncCancel(j.id) } : { label: '立即同步', run: () => doSyncRun(j.id) },
    { label: '比对（预览变化）', disabled: busy, run: () => go('syncDetail', { syncId: j.id, syncTab: 'compare', syncAutoCompare: true }) },
    { label: '同步历史', run: () => go('syncDetail', { syncId: j.id, syncTab: 'history' }) },
    { label: '编辑任务', disabled: busy, run: () => openSyncEditor(j) },
    '-',
    { label: j.auto ? '关闭自动同步' : '开启自动同步', run: () => doSyncAuto(j.id, !j.auto) },
    '-',
    { label: '打开本地文件夹', run: () => api.syncOpen(j.id, 'local') },
    ...(j.target.type === 'local' ? [{ label: '打开目标文件夹', run: () => api.syncOpen(j.id, 'target') }] : []),
    ...(conn && mountedOf(conn) ? [{ label: `打开挂载磁盘 ${conn.driveLetter}:`, run: () => api.openDrive(conn.driveLetter) }] : []),
    { label: '打开本地历史版本', disabled: !j.versioning, run: async () => { const r = await api.syncOpen(j.id, 'local', '', 'versions'); if (!r.ok) toast(r.error, 'err'); } },
    '-',
    { label: '重置同步记录', disabled: busy, run: () => doSyncReset(j.id) },
    { label: '删除任务', danger: true, run: () => doSyncDelete(j.id) },
  ];
}

/* ================= 视图：任务列表 ================= */
function viewSync() {
  $('#view').innerHTML = `
    <div class="page-head"><h1>文件夹同步</h1><div class="toolbar">
      <button class="btn" id="sy-pause"></button>
      <button class="btn" id="sy-all">${ICON.sync}全部立即同步</button>
      <button class="btn primary" id="sy-new">${ICON.plus}新建同步任务</button></div></div>
    <div id="sy-alert"></div>
    <section class="panel" id="sy-panel"></section>
    <div class="muted" style="font-size:12px">提示：单击任务查看比对结果和同步历史。同步直接通过网络进行，不需要挂载磁盘；同步中的远程文件变化会自动刷新到已挂载的磁盘。</div>`;
  const render = () => {
    const paused = SY.jobs.length && SY.jobs[0].status.autoPaused;
    const pb = $('#sy-pause');
    pb.innerHTML = paused ? `${ICON.play}恢复自动同步` : `${ICON.pause}暂停全部自动同步`;
    pb.disabled = !SY.jobs.some(j => j.auto);
    $('#sy-all').disabled = !SY.jobs.length;
    $('#sy-alert').innerHTML = paused && SY.jobs.some(j => j.auto)
      ? '<div class="alert warn"><div class="grow"><b>自动同步已暂停</b>所有任务都不会自动同步，手动同步不受影响。</div><button class="btn sm primary" id="sy-resume">恢复</button></div>' : '';
    const rs = $('#sy-resume'); if (rs) rs.onclick = () => api.syncPauseAll(false);
    if (!SY.jobs.length) {
      $('#sy-panel').innerHTML = `<div class="empty-block"><h3>还没有同步任务</h3>
        <p>把本地文件夹与远程服务器（或另一块硬盘、U 盘、共享文件夹）保持同步。<br>支持双向同步、单向克隆和备份，可以自动同步，也可以先比对差异再手动同步。</p>
        <button class="btn primary" id="sy-new2">${ICON.plus}新建同步任务</button></div>`;
      $('#sy-new2').onclick = () => openSyncEditor();
      return;
    }
    $('#sy-panel').innerHTML = `<table class="table"><colgroup><col style="width:24%"><col style="width:150px"><col><col style="width:130px"><col style="width:170px"><col style="width:110px"><col style="width:150px"></colgroup>
      <thead><tr><th>任务</th><th>方式</th><th>目标</th><th>自动同步</th><th>状态</th><th>上次同步</th><th class="r">操作</th></tr></thead>
      <tbody id="sy-rows">${SY.jobs.map(rowHtml).join('')}</tbody></table>`;
  };
  const rowHtml = (j) => {
    const s = j.status || {};
    const busy = busyState(s.state);
    const ti = j.targetInfo || {};
    const proto = ti.proto ? `<span class="tag">${PROTO[ti.proto] ? PROTO[ti.proto].label : ''}</span> ` : (j.target.type === 'local' ? '<span class="tag">本地</span> ' : '');
    const p = s.progress;
    const bar = s.state === 'running' && p && p.total ? `<div class="bar" style="margin-top:4px"><i style="width:${Math.min(100, (p.done / p.total) * 100).toFixed(1)}%"></i></div>` : '';
    return `<tr class="click" data-sid="${j.id}">
      <td class="two">${esc(j.name)}<small class="mono" title="${esc(j.localPath)}">${esc(j.localPath)}</small></td>
      <td><span class="mode-arrow">${MODE_ARROW[j.mode]}</span>${esc(SYNC_MODE[j.mode][0].replace(/（.*）/, ''))}</td>
      <td class="two">${proto}<span class="${ti.missing ? 'err-t' : ''}">${esc(ti.label || '')}</span><small class="mono">${esc(j.target.type === 'local' ? '' : (ti.root || ''))}</small></td>
      <td><div style="display:flex;align-items:center;gap:8px"><label class="toggle"><input type="checkbox" data-sy-auto="${j.id}" ${j.auto ? 'checked' : ''}><i></i></label><span class="muted" style="font-size:12px">${esc(autoText(j))}</span></div></td>
      <td>${syncStatusHtml(j)}${bar}</td>
      <td>${lastHtml(j)}</td>
      <td><div class="acts">
        ${busy ? `<button class="btn sm" data-sy="cancel" data-id="${j.id}">${ICON.stop}取消</button>` : `<button class="btn sm" data-sy="run" data-id="${j.id}">${ICON.sync}同步</button>`}
        <button class="btn sm icon" data-sy="compare" data-id="${j.id}" title="比对" ${busy ? 'disabled' : ''}>${ICON.compare}</button>
        <button class="btn sm icon" data-sy="more" data-id="${j.id}" title="更多">${ICON.more}</button></div></td></tr>`;
  };
  $('#sy-new').onclick = () => openSyncEditor();
  $('#sy-pause').onclick = async () => {
    const paused = SY.jobs.length && SY.jobs[0].status.autoPaused;
    const r = await api.syncPauseAll(!paused);
    if (!r.ok) toast(r.error, 'err'); else toast(r.data.paused ? '已暂停全部自动同步' : '已恢复自动同步', 'ok', 2000);
  };
  $('#sy-all').onclick = () => { for (const j of SY.jobs) if (!busyState(j.status.state)) doSyncRun(j.id); };
  const panel = $('#sy-panel');
  panel.onclick = (e) => {
    const b = e.target.closest('[data-sy]');
    if (b) {
      e.stopPropagation();
      const j = sjob(b.dataset.id); if (!j) return;
      if (b.dataset.sy === 'run') doSyncRun(j.id);
      else if (b.dataset.sy === 'cancel') doSyncCancel(j.id);
      else if (b.dataset.sy === 'compare') go('syncDetail', { syncId: j.id, syncTab: 'compare', syncAutoCompare: true });
      else if (b.dataset.sy === 'more') openMenu(b, syncMenu(j));
      return;
    }
    if (e.target.closest('.toggle, button, input')) return;
    const tr = e.target.closest('tr[data-sid]');
    if (tr) go('syncDetail', { syncId: tr.dataset.sid, syncTab: SY.cmp.has(tr.dataset.sid) ? 'compare' : (state.syncTab || 'compare') });
  };
  panel.onchange = (e) => { const t = e.target.closest('[data-sy-auto]'); if (t) doSyncAuto(t.dataset.syAuto, t.checked); };
  render();
  let lastRender = 0;
  const update = () => { lastRender = Date.now(); render(); };
  return {
    update, syncUpdate: update,
    syncProgress() { if (Date.now() - lastRender > 700) update(); },
    tick() { if (tickCount % 30 === 0) update(); },
  };
}

/* ================= 视图：任务详情 ================= */
function viewSyncDetail() {
  const id = state.syncId;
  if (!sjob(id)) { setTimeout(() => go('sync')); return {}; }
  $('#view').innerHTML = `
    <div class="page-head"><div class="crumb"><a id="sd-back">文件夹同步</a><span class="muted">›</span><span class="cur" id="sd-name"></span></div></div>
    <div id="sd-head"></div><div id="sd-alert"></div><div id="sd-prog"></div>
    <div class="tabs" id="sd-tabs"><button data-t="compare">比对</button><button data-t="history">同步历史</button><button data-t="info">概况</button><button data-t="logs">日志</button></div>
    <div id="sd-body"></div>`;
  $('#sd-back').onclick = () => go('sync');
  let sub = null;
  const head = () => {
    const j = sjob(id); if (!j) return;
    const s = j.status || {};
    const busy = busyState(s.state);
    const ti = j.targetInfo || {};
    $('#sd-name').textContent = j.name;
    $('#sd-head').innerHTML = `<div class="dhead">
      <span class="drv lg sy-icon ${j.auto ? 'on' : ''}">${MODE_ARROW[j.mode]}</span>
      <div class="info"><div class="t">${esc(j.name)} <span class="tag">${esc(SYNC_MODE[j.mode][0])}</span> ${syncStatusHtml(j)}</div>
        <div class="a mono" style="font-size:12px" title="${esc(j.localPath)} ${MODE_ARROW[j.mode]} ${esc(ti.label)}">${esc(j.localPath)}  ${MODE_ARROW[j.mode]}  ${esc(ti.label || '')}${ti.root ? `（${esc(ti.root)}）` : ''}</div></div>
      <div class="toolbar">
        <label class="chk" style="margin-right:6px" title="${esc(autoText(j))}"><span class="toggle"><input type="checkbox" id="sd-auto" ${j.auto ? 'checked' : ''}><i></i></span>自动同步</label>
        ${busy ? `<button class="btn" id="sd-cancel">${ICON.stop}取消${s.state === 'queued' ? '排队' : '同步'}</button>` : `<button class="btn primary" id="sd-run">${ICON.sync}立即同步</button>`}
        <button class="btn icon" id="sd-edit" title="编辑" ${busy ? 'disabled' : ''}>${ICON.edit}</button>
        <button class="btn icon" id="sd-more" title="更多">${ICON.more}</button></div></div>`;
    $('#sd-auto').onchange = (e) => doSyncAuto(id, e.target.checked);
    if ($('#sd-run')) $('#sd-run').onclick = async () => {
      const ov = SY.ov.get(id);
      const hasCmp = SY.cmp.has(id);
      const e = await doSyncRun(id, hasCmp ? { usePlan: true, overrides: ov || {} } : {});
      if (e && hasCmp && state.view === 'syncDetail' && state.syncId === id) { SY.ov.delete(id); doCompare(id, true); }
    };
    if ($('#sd-cancel')) $('#sd-cancel').onclick = () => doSyncCancel(id);
    $('#sd-edit').onclick = () => openSyncEditor(j);
    $('#sd-more').onclick = (e) => openMenu(e.currentTarget, syncMenu(j));
    let alert = '';
    if (s.state === 'blocked' && s.blocked) {
      alert = `<div class="alert warn"><div class="grow"><b>删除保护</b>${esc(s.error)}</div><button class="btn sm primary" id="sd-review">查看并确认</button></div>`;
    } else if (s.state === 'error' && s.error) {
      alert = `<div class="alert err"><div class="grow"><b>同步失败</b>${esc(s.error)}</div><button class="btn sm" id="sd-logs">查看日志</button></div>`;
    } else if (ti.missing) {
      alert = '<div class="alert err"><div class="grow"><b>目标连接已被删除</b>请编辑任务，重新选择目标。</div></div>';
    } else if (s.conflicts && !busyState(s.state)) {
      alert = `<div class="alert warn"><div class="grow"><b>${s.conflicts} 个冲突等待处理</b>两边都修改过的文件不会自动覆盖。在“比对”中查看差异并为每个冲突选择保留哪个版本，然后点“执行同步”。</div><button class="btn sm primary" id="sd-review">处理冲突</button></div>`;
    } else if (s.watchErr && j.auto) {
      alert = `<div class="alert warn"><div class="grow"><b>实时监视不可用</b>${esc(s.watchErr)}</div></div>`;
    } else if (j.auto && s.autoPaused) {
      alert = '<div class="alert info"><div class="grow"><b>自动同步已暂停</b>所有任务的自动同步都已暂停，手动同步不受影响。</div><button class="btn sm" id="sd-resume">恢复自动同步</button></div>';
    }
    $('#sd-alert').innerHTML = alert;
    if ($('#sd-review')) $('#sd-review').onclick = () => { SY.filter = s.state === 'blocked' ? 'del' : 'conflict'; openTab('compare'); doCompare(id, true); };
    if ($('#sd-logs')) $('#sd-logs').onclick = () => openTab('logs');
    if ($('#sd-resume')) $('#sd-resume').onclick = () => api.syncPauseAll(false);
    prog();
  };
  const prog = () => {
    const j = sjob(id); if (!j) return;
    const s = j.status || {};
    const p = s.progress;
    const el = $('#sd-prog');
    if (!busyState(s.state) && !SY.cmpBusy.has(id)) { el.innerHTML = ''; return; }
    if (s.state === 'queued') { el.innerHTML = '<div class="alert info"><div class="grow"><b>排队中</b>同时最多运行 2 个同步任务，前面的任务完成后自动开始。</div></div>'; return; }
    if (s.state === 'running' && p && p.phase === 'run') {
      const pct = p.bytesTotal ? Math.min(100, (p.bytesDone / p.bytesTotal) * 100) : (p.total ? (p.done / p.total) * 100 : 0);
      const eta = p.speed > 0 && p.bytesTotal > p.bytesDone ? fmtEtaS((p.bytesTotal - p.bytesDone) / p.speed) : '';
      el.innerHTML = `<section class="panel"><div class="panel-body">
        <div style="display:flex;gap:16px;align-items:baseline;margin-bottom:8px"><b>正在同步</b><span class="num">${p.done} / ${p.total} 项</span>
          <span class="num muted">${fmtBytes(p.bytesDone)} / ${fmtBytes(p.bytesTotal)}</span><span class="num muted">${p.speed ? fmtBytes(p.speed) + '/s' : ''}</span>
          ${eta ? `<span class="muted">剩余约 ${eta}</span>` : ''}${p.errors ? `<span class="err-t">${p.errors} 个失败</span>` : ''}</div>
        <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
        ${(p.inflight || []).length ? `<div class="sy-inflight">${p.inflight.map(t => `<div><span class="mono" title="${esc(t.name)}">${esc(t.name)}</span><span class="num muted">${Math.round(t.pct || 0)}% · ${fmtBytes(t.speed || 0)}/s</span></div>`).join('')}</div>` : ''}
      </div></section>`;
    } else {
      el.innerHTML = `<section class="panel"><div class="panel-body" style="display:flex;gap:10px;align-items:center"><span class="spin"></span>${esc((p && p.text) || '正在比对…')}</div></section>`;
    }
  };
  const openTab = (t) => {
    if (sub && sub.leave) sub.leave();
    state.syncTab = t;
    $$('#sd-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    const body = $('#sd-body');
    sub = ({ compare: tabCompare, history: tabHistory, info: tabSyncInfo, logs: tabSyncLogs })[t](body, id) || {};
  };
  $$('#sd-tabs button').forEach(b => b.onclick = () => openTab(b.dataset.t));
  head();
  openTab(state.syncTab || 'compare');
  if (state.syncAutoCompare) { state.syncAutoCompare = false; if (!busyState((sjob(id).status || {}).state)) doCompare(id, true); }
  return {
    update() { if (!sjob(id)) return go('sync'); head(); sub.update && sub.update(); },
    syncUpdate(x) { if (x && x !== id) return; if (!sjob(id)) return go('sync'); head(); sub.update && sub.update(); },
    syncProgress(x) { if (x === id) prog(); },
    leave() { sub && sub.leave && sub.leave(); },
  };
}
function fmtEtaS(s) { if (!isFinite(s)) return ''; if (s < 60) return `${Math.round(s)} 秒`; if (s < 3600) return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`; return `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分`; }

/* ---------- 比对 ---------- */
const FILTERS = [
  ['changes', '待同步', (it) => !['none', 'base', 'keep'].includes(it.act) || it.st === 'conflict'],
  ['conflict', '冲突', (it) => it.st === 'conflict' || it.st === 'case'],
  ['toR', '→ {R}', (it) => it.act === 'toR' || it.act === 'mkR' || it.act === 'keepBoth'],
  ['toL', '← 本地', (it) => it.act === 'toL' || it.act === 'mkL' || it.act === 'keepBoth'],
  ['del', '删除', (it) => ['delL', 'delR', 'rmL', 'rmR'].includes(it.act)],
  ['skip', '跳过 / 保留', (it) => it.act === 'skip' || it.act === 'keep'],
  ['same', '一致', (it) => it.act === 'none' || it.act === 'base'],
  ['all', '全部', () => true],
];
function effAct(id, it) { const ov = SY.ov.get(id); return (ov && ov[it.p]) || it.act; }
function metaHtml(m, other, gone) {
  if (!m) return gone ? '<span class="muted">已删除</span>' : '<span class="muted">—</span>';
  if (m.d) return '<span class="muted">文件夹</span>';
  const newer = other && !other.d && m.m - other.m > 2000;
  const t = fmtTime(m.m);
  return `<span class="num ${newer ? 'newer' : ''}" title="${esc(fmtDate(m.m))}${m.h ? '\n校验和 ' + esc(m.h) : ''}">${fmtBytes(m.s)}<span class="muted"> · </span>${t}</span>`;
}
function actBtn(j, it, act, user) {
  const cls = it.st === 'conflict' && act === 'skip' ? 'conflict' : (ACT_CLS[act] || 'same');
  const txt = it.st === 'conflict' && act === 'skip' && !user ? ACT_TXT.conflict : tR(ACT_TXT[act], j);
  const can = (allowedActsUi(it).length > 0);
  return `<button class="act ${cls} ${user ? 'user' : ''}" ${can ? 'data-pick' : 'disabled'} title="${user ? '已手动设置，点击修改' : can ? '点击修改动作' : ''}"><b>${ACT_SYM[act] || ''}</b>${esc(txt)}</button>`;
}
// 与 syncCore.allowedActs 保持一致
function allowedActsUi(it) {
  if (it.st === 'case' || it.st === 'gone') return [];
  if (it.d) { if (it.l && it.r) return []; return it.l ? ['mkR', 'rmL', 'skip'] : ['mkL', 'rmR', 'skip']; }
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
function setOverride(id, it, act) {
  const ov = SY.ov.get(id) || {};
  if (!act || act === it.act) delete ov[it.p]; else ov[it.p] = act;
  SY.ov.set(id, ov);
}
function actMenuItems(j, it, after) {
  const cur = effAct(j.id, it);
  const items = allowedActsUi(it).map(a => ({ label: `${a === cur ? '✓ ' : '\u2003'}${ACT_SYM[a] || ''} ${tR(ACT_TXT[a], j)}${a === it.act ? '（默认）' : ''}`, run: () => { setOverride(j.id, it, a); after(); } }));
  if (!items.length) return [];
  return items;
}

function tabCompare(body, id) {
  const j0 = sjob(id);
  body.innerHTML = `<section class="panel"><div class="panel-head"><h2>比对结果</h2><span class="muted" id="cp-meta" style="font-size:12px"></span>
      <div class="toolbar"><button class="btn sm" id="cp-scan">${ICON.refresh}重新比对</button><button class="btn sm primary" id="cp-run">${ICON.sync}执行同步</button></div></div>
    <div id="cp-body"></div></section>`;
  const render = () => {
    const j = sjob(id) || j0;
    const R = labelR(j);
    const data = SY.cmp.get(id);
    const busy = busyState((j.status || {}).state) || SY.cmpBusy.has(id);
    $('#cp-scan').disabled = busy;
    $('#cp-scan').innerHTML = data ? `${ICON.refresh}重新比对` : `${ICON.compare}开始比对`;
    const cb = $('#cp-body');
    if (!data) {
      $('#cp-meta').textContent = '';
      $('#cp-run').disabled = true;
      cb.innerHTML = SY.cmpBusy.has(id) ? '<div class="empty-block"><span class="spin" style="display:inline-block"></span><p style="margin-top:10px">正在读取两边的文件列表并比较…</p></div>'
        : `<div class="empty-block"><h3>比对两边的文件</h3><p>只读取文件列表、计算差异，不会修改任何文件。<br>比对后可以逐个查看差异、修改每个文件的同步动作，确认后再执行同步。</p>
          <button class="btn primary" id="cp-start" ${busy ? 'disabled' : ''}>${ICON.compare}开始比对</button></div>`;
      if ($('#cp-start')) $('#cp-start').onclick = () => doCompare(id);
      return;
    }
    const ov = SY.ov.get(id) || {};
    const items = data.items;
    const eff = (it) => ({ ...it, act: ov[it.p] || it.act, user: !!ov[it.p] });
    const all = items.map(eff);
    const cnt = Object.fromEntries(FILTERS.map(([k, , fn]) => [k, all.filter(fn).length]));
    const pending = all.filter(it => !['none', 'base', 'keep', 'skip'].includes(it.act));
    const conflictsLeft = all.filter(it => it.st === 'conflict' && it.act === 'skip').length;
    const bytesUp = pending.reduce((n, it) => n + (it.act === 'toR' || it.act === 'keepBoth' ? it.l.s : 0), 0);
    const bytesDown = pending.reduce((n, it) => n + (it.act === 'toL' || it.act === 'keepBoth' ? it.r.s : 0), 0);
    const nOv = Object.keys(ov).length;
    $('#cp-meta').innerHTML = `${fmtTime(data.at)} · 本地 ${data.counts.l} 项 · ${R} ${data.counts.r} 项${data.hashType ? ` · 按 ${data.hashType.toUpperCase()} 比较` : ''}`;
    $('#cp-run').disabled = busy || !pending.length;
    $('#cp-run').innerHTML = `${ICON.sync}执行同步${pending.length ? `（${pending.length} 项）` : ''}`;
    const q = SY.q.trim().toLowerCase();
    const fn = (FILTERS.find(f => f[0] === SY.filter) || FILTERS[0])[2];
    const list = all.filter(it => fn(it) && (!q || it.p.toLowerCase().includes(q)));
    const shown = list.slice(0, ROW_LIMIT);
    cb.innerHTML = `
      ${(data.warnings || []).map(w => `<div class="alert info" style="margin:12px 16px 0"><div class="grow">${esc(w)}</div></div>`).join('')}
      <div class="cp-sum">
        <div><span class="muted">待同步</span><b class="num">${pending.length}</b></div>
        <div><span class="muted">→ ${R}</span><b class="num up-t">${all.filter(it => it.act === 'toR' || it.act === 'keepBoth').length}</b><small class="muted">${fmtBytes(bytesUp)}</small></div>
        <div><span class="muted">← 本地</span><b class="num down-t">${all.filter(it => it.act === 'toL' || it.act === 'keepBoth').length}</b><small class="muted">${fmtBytes(bytesDown)}</small></div>
        <div><span class="muted">删除</span><b class="num ${cnt.del ? 'err-t' : ''}">${cnt.del}</b></div>
        <div><span class="muted">冲突未处理</span><b class="num ${conflictsLeft ? 'warn-t' : ''}">${conflictsLeft}</b></div>
        <div><span class="muted">一致</span><b class="num">${cnt.same}</b></div>
      </div>
      <div class="cp-tools">
        <div class="seg" id="cp-filter">${FILTERS.map(([k, t]) => `<button data-f="${k}" class="${SY.filter === k ? 'on' : ''}">${esc(tR(t, j))} <span class="cnt">${cnt[k]}</span></button>`).join('')}</div>
        <span class="flex"></span>
        <div class="search">${ICON.search}<input class="inp" id="cp-q" placeholder="筛选路径" value="${esc(SY.q)}"></div>
        <button class="btn sm" id="cp-bulk" ${list.length ? '' : 'disabled'}>批量设置…</button>
        ${nOv ? `<button class="btn sm" id="cp-clear" title="撤销全部手动设置">撤销手动设置（${nOv}）</button>` : ''}
      </div>
      <table class="table cp-table"><colgroup><col><col style="width:170px"><col style="width:150px"><col style="width:170px"><col style="width:190px"></colgroup>
        <thead><tr><th>路径</th><th>本地</th><th>动作</th><th>${esc(R)}</th><th>状态</th></tr></thead>
        <tbody id="cp-rows">${shown.length ? shown.map(it => rowHtml(j, it)).join('') : `<tr class="empty-row"><td colspan="5">${all.length ? '没有符合条件的项目' : '两边都是空的'}</td></tr>`}</tbody></table>
      ${list.length > ROW_LIMIT ? `<div class="muted" style="padding:10px 16px;font-size:12px">共 ${list.length} 项，只显示前 ${ROW_LIMIT} 项，请使用筛选或搜索缩小范围。批量设置对全部 ${list.length} 项生效。</div>` : ''}`;
    $$('#cp-filter button').forEach(b => b.onclick = () => { SY.filter = b.dataset.f; render(); });
    const qi = $('#cp-q');
    qi.oninput = () => { SY.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { render(); const n = $('#cp-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
    if ($('#cp-clear')) $('#cp-clear').onclick = () => { SY.ov.delete(id); render(); };
    $('#cp-bulk').onclick = (e) => {
      const target = new Set(list.map(x => x.p));
      const apply = (act) => { for (const it of items) { if (!target.has(it.p)) continue; if (!act) setOverride(id, it, null); else if (allowedActsUi(it).includes(act)) setOverride(id, it, act); } render(); };
      openMenu(e.currentTarget, [
        { label: `全部复制到${R}（用本地版本）`, run: () => apply('toR') },
        { label: '全部复制到本地（用目标版本）', run: () => apply('toL') },
        { label: '冲突全部保留两者', run: () => apply('keepBoth') },
        { label: '全部跳过', run: () => apply('skip') },
        '-',
        { label: '恢复默认动作', run: () => apply(null) },
      ]);
    };
    $('#cp-rows').onclick = (e) => {
      const tr = e.target.closest('tr[data-p]'); if (!tr) return;
      const it = items.find(x => x.p === tr.dataset.p); if (!it) return;
      const pick = e.target.closest('[data-pick]');
      if (pick) { e.stopPropagation(); const m = actMenuItems(j, it, render); if (m.length) openMenu(pick, [...m, '-', { label: '查看差异', disabled: it.d, run: () => openDiff(id, it) }]); return; }
      if (!it.d) openDiff(id, it);
    };
  };
  const rowHtml = (j, it) => {
    const i = it.p.lastIndexOf('/');
    const dir = i >= 0 ? it.p.slice(0, i + 1) : '', name = it.p.slice(i + 1);
    const st = it.st === 'conflict' ? `<span class="warn-t">${esc(tR(CF_TXT[it.cf] || '冲突', j))}</span>` : it.st === 'case' ? '<span class="warn-t">名称仅大小写不同，请手动统一</span>' : esc(tR(ST_TXT[it.st] || '', j));
    return `<tr class="click" data-p="${esc(it.p)}">
      <td title="${esc(it.p)}"><span class="cp-ico">${it.d ? ICON.folder : ''}</span><span class="muted">${esc(dir)}</span>${esc(name)}</td>
      <td>${metaHtml(it.l, it.r, it.st === 'goneL')}</td>
      <td>${actBtn(j, it, it.act, it.user)}</td>
      <td>${metaHtml(it.r, it.l, it.st === 'goneR')}</td>
      <td style="font-size:12px">${st}</td></tr>`;
  };
  $('#cp-scan').onclick = () => doCompare(id);
  $('#cp-run').onclick = async () => {
    const j = sjob(id);
    const data = SY.cmp.get(id); if (!data) return;
    const ov = SY.ov.get(id) || {};
    const all = data.items.map(it => ({ ...it, act: ov[it.p] || it.act }));
    const dels = all.filter(it => ['delL', 'delR', 'rmL', 'rmR'].includes(it.act)).length;
    const copies = all.filter(it => ['toR', 'toL', 'keepBoth', 'mkL', 'mkR'].includes(it.act)).length;
    const old = Date.now() - data.at > 25 * 60000;
    if (dels || old) {
      const msg = `将同步 ${copies + dels} 项：复制 ${copies} 项${dels ? `，删除 ${dels} 项` : ''}。${dels && j.versioning ? '被删除和覆盖的文件会保留在 .cloudmount\\versions 中。' : dels ? '注意：此任务未开启历史版本，删除的远程文件无法恢复（本地文件会移到回收站）。' : ''}${old ? '比对结果已超过 25 分钟，同步前会重新扫描，你的手动设置仍然有效。' : ''}`;
      if (!await confirmDialog('执行同步', msg, '开始同步', !!dels && !j.versioning)) return;
    }
    const e = await doSyncRun(id, { usePlan: true, overrides: ov });
    if (e && e.result !== 'blocked' && state.view === 'syncDetail' && state.syncId === id) { SY.ov.delete(id); doCompare(id, true); }
  };
  render();
  return { update: render };
}

/* ---------- 差异查看 ---------- */
let layerZ = 46;
function openLayer(html, z) {
  const el = document.createElement('div');
  el.className = 'backdrop';
  el.style.zIndex = String(z || layerZ);
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}
function inlineDiff(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const mk = (x) => `${esc(x.slice(0, p))}<mark>${esc(x.slice(p, x.length - s))}</mark>${esc(x.slice(x.length - s))}`;
  return [mk(a), mk(b)];
}
async function openDiff(id, it) {
  const j = sjob(id); if (!j) return;
  const R = labelR(j);
  const opts = { ignoreWs: false, ignoreCase: false, onlyDiff: true };
  const el = openLayer(`<div class="modal diff-modal">
    <header><h2 class="mono" style="font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(it.p)}">${esc(it.p)}</h2><button class="btn icon" data-x style="border:0">${ICON.close}</button></header>
    <div class="df-meta" id="df-meta"></div>
    <div class="df-bar">
      <label class="chk"><input type="checkbox" id="df-ws">忽略空白</label>
      <label class="chk"><input type="checkbox" id="df-case">忽略大小写</label>
      <label class="chk"><input type="checkbox" id="df-only" checked>只显示差异附近</label>
      <span class="sep"></span>
      <button class="btn sm" id="df-prev" title="上一处差异（Shift+F7）">${ICON.up}</button><button class="btn sm" id="df-next" title="下一处差异（F7）">${ICON.down}</button>
      <span class="muted num" id="df-pos" style="font-size:12px"></span>
      <span class="flex"></span>
      <button class="btn sm" id="df-hash">按内容比较（MD5）</button>
      <button class="btn sm" id="df-ext">外部工具比较</button>
    </div>
    <div class="df-body" id="df-body"><div class="empty-block"><span class="spin" style="display:inline-block"></span><p style="margin-top:10px">正在读取两边的文件…</p></div></div>
    <footer><span class="muted" style="font-size:12px" id="df-cur"></span><span class="flex"></span>
      ${it.l ? `<button class="btn" data-act="toR">→ 用本地覆盖${R}</button>` : ''}
      ${it.r ? `<button class="btn" data-act="toL">← 用${R}覆盖本地</button>` : ''}
      ${it.l && it.r ? '<button class="btn" data-act="keepBoth">保留两者</button>' : ''}
      ${it.l && !it.r ? '<button class="btn" data-act="delL">删除本地</button>' : ''}
      ${!it.l && it.r ? `<button class="btn" data-act="delR">删除${R}</button>` : ''}
      <button class="btn" data-act="skip">跳过</button>
      <button class="btn primary" id="df-now">立即同步此文件</button></footer></div>`);
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  let hunks = [], hi = -1;
  const go2 = (d) => {
    if (!hunks.length) return;
    hi = Math.max(0, Math.min(hunks.length - 1, hi + d));
    const row = el.querySelector(`[data-h="${hi}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
    $('#df-pos', el).textContent = `第 ${hi + 1} / ${hunks.length} 处差异`;
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && !$('#menu-root').innerHTML) close();
    if (e.key === 'F7') { e.preventDefault(); go2(e.shiftKey ? -1 : 1); }
  };
  document.addEventListener('keydown', onKey);
  el.querySelector('[data-x]').onclick = close;
  const curText = () => {
    const a = effAct(id, it);
    $('#df-cur', el).innerHTML = `当前动作：<b>${esc(it.st === 'conflict' && a === 'skip' ? ACT_TXT.conflict : tR(ACT_TXT[a], j))}</b>${SY.ov.get(id) && SY.ov.get(id)[it.p] ? '（手动设置）' : ''}`;
    $$('footer [data-act]', el).forEach(b => b.classList.toggle('primary-outline', b.dataset.act === a));
  };
  curText();
  $$('footer [data-act]', el).forEach(b => b.onclick = () => {
    setOverride(id, it, b.dataset.act);
    toast(`已设置为“${tR(ACT_TXT[b.dataset.act], j)}”，点击“执行同步”后生效`, 'ok', 2500);
    close();
    if (V && V.syncUpdate) V.syncUpdate(id);
  });
  $('#df-now', el).onclick = async () => {
    const act = effAct(id, it);
    if (['none', 'base', 'keep', 'skip'].includes(act)) return toast('请先选择一个动作（例如“用本地覆盖”）', 'warn');
    if (['delL', 'delR'].includes(act) && !await confirmDialog('删除文件', `确定${tR(ACT_TXT[act], j)}的“${it.p}”吗？`, '删除', true)) return;
    const b = $('#df-now', el); b.disabled = true; b.innerHTML = '<span class="spin"></span>正在同步';
    const e = await doSyncRun(id, { usePlan: true, only: [it.p], overrides: { [it.p]: act } });
    close();
    if (e && SY.cmp.has(id)) { const ov = SY.ov.get(id); if (ov) delete ov[it.p]; doCompare(id, true); }
  };
  $('#df-hash', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spin"></span>正在计算';
    const r = await api.syncHashCompare(id, it.p);
    b.disabled = false; b.textContent = '按内容比较（MD5）';
    if (!r.ok) return toast(r.error, 'err', 5000);
    const d = r.data;
    const note = [d.l.downloaded || d.r.downloaded ? '（已下载到临时目录计算）' : '', d.r.server ? `（${R}的 MD5 由服务器提供）` : ''].join('');
    toast(d.same ? `两边内容完全相同（MD5 ${d.l.hash}）` : `两边内容不同：本地 ${d.l.hash}，${R} ${d.r.hash}${note}`, d.same ? 'ok' : 'warn', 8000);
  };
  $('#df-ext', el).onclick = async () => {
    if (!it.l || !it.r) return toast('两边都存在时才能用外部工具比较', 'warn');
    const r = await api.syncExternal(id, it.p);
    if (!r.ok) toast(r.error, 'err', 6000);
  };
  if (!it.l || !it.r) $('#df-ext', el).disabled = true;
  if (!it.l || !it.r) $('#df-hash', el).disabled = true;

  const load = async () => {
    $('#df-body', el).innerHTML = '<div class="empty-block"><span class="spin" style="display:inline-block"></span><p style="margin-top:10px">正在读取两边的文件…</p></div>';
    const r = await api.syncDiff(id, it.p, opts);
    if (!el.isConnected) return;
    if (!r.ok) { $('#df-body', el).innerHTML = `<div class="empty-block"><h3>无法读取文件</h3><p>${esc(r.error)}</p></div>`; return; }
    const d = r.data;
    const side = (k, m) => {
      if (!m || !m.exists) return `<div><b>${k}</b><span class="muted">不存在</span></div>`;
      return `<div><b>${k}</b><span class="num">${fmtBytes(m.size)}</span><span class="num">${fmtDate(m.mtime)}</span>${m.enc ? `<span>${esc(m.enc)}</span>` : ''}${m.eol ? `<span>${esc(m.eol)}</span>` : ''}${m.lines != null ? `<span class="num">${m.lines} 行</span>` : ''}</div>`;
    };
    $('#df-meta', el).innerHTML = side('本地', d.left) + side(R, d.right);
    const body = $('#df-body', el);
    const msg = (h, p) => { body.innerHTML = `<div class="empty-block"><h3>${h}</h3><p>${p}</p></div>`; $('#df-pos', el).textContent = ''; hunks = []; };
    if (d.tooBig) return msg('文件较大，不做逐行比较', `超过 ${fmtBytes(d.limit)} 的文件可以用“按内容比较（MD5）”判断是否相同，或用外部比较工具查看。`);
    if (d.binary) return msg('二进制文件', '图片、压缩包、Office 文档等二进制文件不支持逐行比较。可以用“按内容比较（MD5）”判断两边是否相同。');
    if (d.tooMany) return msg('差异过多', '两边差异太多，无法逐行对照显示。建议使用外部比较工具。');
    if (d.identical) {
      const sameMeta = d.left.eol === d.right.eol && d.left.enc === d.right.enc;
      return msg(opts.ignoreWs || opts.ignoreCase ? '忽略空白 / 大小写后内容相同' : '文本内容相同', sameMeta ? '两边的文字完全一样，只是修改时间不同。' : `文字相同，但${d.left.enc !== d.right.enc ? '编码' : ''}${d.left.enc !== d.right.enc && d.left.eol !== d.right.eol ? '和' : ''}${d.left.eol !== d.right.eol ? '换行符' : ''}不同。`);
    }
    renderRows(d);
  };
  const renderRows = (d) => {
    const rows = d.rows, A = d.a, B = d.b, ctx = 3;
    const keep = new Uint8Array(rows.length);
    hunks = [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][0] === 0) continue;
      if (i === 0 || rows[i - 1][0] === 0) hunks.push(i);
      if (opts.onlyDiff) for (let k = Math.max(0, i - ctx); k <= Math.min(rows.length - 1, i + ctx); k++) keep[k] = 1;
    }
    const hunkAt = new Map(hunks.map((r, k) => [r, k]));
    const out = [];
    const MAXR = 30000;
    let n = 0;
    for (let i = 0; i < rows.length && n < MAXR; i++) {
      if (opts.onlyDiff && !keep[i]) {
        let k = i; while (k < rows.length && !keep[k]) k++;
        out.push(`<div class="dr fold" data-fold="${i}-${k}"><span></span><span>⋯ ${k - i} 行相同内容（点击展开）</span><span></span><span></span></div>`);
        i = k - 1; continue;
      }
      out.push(rowLine(rows[i], A, B, hunkAt.get(i)));
      n++;
    }
    if (n >= MAXR) out.push('<div class="dr fold"><span></span><span>只显示前 30000 行</span><span></span><span></span></div>');
    const body = $('#df-body', el);
    body.innerHTML = `<div class="dgrid">${out.join('')}</div>`;
    body.onclick = (e) => {
      const f = e.target.closest('[data-fold]'); if (!f) return;
      const [s, t] = f.dataset.fold.split('-').map(Number);
      f.outerHTML = rows.slice(s, t).map(r => rowLine(r, A, B)).join('');
    };
    hi = -1;
    $('#df-pos', el).textContent = `共 ${hunks.length} 处差异`;
    if (hunks.length) setTimeout(() => go2(1), 30);
  };
  const rowLine = (r, A, B, h) => {
    const [t, x, y] = r;
    let a = x >= 0 ? A[x] : '', b = y >= 0 ? B[y] : '';
    let ha, hb;
    if (t === 3) [ha, hb] = inlineDiff(a, b); else { ha = esc(a); hb = esc(b); }
    return `<div class="dr t${t}" ${h != null ? `data-h="${h}"` : ''}><span class="ln">${x >= 0 ? x + 1 : ''}</span><span class="tx l">${ha}</span><span class="ln">${y >= 0 ? y + 1 : ''}</span><span class="tx r">${hb}</span></div>`;
  };
  $('#df-ws', el).onchange = (e) => { opts.ignoreWs = e.target.checked; load(); };
  $('#df-case', el).onchange = (e) => { opts.ignoreCase = e.target.checked; load(); };
  $('#df-only', el).onchange = (e) => { opts.onlyDiff = e.target.checked; load(); };
  $('#df-prev', el).onclick = () => go2(-1);
  $('#df-next', el).onclick = () => go2(1);
  load();
}

/* ---------- 同步历史 ---------- */
function tabHistory(body, id) {
  let list = [];
  const render = () => {
    const j = sjob(id); const R = labelR(j);
    body.innerHTML = `<section class="panel"><div class="panel-head"><h2>同步历史</h2><span class="muted" style="font-size:12px">保留最近 40 次；没有任何变化的自动检查不记录</span></div>
      <table class="table"><colgroup><col style="width:150px"><col style="width:110px"><col style="width:100px"><col><col style="width:90px"><col style="width:90px"><col style="width:80px"></colgroup>
      <thead><tr><th>时间</th><th>触发方式</th><th>结果</th><th>内容</th><th class="r">↑ 上传</th><th class="r">↓ 下载</th><th class="r">耗时</th></tr></thead>
      <tbody id="hs-rows">${list.length ? list.map((e, i) => {
        const c = e.counts || {};
        const [rt, cls] = RESULT_TXT[e.result] || ['—', ''];
        const parts = [c.up ? `上传 ${c.up}` : '', c.down ? `下载 ${c.down}` : '', c.delL ? `删除本地 ${c.delL}` : '', c.delR ? `删除${R} ${c.delR}` : '', c.dirs ? `文件夹 ${c.dirs}` : '', c.kept ? `保留两者 ${c.kept}` : '',
          c.conflicts ? `<span class="warn-t">冲突 ${c.conflicts}</span>` : '', c.errors ? `<span class="err-t">失败 ${c.errors}</span>` : ''].filter(Boolean);
        return `<tr class="click" data-i="${i}"><td class="num">${fmtDate(e.t)}</td><td>${TRIGGER_TXT[e.trigger] || e.trigger}</td>
          <td><span class="st ${cls}"><i></i>${rt}</span></td>
          <td style="font-size:12px" title="${esc(e.error || '')}">${e.error && !parts.length ? `<span class="err-t">${esc(e.error)}</span>` : parts.join(' · ') || '<span class="muted">没有变化</span>'}</td>
          <td class="r num">${c.bytesUp ? fmtBytes(c.bytesUp) : '—'}</td><td class="r num">${c.bytesDown ? fmtBytes(c.bytesDown) : '—'}</td><td class="r num">${fmtDuration(e.dur || 0)}</td></tr>`;
      }).join('') : '<tr class="empty-row"><td colspan="7">还没有同步记录</td></tr>'}</tbody></table></section>`;
    $('#hs-rows').onclick = (e) => { const tr = e.target.closest('tr[data-i]'); if (tr) openRunLog(j, list[Number(tr.dataset.i)]); };
  };
  const pull = async () => { list = await api.syncHistory(id); render(); };
  pull();
  const lastOf = () => (((sjob(id) || {}).status || {}).last || {}).t;
  let lastT = lastOf();
  return { update() { const t = lastOf(); if (t !== lastT) { lastT = t; pull(); } } };
}
function openRunLog(j, e) {
  const log = e.log || [];
  let onlyErr = log.some(x => x.err || x.act === 'conflict');
  const el = openLayer(`<div class="modal" style="width:900px"><header><h2>同步明细 · ${fmtDate(e.t)}</h2><button class="btn icon" data-x style="border:0">${ICON.close}</button></header>
    <div class="body">
      ${e.error ? `<div class="alert ${e.result === 'blocked' ? 'warn' : 'err'}"><div class="grow">${esc(e.error)}</div></div>` : ''}
      ${(e.warnings || []).map(w => `<div class="alert info"><div class="grow">${esc(w)}</div></div>`).join('')}
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:8px"><label class="chk"><input type="checkbox" id="rl-err" ${onlyErr ? 'checked' : ''}>只看失败和冲突</label>
        <span class="muted" style="font-size:12px">共 ${e.logTotal || log.length} 条${(e.logTotal || 0) > log.length ? `，只保存前 ${log.length} 条` : ''}</span></div>
      <div class="rl-list" id="rl-list"></div></div></div>`, 47);
  const render = () => {
    const rows = log.filter(x => !onlyErr || x.err || x.act === 'conflict');
    $('#rl-list', el).innerHTML = rows.length ? `<table class="table"><colgroup><col><col style="width:150px"><col style="width:260px"></colgroup><tbody>${rows.map(x => `<tr>
      <td class="mono" style="font-size:12px" title="${esc(x.p)}">${esc(x.p)}</td>
      <td style="font-size:12px">${x.act === 'conflict' ? '<span class="warn-t">冲突（未处理）</span>' : esc(tR(ACT_TXT[x.act] || x.act, j))}</td>
      <td style="font-size:12px" title="${esc(x.err || x.note || '')}">${x.err ? `<span class="err-t">${esc(x.err)}</span>` : x.act === 'conflict' ? esc(tR(CF_TXT[x.cf] || '', j)) : x.why === 'case' ? '名称仅大小写不同' : x.why === 'user' ? '手动跳过' : `<span class="ok-t">成功</span>${x.note ? ' · ' + esc(x.note) : ''}`}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty-block"><p>${onlyErr ? '没有失败或冲突的项目' : '本次没有处理任何文件'}</p></div>`;
  };
  render();
  $('#rl-err', el).onchange = (ev) => { onlyErr = ev.target.checked; render(); };
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  el.querySelector('[data-x]').onclick = close;
}

/* ---------- 概况 ---------- */
function tabSyncInfo(body, id) {
  body.innerHTML = `<div class="grid-2">
    <section class="panel"><div class="panel-head"><h2>任务配置</h2><button class="btn sm" id="si-edit">${ICON.edit}编辑</button></div><div class="kv" id="si-cfg"></div></section>
    <section class="panel"><div class="panel-head"><h2>运行状态</h2></div><div class="kv" id="si-rt"></div>
      <div class="row-line" style="border-top:1px solid var(--border)"><div><div>重置同步记录</div><div class="d">清除同步记录，下次像第一次一样重新比较（不修改文件）</div></div><div class="ctl"><button class="btn danger" id="si-reset">重置</button></div></div></section></div>`;
  let baseCount = null;
  const render = () => {
    const j = sjob(id); if (!j) return;
    const ti = j.targetInfo || {};
    const s = j.status || {};
    const nEx = String(j.excludes || '').split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#')).length;
    const cfg = [
      ['同步方式', `${MODE_ARROW[j.mode]} ${esc(SYNC_MODE[j.mode][0])}`],
      ['本地文件夹', `<span class="mono link" id="si-open-l">${esc(j.localPath)}</span>`],
      ['目标', j.target.type === 'local' ? `<span class="mono link" id="si-open-t">${esc(j.target.localPath)}</span>` : `${esc(ti.name || '（已删除）')} <span class="mono muted">${esc(ti.root || '')}</span>`],
      ['冲突处理', j.mode === 'two-way' ? esc(CONFLICT_TXT[j.conflict]) : '<span class="muted">单向同步，不产生冲突</span>'],
      ['比较方式', j.compare === 'hash' ? '校验和（MD5 / SHA1）' : '修改时间和大小'],
      ['排除规则', nEx ? `${nEx} 条` : '无'],
      ['文件大小上限', j.maxSizeMB ? `跳过大于 ${j.maxSizeMB} MB 的文件` : '不限'],
      ['历史版本', j.versioning ? `覆盖 / 删除前保留，保存 ${j.keepDays} 天` : '<span class="warn-t">不保留</span>（本地删除的文件移到回收站）'],
      ['删除保护', j.deleteGuard ? `一次删除超过 ${j.deleteGuardPct}% 时暂停` : '<span class="warn-t">关闭</span>'],
      ['并发传输', `${j.concurrency} 个文件`],
      ['自动同步', j.auto ? `${esc(autoText(j))}${j.watch ? `（变化后 ${j.delaySec} 秒）` : ''}${j.runOnStart ? ' · 启动时同步' : ''}` : '关闭（仅手动同步）'],
    ];
    $('#si-cfg').innerHTML = cfg.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('');
    const l = s.last;
    const rt = [
      ['状态', syncStatusHtml(j)],
      ['上次同步', l ? `${fmtDate(l.t)} · ${(RESULT_TXT[l.result] || ['—'])[0]}` : '从未同步'],
      ['下次定时检查', j.auto && s.nextAt && !s.autoPaused ? fmtDate(s.nextAt) : '—'],
      ['实时监视', j.auto && j.watch ? (s.watchErr ? `<span class="warn-t">${esc(s.watchErr)}</span>` : s.watching ? '<span class="ok-t">正在监视</span>' : '—') : '关闭'],
      ['已同步文件', baseCount == null ? '…' : `${baseCount} 个`],
      ['冲突', s.conflicts ? `<span class="warn-t">${s.conflicts} 个等待处理</span>` : '0'],
    ];
    $('#si-rt').innerHTML = rt.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('');
    if ($('#si-open-l')) $('#si-open-l').onclick = () => api.syncOpen(id, 'local');
    if ($('#si-open-t')) $('#si-open-t').onclick = () => api.syncOpen(id, 'target');
  };
  $('#si-edit').onclick = () => openSyncEditor(sjob(id));
  $('#si-reset').onclick = () => doSyncReset(id);
  const pull = async () => { baseCount = await api.syncBaseCount(id); render(); };
  render(); pull();
  return { update() { render(); const s = (sjob(id) || {}).status || {}; if (s.state === 'idle') pull(); } };
}

/* ---------- 日志 ---------- */
function tabSyncLogs(body, id) {
  body.innerHTML = `<section class="panel"><div class="panel-head"><h2>同步引擎日志</h2><span class="muted" style="font-size:12px">rclone 输出，包含每个文件的传输记录和错误详情</span>
    <div class="toolbar"><button class="btn sm" id="sl-refresh">${ICON.refresh}刷新</button><button class="btn sm" id="sl-clear">清空</button><button class="btn sm" id="sl-dir">${ICON.folder}打开日志目录</button></div></div>
    <div class="logbox short" id="sl-box"></div></section>`;
  const LINE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+(\w+)\s*:\s?(.*)$/;
  const pull = async () => {
    const r = await api.readLog('sync' + id);
    const box = $('#sl-box'); if (!box) return;
    const lines = String(r.text || '').split(/\r?\n/).filter(Boolean).slice(-1500);
    box.innerHTML = lines.length ? lines.map(l => {
      const m = LINE.exec(l);
      return m ? `<div><span class="t">${esc(m[1])}</span><span class="l lv-${esc(m[2])}">${esc(m[2])}</span>${esc(m[3])}</div>` : `<div>${esc(l)}</div>`;
    }).join('') : '<div class="muted">暂无日志</div>';
    box.scrollTop = box.scrollHeight;
  };
  $('#sl-refresh').onclick = pull;
  $('#sl-clear').onclick = async () => { await api.clearLog('sync' + id); pull(); };
  $('#sl-dir').onclick = () => api.openLogs();
  pull();
  const t = setInterval(() => { const s = (sjob(id) || {}).status || {}; if (busyState(s.state)) pull(); }, 3000);
  return { leave() { clearInterval(t); } };
}

/* ================= 新建 / 编辑任务 ================= */
async function openSyncEditor(existing) {
  const isNew = !existing;
  if (!isNew && busyState((existing.status || {}).state)) return toast('正在同步，请稍后再编辑');
  const j = existing ? structuredClone(existing) : {
    name: '', localPath: '', target: { type: state.conns.length ? 'remote' : 'local', connId: (state.conns[0] || {}).id || '', remotePath: '', localPath: '' },
    mode: 'two-way', conflict: 'ask', compare: 'mtime', auto: false, watch: true, delaySec: 10, intervalMin: 5, runOnStart: true,
    excludes: DEFAULT_EXCLUDES, maxSizeMB: 0, versioning: true, keepDays: 30, deleteGuard: true, deleteGuardPct: 50, concurrency: 4,
  };
  const t = j.target;
  const root = $('#modal-root');
  const connOpts = state.conns.map(c => `<option value="${c.id}" ${c.id === t.connId ? 'selected' : ''}>${esc(c.name)}（${PROTO[c.protocol].label}${c.remotePath ? ' · ' + esc(c.remotePath) : ''}）</option>`).join('');
  root.innerHTML = `<div class="backdrop"><div class="modal" style="width:700px">
    <header><h2>${isNew ? '新建同步任务' : '编辑同步任务'}</h2><button class="btn icon" data-close style="border:0">${ICON.close}</button></header>
    <div class="body">
      <div class="tabs" id="se-tabs" style="margin-bottom:14px"><button data-t="basic" class="on">基本</button><button data-t="auto">自动同步</button><button data-t="adv">高级</button></div>
      <form id="se-form" autocomplete="off" onsubmit="return false">
      <div class="form" data-pane="basic">
        <div class="f s2"><label>任务名称</label><input class="inp" name="name" maxlength="40" placeholder="例如：工作文档 ⇄ 公司 NAS" value="${esc(j.name)}"></div>
        <div class="f s2"><label>本地文件夹</label><div class="inp-group"><input class="inp mono" name="localPath" placeholder="例如 D:\\工作文档" value="${esc(j.localPath)}"><button type="button" class="btn" id="se-lbrowse">浏览…</button></div></div>
        <div class="f s2"><label>同步到</label><div class="seg" id="se-ttype"><button type="button" data-tt="remote">远程连接</button><button type="button" data-tt="local">本地文件夹（另一块硬盘、U 盘、共享文件夹）</button></div></div>
        <div class="f t-remote"><label>连接</label><select class="inp" name="connId">${connOpts || '<option value="">（还没有连接）</option>'}</select></div>
        <div class="f t-remote"><label>远程目录</label><div class="inp-group"><input class="inp mono" name="remotePath" placeholder="留空表示连接的根目录" value="${esc(t.remotePath || '')}"><button type="button" class="btn" id="se-rbrowse">浏览…</button></div>
          <span class="hint" id="se-rhint"></span></div>
        <div class="f s2 t-local"><label>目标文件夹</label><div class="inp-group"><input class="inp mono" name="targetLocal" placeholder="例如 E:\\备份\\工作文档 或 \\\\NAS\\share\\docs" value="${esc(t.localPath || '')}"><button type="button" class="btn" id="se-tbrowse">浏览…</button></div></div>
        <div class="f s2"><label>同步方式</label><div class="modes">${Object.entries(SYNC_MODE).map(([k, [n, d]]) => `<label class="mode"><input type="radio" name="mode" value="${k}" ${j.mode === k ? 'checked' : ''}>
          <div><b>${MODE_ARROW[k]}  ${n}${k === 'two-way' ? '' : ''}</b><span>${d}</span></div></label>`).join('')}</div></div>
        <div class="f s2 m-two"><label>冲突处理（两边都修改了同一个文件时）</label><select class="inp" name="conflict">${Object.entries(CONFLICT_TXT).map(([k, v]) => `<option value="${k}" ${j.conflict === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <span class="hint">“列出冲突”时，冲突文件不会自动处理，可以在“比对”中查看差异后逐个决定；其余文件照常同步</span></div>
      </div>
      <div class="form" data-pane="auto" style="display:none">
        <div class="f s2"><label class="chk" style="font-size:13px;color:var(--text)"><input type="checkbox" name="auto" ${j.auto ? 'checked' : ''}><b>开启自动同步</b></label>
          <span class="hint">关闭时只在点击“立即同步”时同步，适合需要先比对、确认后再同步的场景</span></div>
        <div class="f s2 a-on"><label class="chk"><input type="checkbox" name="watch" ${j.watch ? 'checked' : ''}>实时监视本地文件夹，有变化时自动同步</label></div>
        <div class="f a-on"><label>检测到变化后等待</label><select class="inp" name="delaySec">${DELAYS.map(([v, n]) => `<option value="${v}" ${j.delaySec === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <span class="hint">等待期间再次变化会重新计时，避免频繁保存时反复同步</span></div>
        <div class="f a-on"><label>定时检查</label><select class="inp" name="intervalMin">${INTERVALS.map(([v, n]) => `<option value="${v}" ${j.intervalMin === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <span class="hint">远程服务器上的变化无法实时推送，需要定时检查才能发现</span></div>
        <div class="f s2 a-on"><label class="chk"><input type="checkbox" name="runOnStart" ${j.runOnStart ? 'checked' : ''}>CloudMount 启动时同步一次</label></div>
      </div>
      <div class="form" data-pane="adv" style="display:none">
        <div class="f s2"><label>比较方式</label><div class="modes">
          <label class="mode"><input type="radio" name="compare" value="mtime" ${j.compare !== 'hash' ? 'checked' : ''}><div><b>修改时间和大小（推荐）</b><span>速度快，适用于所有服务器。</span></div></label>
          <label class="mode"><input type="radio" name="compare" value="hash" ${j.compare === 'hash' ? 'checked' : ''}><div><b>校验和（MD5 / SHA1）</b><span>按文件内容判断，最准确；只修改了时间但内容没变的文件不会重复传输。本地文件需要读取计算（已计算过的会缓存），服务器需支持校验和（SFTP、Nextcloud 等），不支持时自动改用修改时间。</span></div></label></div></div>
        <div class="f s2"><label>排除规则 <span class="link" id="se-exdef" style="margin-left:8px">恢复默认</span></label><textarea class="inp" name="excludes" style="height:110px">${esc(j.excludes)}</textarea>
          <span class="hint">每行一条，不区分大小写：<span class="mono">*.tmp</span> 任意位置的文件；<span class="mono">node_modules/</span> 以 / 结尾表示文件夹；<span class="mono">/build/</span> 以 / 开头表示从同步根目录开始；<span class="mono">**</span> 匹配多级目录；# 开头为注释</span></div>
        <div class="f"><label>跳过大文件</label><div class="inp-unit"><input class="inp" name="maxSizeMB" inputmode="numeric" value="${esc(j.maxSizeMB || 0)}"><span>MB（0 表示不限）</span></div></div>
        <div class="f"><label>并发传输数</label><input class="inp" name="concurrency" inputmode="numeric" value="${esc(j.concurrency)}"><span class="hint">1–16；FTP 服务器限制连接数时请调小</span></div>
        <div class="f s2"><label class="chk"><input type="checkbox" name="versioning" ${j.versioning ? 'checked' : ''}>覆盖或删除文件前保留旧版本</label>
          <div class="inp-unit v-on" style="margin-left:23px"><span class="hint">旧版本移到两边根目录的 .cloudmount\\versions\\时间\\ 中，保留</span><input class="inp" name="keepDays" inputmode="numeric" style="width:70px" value="${esc(j.keepDays)}"><span class="hint">天</span></div></div>
        <div class="f s2"><label class="chk"><input type="checkbox" name="deleteGuard" ${j.deleteGuard ? 'checked' : ''}>删除保护：一次要删除的文件过多时暂停，等待确认</label>
          <div class="inp-unit g-on" style="margin-left:23px"><span class="hint">超过已同步文件的</span><input class="inp" name="deleteGuardPct" inputmode="numeric" style="width:70px" value="${esc(j.deleteGuardPct)}"><span class="hint">%（且不少于 10 个）时暂停；一侧被整体清空时总是暂停</span></div></div>
      </div></form>
    </div>
    <footer><span class="flex"></span><button class="btn" data-close>取消</button>${isNew ? '<button class="btn" id="se-save">仅保存</button>' : ''}
      <button class="btn primary" id="se-save-cmp">${isNew ? '保存并比对' : '保存'}</button></footer></div></div>`;
  const form = $('#se-form');
  const E = form.elements;
  let ttype = t.type || 'remote';
  const apply = () => {
    $$('#se-ttype button').forEach(b => b.classList.toggle('on', b.dataset.tt === ttype));
    const show = (sel, on) => $$(sel, form).forEach(x => { x.style.display = on ? '' : 'none'; });
    show('.t-remote', ttype === 'remote'); show('.t-local', ttype === 'local');
    const mode = (form.querySelector('input[name=mode]:checked') || {}).value || 'two-way';
    show('.m-two', mode === 'two-way');
    show('.a-on', E.auto.checked);
    show('.v-on', E.versioning.checked); show('.g-on', E.deleteGuard.checked);
    const c = state.conns.find(x => x.id === E.connId.value);
    $('#se-rhint').textContent = c ? `相对于连接“${c.name}”的远程目录（${c.remotePath || '根目录'}），不存在时会自动创建` : '请先在“连接管理”中新建连接';
    $$('#se-ttype button')[0].disabled = !state.conns.length;
  };
  $$('#se-ttype button').forEach(b => b.onclick = () => { ttype = b.dataset.tt; apply(); });
  $$('#se-tabs button').forEach(b => b.onclick = () => {
    $$('#se-tabs button').forEach(x => x.classList.toggle('on', x === b));
    $$('[data-pane]', form).forEach(p => { p.style.display = p.dataset.pane === b.dataset.t ? '' : 'none'; });
    apply();
  });
  form.onchange = apply;
  apply();
  const autoName = () => {
    if (E.name.value.trim()) return;
    const base = (E.localPath.value.split(/[\\/]/).filter(Boolean).pop() || '').replace(/:$/, '');
    if (base) E.name.value = base.slice(0, 40);
  };
  $('#se-lbrowse').onclick = async () => { const p = await api.syncChooseFolder('选择本地文件夹'); if (p) { E.localPath.value = p; autoName(); } };
  $('#se-tbrowse').onclick = async () => { const p = await api.syncChooseFolder('选择目标文件夹'); if (p) E.targetLocal.value = p; };
  $('#se-rbrowse').onclick = async () => {
    if (!E.connId.value) return toast('请先选择连接', 'warn');
    const p = await pickRemoteDir(E.connId.value, E.remotePath.value);
    if (p != null) E.remotePath.value = p;
  };
  $('#se-exdef').onclick = () => { E.excludes.value = DEFAULT_EXCLUDES; };
  E.localPath.onblur = autoName;
  const collect = () => ({
    id: j.id, name: E.name.value, localPath: E.localPath.value,
    target: ttype === 'local' ? { type: 'local', localPath: E.targetLocal.value } : { type: 'remote', connId: E.connId.value, remotePath: E.remotePath.value },
    mode: (form.querySelector('input[name=mode]:checked') || {}).value || 'two-way', conflict: E.conflict.value,
    compare: (form.querySelector('input[name=compare]:checked') || {}).value || 'mtime',
    auto: E.auto.checked, watch: E.watch.checked, delaySec: Number(E.delaySec.value), intervalMin: Number(E.intervalMin.value), runOnStart: E.runOnStart.checked,
    excludes: E.excludes.value, maxSizeMB: Number(E.maxSizeMB.value) || 0, concurrency: Number(E.concurrency.value) || 4,
    versioning: E.versioning.checked, keepDays: Number(E.keepDays.value) || 30, deleteGuard: E.deleteGuard.checked, deleteGuardPct: Number(E.deleteGuardPct.value) || 50,
  });
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (ev) => { if (ev.key === 'Escape' && !document.querySelector('.backdrop.picker')) close(); };
  document.addEventListener('keydown', onKey);
  $$('[data-close]', root).forEach(b => b.onclick = close);
  const save = async (thenCompare) => {
    const data = collect();
    const norm = (x) => (x.type === 'local' ? `L|${String(x.localPath || '').trim().replace(/[\\/]+$/, '').toLowerCase()}` : `R|${x.connId}|${String(x.remotePath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}`);
    const lp = (p) => String(p || '').trim().replace(/[\\/]+$/, '').toLowerCase();
    if (!isNew && existing && (lp(data.localPath) !== lp(existing.localPath) || norm(data.target) !== norm(existing.target))) {
      if (!await confirmDialog('更换文件夹或目标', '更换本地文件夹或目标后，原来的同步记录将被清除，下次同步会重新比较两边的全部文件。确定保存吗？', '保存')) return;
    }
    if (data.auto && isNew && data.mode !== 'update-r' && data.mode !== 'update-l') {
      // 新任务直接开启自动同步时，先比对一次让用户看到将要发生的变化
      thenCompare = true;
    }
    const r = await api.syncSave(data);
    if (!r.ok) return toast(r.error, 'err', 6000);
    close();
    await syncReload();
    toast(isNew ? `已创建“${r.data.name}”` : '已保存', 'ok');
    SY.cmp.delete(r.data.id); SY.ov.delete(r.data.id);
    if (isNew || thenCompare) go('syncDetail', { syncId: r.data.id, syncTab: 'compare', syncAutoCompare: !!thenCompare });
    else if (V && V.update) V.update();
  };
  if ($('#se-save')) $('#se-save').onclick = () => save(false);
  $('#se-save-cmp').onclick = () => save(isNew);
  setTimeout(() => (isNew ? E.localPath : E.name).focus(), 30);
}

// 浏览远程目录，返回相对于连接根目录的路径（取消返回 null）
function pickRemoteDir(connId, start) {
  const c = state.conns.find(x => x.id === connId);
  return new Promise((resolve) => {
    let cur = String(start || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const el = openLayer(`<div class="modal" style="width:520px"><header><h2>选择远程目录</h2><button class="btn icon" data-x style="border:0">${ICON.close}</button></header>
      <div class="body"><div class="mono rp-path" id="rp-path"></div><div class="rp-list" id="rp-list"></div>
        <div class="inp-group" id="rp-new" style="display:none;margin-top:8px"><input class="inp" id="rp-name" placeholder="新文件夹名称"><button class="btn primary" id="rp-mk">创建</button></div></div>
      <footer><button class="btn" id="rp-newbtn">${ICON.plus}新建文件夹</button><span class="flex"></span><button class="btn" data-x>取消</button><button class="btn primary" id="rp-ok">选择此目录</button></footer></div>`, 56);
    el.classList.add('picker');
    const done = (v) => { el.remove(); resolve(v); };
    $$('[data-x]', el).forEach(b => b.onclick = () => done(null));
    $('#rp-ok', el).onclick = () => done(cur);
    $('#rp-newbtn', el).onclick = () => { $('#rp-new', el).style.display = ''; $('#rp-name', el).focus(); };
    $('#rp-mk', el).onclick = async () => {
      const name = $('#rp-name', el).value.trim().replace(/[\\/]/g, '');
      if (!name) return;
      const sub = cur ? `${cur}/${name}` : name;
      const r = await api.syncMkdirRemote(connId, sub);
      if (!r.ok) return toast(r.error, 'err');
      cur = sub; $('#rp-new', el).style.display = 'none'; $('#rp-name', el).value = ''; load();
    };
    $('#rp-name', el).onkeydown = (e) => { if (e.key === 'Enter') $('#rp-mk', el).click(); };
    const load = async () => {
      const parts = cur ? cur.split('/') : [];
      $('#rp-path', el).innerHTML = `<span class="link" data-go="">${esc(c ? c.name : '根目录')}</span>${parts.map((p, i) => ` / <span class="link" data-go="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</span>`).join('')}`;
      $('#rp-list', el).innerHTML = '<div class="muted" style="padding:12px"><span class="spin" style="display:inline-block;vertical-align:-2px"></span> 正在读取…</div>';
      const r = await api.syncBrowseRemote(connId, cur);
      if (!el.isConnected) return;
      if (!r.ok) { $('#rp-list', el).innerHTML = `<div class="err-t" style="padding:12px">${esc(r.error)}</div>`; return; }
      $('#rp-list', el).innerHTML = (cur ? `<div class="rp-item" data-up>${ICON.up}<span>上一级</span></div>` : '') +
        (r.data.length ? r.data.map(n => `<div class="rp-item" data-dir="${esc(n)}">${ICON.folder}<span>${esc(n)}</span></div>`).join('') : '<div class="muted" style="padding:12px">（没有子文件夹）</div>');
    };
    el.onclick = (e) => {
      const g = e.target.closest('[data-go]'); if (g) { cur = g.dataset.go; load(); return; }
      const up = e.target.closest('[data-up]'); if (up) { cur = cur.split('/').slice(0, -1).join('/'); load(); return; }
      const d = e.target.closest('[data-dir]'); if (d) { cur = cur ? `${cur}/${d.dataset.dir}` : d.dataset.dir; load(); }
    };
    load();
  });
}

/* ================= 注册 ================= */
VIEWS.sync = viewSync;
VIEWS.syncDetail = viewSyncDetail;
api.onSyncChanged((v) => {
  const i = SY.jobs.findIndex(j => j.id === v.id);
  const prev = i >= 0 ? SY.jobs[i] : null;
  if (i >= 0) SY.jobs[i] = v; else SY.jobs.push(v);
  // 同步结束后，比对结果已过期
  if (prev && busyState(prev.status.state) && prev.status.state !== 'scanning' && !busyState(v.status.state)) SY.cmp.delete(v.id);
  updateSyncBadge();
  if (V && V.syncUpdate) V.syncUpdate(v.id);
});
api.onSyncProgress((p) => {
  const j = sjob(p.id);
  if (j) { j.status.progress = p.progress; if (p.state) j.status.state = p.state; }
  if (V && V.syncProgress) V.syncProgress(p.id);
});
syncReload().then(() => { if (V && V.syncUpdate) V.syncUpdate(); });
