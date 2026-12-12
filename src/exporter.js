// Renders a tagged HTML page in Chrome and writes After Effects jobs into the inbox.
// Actions: build | vector | vector-motion | raster | comp
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');

const SCALE = 4;
const FPS = 24;
const PRESET_FRAMES = 18;
const PAGEKIT = fs.readFileSync(path.join(__dirname, 'pagekit.js'), 'utf8');
const WEIGHTS = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };

const ISOLATE_CSS = `
html.aeiso, html.aeiso body { background: transparent !important; }
html.aeiso * { visibility: hidden !important; }
html.aeiso [data-ae-solo], html.aeiso [data-ae-solo] * { visibility: visible !important; }
html.aeiso [data-ae-solo] [data-ae-cut], html.aeiso [data-ae-solo] [data-ae-cut] * { visibility: hidden !important; }
html.aeiso[data-ae-solo] * { visibility: visible !important; }
html.aeiso[data-ae-solo] [data-ae-cut], html.aeiso[data-ae-solo] [data-ae-cut] * { visibility: hidden !important; }
html.aeiso[data-ae-nobg][data-ae-nobg] body { background: transparent !important; }
html.aeiso [data-ae-nobg] { background: transparent !important; box-shadow: none !important; border-color: transparent !important; }
`;

function aeHome() {
  if (process.env.RIPPLE_AE_HOME) return process.env.RIPPLE_AE_HOME;
  // Application Support: shared with After Effects, and no Documents permission prompt
  return process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'RippleAE') : path.join(os.homedir(), '.ripple-ae');
}

// ---------- parsing helpers ----------
function parseColor(s) {
  const m = /rgba?\(([^)]+)\)/.exec(s || '');
  if (!m) return null;
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  const r = x => Math.round(x * 10000) / 10000;
  return [r(p[0] / 255), r(p[1] / 255), r(p[2] / 255), p.length > 3 ? p[3] : 1];
}
function parseShadow(s) {
  if (!s || s === 'none') return null;
  let best = null;
  for (const part of s.split(/,(?![^(]*\))/)) {
    if (part.includes('inset')) continue;
    const cm = /rgba?\([^)]*\)/.exec(part);
    const col = cm ? parseColor(cm[0]) : [0, 0, 0, 1];
    const nums = (part.replace(/rgba?\([^)]*\)/, '').match(/-?[\d.]+(?=px)/g) || []).map(Number);
    const [x = 0, y = 0, blur = 0] = nums;
    if (!best || blur > best.softness) {
      best = { color: col.slice(0, 3), opacity: col[3], direction: Math.round(((Math.atan2(x, -y) * 180 / Math.PI) + 360) % 360 * 100) / 100,
        distance: Math.round(Math.hypot(x, y) * 100) / 100, softness: blur };
    }
  }
  return best;
}
function parseFormat(fmt) {
  fmt = fmt || '0';
  const m = /[0#][0#,.]*/.exec(fmt);
  if (!m) return { prefix: '', suffix: '', decimals: 0, commas: false };
  const core = m[0];
  return { prefix: fmt.slice(0, m.index), suffix: fmt.slice(m.index + core.length), decimals: core.includes('.') ? core.split('.')[1].length : 0, commas: core.includes(',') };
}
const px = v => parseFloat(String(v)) || 0;
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'layer';
const safe = s => String(s).replace(/[^A-Za-z0-9_-]+/g, '_');

function roleName(n) {
  if (n.mode === 'text' || n.aeTag === 'text') return /^h[1-6]$/.test(n.tag) ? 'heading' : 'text';
  if (n.tag === 'img') return 'image';
  if (n.tag === 'svg') return 'icon';
  if (n.tag === 'button') return 'button';
  if (n.mode === 'box') return n.cls ? slug(n.cls) : 'bg';
  return { vector: 'shape', png: 'image' }[n.aeTag] || (n.cls ? slug(n.cls) : n.tag) || 'layer';
}

// ---------- browser ----------
// The renderer is pluggable: inside the Mac app it's Electron's own Chromium (src/driver-electron.js);
// for local testing it falls back to Playwright. A driver has newPage({width, height, deviceScaleFactor})
// returning { goto, evaluate, setViewportSize, viewportSize, addScriptTag, addStyleTag, screenshot, waitForTimeout, close }.
let driver = null;
function setDriver(d) { driver = d; }
function playwrightDriver() {
  const { chromium } = require('playwright');
    let browserP = null;
  const browser = () => browserP || (browserP = process.env.RIPPLE_AE_CHROME ? chromium.launch({ executablePath: process.env.RIPPLE_AE_CHROME }) : chromium.launch());
  return {
    async newPage({ width, height, deviceScaleFactor = 1 }) {
      const ctx = await (await browser()).newContext({ viewport: { width, height }, deviceScaleFactor });
      const page = await ctx.newPage();
      page.close = () => ctx.close();
      const goto = page.goto.bind(page);
      page.goto = url => goto(url, { waitUntil: 'load' });
      return page;
    },
    async close() { if (browserP) { (await browserP).close(); browserP = null; } },
  };
}
const getDriver = () => driver || (driver = playwrightDriver());
async function closeBrowser() { if (driver && driver.close) await driver.close(); }

// ---------- export ----------
async function exportPage(htmlFile, action, paths = [], opts = {}) {
  const ex = new Job(htmlFile, action, paths, opts);
  return ex.run();
}

class Job {
  constructor(htmlFile, action, paths, opts = {}) {
    this.alpha = !!opts.alpha;
    this.html = path.resolve(htmlFile);
    this.action = action;
    this.paths = paths;
    this.id = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);
    this.warnings = [];
    this.used = {};
  }

  unique(n) { const c = (this.used[n] || 0) + 1; this.used[n] = c; return c === 1 ? n : `${n}-${c}`; }

  async run() {
    if (!['build', 'empty', 'vector', 'vector-motion', 'raster', 'comp'].includes(this.action)) throw new Error('Unknown action ' + this.action);
    if (this.action !== 'build' && this.action !== 'empty' && !this.paths.length) throw new Error('Select at least one layer first.');
    const home = aeHome();
    this.tmp = path.join(home, 'inbox', 'tmp-' + this.id);
    fs.mkdirSync(path.join(this.tmp, 'assets'), { recursive: true });
    const drv = getDriver();
    const url = 'file://' + this.html;
    // read the frame size first so a responsive page lays out at the width you set
    let page = await drv.newPage({ width: 1920, height: 1080 });
    await page.goto(url);
    // the page lays out at the viewport width: the frame's width, or the browser width it was captured at (element captures)
    const w = await page.evaluate(() => { const f = document.querySelector('[data-ae-frame]'); return parseInt((f && (f.getAttribute('data-ae-viewport') || f.getAttribute('data-ae-width'))) || 1920, 10); });
    const h0 = await page.evaluate(() => { const f = document.querySelector('[data-ae-frame]'); return parseInt((f && f.getAttribute('data-ae-height')) || 1080, 10); });
    await page.setViewportSize({ width: w, height: h0 });
    const ph = await page.evaluate(() => {
      const f = document.querySelector('[data-ae-frame]') || document.body, r = f.getBoundingClientRect();
      return Math.ceil(Math.max(document.documentElement.scrollHeight, r.top + window.scrollY + Math.max(f.scrollHeight, r.height)));
    });
    await page.close();

    this.page = await drv.newPage({ width: w, height: Math.min(Math.max(ph, h0), 16000), deviceScaleFactor: SCALE });
    try {
      await this.page.goto(url);
      await this.page.evaluate(() => document.fonts.ready);
      await this.page.waitForTimeout(150);
      // hidden layers (eye off in the panel) never render, even inside an isolated element
      await this.page.evaluate(() => document.querySelectorAll('[data-ae-hidden], [data-ae-hidden] *').forEach(e => e.style.setProperty('visibility', 'hidden', 'important')));
      await this.page.addScriptTag({ content: PAGEKIT });
      const data = await this.page.evaluate(([a, p]) => window.AEKit.collect(a, p), [this.action === 'empty' ? 'build' : this.action, this.paths]);
      this.origin = { x: data.frame.ox, y: data.frame.oy };
      if (data.skippedHidden) this.warnings.push(`${data.skippedHidden} hidden layer${data.skippedHidden === 1 ? '' : 's'} in the selection skipped.`);
      await this.page.addStyleTag({ content: ISOLATE_CSS });
      const job = await this.build(data);
      fs.writeFileSync(path.join(this.tmp, 'job.json'), JSON.stringify(job, null, 1));
      const final = path.join(home, 'inbox', 'job-' + this.id);
      fs.renameSync(this.tmp, final);
      return { jobDir: final, job, summary: this.summary(job), warnings: job.warnings };
    } catch (e) {
      fs.rmSync(this.tmp, { recursive: true, force: true });
      throw e;
    } finally {
      await this.page.close();
    }
  }

  // ---------- rendering ----------
  async render(soloKey, cutKeys, rect, pad, file, nobg = false) {
    await this.page.evaluate(([solo, cuts, nobg]) => {
      document.documentElement.classList.add('aeiso');
      const q = k => document.querySelector(`[data-ae-k="${k}"]`);
      q(solo).setAttribute('data-ae-solo', '');
      cuts.forEach(k => { const e = q(k); if (e) e.setAttribute('data-ae-cut', ''); });
      if (nobg) q(solo).setAttribute('data-ae-nobg', '');
    }, [soloKey, cutKeys, nobg]);
    // rects are relative to the frame; the screenshot needs page coordinates
    const ox = this.origin ? this.origin.x : 0, oy = this.origin ? this.origin.y : 0;
    const x0 = Math.floor(rect.x - pad), y0 = Math.floor(rect.y - pad);
    const x1 = Math.ceil(rect.x + rect.w + pad), y1 = Math.ceil(rect.y + rect.h + pad);
    const vp = this.page.viewportSize();
    const px0 = Math.min(Math.max(0, x0 + ox), vp.width - 1), py0 = Math.min(Math.max(0, y0 + oy), vp.height - 1);
    const px1 = Math.min(x1 + ox, vp.width), py1 = Math.min(y1 + oy, vp.height);
    const clip = { x: px0, y: py0, width: Math.max(1, px1 - px0), height: Math.max(1, py1 - py0) };
    const out = path.join(this.tmp, 'assets', file);
    await this.page.screenshot({ path: out, clip, omitBackground: true });
    await this.page.evaluate(() => {
      document.documentElement.classList.remove('aeiso');
      document.querySelectorAll('[data-ae-solo],[data-ae-cut],[data-ae-nobg]').forEach(e => { e.removeAttribute('data-ae-solo'); e.removeAttribute('data-ae-cut'); e.removeAttribute('data-ae-nobg'); });
    });
    const png = PNG.sync.read(fs.readFileSync(out));
    let empty = true;
    for (let i = 3; i < png.data.length; i += 4) if (png.data[i] > 0) { empty = false; break; }
    return { empty, box: { x: px0 - ox, y: py0 - oy, w: clip.width, h: clip.height } };
  }

  async png(node, name, cuts, opts = {}) {
    const file = safe(node.uid) + '.png';
    const r = await this.render(node.k, cuts, node.rect, node.pad, file, opts.nobg);
    if (r.empty && opts.dropEmpty) { fs.rmSync(path.join(this.tmp, 'assets', file)); return null; }
    return { file, box: r.box };
  }

  // ---------- specs ----------
  shape(n) {
    const st = n.style;
    const radii = st.radii.map(px), bws = st.borderW.map(px);
    const why = [];
    if (st.bgImage && st.bgImage !== 'none') why.push('gradient/image background');
    if (new Set(radii).size > 1) why.push('different corner radii');
    if (st.pseudo) why.push('::before/::after content');
    if (st.transform && st.transform !== 'none') why.push('CSS transform');
    if (why.length) return { why };
    const fill = parseColor(st.bg);
    const spec = { w: n.rect.w, h: n.rect.h, radius: Math.min(radii[0], n.rect.w / 2, n.rect.h / 2),
      fill: fill && fill[3] > 0 ? fill : null, stroke: null, shadow: parseShadow(st.shadow) };
    const live = i => bws[i] > 0 && st.borderS[i] !== 'none' && (parseColor(st.borderC[i]) || [0, 0, 0, 0])[3] > 0;
    const even = [0, 1, 2, 3].every(i => live(i) === live(0) && bws[i] === bws[0] && st.borderC[i] === st.borderC[0]);
    if (even && live(0)) spec.stroke = { width: bws[0], color: (parseColor(st.borderC[0]) || [0, 0, 0, 1]).slice(0, 3) };
    else if (!even) {
      // uneven borders (e.g. only a bottom line): each side becomes its own thin rectangle in the same shape layer
      const { w, h } = n.rect, hw = w / 2, hh = h / 2;
      const rects = [[0, -hh + bws[0] / 2, w, bws[0]], [hw - bws[1] / 2, 0, bws[1], h], [0, hh - bws[2] / 2, w, bws[2]], [-hw + bws[3] / 2, 0, bws[3], h]];
      spec.sides = [0, 1, 2, 3].filter(live).map(i => { const c = parseColor(st.borderC[i]); return { x: rects[i][0], y: rects[i][1], w: rects[i][2], h: rects[i][3], color: c.slice(0, 3), alpha: c[3] }; });
    }
    return { spec };
  }

  text(t) {
    if (!t) return null;
    let style = WEIGHTS[Math.round(t.weight / 100) * 100] || 'Regular';
    if (t.italic) style = style === 'Regular' ? 'Italic' : style + 'Italic';
    const col = parseColor(t.color) || [0, 0, 0, 1];
    return { content: t.content, lines: t.lines, family: t.family, style, postscript: t.family.replace(/\s+/g, '') + '-' + style,
      size: t.size, color: col.slice(0, 3), alpha: col[3], tracking: t.size ? Math.round(t.letterSpacing / t.size * 1000) : 0,
      justify: t.align, x: Math.round(t.x * 100) / 100, baseline: Math.round(t.baseline * 100) / 100, leading: Math.round(t.leading * 100) / 100 };
  }

  preset(n, kind, name) {
    if (!['build', 'vector-motion', 'comp'].includes(this.action) || !n.preset) return null;
    const p = n.params || {};
    const spec = { type: n.preset, frames: parseInt(p.frames || PRESET_FRAMES, 10) };
    if (n.preset === 'count-up' || n.preset === 'count-down') {
      if (kind !== 'text') { this.warnings.push(`${name}: count presets need a text layer; skipped.`); return null; }
      Object.assign(spec, { from: Number(p.from || 0), to: Number(p.to || 100) }, parseFormat(p.format));
      if (Math.max(Math.abs(spec.from), Math.abs(spec.to)) > 1e6) this.warnings.push(`${name}: AE sliders stop at 1,000,000; the count will be clamped.`);
    } else if (n.preset === 'slide-in') {
      Object.assign(spec, { dir: p.dir || 'up', distance: Number(p.distance || 40) });
    } else if (!['fade-in', 'chart-grow', 'progress-fill'].includes(n.preset)) {
      this.warnings.push(`${name}: unknown preset "${n.preset}"; skipped.`); return null;
    }
    return spec;
  }

  // one tagged element (Build / Export as Comp)
  async taggedItem(n, compUid, cname) {
    let base = n.name ? slug(n.name) : roleName(n);
    if (cname && base === cname) base = roleName(n);          // a card named after its own heading: "hero-heading", not "hero-hero"
    const name = this.unique(cname ? `${cname}-${base}` : base);
    const it = { uid: n.uid, name, kind: null, comp: compUid, rect: n.rect, opacity: n.opacity };
    if (n.aeTag === 'vector') {
      const s = this.shape(n);
      if (s.spec) it.kind = 'shape', it.shape = s.spec;
      else this.warnings.push(`${name}: vector became an image (${s.why.join(', ')}).`);
    } else if (n.aeTag === 'text') {
      const t = this.text(n.text);
      if (t) it.kind = 'text', it.text = t;
      else this.warnings.push(`${name}: no visible text; exported as an image.`);
    }
    if (!it.kind) { it.kind = 'png'; it.png = await this.png(n, name, n.taggedDesc); it.opacity = 1; }
    it.preset = this.preset(n, it.kind, name);
    return it;
  }

  async compEntry(c, names, opts = {}) {
    const e = { uid: c.uid, name: names[c.uid], index: c.index !== undefined ? c.index : (this.compIndex[c.uid] !== undefined ? this.compIndex[c.uid] : 0), rect: c.rect, parentComp: c.parentComp, ensureOnly: !!opts.ensureOnly };
    if (opts.layer) e.layer = opts.layer;
    else {
      // with Alpha on, the component's own background/border/shadow are left out; what's inside stays
      const p = await this.png(c, e.name, c.taggedDesc, { dropEmpty: true, nobg: this.alpha });
      e.layer = p ? { kind: 'png', png: p } : { kind: 'null' };
    }
    return e;
  }

  async build(d) {
    const F = d.frame;
    const job = { version: 2, id: this.id, action: this.action, created: new Date().toISOString(), source: this.html,
      fps: FPS, presetFrames: PRESET_FRAMES, pngScale: SCALE,
      frame: { uid: F.uid, name: slug(F.name), width: F.width, height: F.height, pageHeight: F.pageHeight, offsetY: F.offsetY || 0, bg: (parseColor(F.bg) || [1, 1, 1, 1]).slice(0, 3) },
      alpha: this.alpha,
      base: this.alpha ? { kind: 'null', ensureOnly: true } : { kind: 'solid', color: (parseColor(F.bg) || [1, 1, 1, 1]).slice(0, 3), ensureOnly: true },
      components: [], items: [], precomps: [], warnings: this.warnings };

    // component names are computed over the whole page every time, so they stay the same between jobs
    const names = {};
    for (const c of d.comps) names[c.uid] = this.unique(c.name ? slug(c.name) : 'component');
    const compByUid = Object.fromEntries(d.comps.map(c => [c.uid, c]));
    this.compIndex = Object.fromEntries(d.comps.map(c => [c.uid, c.index]));
    const needComps = new Set();
    const needComp = u => { while (u && !needComps.has(u)) { needComps.add(u); u = compByUid[u] && compByUid[u].parentComp; } };

    // Build Empty Comp: just the comp at the frame's size, with the controller and a background plate (a null with Alpha on).
    // Vector / Raster / Comp exports then land in it at their exact spots
    if (this.action === 'empty') { job.base.ensureOnly = true; return job; }

    if (this.action === 'build') {
      // base plate: a solid, unless there's more than a flat colour to show
      const full = { x: 0, y: 0, w: F.width, h: F.pageHeight };
      const hasImg = F.bgImage && F.bgImage !== 'none';
      const probe = await this.render(F.k, d.topKeys, full, 0, '_probe.png', true);
      fs.rmSync(path.join(this.tmp, 'assets', '_probe.png'));
      if (this.alpha) {
        // Alpha: no page background. Untagged content outside components still comes in, on transparency
        if (!probe.empty) {
          const r = await this.render(F.k, d.topKeys, full, 0, 'base-plate.png', true);
          job.base = { kind: 'png', png: { file: 'base-plate.png', box: r.box } };
          this.warnings.push('base-plate is an image of the untagged content outside components (no background).');
        } else job.base = { kind: 'null' };
      } else if (hasImg || !probe.empty) {
        const r = await this.render(F.k, d.topKeys, full, 0, 'base-plate.png');
        job.base = { kind: 'png', png: { file: 'base-plate.png', box: r.box }, color: job.base.color };
        this.warnings.push(`base-plate is an image (${hasImg ? 'background image/gradient' : 'untagged content outside components'}).`);
      } else job.base.ensureOnly = false;
      for (const c of d.comps) {
        if (c.parentComp) this.warnings.push(`${names[c.uid]} is nested inside ${names[c.parentComp]}; use Export as Comp on it to animate it on its own.`);
        job.components.push(await this.compEntry(c, names));
      }
      for (const n of d.items) job.items.push(await this.taggedItem(n, n.comp, n.comp ? names[n.comp] : null));
      job.hidden = d.hiddenUids || [];        // eye off in the panel: their layers get switched off in AE
      return job;
    }

    for (const root of d.roots) {
      const rootName = root.isComp ? names[root.uid] : this.unique((root.comp ? names[root.comp] + '-' : '') + (root.name ? slug(root.name) : roleName(root)));
      if (this.action === 'raster') {
        const p = await this.png(root, rootName, [], { nobg: this.alpha && root.isComp });
        if (root.isComp) { needComp(root.outerComp); job.components.push(await this.compEntry(root, names, { layer: { kind: 'png', png: p } })); }
        else { needComp(root.comp); job.items.push({ uid: root.uid, name: rootName, kind: 'png', comp: root.comp, rect: root.rect, opacity: 1, png: p, preset: null }); }
      } else if (this.action === 'comp') {
        names[root.uid] = names[root.uid] || rootName;
        needComp(root.outerComp);
        const entry = await this.compEntry(Object.assign({}, root, { index: root.isComp ? compByUid[root.uid].index : d.comps.length }), names);
        entry.precomp = true;
        job.components.push(entry);
        job.precomps.push(root.uid);
        for (const n of root.nodes) job.items.push(await this.taggedItem(n, root.uid, names[root.uid]));
      } else {
        // Export as Vector (+ Motion): rebuild the element and its content as native layers
        const parentComp = root.isComp ? root.uid : root.comp;
        if (root.isComp) needComp(root.outerComp); else needComp(root.comp);
        const boxes = {};
        const out = [];
        for (const n of root.nodes) {
          const isRootNode = n.uid === root.uid;
          const own = n.name ? slug(n.name)
            : n.mode === 'text' && n.text ? slug(n.text.content.split(/\s+/).slice(0, 3).join(' '))
            : roleName(n);
          const nm = isRootNode ? rootName : this.unique(`${root.isComp ? names[root.uid] : rootName}-${own}`);
          if (n.mode === 'box') {
            const s = this.shape(n);
            if (s.spec) { boxes[n.uid] = 'shape'; out.push({ uid: n.uid, name: nm, kind: 'shape', shape: s.spec, rect: n.rect, opacity: n.opacity, node: n }); }
            else {
              boxes[n.uid] = 'png';
              const cuts = n.cutKeys.filter(k => !n.inlineKeys.includes(k));
              out.push({ uid: n.uid, name: nm, kind: 'png', png: await this.png(n, nm, cuts), rect: n.rect, opacity: 1, node: n });
              this.warnings.push(`${nm}: box became an image (${s.why.join(', ')}).`);
            }
          } else if (n.mode === 'text') {
            if (boxes[n.textOf] === 'png') continue;          // already baked into its box image
            const t = this.text(n.text);
            if (t) out.push({ uid: n.uid, name: nm, kind: 'text', text: t, rect: n.text.rect, opacity: n.opacity, node: n });
          } else {
            out.push({ uid: n.uid, name: nm, kind: 'png', png: await this.png(n, nm, n.cutKeys || []), rect: n.rect, opacity: 1, node: n });
          }
        }
        // the root's own box: for a component it *is* the component layer
        if (root.isComp) {
          const rb = out.find(o => o.uid === root.uid);
          const layer = rb && !this.alpha ? (rb.kind === 'shape' ? { kind: 'shape', shape: rb.shape } : { kind: 'png', png: rb.png }) : { kind: 'null' };
          job.components.push(await this.compEntry(root, names, { layer }));
        }
        for (const o of out) {
          if (root.isComp && o.uid === root.uid) continue;
          let preset = null;
          const pr = o.node.preset;
          if (pr) {
            const isCount = pr === 'count-up' || pr === 'count-down';
            const derivedText = o.kind === 'text' && o.uid !== o.node.uid;           // text run of an element that may also have a box
            const hasBox = boxes[o.node.uid] !== undefined;
            if (o.kind === 'text' ? (isCount || !derivedText || !hasBox) : !isCount) preset = this.preset(o.node, o.kind, o.name);
          }
          job.items.push({ uid: o.uid, name: o.name, kind: o.kind, comp: parentComp, rect: o.rect, opacity: o.opacity, png: o.png, shape: o.shape, text: o.text, preset });
        }
      }
    }
    // components that items hang off: make sure they exist in AE, but don't touch them
    for (const u of needComps) {
      if (!u || job.components.some(c => c.uid === u)) continue;
      job.components.push(await this.compEntry(compByUid[u], names, { ensureOnly: true }));
    }
    job.components.sort((a, b) => (a.ensureOnly === b.ensureOnly ? 0 : a.ensureOnly ? -1 : 1));
    return job;
  }

  summary(job) {
    if (job.action === 'empty') return `Build Empty Comp: ${job.frame.name}, ${job.frame.width} × ${job.frame.height}, sent to After Effects`;
    const label = { build: 'Build Entire Comp', vector: 'Export as Vector', 'vector-motion': 'Export as Vector + Motion', raster: 'Export as Raster', comp: 'Export as Comp' }[job.action];
    const changed = job.components.filter(c => !c.ensureOnly).length + job.items.length;
    return `${label}: ${changed} layer${changed === 1 ? '' : 's'} sent to After Effects`;
  }
}

module.exports = { exportPage, closeBrowser, setDriver, aeHome, parseFormat, parseColor };
