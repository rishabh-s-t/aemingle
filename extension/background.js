// Ripple Capture background worker: injects the capture script, gathers the page's stylesheets and
// fonts (which the page itself isn't allowed to read across sites), and sends the result to the Ripple AE app.

const VERSION = chrome.runtime.getManifest().version;
const ping = port => fetch(`http://localhost:${port}/api/ping?ext=${VERSION}`, { cache: 'no-store' }).then(r => r.json()).then(j => j.app === 'ripple-ae').catch(() => false);

// Ripple not running? Open it through its ripple-ae:// link (the browser asks once whether to allow it).
async function ensureApp(port) {
  if (await ping(port)) return true;
  const tab = await chrome.tabs.create({ url: 'ripple-ae://wake', active: true }).catch(() => null);
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await new Promise(r => setTimeout(r, 500)); ok = await ping(port); }
  if (tab) chrome.tabs.remove(tab.id).catch(() => {});
  return ok;
}

// tell Ripple the extension is here (its setup screen turns green)
const hello = () => chrome.storage.local.get({ port: 4777 }).then(s => ping(s.port));
chrome.runtime.onInstalled.addListener(hello);
chrome.runtime.onStartup.addListener(hello);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'ripple-begin') { begin(msg); return; }
  if (msg.type === 'ripple-captured') {
    finish(msg.payload, msg.port || 4777, sender.tab).then(reply, e => reply({ ok: false, error: e.message }));
    return true;      // reply asynchronously
  }
});

chrome.commands.onCommand.addListener(async cmd => {
  if (cmd !== 'pick') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await chrome.storage.local.get({ port: 4777, autotag: true });
  if (tab) begin({ tabId: tab.id, mode: 'element', autotag: s.autotag, port: s.port });
});

async function begin(msg) {
  try {
    {
      badge('…', '#3d6df0');
      if (!(await ensureApp(msg.port || 4777))) { badge('!', '#e5484d'); notify('Ripple didn’t open', 'Open Ripple from Applications, then capture again.'); return; }
      await chrome.tabs.update(msg.tabId, { active: true });
    }
    await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, files: ['capture.js'] });
    await chrome.tabs.sendMessage(msg.tabId, { type: 'ripple-start', mode: msg.mode, size: msg.size, autotag: msg.autotag, port: msg.port });
    badge('…', '#3d6df0');
  } catch (e) {
    notify('Couldn’t capture this tab', e.message);
  }
}

function badge(text, color) {
  chrome.action.setBadgeText({ text });
  if (color) chrome.action.setBadgeBackgroundColor({ color });
  if (text) setTimeout(() => chrome.action.setBadgeText({ text: '' }), text === '…' ? 60000 : 4000);
}
function notify(title, message) {
  try { chrome.notifications.create({ type: 'basic', iconUrl: 'icon128.png', title, message: message || '' }); } catch (e) {}
}

const URL_RE = /url\(\s*(['"]?)([^'")]+?)\1\s*\)/g;
function absolutize(css, base) {
  return css.replace(URL_RE, (m, q, u) => {
    if (/^(data:|#|blob:)/i.test(u)) return m;
    try { return `url("${new URL(u, base).href}")`; } catch (e) { return m; }
  });
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const FONT_MIME = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject' };

// fonts are inlined: a saved page can't load a site's fonts from a different origin
async function inlineFonts(css, state) {
  const blocks = css.match(/@font-face\s*{[^}]*}/g) || [];
  for (const block of blocks) {
    const urls = [...block.matchAll(URL_RE)].map(m => m[2]).filter(u => !/^data:/i.test(u));
    let nb = block;
    for (const u of urls) {
      if (state.bytes > 30e6) break;
      if (!state.cache[u]) {
        try {
          const r = await fetch(u, { credentials: 'include' });
          if (!r.ok) throw new Error(r.status);
          const buf = await r.arrayBuffer();
          state.bytes += buf.byteLength;
          const ext = (u.split('?')[0].split('.').pop() || '').toLowerCase();
          state.cache[u] = `data:${FONT_MIME[ext] || r.headers.get('content-type') || 'font/woff2'};base64,${toBase64(buf)}`;
        } catch (e) { state.cache[u] = null; }
      }
      if (state.cache[u]) nb = nb.split(u).join(state.cache[u]);
    }
    if (nb !== block) css = css.split(block).join(nb);
  }
  return css;
}

async function finish(p, port, tab) {
  badge('…', '#3d6df0');
  const fonts = { bytes: 0, cache: {} };
  const parts = [];
  for (const s of p.sheets) {
    let text = s.text;
    if (text == null && s.href) {
      try { const r = await fetch(s.href, { credentials: 'include' }); text = r.ok ? await r.text() : null; } catch (e) { text = null; }
      if (text == null) { parts.push(`<link rel="stylesheet" href="${s.href}">`); continue; }
    }
    if (text == null) continue;
    text = absolutize(text, s.base);
    text = await inlineFonts(text, fonts);
    text = text.replace(/<\/style/gi, '<\\/style');
    parts.push(`<style data-ripple-sheet${s.media ? ` media="${s.media.replace(/"/g, '&quot;')}"` : ''}>\n${text}\n</style>`);
  }
  const html = p.html.replace('<!--RIPPLE-STYLES-->', parts.join('\n'));
  let res;
  try {
    const r = await fetch(`http://localhost:${port}/api/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html, title: p.title, url: p.url, mode: p.mode }) });
    res = await r.json();
  } catch (e) {
    badge('!', '#e5484d');
    notify('Ripple isn’t open', 'Open Ripple from Applications, then capture again.');
    return { ok: false, error: 'Ripple isn’t open' };
  }
  if (!res.ok) { badge('!', '#e5484d'); return { ok: false, error: res.error }; }
  badge('✓', '#2fbf71');
  // the desktop app brings its own window forward; an older copy of Ripple opens in a tab
  if (!res.desktop) {
    const panel = `http://localhost:${port}/`;
    const tabs = await chrome.tabs.query({ url: `http://localhost:${port}/*` });
    if (tabs.length) { await chrome.tabs.update(tabs[0].id, { active: true }); await chrome.windows.update(tabs[0].windowId, { focused: true }); }
    else await chrome.tabs.create({ url: panel, index: tab ? tab.index + 1 : undefined });
  }
  return { ok: true, file: res.file, tagged: p.tagged };
}
