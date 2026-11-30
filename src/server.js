// Local server for the layers panel: serves the app and the current page, saves tags,
// receives captures from the browser extension, runs exports.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');
const { patchHtml, structureEdit } = require('./patch');
const { exportPage, aeHome } = require('./exporter');

const APP_DIR = path.join(__dirname, '..', 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.avif': 'image/avif' };

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-store' }, CORS));
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, buf, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream'));
}
function inside(dir, file) { const r = path.relative(dir, file); return r && !r.startsWith('..') && !path.isAbsolute(r); }
function readBody(req, max = 200e6) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { bad(new Error('Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { bad(e); } });
  });
}
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'capture';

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
  // works for any AE version: find it by bundle id
  exec(`osascript -e 'tell application id "com.adobe.AfterEffects" to activate'`, err => {
    if (err) exec(`open -b com.adobe.AfterEffects`, () => {});
  });
}

function start(pageFile, port = 4777, hooks = {}) {
  const capturesDir = path.join(aeHome(), 'captures');
  fs.mkdirSync(path.join(aeHome(), 'inbox'), { recursive: true });
  fs.mkdirSync(capturesDir, { recursive: true });
  cleanup();

  // the page being edited can change: a new capture or the Captures menu switches it
  const cur = { page: null, version: 0, origin: null, undo: [], redo: [] };
  function openPage(file, origin) {
    const p = path.resolve(file);
    if (!fs.existsSync(p)) throw new Error('No such file: ' + p);
    cur.page = p; cur.origin = origin || null; cur.version++; cur.undo = []; cur.redo = [];
  }
  if (pageFile) openPage(pageFile);
  const backupOf = p => p.replace(/\.html?$/i, '') + '.ripple-backup.html';
  let busy = false;

  // every write to the page goes through here, so ⌘Z / ⇧⌘Z in the panel can step through them
  const write = (html, label) => {
    const before = fs.readFileSync(cur.page, 'utf8');
    if (html === before) return false;
    const backup = backupOf(cur.page);
    if (!fs.existsSync(backup) && !inside(capturesDir, cur.page)) fs.writeFileSync(backup, before);
    cur.undo.push({ html: before, label }); if (cur.undo.length > 200) cur.undo.shift();
    cur.redo.length = 0;
    fs.writeFileSync(cur.page, html);
    return true;
  };
  const hist = () => ({ canUndo: cur.undo.length > 0, canRedo: cur.redo.length > 0 });
  const needPage = res => { if (!cur.page) { send(res, 409, { ok: false, error: 'No page open. Capture one with the Ripple Capture button in your browser.' }); return true; } return false; };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    if (req.method === 'OPTIONS') return send(res, 204, '');
    try {
      if (p === '/' || p === '/index.html') return serveFile(res, path.join(APP_DIR, 'index.html'));
      if (p === '/setup' || p === '/setup.html') return serveFile(res, path.join(APP_DIR, 'setup.html'));
      if (p.startsWith('/app/')) { const f = path.join(APP_DIR, p.slice(5)); return inside(APP_DIR, f) ? serveFile(res, f) : send(res, 403, 'no', 'text/plain'); }
      if (p.startsWith('/page/')) {
        if (!cur.page) return send(res, 404, 'No page', 'text/plain');
        const dir = path.dirname(cur.page), f = path.join(dir, p.slice(6));
        return inside(dir, f) ? serveFile(res, f) : send(res, 403, 'no', 'text/plain');
      }

      if (p === '/api/ping') {
        const ext = url.searchParams.get('ext');
        if (ext && hooks.onExtension) hooks.onExtension(ext);
        return send(res, 200, { ok: true, app: 'ripple-ae', version: 2, desktop: !!hooks.desktop });
      }
      if (p === '/api/setup') {
        if (!hooks.setup) return send(res, 404, { ok: false });
        if (req.method === 'POST') { const { action } = await readBody(req); return send(res, 200, await hooks.setup.run(action)); }
        return send(res, 200, await hooks.setup.status());
      }
      if (p === '/api/info') {
        let ae;
        try { const hb = JSON.parse(fs.readFileSync(path.join(aeHome(), 'ae-heartbeat.json'), 'utf8')); ae = { connected: Date.now() - hb.t < 6000, auto: hb.auto, saved: hb.saved !== false }; } catch (e) { ae = { connected: false }; }
        const name = cur.page ? path.basename(cur.page) : null;
        return send(res, 200, Object.assign({ page: name, pageUrl: name ? '/page/' + encodeURIComponent(name) : null, file: cur.page, version: cur.version, origin: cur.origin,
          isCapture: !!(cur.page && inside(capturesDir, cur.page)), inbox: path.join(aeHome(), 'inbox'), ae, busy }, hist()));
      }
      if (p === '/api/jobs') return send(res, 200, jobStates());

      if (p === '/api/captures') {
        const list = fs.readdirSync(capturesDir).filter(n => /\.html$/.test(n)).map(n => {
          const f = path.join(capturesDir, n);
          let origin = null;
          try { const m = /<meta name="ripple-origin" content="([^"]*)"/.exec(fs.readFileSync(f, 'utf8').slice(0, 4000)); origin = m && m[1]; } catch (e) {}
          return { file: n, mtime: fs.statSync(f).mtimeMs, origin, current: cur.page === f };
        }).sort((a, b) => b.mtime - a.mtime);
        return send(res, 200, { list, dir: capturesDir });
      }
      if (p === '/api/open' && req.method === 'POST') {
        const { file } = await readBody(req);
        const f = path.join(capturesDir, path.basename(file || ''));
        if (!fs.existsSync(f)) return send(res, 404, { ok: false, error: 'Capture not found' });
        openPage(f);
        return send(res, 200, { ok: true, version: cur.version });
      }

      // from the Ripple Capture browser extension
      if (p === '/api/capture' && req.method === 'POST') {
        const { html, title, url: pageUrl, mode } = await readBody(req);
        if (!html || !/<html/i.test(html)) return send(res, 400, { ok: false, error: 'No HTML in capture' });
        let host = 'page';
        try { host = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch (e) {}
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        const name = `${slug(host)}-${slug(title).slice(0, 28)}-${stamp}.html`;
        const f = path.join(capturesDir, name);
        fs.writeFileSync(f, html);
        openPage(f, pageUrl);
        if (hooks.onCapture) hooks.onCapture(f);
        return send(res, 200, { ok: true, file: name, version: cur.version, panel: `http://localhost:${port}/`, mode, desktop: !!hooks.desktop });
      }

      if (p === '/api/focus-ae' && req.method === 'POST') { focusAfterEffects(); return send(res, 200, { ok: true }); }
      if (p === '/api/reveal' && req.method === 'POST') { if (hooks.reveal && cur.page) hooks.reveal(cur.page); return send(res, 200, { ok: true }); }

      if (p === '/api/save' && req.method === 'POST') {
        if (needPage(res)) return;
        const { edits, label } = await readBody(req);
        const src = fs.readFileSync(cur.page, 'utf8');
        const { html, errors } = patchHtml(src, edits || []);
        write(html, label || 'Edit tags');
        return send(res, 200, Object.assign({ ok: !errors.length, errors }, hist()));
      }

      if (p === '/api/structure' && req.method === 'POST') {
        if (needPage(res)) return;
        const { op, paths } = await readBody(req);
        if (!['delete', 'duplicate'].includes(op)) return send(res, 400, { ok: false, error: 'bad op' });
        const r = structureEdit(fs.readFileSync(cur.page, 'utf8'), op, paths || []);
        write(r.html, op === 'delete' ? 'Delete' : 'Duplicate');
        return send(res, 200, Object.assign({ ok: !r.errors.length, errors: r.errors, created: r.created }, hist()));
      }

      if (p === '/api/history' && req.method === 'POST') {
        if (needPage(res)) return;
        const { op } = await readBody(req);
        const from = op === 'redo' ? cur.redo : cur.undo, to = op === 'redo' ? cur.undo : cur.redo;
        if (!from.length) return send(res, 200, Object.assign({ ok: false, empty: true }, hist()));
        const step = from.pop();
        to.push({ html: fs.readFileSync(cur.page, 'utf8'), label: step.label });
        fs.writeFileSync(cur.page, step.html);
        return send(res, 200, Object.assign({ ok: true, label: step.label }, hist()));
      }

      if (p === '/api/export' && req.method === 'POST') {
        if (needPage(res)) return;
        if (busy) return send(res, 409, { ok: false, error: 'An export is already running.' });
        const { action, paths, alpha } = await readBody(req);
        busy = true;
        try {
          const r = await exportPage(cur.page, action, paths || [], { alpha: !!alpha });
          return send(res, 200, { ok: true, id: r.job.id, summary: r.summary, warnings: r.warnings });
        } finally { busy = false; }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { ok: false, error: e.message });
    }
  });
  return new Promise((ok, bad) => { server.on('error', bad); server.listen(port, '127.0.0.1', () => ok(server)); });
}

module.exports = { start, focusAfterEffects };
