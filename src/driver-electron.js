// Renders pages with Electron's own Chromium (no Playwright, no separate browser).
// One hidden offscreen window is created once and reused for every page; it's driven over the
// DevTools protocol: device scale 4 for the 4x PNGs, a transparent default background, and
// screenshots beyond the visible area.
const fs = require('fs');

function electronDriver() {
  const { BrowserWindow } = require('electron');
  let win = null, dbg = null, ready = null, queue = Promise.resolve();

  async function ensure() {
    if (win && !win.isDestroyed()) return;
    win = new BrowserWindow({
      show: false, width: 1920, height: 1080,
      paintWhenInitiallyHidden: true, transparent: true, frame: false, skipTaskbar: true,
      webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // the DevTools commands need a document to act on: start from a blank page
    await win.loadURL('about:blank');
    dbg = win.webContents.debugger;
    dbg.attach('1.3');
    win.on('closed', () => { win = null; dbg = null; });
  }

  async function newPage({ width, height, deviceScaleFactor = 1 }) {
    // pages are used one at a time: wait for the previous one to close
    let release;
    const prev = queue;
    queue = new Promise(r => { release = r; });
    await prev;
    await ensure();
    const send = (m, p) => dbg.sendCommand(m, p || {});
    let vp = { width, height };
    const metrics = () => send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor, mobile: false });
    await metrics();
    await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

    async function evaluate(fn, arg) {
      const expr = `(async () => { const __r = await (${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)});
        try { return __r === undefined ? null : JSON.parse(JSON.stringify(__r)); } catch (e) { return null; } })()`;
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
      return r.result ? r.result.value : null;
    }

    let closed = false;
    return {
      async goto(url) {
        try { await win.loadURL(url); } catch (e) { if (!/ERR_ABORTED/.test(e.message)) throw e; }
        await evaluate(() => new Promise(r => document.readyState === 'complete' ? r() : addEventListener('load', () => r(), { once: true })));
      },
      evaluate,
      async setViewportSize(s) { vp = { width: s.width, height: s.height }; await metrics(); },
      viewportSize() { return { width: vp.width, height: vp.height }; },
      async addScriptTag({ content }) { await evaluate(c => { const s = document.createElement('script'); s.textContent = c; document.documentElement.appendChild(s); }, content); },
      async addStyleTag({ content }) { await evaluate(c => { const s = document.createElement('style'); s.textContent = c; document.documentElement.appendChild(s); }, content); },
      waitForTimeout(ms) { return new Promise(r => setTimeout(r, ms)); },
      async screenshot({ path, clip }) {
        const r = await send('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 1 }, clip), captureBeyondViewport: true, fromSurface: true });
        fs.writeFileSync(path, Buffer.from(r.data, 'base64'));
      },
      async close() {
        if (closed) return;
        closed = true;
        try { await win.loadURL('about:blank'); } catch (e) {}
        release();
      },
    };
  }
  return { newPage, close() { if (win && !win.isDestroyed()) win.destroy(); } };
}

module.exports = { electronDriver };
