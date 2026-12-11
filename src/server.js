// Local server for the Ripple window: serves the app and the open project's frames, saves tags,
// receives captures from the browser extension, manages projects/frames/crops, runs exports.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');
const { patchHtml, structureEdit, makeCrop, setFrameAttrs, setText, pasteHtml } = require('./patch');
const { exportPage, aeHome } = require('./exporter');
const P = require('./projects');

const APP_DIR = path.join(__dirname, '..', 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.avif': 'image/avif' };

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
function send(res, code, body, type = 'application/json', extra = {}) {
  res.writeHead(code, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-store' }, CORS, extra));
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, buf, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream'));
}
function inside(dir, file) { const r = path.relative(dir, file); return r && !r.startsWith('..') && !path.isAbsolute(r); }
function readBody(req, max = 400e6) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { bad(new Error('Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { bad(e); } });
  });
}
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

function jobStates() {
  const inbox = path.join(aeHome(), 'inbox');
  if (!fs.existsSync(inbox)) return {};
  const out = {};
  for (const n of fs.readdirSync(inbox)) {
    const m = /^(job|done|failed)-(.+)$/.exec(n);
    if (!m) continue;
    let error = null, log = null;
    if (m[1] === 'failed') { try { error = fs.readFileSync(path.join(inbox, n, 'error.txt'), 'utf8'); } catch (e) {} }
    if (m[1] === 'done') { try { log = fs.readFileSync(path.join(inbox, n, 'result.txt'), 'utf8'); } catch (e) {} }
    out[m[2]] = { state: m[1] === 'job' ? 'waiting' : m[1], error, log };
  }
  return out;
}

function cleanup() {
  const inbox = path.join(aeHome(), 'inbox');
  if (!fs.existsSync(inbox)) return;
  for (const n of fs.readdirSync(inbox)) {
    const full = path.join(inbox, n);
    try {
      const old = Date.now() - fs.statSync(full).mtimeMs > 24 * 3600e3;
      if (/^(done|failed|tmp)-/.test(n) && old) fs.rmSync(full, { recursive: true, force: true });
    } catch (e) {}
  }
}

function focusAfterEffects() {
  if (process.platform !== 'darwin') return;
  exec(`osascript -e 'tell application id "com.adobe.AfterEffects" to activate'`, err => {
    if (err) exec(`open -b com.adobe.AfterEffects`, () => {});
  });
}

function start(pageFile, port = 4777, hooks = {}) {
  fs.mkdirSync(path.join(aeHome(), 'inbox'), { recursive: true });
  cleanup();
  P.migrateCaptures();

  // the open project; version goes up whenever its frames change or another project opens
  const cur = { project: null, version: 0, hist: new Map() };
  const histOf = fid => { if (!cur.hist.has(fid)) cur.hist.set(fid, { undo: [], redo: [] }); return cur.hist.get(fid); };
  const bump = () => { cur.version++; };
  function openProject(pid) {
    const p = P.load(pid);
    if (!p) return null;
    cur.project = p; cur.hist = new Map(); bump();
    P.setLastOpen(p.id);
    return p;
  }
  const last = P.lastOpen();
  if (!(last && openProject(last))) { const l = P.list(); if (l.length) openProject(l[0].id); }
  if (pageFile) {
    if (!cur.project) openProject(P.create(path.basename(pageFile).replace(/\.html?$/i, '')).id);
    P.addFrame(cur.project, fs.readFileSync(pageFile, 'utf8'), {}); bump();
  }
  const ensureProject = name => cur.project || openProject(P.create(name || 'Untitled').id);
  const frameOf = fid => cur.project && cur.project.frames.find(f => f.id === (fid || cur.project.active));
  const fileOf = f => path.join(P.dirOf(cur.project.id), f.file);
  let busy = false;

  // every write to a frame goes through here, so ⌘Z / ⇧⌘Z can step through them
  function write(f, html, label) {
    const before = fs.readFileSync(fileOf(f), 'utf8');
    if (html === before) return false;
    const h = histOf(f.id);
    h.undo.push({ html: before, label }); if (h.undo.length > 200) h.undo.shift();
    h.redo.length = 0;
    fs.writeFileSync(fileOf(f), html);
    cur.project.updated = Date.now();
    return true;
  }
  const hist = f => { const h = f ? histOf(f.id) : { undo: [], redo: [] }; return { canUndo: h.undo.length > 0, canRedo: h.redo.length > 0 }; };

  function projectInfo() {
    const p = cur.project;
    if (!p) return null;
    return { id: p.id, name: p.name, active: p.active, frames: p.frames.map(f => Object.assign({}, f, { url: `/f/${p.id}/${f.file}` })) };
  }

  // used by the app (Finder double-click on a .ripple, the example page)
  const api = {
    importProject(text) { const p = P.importFile(text); openProject(p.id); return p; },
    addFrameFromFile(file, meta = {}) { const p = ensureProject(meta.projectName || 'Untitled'); const f = P.addFrame(p, fs.readFileSync(file, 'utf8'), meta); bump(); return f; },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    if (req.method === 'OPTIONS') return send(res, 204, '');
    try {
      if (p === '/' || p === '/index.html') return serveFile(res, path.join(APP_DIR, 'index.html'));
      if (p === '/setup' || p === '/setup.html') return serveFile(res, path.join(APP_DIR, 'setup.html'));
      if (p.startsWith('/app/')) { const f = path.join(APP_DIR, p.slice(5)); return inside(APP_DIR, f) ? serveFile(res, f) : send(res, 403, 'no', 'text/plain'); }
      if (p.startsWith('/f/')) {
        const [, , pid, ...rest] = p.split('/');
        const dir = P.dirOf(pid), f = path.join(dir, rest.join('/'));
        return inside(dir, f) ? serveFile(res, f) : send(res, 403, 'no', 'text/plain');
      }

      if (p === '/api/ping') {
        const ext = url.searchParams.get('ext');
        if (ext && hooks.onExtension) hooks.onExtension(ext);
        return send(res, 200, { ok: true, app: 'ripple-ae', version: 3, desktop: !!hooks.desktop });
      }
      if (p === '/api/setup') {
        if (!hooks.setup) return send(res, 404, { ok: false });
        if (req.method === 'POST') { const { action } = await readBody(req); return send(res, 200, await hooks.setup.run(action)); }
        return send(res, 200, await hooks.setup.status());
      }
      if (p === '/api/info') {
        let ae;
        try { const hb = JSON.parse(fs.readFileSync(path.join(aeHome(), 'ae-heartbeat.json'), 'utf8')); ae = { connected: Date.now() - hb.t < 6000, auto: hb.auto, saved: hb.saved !== false }; } catch (e) { ae = { connected: false }; }
        return send(res, 200, Object.assign({ version: cur.version, project: projectInfo(), ae, busy }, hist(frameOf())));
      }
      if (p === '/api/jobs') return send(res, 200, jobStates());

      // ---------- projects ----------
      if (p === '/api/projects') return send(res, 200, { list: P.list().map(x => Object.assign(x, { current: !!(cur.project && cur.project.id === x.id) })) });
      if (p === '/api/projects/export') {
        const pid = url.searchParams.get('id') || (cur.project && cur.project.id);
        const text = P.exportFile(pid);
        if (!text) return send(res, 404, 'No project', 'text/plain');
        const name = (P.load(pid).name || 'project').replace(/[\/\\:*?"<>|]+/g, '-');
        return send(res, 200, text, 'application/json', { 'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}.ripple"; filename*=UTF-8''${encodeURIComponent(name)}.ripple` });
      }
      if (p.startsWith('/api/projects/') && req.method === 'POST') {
        const op = p.split('/')[3];
        const b = await readBody(req);
        if (op === 'new') { const q = P.create(b.name || 'Untitled'); openProject(q.id); return send(res, 200, { ok: true, id: q.id }); }
        if (op === 'open') return send(res, openProject(b.id) ? 200 : 404, { ok: !!cur.project });
        if (op === 'rename') { P.rename(b.id || cur.project.id, b.name); if (cur.project && (b.id || cur.project.id) === cur.project.id) cur.project.name = b.name; bump(); return send(res, 200, { ok: true }); }
        if (op === 'duplicate') { const q = P.duplicate(b.id || cur.project.id); openProject(q.id); return send(res, 200, { ok: true, id: q.id }); }
        if (op === 'delete') {
          const pid = b.id || cur.project.id;
          P.remove(pid);
          if (cur.project && cur.project.id === pid) { cur.project = null; const l = P.list(); if (l.length) openProject(l[0].id); else bump(); }
          return send(res, 200, { ok: true });
        }
        if (op === 'import') { const q = api.importProject(b.content); return send(res, 200, { ok: true, id: q.id, name: q.name }); }
        return send(res, 400, { ok: false, error: 'bad op' });
      }

      // ---------- frames ----------
      if (p.startsWith('/api/frames/') && req.method === 'POST') {
        const op = p.split('/')[3];
        const b = await readBody(req);
        if (!cur.project) return send(res, 409, { ok: false, error: 'No project open' });
        const pr = cur.project;
        if (op === 'activate') { if (frameOf(b.frame)) { pr.active = b.frame; P.save(pr); } return send(res, 200, Object.assign({ ok: true }, hist(frameOf(b.frame)))); }
        if (op === 'update') {
          const f = P.updateFrame(pr, b.frame, b);
          if (f && b.name) write(f, setFrameAttrs(fs.readFileSync(fileOf(f), 'utf8'), { 'data-ae-frame': slug(b.name) || 'frame' }), 'Rename frame');
          if (b.name) bump();
          return send(res, 200, { ok: !!f });
        }
        if (op === 'crop') {
          const src = frameOf(b.frame);
          if (!src) return send(res, 404, { ok: false, error: 'Frame not found' });
          const html = makeCrop(fs.readFileSync(fileOf(src), 'utf8'), b.path, { name: slug(b.name) || 'crop', width: b.w, height: b.h, viewport: b.vw });
          const pos = b.x !== undefined && b.y !== undefined ? { x: b.x, y: b.y } : P.nextSpot(pr);
          const f = P.addFrame(pr, html, { name: slug(b.name) || 'crop', kind: 'crop', origin: src.origin, x: pos.x, y: pos.y, w: b.w, h: b.h });
          bump();
          return send(res, 200, { ok: true, frame: f.id });
        }
        if (op === 'duplicate') {
          const src = frameOf(b.frame);
          const f = P.addFrame(pr, fs.readFileSync(fileOf(src), 'utf8'), { name: src.name + '-copy', kind: src.kind, origin: src.origin, x: src.x, y: src.y + src.h + 160, w: src.w, h: src.h }, { newUid: true });
          write(f, setFrameAttrs(fs.readFileSync(fileOf(f), 'utf8'), { 'data-ae-frame': slug(f.name) }), 'Rename frame');
          bump();
          return send(res, 200, { ok: true, frame: f.id });
        }
        if (op === 'delete') { const f = P.removeFrame(pr, b.frame); bump(); return send(res, 200, { ok: !!f }); }
        if (op === 'restore') { const f = P.restoreFrame(pr, b.frame); bump(); return send(res, 200, { ok: !!f }); }
        return send(res, 400, { ok: false, error: 'bad op' });
      }

      // from the Ripple Capture browser extension: a new frame in the open project
      if (p === '/api/capture' && req.method === 'POST') {
        const { html, title, url: pageUrl, mode } = await readBody(req);
        if (!html || !/<html/i.test(html)) return send(res, 400, { ok: false, error: 'No HTML in capture' });
        let host = 'page';
        try { host = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch (e) {}
        const pr = ensureProject(title || host);
        const f = P.addFrame(pr, html, { origin: pageUrl });
        bump();
        if (hooks.onCapture) hooks.onCapture(f);
        return send(res, 200, { ok: true, file: f.file, project: pr.name, version: cur.version, panel: `http://localhost:${port}/`, mode, desktop: !!hooks.desktop });
      }

      if (p === '/api/focus-ae' && req.method === 'POST') { focusAfterEffects(); return send(res, 200, { ok: true }); }

      // ---------- editing a frame ----------
      if (['/api/save', '/api/structure', '/api/history', '/api/export'].includes(p) && req.method === 'POST') {
        const b = await readBody(req);
        const f = frameOf(b.frame);
        if (!f) return send(res, 409, { ok: false, error: 'No frame open. Capture a page with the Ripple Capture button in your browser.' });
        if (p === '/api/save') {
          const { html, errors } = patchHtml(fs.readFileSync(fileOf(f), 'utf8'), b.edits || []);
          write(f, html, b.label || 'Edit tags');
          return send(res, 200, Object.assign({ ok: !errors.length, errors }, hist(f)));
        }
        if (p === '/api/structure') {
          const src = fs.readFileSync(fileOf(f), 'utf8');
          if (b.op === 'text') {
            const r = setText(src, b.path || [], b.text == null ? '' : b.text);
            if (r.error) return send(res, 200, Object.assign({ ok: false, errors: [r.error] }, hist(f)));
            write(f, r.html, 'Edit text');
            return send(res, 200, Object.assign({ ok: true, errors: [] }, hist(f)));
          }
          if (b.op === 'paste') {
            const r = pasteHtml(src, b.path, [].concat(b.html || []));
            if (r.created.length) write(f, r.html, 'Paste');
            return send(res, 200, Object.assign({ ok: !r.errors.length, errors: r.errors, created: r.created }, hist(f)));
          }
          if (!['delete', 'duplicate'].includes(b.op)) return send(res, 400, { ok: false, error: 'bad op' });
          const r = structureEdit(src, b.op, b.paths || [], b.styles);
          write(f, r.html, b.op === 'delete' ? 'Delete' : 'Duplicate');
          return send(res, 200, Object.assign({ ok: !r.errors.length, errors: r.errors, created: r.created }, hist(f)));
        }
        if (p === '/api/history') {
          const h = histOf(f.id);
          const from = b.op === 'redo' ? h.redo : h.undo, to = b.op === 'redo' ? h.undo : h.redo;
          if (!from.length) return send(res, 200, Object.assign({ ok: false, empty: true }, hist(f)));
          const step = from.pop();
          to.push({ html: fs.readFileSync(fileOf(f), 'utf8'), label: step.label });
          fs.writeFileSync(fileOf(f), step.html);
          return send(res, 200, Object.assign({ ok: true, label: step.label }, hist(f)));
        }
        if (busy) return send(res, 409, { ok: false, error: 'An export is already running.' });
        busy = true;
        try {
          const r = await exportPage(fileOf(f), b.action, b.paths || [], { alpha: !!b.alpha });
          return send(res, 200, { ok: true, id: r.job.id, summary: r.summary, warnings: r.warnings });
        } finally { busy = false; }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { ok: false, error: e.message });
    }
  });
  server.ripple = api;
  return new Promise((ok, bad) => { server.on('error', bad); server.listen(port, '127.0.0.1', () => ok(server)); });
}

module.exports = { start, focusAfterEffects };
