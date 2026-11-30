// Ripple's automatic setup: puts the After Effects engine in place (every installed version),
// turns on After Effects' "Allow Scripts to Write Files" setting while After Effects is closed,
// and keeps the browser extension folder up to date. Runs on every launch; quiet when nothing changed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const isMac = process.platform === 'darwin';
const HOME = os.homedir();
const DATA = isMac ? path.join(HOME, 'Library', 'Application Support', 'RippleAE') : path.join(HOME, '.ripple-ae');
const EXT_DIR = path.join(DATA, 'Ripple Capture');
const STATE_FILE = path.join(DATA, 'setup-state.json');

function resources(appPath, isPackaged) { return isPackaged ? process.resourcesPath : appPath; }
function readState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { return {}; } }
function writeState(s) { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1)); }
const sameFile = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch (e) { return false; } };

// ---------------------------------------------------------------- After Effects
function aeInstalls() {
  if (!isMac) return [];
  let names = [];
  try { names = fs.readdirSync('/Applications').filter(n => /^Adobe After Effects/.test(n)); } catch (e) {}
  return names.map(n => {
    const dir = path.join('/Applications', n);
    const ver = (/(\d{4}|CC \d{4}|\d+(\.\d+)?)/.exec(n) || [])[0] || n;
    return { name: n, dir, version: ver, scripts: path.join(dir, 'Scripts') };
  }).filter(i => fs.existsSync(i.scripts));
}
function aeRunning() {
  if (!isMac) return false;
  try { execFileSync('pgrep', ['-x', 'After Effects']); return true; } catch (e) { return false; }
}

function installAE(res) {
  const files = [
    { src: path.join(res, 'ae', 'RippleAE.jsx'), sub: 'ScriptUI Panels', name: 'RippleAE.jsx' },
    { src: path.join(res, 'ae', 'RippleAE-startup.jsx'), sub: 'Startup', name: 'RippleAE-startup.jsx' },
  ];
  const installs = aeInstalls();
  const todo = [];
  for (const ae of installs) for (const f of files) {
    const dest = path.join(ae.scripts, f.sub, f.name);
    if (sameFile(f.src, dest)) continue;
    try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(f.src, dest); }
    catch (e) { todo.push({ src: f.src, dest }); }
  }
  return { installs, todo };
}

// copies that need an admin password: one macOS prompt for all of them
function installWithAdmin(todo) {
  return new Promise(resolve => {
    if (!todo.length) return resolve(true);
    const q = s => "'" + s.replace(/'/g, "'\\''") + "'";
    const cmd = todo.map(t => `mkdir -p ${q(path.dirname(t.dest))} && cp ${q(t.src)} ${q(t.dest)}`).join(' && ');
    const script = `do shell script ${JSON.stringify(cmd)} with prompt "Ripple needs to add its engine to After Effects." with administrator privileges`;
    execFile('osascript', ['-e', script], err => resolve(!err));
  });
}

// After Effects keeps this setting in its preferences file and rewrites the file when it quits,
// so it can only be changed while After Effects is closed.
const PREF_KEY = '"Pref_SCRIPTING_FILE_NETWORK_SECURITY"';
function prefFiles() {
  const root = path.join(HOME, 'Library', 'Preferences', 'Adobe', 'After Effects');
  const out = [];
  let vers = [];
  try { vers = fs.readdirSync(root); } catch (e) { return out; }
  for (const v of vers) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, v)); } catch (e) { continue; }
    for (const n of names) if (/Prefs\.txt$/.test(n) && !/indep/i.test(n)) out.push(path.join(root, v, n));
  }
  return out;
}
function scriptingPref() {
  const files = prefFiles();
  if (!files.length) return 'unknown';
  let anyOff = false, anyOn = false;
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    const m = new RegExp(PREF_KEY + '\\s*=\\s*(\\d+)').exec(t);
    if (!m) anyOff = true; else if (parseInt(m[1], 10) === 1) anyOn = true; else anyOff = true;
  }
  return anyOff ? 'off' : anyOn ? 'on' : 'unknown';
}
function enableScriptingPref() {
  if (aeRunning()) return false;
  let changed = false;
  for (const f of prefFiles()) {
    let t = fs.readFileSync(f, 'utf8');
    const re = new RegExp('(' + PREF_KEY + '\\s*=\\s*)(\\d+)');
    if (re.test(t)) { if (/= *0*1\b/.test(t.match(re)[0])) continue; t = t.replace(re, '$101'); }
    else {
      const hdr = /\["Main Pref Section[^\]]*"\]\s*\n/.exec(t);
      if (!hdr) continue;
      t = t.slice(0, hdr.index + hdr[0].length) + '\t' + PREF_KEY + ' = 01\n' + t.slice(hdr.index + hdr[0].length);
    }
    try { fs.copyFileSync(f, f + '.ripple-backup'); } catch (e) {}
    fs.writeFileSync(f, t);
    changed = true;
  }
  return changed;
}

// ---------------------------------------------------------------- extension
function syncExtension(res) {
  const src = path.join(res, 'extension');
  const version = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')).version;
  let changed = false;
  const walk = (a, b) => {
    fs.mkdirSync(b, { recursive: true });
    for (const n of fs.readdirSync(a)) {
      const sa = path.join(a, n), sb = path.join(b, n);
      if (fs.statSync(sa).isDirectory()) walk(sa, sb);
      else if (!sameFile(sa, sb)) { fs.copyFileSync(sa, sb); changed = true; }
    }
  };
  walk(src, EXT_DIR);
  return { dir: EXT_DIR, version, changed };
}

function browsers() {
  if (!isMac) return [];
  return [['Arc', 'Arc.app', 'arc://extensions'], ['Dia', 'Dia.app', 'chrome://extensions'], ['Chrome', 'Google Chrome.app', 'chrome://extensions'], ['Brave', 'Brave Browser.app', 'brave://extensions']]
    .filter(([, app]) => fs.existsSync(path.join('/Applications', app)) || fs.existsSync(path.join(HOME, 'Applications', app)))
    .map(([name, app, url]) => ({ name, app: app.replace(/\.app$/, ''), url }));
}

module.exports = { DATA, EXT_DIR, resources, readState, writeState, aeInstalls, aeRunning, installAE, installWithAdmin, scriptingPref, enableScriptingPref, syncExtension, browsers, isMac };
