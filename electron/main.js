// Ripple for macOS: a menu-bar app that runs the capture server and the renderer in-process,
// keeps After Effects and the browser extension set up, and updates itself.
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, execFileSync } = require('child_process');

const PORT = 4777;
const isMac = process.platform === 'darwin';

if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setAsDefaultProtocolClient('ripple-ae');

const setup = require('./setup');
const { createUpdater } = require('./updater');
const { createAeLink } = require('./aelink');
const exporter = require('../src/exporter');
const { start, focusAfterEffects } = require('../src/server');

let win = null, tray = null, server = null, updater = null, aeLink = null;
let ext = { version: null, seenAt: 0 };
let extInfo = { dir: setup.EXT_DIR, version: null, changed: false };
let aeState = { installs: [], pendingAdmin: [], pref: 'unknown', prefPending: false };
const RES = () => setup.resources(app.getAppPath(), app.isPackaged);

// ---------------------------------------------------------------- window
function showWindow(route) {
  if (isMac && app.dock) app.dock.show();
  const url = `http://127.0.0.1:${PORT}/${route || ''}`;
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      width: 1500, height: 940, minWidth: 1100, minHeight: 680, title: 'Ripple', backgroundColor: '#1b1c1f', show: false,
      webPreferences: { contextIsolation: true },
    });
    win.loadURL(url);
    win.once('ready-to-show', () => win.show());
    win.on('close', e => { if (!app.isQuitting) { e.preventDefault(); win.hide(); if (isMac && app.dock) app.dock.hide(); } });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  } else {
    if (route !== undefined && !win.webContents.getURL().endsWith('/' + (route || ''))) win.loadURL(url);
    win.show();
  }
  win.focus();
  app.focus({ steal: true });
}

// ---------------------------------------------------------------- tray
function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  img.setTemplateImage(true);
  return img;
}
function aeConnected() {
  try { const hb = JSON.parse(fs.readFileSync(path.join(exporter.aeHome(), 'ae-heartbeat.json'), 'utf8')); return Date.now() - hb.t < 6000; } catch (e) { return false; }
}
function buildMenu() {
  if (!tray) return;
  const u = updater ? updater.state : {};
  const items = [
    { label: 'Open Ripple', click: () => showWindow('') },
    { type: 'separator' },
    { label: aeConnected() ? 'After Effects: connected' : 'After Effects: not open', enabled: false },
    { label: ext.version ? 'Browser extension: connected' : 'Browser extension: not set up', enabled: false },
    { type: 'separator' },
  ];
  if (u.status === 'ready') items.push({ label: `Restart to update to ${u.version}`, click: () => { updater.install(true); quit(); } });
  else items.push({ label: u.status === 'downloading' ? `Downloading update ${u.version}…` : 'Check for updates', enabled: u.status !== 'downloading', click: () => updater.check().then(buildMenu) });
  items.push(
    { label: 'Setup…', click: () => showWindow('setup') },
    { label: 'Open at login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: m => app.setLoginItemSettings({ openAtLogin: m.checked, openAsHidden: true }) },
    { type: 'separator' },
    { label: 'Quit Ripple', click: quit },
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
function quit() { app.isQuitting = true; app.quit(); }

// the menu bar at the top of the screen while Ripple's window is in front: updates live here too,
// so they're reachable even when the menu-bar icon is hidden behind the notch
function buildAppMenu() {
  const u = updater ? updater.state : {};
  const upd = u.status === 'ready' ? { label: `Restart to Update to ${u.version}`, click: () => { updater.install(true); quit(); } }
    : { label: u.status === 'downloading' ? `Downloading Update ${u.version}…` : u.status === 'checking' ? 'Checking for Updates…' : 'Check for Updates…', enabled: u.status !== 'downloading' && u.status !== 'checking', click: () => updater.check() };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Ripple', submenu: [
      { label: `Ripple ${app.getVersion()}`, enabled: false },
      upd,
      { type: 'separator' },
      { label: 'Setup…', click: () => showWindow('setup') },
      { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { label: 'Quit Ripple', accelerator: 'Cmd+Q', click: quit },
    ] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}

// ---------------------------------------------------------------- setup
async function runSetup({ interactive }) {
  const res = RES();
  try { extInfo = setup.syncExtension(res); } catch (e) {}
  const r = setup.installAE(res);
  aeState.installs = r.installs.map(i => i.name);
  aeState.pendingAdmin = r.todo;
  if (r.todo.length && interactive) {
    const ok = await setup.installWithAdmin(r.todo);
    if (ok) aeState.pendingAdmin = [];
  }
  aeState.pref = setup.scriptingPref();
  if (aeState.pref === 'off') {
    if (setup.enableScriptingPref()) aeState.pref = 'on';
    else aeState.prefPending = true;            // After Effects is open: done as soon as it quits
  } else aeState.prefPending = false;
  buildMenu();
}

const setupApi = {
  async status() {
    const st = setup.readState();
    return {
      ok: true, version: app.getVersion(), platform: process.platform,
      ae: { installs: aeState.installs, installed: aeState.installs.length > 0 && !aeState.pendingAdmin.length, needsAdmin: aeState.pendingAdmin.length > 0,
        pref: aeState.pref, prefPending: aeState.prefPending, running: setup.aeRunning(), connected: aeConnected() },
      extension: { dir: extInfo.dir, version: extInfo.version, connected: !!ext.version, connectedVersion: ext.version, needsReload: !!(ext.version && extInfo.version && ext.version !== extInfo.version) },
      browsers: setup.browsers(),
      loginItem: app.getLoginItemSettings().openAtLogin,
      onboarded: !!st.onboarded,
      update: updater ? updater.state : null,
      aeLink: aeLink ? aeLink.diagnostics() : null,
    };
  },
  async run(action) {
    if (action === 'install-ae') await runSetup({ interactive: true });
    else if (action === 'copy-ext-path') clipboard.writeText(extInfo.dir);
    else if (action === 'reveal-ext') shell.showItemInFolder(path.join(extInfo.dir, 'manifest.json'));
    else if (action.startsWith('open-browser:')) {
      const b = setup.browsers().find(x => x.name === action.split(':')[1]);
      if (b) { clipboard.writeText(b.url); execFile('open', ['-a', b.app]); }
    }
    else if (action === 'open-ae') { const i = setup.aeInstalls()[0]; if (i) execFile('open', ['-a', path.join(i.dir, fs.readdirSync(i.dir).find(n => /\.app$/.test(n)) || '')]); }
    else if (action === 'check-update') { if (updater) { if (updater.state.status === 'current' || updater.state.status === 'error') updater.state.status = 'idle'; await updater.check(); } }
    else if (action === 'install-update') { if (updater && updater.state.status === 'ready') { updater.install(true); setTimeout(quit, 300); } }
    else if (action === 'kick-ae') { if (aeLink) await aeLink.kick('Reconnect clicked'); }
    else if (action === 'reveal-log') { if (aeLink) { try { fs.appendFileSync(aeLink.logFile, ''); } catch (e) {} shell.showItemInFolder(aeLink.logFile); } }
    else if (action === 'log') { return Object.assign(await setupApi.status(), { log: aeLink ? aeLink.logTail(120) : [] }); }
    else if (action === 'automation-settings') shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation');
    else if (action === 'done') { setup.writeState(Object.assign(setup.readState(), { onboarded: true })); }
    else if (action === 'open-example') {
      const ex = path.join(RES(), 'examples', 'dashboard.html');
      if (server && server.ripple) server.ripple.addFrameFromFile(ex, { name: 'example-dashboard', origin: 'Example page', projectName: 'Example' });
    }
    return setupApi.status();
  },
};

// an old Terminal copy of Ripple holding the port gets stopped quietly
function freePort() {
  if (!isMac) return;
  try {
    const pids = execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN']).toString().trim().split(/\s+/).filter(Boolean);
    for (const pid of pids) {
      if (+pid === process.pid) continue;
      const cmd = execFileSync('ps', ['-o', 'command=', '-p', pid]).toString();
      if (/ripple-ae|node/.test(cmd)) process.kill(+pid);
    }
  } catch (e) {}
}

async function startServer() {
  const hooks = {
    desktop: true,
    onCapture: () => showWindow(''),
    onExtension: v => { const was = ext.version; ext = { version: v, seenAt: Date.now() }; if (was !== v) buildMenu(); },
    reveal: f => shell.showItemInFolder(f),
    setup: setupApi,
  };
  for (let i = 0; i < 2; i++) {
    try { server = await start(null, PORT, hooks); return; }
    catch (e) {
      if (e.code !== 'EADDRINUSE' || i) throw e;
      freePort();
      await new Promise(r => setTimeout(r, 700));
    }
  }
}

// ---------------------------------------------------------------- lifecycle
// double-clicked .ripple files: queued until the server is up
const pendingFiles = [];
function openRippleFile(file) {
  if (!server || !server.ripple) { pendingFiles.push(file); return; }
  try { server.ripple.importProject(fs.readFileSync(file, 'utf8')); showWindow(''); }
  catch (e) { dialog.showErrorBox('Couldn’t open that file', e.message); }
}
app.on('open-file', (e, file) => { e.preventDefault(); if (/\.ripple$/i.test(file)) openRippleFile(file); });
app.on('second-instance', (e, argv) => { const f = (argv || []).find(a => /\.ripple$/i.test(a)); if (f) openRippleFile(f); else showWindow(''); });
app.on('open-url', (e, url) => { e.preventDefault(); if (!/wake/.test(url)) showWindow(''); });
app.on('window-all-closed', e => e.preventDefault && e.preventDefault());
app.on('activate', () => showWindow(''));
app.on('before-quit', () => { app.isQuitting = true; if (updater && updater.state.status === 'ready') updater.install(false); });

app.whenReady().then(async () => {
  if (isMac && app.dock) app.dock.hide();
  exporter.setDriver(require('../src/driver-electron').electronDriver());
  try { await startServer(); }
  catch (e) { dialog.showErrorBox('Ripple couldn’t start', e.message); quit(); return; }

  pendingFiles.splice(0).forEach(openRippleFile);
  process.argv.filter(a => /\.ripple$/i.test(a)).forEach(openRippleFile);

  tray = new Tray(trayIcon());
  tray.setToolTip('Ripple');
  buildMenu();

  const first = !setup.readState().onboarded;
  if (first) app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true });
  await runSetup({ interactive: first });

  const login = app.getLoginItemSettings();
  if (first) showWindow('setup');
  else if (!login.wasOpenedAtLogin && !login.wasOpenedAsHidden && !process.argv.includes('--hidden')) showWindow('');

  // keep things fresh: the After Effects setting is applied as soon as AE quits; menu status refreshes
  setInterval(() => {
    if (aeState.prefPending && !setup.aeRunning() && setup.enableScriptingPref()) { aeState.prefPending = false; aeState.pref = 'on'; }
    buildMenu();
  }, 5000);

  let engineVersion = '';
  try { engineVersion = (/R\.version = "([^"]+)"/.exec(fs.readFileSync(path.join(RES(), 'ae', 'RippleAE.jsx'), 'utf8')) || [])[1] || ''; } catch (e) {}
  aeLink = createAeLink({ home: exporter.aeHome(), resources: RES(), aeRunning: setup.aeRunning, engineVersion });
  aeLink.log(`Ripple ${app.getVersion()} started (engine ${engineVersion})`);

  updater = createUpdater({ app, onState: () => { buildMenu(); buildAppMenu(); } });
  buildAppMenu();
  setTimeout(() => updater.check(), 8000);
  setInterval(() => updater.check(), 6 * 3600e3);
});
