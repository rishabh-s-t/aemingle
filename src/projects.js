// Ripple projects: a project is a folder holding a project.json and one HTML file per frame
// (captures and crops). Projects can be exported as a single .ripple file and imported back.
const fs = require('fs');
const path = require('path');
const { aeHome } = require('./exporter');
const { frameInfo, setFrameAttrs } = require('./patch');

const root = () => path.join(aeHome(), 'projects');
const stateFile = () => path.join(root(), 'state.json');
const id = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const GAP = 160;

function ensureRoot() { fs.mkdirSync(root(), { recursive: true }); }
function readJSON(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } }
function dirOf(pid) { return path.join(root(), pid); }

function save(p) {
  p.updated = Date.now();
  fs.writeFileSync(path.join(dirOf(p.id), 'project.json'), JSON.stringify(p, null, 1));
  return p;
}
function load(pid) {
  const p = readJSON(path.join(dirOf(pid), 'project.json'), null);
  if (p) p.frames = (p.frames || []).filter(f => fs.existsSync(path.join(dirOf(pid), f.file)));
  return p;
}
function list() {
  ensureRoot();
  return fs.readdirSync(root()).filter(n => !n.startsWith('.') && fs.existsSync(path.join(root(), n, 'project.json')))
    .map(n => load(n)).filter(Boolean)
    .map(p => ({ id: p.id, name: p.name, updated: p.updated, frames: p.frames.length }))
    .sort((a, b) => b.updated - a.updated);
}
function create(name) {
  ensureRoot();
  const p = { id: id('p'), name: name || 'Untitled', created: Date.now(), updated: Date.now(), frames: [], active: null };
  fs.mkdirSync(dirOf(p.id), { recursive: true });
  return save(p);
}
function rename(pid, name) { const p = load(pid); if (!p) return null; p.name = name || p.name; return save(p); }
function remove(pid) {
  // kept in a hidden trash folder, never deleted outright
  const trash = path.join(root(), '.trash');
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(dirOf(pid), path.join(trash, pid + '-' + Date.now()));
}
function duplicate(pid) {
  const p = load(pid); if (!p) return null;
  const q = Object.assign({}, p, { id: id('p'), name: p.name + ' copy', created: Date.now(), frames: [] });
  fs.mkdirSync(dirOf(q.id), { recursive: true });
  save(q);
  for (const f of p.frames) addFrame(q, readFrame(p, f), Object.assign({}, f, { keepPos: true }), { newUid: true });
  return load(q.id);
}

function readFrame(p, f) { return fs.readFileSync(path.join(dirOf(p.id), f.file), 'utf8'); }

// to the right of everything already on the canvas
function nextSpot(p) {
  let x = 0;
  for (const f of p.frames) x = Math.max(x, (f.x || 0) + (f.w || 1920) + GAP);
  return { x, y: 0 };
}

function addFrame(p, html, meta = {}, opts = {}) {
  const fid = id('f');
  if (opts.newUid) html = setFrameAttrs(html, { 'data-ae-uid': 'f' + Math.random().toString(36).slice(2, 10) });
  const fi = frameInfo(html) || {};
  const spot = meta.keepPos || (meta.x !== undefined && meta.y !== undefined) ? { x: meta.x || 0, y: meta.y || 0 } : nextSpot(p);
  const f = { id: fid, file: fid + '.html', name: meta.name || fi.name || 'frame', kind: meta.kind || 'page', origin: meta.origin || null,
    x: Math.round(spot.x), y: Math.round(spot.y), w: meta.w || fi.width || 1920, h: meta.h || fi.height || 1080, created: Date.now() };
  fs.writeFileSync(path.join(dirOf(p.id), f.file), html);
  p.frames.push(f);
  p.active = fid;
  save(p);
  return f;
}
function updateFrame(p, fid, patch) {
  const f = p.frames.find(x => x.id === fid); if (!f) return null;
  for (const k of ['name', 'x', 'y', 'w', 'h']) if (patch[k] !== undefined && patch[k] !== null) f[k] = k === 'name' ? String(patch[k]) : Math.round(patch[k]);
  save(p);
  return f;
}
function removeFrame(p, fid) {
  const i = p.frames.findIndex(x => x.id === fid); if (i < 0) return null;
  const [f] = p.frames.splice(i, 1);
  const trash = path.join(dirOf(p.id), '.trash');
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(path.join(dirOf(p.id), f.file), path.join(trash, f.file));
  fs.writeFileSync(path.join(trash, f.id + '.json'), JSON.stringify(Object.assign({ index: i }, f)));
  if (p.active === fid) p.active = p.frames.length ? p.frames[Math.max(0, i - 1)].id : null;
  save(p);
  return f;
}
function restoreFrame(p, fid) {
  const trash = path.join(dirOf(p.id), '.trash');
  const meta = readJSON(path.join(trash, fid + '.json'), null);
  if (!meta || !fs.existsSync(path.join(trash, meta.file))) return null;
  fs.renameSync(path.join(trash, meta.file), path.join(dirOf(p.id), meta.file));
  fs.rmSync(path.join(trash, fid + '.json'));
  const idx = meta.index; delete meta.index;
  p.frames.splice(Math.min(idx, p.frames.length), 0, meta);
  p.active = fid;
  save(p);
  return meta;
}

// ---------- .ripple files ----------
function exportFile(pid) {
  const p = load(pid); if (!p) return null;
  return JSON.stringify({ format: 'ripple-project', version: 1, name: p.name, exported: new Date().toISOString(),
    frames: p.frames.map(f => Object.assign({}, f, { html: readFrame(p, f) })) });
}
function importFile(text) {
  const j = JSON.parse(text);
  if (j.format !== 'ripple-project' || !Array.isArray(j.frames)) throw new Error('This isn’t a Ripple project file.');
  const names = new Set(list().map(x => x.name));
  let name = j.name || 'Imported';
  if (names.has(name)) { let n = 2; while (names.has(`${name} ${n}`)) n++; name = `${name} ${n}`; }
  const p = create(name);
  for (const f of j.frames) addFrame(p, f.html, Object.assign({}, f, { keepPos: true }));
  p.active = p.frames.length ? p.frames[0].id : null;
  return save(p);
}

// ---------- last open ----------
function lastOpen() { return readJSON(stateFile(), {}).last || null; }
function setLastOpen(pid) { ensureRoot(); fs.writeFileSync(stateFile(), JSON.stringify({ last: pid })); }

// captures from before projects existed become one project, once
function migrateCaptures() {
  ensureRoot();
  if (list().length) return null;
  const capDir = path.join(aeHome(), 'captures');
  if (!fs.existsSync(capDir)) return null;
  const files = fs.readdirSync(capDir).filter(n => /\.html$/.test(n))
    .map(n => ({ n, t: fs.statSync(path.join(capDir, n)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 20).reverse();
  if (!files.length) return null;
  const p = create('Earlier captures');
  for (const { n } of files) {
    const html = fs.readFileSync(path.join(capDir, n), 'utf8');
    const m = /<meta name="ripple-origin" content="([^"]*)"/.exec(html.slice(0, 4000));
    addFrame(p, html, { origin: m ? m[1] : null });
  }
  return p;
}

module.exports = { root, dirOf, list, create, load, save, rename, remove, duplicate, addFrame, updateFrame, removeFrame, restoreFrame, readFrame, exportFile, importFile, lastOpen, setLastOpen, migrateCaptures, nextSpot };
