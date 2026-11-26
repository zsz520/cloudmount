'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeTheme, shell, Notification, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const rclone = require('./rclone');
const { MountManager, winfspInstalled } = require('./mountManager');
const { Traffic } = require('./traffic');
const { SyncManager } = require('./syncManager');

app.setAppUserModelId('com.cloudmount.app');
const ASSETS = path.join(__dirname, '..', 'assets');
const startHidden = process.argv.includes('--hidden');
let win = null, tray = null, quitting = false;
const mm = new MountManager();
const traffic = new Traffic(mm);
mm.guard = (id) => traffic.quotaBlock(id);
const sync = new SyncManager();
sync.guard = (connId) => traffic.quotaBlock(connId);
// 同步改动了远程文件时，刷新对应已挂载磁盘的目录缓存，资源管理器中立即可见
sync.onRemoteChanged = (connId) => { if (mm.info(connId).status === 'mounted') mm.refreshDir(connId).catch(() => { }); };

function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(onReady);
}

function overlay() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { color: dark ? '#202020' : '#f3f3f3', symbolColor: dark ? '#f0f0f0' : '#1a1a1a', height: 36 };
}

function send(ch, v) { if (win && !win.isDestroyed()) win.webContents.send(ch, v); }

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 780, minWidth: 1000, minHeight: 640, show: false,
    title: 'CloudMount',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3',
    titleBarStyle: 'hidden', titleBarOverlay: overlay(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 开发模式下按 F12 / Ctrl+Shift+I 打开开发者工具（打包后不可用）
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools();
    });
  }
  win.on('close', (e) => {
    if (quitting) return;
    const s = store.getSettings();
    if (s.closeToTray) {
      e.preventDefault();
      win.hide();
      if (!s.trayHintShown) {
        notify('CloudMount 仍在后台运行', '已挂载的磁盘保持可用，可通过系统托盘图标重新打开。');
        store.setSettings({ trayHintShown: true });
      }
    }
  });
  nativeTheme.on('updated', () => { try { win.setTitleBarOverlay(overlay()); win.setBackgroundColor(overlay().color); } catch { } });
}

function showWindow(view) {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (view) send('app:navigate', view);
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body, icon: path.join(ASSETS, 'icon.png'), silent: true }).show();
}

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'tray.png')));
  tray.setToolTip('CloudMount');
  tray.on('click', () => showWindow());
  refreshTray();
}

let trayTimer = null;
function scheduleTray() { if (trayTimer) return; trayTimer = setTimeout(() => { trayTimer = null; refreshTray(); }, 800); }

function refreshTray() {
  if (!tray) return;
  const conns = store.listConnections();
  const items = conns.map(c => {
    const st = mm.info(c.id).status;
    const mounted = st === 'mounted';
    const tag = { mounted: '已挂载', mounting: '挂载中', unmounting: '卸载中', error: '异常' }[st];
    return {
      label: `${c.driveLetter || '-'}:  ${c.name}${tag ? '  [' + tag + ']' : ''}`,
      submenu: [
        mounted
          ? { label: '打开磁盘', click: () => shell.openPath(c.driveLetter + ':\\') }
          : { label: '挂载', click: () => mm.mount(c.id).catch(e => notify('挂载失败：' + c.name, e.message)) },
        { label: '卸载', enabled: mounted, click: () => mm.unmount(c.id, { force: true }) },
        { label: '刷新目录缓存', enabled: mounted, click: () => mm.refreshDir(c.id).catch(() => { }) },
      ],
    };
  });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 CloudMount', click: () => showWindow() },
    { type: 'separator' },
    ...(items.length ? items : [{ label: '暂无连接', enabled: false }]),
    { type: 'separator' },
    { label: '全部挂载', enabled: conns.length > 0, click: () => mountAll() },
    { label: '全部卸载', enabled: mm.anyMounted(), click: () => mm.unmountAll() },
    anyPaused()
      ? { label: '继续全部上传', click: () => { try { setPausedMany(null, false); } catch { } } }
      : { label: '暂停全部上传', enabled: mm.mountedIds().length > 0, click: () => { try { setPausedMany(null, true); } catch { } } },
    { type: 'separator' },
    syncTrayItem(),
    { label: '流量统计', click: () => showWindow('traffic') },
    { label: '设置', click: () => showWindow('settings') },
    { label: '退出', click: () => app.quit() },
  ]));
}

function syncTrayItem() {
  const jobs = sync.list();
  const tag = (j) => ({ running: '同步中', scanning: '比对中', queued: '排队中', error: '异常', blocked: '待确认' })[j.status.state];
  return {
    label: '文件夹同步',
    submenu: [
      { label: '打开文件夹同步', click: () => showWindow('sync') },
      { type: 'separator' },
      ...(jobs.length ? jobs.map(j => ({
        label: `${j.name}${tag(j) ? '  [' + tag(j) + ']' : ''}${j.auto ? '' : '  (手动)'}`,
        submenu: [
          { label: '立即同步', enabled: !sync.active.has(j.id), click: () => sync.run(j.id, { trigger: 'manual' }).catch(e => notify('同步失败：' + j.name, e.message)) },
          { label: '打开本地文件夹', click: () => shell.openPath(j.localPath) },
        ],
      })) : [{ label: '暂无同步任务', enabled: false }]),
      { type: 'separator' },
      { label: '全部立即同步', enabled: jobs.length > 0, click: () => { for (const j of jobs) if (!sync.active.has(j.id)) sync.run(j.id, { trigger: 'manual' }).catch(() => { }); } },
      sync.paused
        ? { label: '恢复自动同步', click: () => { sync.pauseAll(false); refreshTray(); } }
        : { label: '暂停全部自动同步', enabled: jobs.some(j => j.auto), click: () => { sync.pauseAll(true); refreshTray(); } },
    ],
  };
}

async function mountAll() {
  const errors = [];
  for (const c of store.listConnections()) {
    const st = mm.info(c.id).status;
    if (st === 'mounted' || st === 'mounting') continue;
    try { await mm.mount(c.id); } catch (e) { errors.push(`${c.name}：${e.message}`); }
  }
  return { errors };
}

function withStatus(list) { return list.map(c => ({ ...c, mount: mm.info(c.id) })); }
async function wrap(fn) {
  try { return { ok: true, data: await fn() }; }
  catch (e) { return { ok: false, error: e.message || String(e), code: e.code || '' }; }
}
function assertIdle(id) {
  const st = mm.info(id).status;
  if (st === 'mounted' || st === 'mounting') throw new Error('请先卸载该连接后再修改配置');
}
async function freeLetters(excludeAssigned = true) {
  const letters = await mm.letters();
  return letters.filter(l => l.free && (!excludeAssigned || !l.assignedTo)).map(l => l.letter);
}

async function remountWith(id, patch) {
  const st = mm.info(id).status;
  if (st === 'mounting' || st === 'unmounting') throw new Error('正在挂载或卸载，请稍后再试');
  const wasMounted = st === 'mounted';
  if (wasMounted) {
    const r = await mm.unmount(id);
    if (!r.unmounted) throw new Error(`还有 ${r.pending} 个文件正在上传，请等上传完成后再修改（或先在“传输队列”中处理）`);
  }
  const saved = store.patchConnection(id, patch);
  refreshTray();
  if (wasMounted) await mm.mount(id);
  return saved;
}

// id 为空表示全部已挂载的连接；直连模式的连接没有上传队列，自动跳过
function setPausedMany(id, paused) {
  const ids = id ? [id] : mm.mountedIds();
  const done = [];
  for (const x of ids) {
    if (!id && mm.info(x).cacheMode === 'direct') continue;
    mm.setPaused(x, paused);
    done.push(x);
  }
  refreshTray();
  return { count: done.length };
}

function anyPaused() { return mm.mountedIds().some(id => mm.info(id).paused); }

function registerIpc() {
  ipcMain.handle('connections:list', () => withStatus(store.listConnections()));
  ipcMain.handle('connections:save', (_e, c) => wrap(async () => {
    if (c.id) assertIdle(c.id);
    const saved = store.saveConnection(c);
    sync.onConnectionChanged(saved.id);
    refreshTray();
    return saved;
  }));
  ipcMain.handle('connections:patch', (_e, id, patch) => wrap(async () => {
    const allowed = {};
    for (const k of ['autoMount', 'bw', 'quota']) if (k in patch) allowed[k] = patch[k];
    const saved = store.patchConnection(id, allowed);
    if ('bw' in allowed) await traffic.applyBandwidth(id, true);
    if ('quota' in allowed) traffic.checkQuota(id);
    return saved;
  }));
  // 修改需要重新挂载才能生效的选项（传输模式、慢速网络优化、网络驱动器），已挂载时自动重新挂载
  ipcMain.handle('connections:patchRemount', (_e, id, patch) => wrap(async () => {
    const allowed = {};
    for (const k of ['transferMode', 'slowNet', 'networkMode']) if (k in patch) allowed[k] = patch[k];
    if (!Object.keys(allowed).length) throw new Error('没有可修改的选项');
    return remountWith(id, allowed);
  }));
  ipcMain.handle('connections:switchMode', (_e, id, mode) => wrap(async () => {
    if (!['cached', 'instant', 'direct'].includes(mode)) throw new Error('无效的传输模式');
    return remountWith(id, { transferMode: mode });
  }));
  ipcMain.handle('uploads:pause', (_e, id) => wrap(async () => setPausedMany(id, true)));
  ipcMain.handle('uploads:resume', (_e, id) => wrap(async () => setPausedMany(id, false)));
  ipcMain.handle('uploads:item', (_e, id, itemId, action) => wrap(() => mm.queueItem(id, Number(itemId), action)));
  ipcMain.handle('uploads:interrupt', (_e, id) => wrap(() => mm.interrupt(id)));
  ipcMain.handle('connections:delete', (_e, id) => wrap(async () => {
    const used = sync.list().filter(j => j.target.type === 'remote' && j.target.connId === id);
    if (used.length) throw new Error(`该连接正被同步任务使用（${used.map(j => '“' + j.name + '”').join('、')}），请先删除或修改这些任务`);
    await mm.unmount(id, { force: true });
    mm.mounts.delete(id);
    store.deleteConnection(id);
    refreshTray();
    return true;
  }));
  ipcMain.handle('connections:duplicate', (_e, id) => wrap(async () => {
    const letter = (await freeLetters()).pop();
    if (!letter) throw new Error('没有可用的盘符');
    const c = store.duplicateConnection(id, letter);
    refreshTray();
    return c;
  }));
  ipcMain.handle('connections:test', async (_e, c) => {
    const clean = store.sanitize(c);
    let password = typeof c.password === 'string' ? c.password : '';
    if (!password && c.id) { const saved = store.getConnection(c.id, true); if (saved) password = saved.password || ''; }
    if (!fs.existsSync(rclone.rclonePath())) return { ok: false, error: '缺少挂载组件 rclone.exe' };
    const t0 = Date.now();
    const r = await rclone.test({ ...clean, id: c.id || 'test0000', password });
    return { ...r, ms: Date.now() - t0 };
  });
  ipcMain.handle('connections:export', () => wrap(async () => {
    const r = await dialog.showSaveDialog(win, { title: '导出连接配置', defaultPath: 'CloudMount-连接配置.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return null;
    const items = store.exportConnections();
    fs.writeFileSync(r.filePath, JSON.stringify({ app: 'CloudMount', version: app.getVersion(), exportedAt: new Date().toISOString(), connections: items }, null, 2), 'utf8');
    return { count: items.length, file: r.filePath };
  }));
  ipcMain.handle('connections:import', () => wrap(async () => {
    const r = await dialog.showOpenDialog(win, { title: '导入连接配置', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    let json;
    try { json = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')); } catch { throw new Error('文件格式不正确'); }
    const items = Array.isArray(json) ? json : json.connections;
    if (!Array.isArray(items)) throw new Error('文件中没有找到连接配置');
    const res = store.importConnections(items, await freeLetters(false));
    refreshTray();
    return res;
  }));

  ipcMain.handle('mount:mount', (_e, id) => wrap(() => mm.mount(id)));
  ipcMain.handle('mount:unmount', (_e, id, opts) => wrap(() => mm.unmount(id, opts || {})));
  ipcMain.handle('mount:mountAll', () => wrap(() => mountAll()));
  ipcMain.handle('mount:unmountAll', () => wrap(() => mm.unmountAll()));
  ipcMain.handle('mount:refresh', (_e, id) => wrap(() => mm.refreshDir(id)));
  ipcMain.handle('mount:clearCache', (_e, id) => wrap(async () => mm.clearCache(id)));
  ipcMain.handle('mount:stats', (_e, id) => mm.stats(id));
  ipcMain.handle('drives:letters', (_e, forId) => mm.letters(forId));

  ipcMain.handle('traffic:summary', () => traffic.summary());
  ipcMain.handle('traffic:series', (_e, range, id) => traffic.series(range, id || null));
  ipcMain.handle('traffic:realtime', () => traffic.realtime());
  ipcMain.handle('traffic:override', (_e, id) => wrap(async () => traffic.override(id)));
  ipcMain.handle('traffic:reset', () => wrap(async () => traffic.reset()));
  ipcMain.handle('traffic:export', () => wrap(async () => {
    const r = await dialog.showSaveDialog(win, { title: '导出流量统计', defaultPath: `CloudMount-流量统计-${new Date().toISOString().slice(0, 10)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return null;
    traffic.save();
    return { rows: traffic.exportCsv(r.filePath), file: r.filePath };
  }));
  ipcMain.handle('transfers:get', () => traffic.transfers());

  ipcMain.handle('logs:read', (_e, id) => {
    const file = mm.logFile(String(id).replace(/[^a-z0-9]/gi, ''));
    try {
      const st = fs.statSync(file);
      const len = Math.min(st.size, 256 * 1024);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, len, st.size - len);
      fs.closeSync(fd);
      return { text: buf.toString('utf8'), size: st.size, truncated: st.size > len };
    } catch { return { text: '', size: 0, truncated: false }; }
  });
  ipcMain.handle('logs:clear', (_e, id) => wrap(async () => {
    const file = mm.logFile(String(id).replace(/[^a-z0-9]/gi, ''));
    try { fs.truncateSync(file, 0); } catch { }
    return true;
  }));

  /* ---------- 文件夹同步 ---------- */
  const syncId = (id) => String(id || '').replace(/[^a-z0-9]/gi, '');
  const relPath = (p) => { const s = String(p || '').replace(/\\/g, '/'); if (!s || s.split('/').includes('..')) throw new Error('无效的路径'); return s; };
  ipcMain.handle('sync:list', () => sync.list());
  ipcMain.handle('sync:get', (_e, id) => sync.get(syncId(id)));
  ipcMain.handle('sync:save', (_e, job) => wrap(async () => { const r = sync.save(job || {}); refreshTray(); return r; }));
  ipcMain.handle('sync:delete', (_e, id) => wrap(async () => { await sync.remove(syncId(id)); refreshTray(); return true; }));
  ipcMain.handle('sync:setAuto', (_e, id, on) => wrap(async () => { const r = sync.setAuto(syncId(id), !!on); refreshTray(); return r; }));
  ipcMain.handle('sync:pauseAll', (_e, paused) => wrap(async () => { const r = sync.pauseAll(!!paused); refreshTray(); return r; }));
  ipcMain.handle('sync:run', (_e, id, opts) => wrap(async () => {
    const o = opts || {};
    const overrides = {};
    if (o.overrides && typeof o.overrides === 'object') for (const [k, v] of Object.entries(o.overrides)) if (typeof v === 'string') overrides[String(k)] = v;
    return sync.run(syncId(id), { trigger: 'manual', usePlan: !!o.usePlan, force: !!o.force, overrides, only: Array.isArray(o.only) ? o.only.map(String) : null });
  }));
  ipcMain.handle('sync:cancel', (_e, id) => wrap(async () => sync.cancel(syncId(id))));
  ipcMain.handle('sync:compare', (_e, id) => wrap(() => sync.compare(syncId(id))));
  ipcMain.handle('sync:diff', (_e, id, p, opts) => wrap(() => sync.diff(syncId(id), relPath(p), { ignoreWs: !!(opts && opts.ignoreWs), ignoreCase: !!(opts && opts.ignoreCase) })));
  ipcMain.handle('sync:hashCompare', (_e, id, p) => wrap(() => sync.hashCompare(syncId(id), relPath(p))));
  ipcMain.handle('sync:external', (_e, id, p) => wrap(() => sync.external(syncId(id), relPath(p), store.getSettings().diffTool)));
  ipcMain.handle('sync:history', (_e, id) => sync.history(syncId(id)));
  ipcMain.handle('sync:baseCount', (_e, id) => sync.baseCount(syncId(id)));
  ipcMain.handle('sync:reset', (_e, id) => wrap(async () => sync.reset(syncId(id))));
  // which：local 本地文件夹 / target 目标文件夹（仅本地目标）；action：open 打开 / reveal 在资源管理器中显示 / versions 打开版本目录
  ipcMain.handle('sync:open', (_e, id, which, p, action) => wrap(async () => {
    const w = which === 'target' ? 'target' : 'local';
    if (action === 'versions') {
      const dir = sync.localPathOf(syncId(id), w, '.cloudmount/versions');
      if (!dir) throw new Error('远程目标的历史版本保存在服务器上的 .cloudmount/versions 目录中');
      fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir); if (err) throw new Error(err); return true;
    }
    const file = sync.localPathOf(syncId(id), w, p ? relPath(p) : '');
    if (!file) throw new Error('远程文件无法直接打开，可以使用“比对”查看差异');
    if (action === 'reveal') { shell.showItemInFolder(file); return true; }
    const err = await shell.openPath(file); if (err) throw new Error(err);
    return true;
  }));
  ipcMain.handle('sync:chooseFolder', async (_e, title) => {
    const r = await dialog.showOpenDialog(win, { title: String(title || '选择文件夹'), properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('sync:chooseTool', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择外部比较工具（例如 WinMergeU.exe、BCompare.exe）', properties: ['openFile'], filters: [{ name: '程序', extensions: ['exe'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('sync:browseRemote', (_e, connId, sub) => wrap(() => sync.browseRemote(syncId(connId), String(sub || ''))));
  ipcMain.handle('sync:mkdirRemote', (_e, connId, sub) => wrap(() => sync.mkdirRemote(syncId(connId), String(sub || ''))));

  ipcMain.handle('system:info', () => ({
    winfsp: winfspInstalled(),
    rclone: fs.existsSync(rclone.rclonePath()),
    version: app.getVersion(),
    electron: process.versions.electron,
    dataDir: app.getPath('userData'),
    cacheDir: mm.cacheDir(),
    cacheSize: mm.cacheSize(),
  }));
  ipcMain.handle('system:installWinfsp', async () => {
    const msi = rclone.winfspMsiPath();
    if (!fs.existsSync(msi)) { shell.openExternal('https://winfsp.dev/rel/'); return { ok: true, external: true }; }
    const err = await shell.openPath(msi);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('system:chooseKeyFile', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择 SSH 私钥文件', properties: ['openFile', 'showHiddenFiles'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // 只允许打开 http / https 链接，避免界面传来的地址被用来启动本地程序
  ipcMain.handle('shell:openUrl', async (_e, url) => {
    let u;
    try { u = new URL(String(url || '')); } catch { return { ok: false, error: '无效的链接' }; }
    if (!['http:', 'https:'].includes(u.protocol)) { console.warn('[CloudMount] 拒绝打开非 http(s) 链接：', u.protocol); return { ok: false, error: '只能打开网页链接' }; }
    await shell.openExternal(u.toString());
    return { ok: true };
  });
  ipcMain.handle('shell:openDrive', (_e, L) => shell.openPath(String(L).charAt(0) + ':\\'));
  ipcMain.handle('shell:openLogs', () => shell.openPath(mm.logsDir()));
  ipcMain.handle('shell:openCache', () => { fs.mkdirSync(mm.cacheDir(), { recursive: true }); return shell.openPath(mm.cacheDir()); });
  ipcMain.handle('settings:clearAllCache', () => wrap(async () => mm.clearAllCache()));
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:set', (_e, patch) => {
    const allowed = {};
    for (const k of ['openAtLogin', 'closeToTray', 'cacheDir', 'trafficRetentionDays', 'notifyDisconnect', 'notifyQuota', 'notifySync', 'notifySyncIssue']) if (k in patch) allowed[k] = patch[k];
    if ('diffTool' in patch) {
      const t = String(patch.diffTool || '').trim();
      if (t && (!/\.exe$/i.test(t) || !fs.existsSync(t))) return { ...store.getSettings(), error: '请选择比较工具的 .exe 文件' };
      allowed.diffTool = t;
    }
    const next = store.setSettings(allowed);
    if ('openAtLogin' in allowed && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!allowed.openAtLogin, args: ['--hidden'] });
    if ('trafficRetentionDays' in allowed) traffic.prune();
    return next;
  });
  ipcMain.handle('settings:chooseCacheDir', async () => {
    if (mm.anyMounted()) return { error: '请先卸载所有磁盘再更改缓存目录' };
    const r = await dialog.showOpenDialog(win, { title: '选择缓存目录', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return store.setSettings({ cacheDir: r.filePaths[0] });
  });
}

async function onReady() {
  Menu.setApplicationMenu(null);
  registerIpc();
  createWindow();
  buildTray();
  traffic.start();

  mm.on('changed', (info) => { send('mount:changed', info); refreshTray(); });
  mm.on('metrics', (info) => send('mount:metrics', info));
  mm.on('fileError', ({ id, file, kind, message }) => {
    const c = store.getConnection(id);
    if (!c) return;
    const base = String(file).split('/').pop();
    const tip = kind === 'mode' ? '可在 CloudMount 中切换为“即时同步”模式后正常保存。' : '';
    notify(`${c.name}：${base} 操作失败`, tip ? `${message}\n${tip}` : message);
    send('app:toast', { type: 'err', text: `${c.name} · ${base}：${message}` });
  });
  mm.on('lost', ({ id }) => {
    const c = store.getConnection(id);
    if (c && store.getSettings().notifyDisconnect) notify('连接中断：' + c.name, c.autoReconnect !== false ? '正在自动重新挂载…' : '磁盘已断开。');
  });
  traffic.on('tick', (p) => {
    send('traffic:tick', p);
    if (tray) tray.setToolTip(`CloudMount\n下行 ${fmtBytes(p.total.d)}/s   上行 ${fmtBytes(p.total.u)}/s`);
  });
  traffic.on('quota', ({ id, level, status, name }) => {
    const used = `${(status.used / 1024 ** 3).toFixed(2)} / ${(status.limit / 1024 ** 3).toFixed(2)} GB`;
    if (store.getSettings().notifyQuota) {
      notify(level >= 100 ? `流量配额已用尽：${name}` : `流量配额已用 80%：${name}`,
        level >= 100 && status.action === 'unmount' ? `本周期已用 ${used}，磁盘已自动卸载。` : `本周期已用 ${used}。`);
    }
    send('app:toast', { type: level >= 100 ? 'err' : 'warn', text: `${name}：本周期流量已用 ${Math.round(status.pct * 100)}%（${used}）` });
    if (level >= 100 && status.action === 'unmount') mm.unmount(id, { force: true }).catch(() => { });
  });

  sync.on('changed', (v) => { send('sync:changed', v); scheduleTray(); });
  sync.on('progress', (p) => send('sync:progress', p));
  sync.on('finished', ({ name, entry }) => {
    const s = store.getSettings();
    const c = entry.counts || {};
    if ((entry.result === 'error' || entry.result === 'blocked' || entry.result === 'partial') && s.notifySyncIssue) {
      const body = entry.result === 'partial'
        ? [c.conflicts ? `${c.conflicts} 个冲突等待处理` : '', c.errors ? `${c.errors} 个文件同步失败` : ''].filter(Boolean).join('，')
        : entry.error;
      notify(entry.result === 'blocked' ? `同步已暂停：${name}` : `同步未完成：${name}`, body);
    } else if (entry.result === 'ok' && entry.changes && s.notifySync) {
      notify(`同步完成：${name}`, `上传 ${c.up} · 下载 ${c.down} · 删除 ${c.delL + c.delR}`);
    }
  });
  sync.start();

  for (const c of store.listConnections().filter(x => x.autoMount)) {
    mm.mount(c.id).catch(e => notify('自动挂载失败：' + c.name, e.message));
  }
}

app.on('window-all-closed', () => { /* 托盘常驻 */ });
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  traffic.save();
  e.preventDefault();
  // 先中断正在进行的同步（已完成的文件会写入同步记录），再卸载磁盘
  sync.shutdown().catch(() => { })
    .then(() => (mm.anyMounted() ? mm.unmountAll() : null))
    .finally(() => { traffic.save(); if (tray) tray.destroy(); app.quit(); });
});
