// Self-update from GitHub Releases: checks quietly, downloads in the background, and swaps the app
// when you restart it (or when Ripple quits). Works without Apple signing because files Ripple
// downloads itself aren't quarantined by macOS.
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');

const REPO = 'rishabh-s-t/aemingle';
const ASSET = 'Ripple-mac.zip';

function get(url, opts = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: Object.assign({ 'User-Agent': 'Ripple-Updater', Accept: 'application/vnd.github+json' }, opts.headers || {}) }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve(get(res.headers.location, opts)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      if (opts.file) { const out = fs.createWriteStream(opts.file); res.pipe(out); out.on('finish', () => out.close(() => resolve(opts.file))); out.on('error', reject); return; }
      let b = ''; res.setEncoding('utf8'); res.on('data', c => b += c); res.on('end', () => resolve(b));
    }).on('error', reject);
  });
}
const newer = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); } return false; };

function createUpdater({ app, onState }) {
  const state = { status: 'idle', version: null, staged: null, error: null };
  const set = patch => { Object.assign(state, patch); if (onState) onState(state); };
  const appBundle = () => { const exe = app.getPath('exe'); const i = exe.indexOf('.app/'); return i > 0 ? exe.slice(0, i + 4) : null; };

  async function check() {
    if (!app.isPackaged || process.platform !== 'darwin' || !appBundle()) return state;
    if (state.status === 'downloading' || state.status === 'ready') return state;
    try {
      set({ status: 'checking', error: null });
      const rel = JSON.parse(await get(`https://api.github.com/repos/${REPO}/releases/latest`));
      const v = String(rel.tag_name || '').replace(/^v/, '');
      const asset = (rel.assets || []).find(a => a.name === ASSET);
      if (!v || !asset || !newer(v, app.getVersion())) { set({ status: 'current' }); return state; }
      set({ status: 'downloading', version: v });
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-update-'));
      const zip = await get(asset.browser_download_url, { file: path.join(tmp, ASSET), headers: { Accept: 'application/octet-stream' } });
      await new Promise((ok, bad) => execFile('ditto', ['-x', '-k', zip, tmp], e => e ? bad(e) : ok()));
      const staged = path.join(tmp, 'Ripple.app');
      if (!fs.existsSync(staged)) throw new Error('Update has no Ripple.app');
      set({ status: 'ready', staged });
    } catch (e) { set({ status: 'error', error: e.message }); }
    return state;
  }

  // swap the bundle after Ripple exits, then (optionally) open the new one
  function install(relaunch) {
    if (state.status !== 'ready') return false;
    const target = appBundle();
    const q = s => "'" + s.replace(/'/g, "'\\''") + "'";
    const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done
rm -rf ${q(target + '.old')}; mv ${q(target)} ${q(target + '.old')} && mv ${q(state.staged)} ${q(target)} && rm -rf ${q(target + '.old')} || mv ${q(target + '.old')} ${q(target)}
${relaunch ? `open ${q(target)}` : ''}`;
    spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
    state.status = 'installing';
    return true;
  }

  return { state, check, install };
}

module.exports = { createUpdater };
