// Ripple: projects, frames on a canvas, layers, and the export buttons
(() => {
  const $ = s => document.querySelector(s);
  const TAGS = ['component', 'png', 'vector', 'text', 'skip'];
  const TAG_LABEL = { '': 'None', component: 'Component', png: 'PNG', vector: 'Vector', text: 'Text', skip: 'Skip' };
  const TAG_KEY = { component: '1', png: '2', vector: '3', text: '4', skip: '5', '': '0' };
  const ICON = { frame: '▭', component: '◆', png: '▣', vector: '⬠', text: 'T', skip: '⊘', '': '·' };
  const PRESETS = ['', 'count-up', 'count-down', 'chart-grow', 'progress-fill', 'fade-in', 'slide-in'];
  const ACTIONS = { build: 'Build Entire Comp', empty: 'Build Empty Comp', vector: 'Export as Vector', 'vector-motion': 'Vector + Motion', raster: 'Export as Raster', comp: 'Export as Comp' };
  // After Effects label colours, in the order the importer hands them to components
  const AE_LABEL_HEX = { 1: '#B53838', 2: '#E4D84C', 3: '#A9CBC7', 4: '#E5BCC9', 5: '#A9A9CA', 6: '#E7C19E', 7: '#B3C7B3', 8: '#677DE0', 9: '#4AA44C', 10: '#8E2C9A', 11: '#E8920D', 12: '#7F452A', 13: '#F46DD6', 14: '#3DA2A5', 15: '#A89677', 16: '#1E401E' };
  const LABELS = [8, 9, 11, 10, 14, 13, 6, 3, 2, 7, 4, 12, 5, 15, 16, 1];
  const SKIP_EL = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'BR', 'HEAD', 'TITLE']);

  let info = null, project = null;
  const frames = new Map();           // frame id -> F
  let order = [];                     // frame ids in project order
  let act = null;                     // the active frame
  let doc = null, frameEl = null;     // the active frame's document and frame element
  let zoom = 1, panX = 40, panY = 60;
  let selection = [], anchorSel = null;
  const open = new WeakSet();
  const edits = new Map();            // element -> {set, remove} (always in the active frame)
  let hoverEl = null, hoverF = null;
  let pendingActivate = null, fitPending = false, spaceDown = false;
  const canvas = $('#canvas'), world = $('#world');

  // ---------- helpers ----------
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const tagOf = el => { const t = el && el.getAttribute && el.getAttribute('data-ae'); return TAGS.includes(t) ? t : ''; };
  const isFrame = el => !!(el && el.hasAttribute && el.hasAttribute('data-ae-frame'));
  const newUid = () => 'u' + Math.random().toString(36).slice(2, 10);
  function pathOf(el) { const p = []; const d = el.ownerDocument; while (el && el !== d.documentElement) { p.unshift(Array.prototype.indexOf.call(el.parentElement.children, el)); el = el.parentElement; } return p; }
  function kids(el) { return Array.from(el.children).filter(c => !SKIP_EL.has(c.tagName)); }
  function frameRootOf(el) { const F = frameOfDoc(el.ownerDocument); return F && F.frameEl; }
  function nearestComp(el) { const fr = frameRootOf(el); let p = el.parentElement; while (p && p !== fr && p !== el.ownerDocument.documentElement) { if (tagOf(p) === 'component') return p; p = p.parentElement; } return null; }
  function compsIn(F) { return F && F.frameEl ? Array.from(F.frameEl.querySelectorAll('[data-ae="component"]')) : []; }
  function compColor(c) { const i = compsIn(frameOfDoc(c.ownerDocument)).indexOf(c); return i < 0 ? '#888' : AE_LABEL_HEX[LABELS[i % LABELS.length]]; }
  function frameOfDoc(d) { for (const F of frames.values()) if (F.doc === d) return F; return null; }
  function shortText(el) { const t = (el.childElementCount === 0 ? el.textContent : Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.data).join(' ')).trim().replace(/\s+/g, ' '); return t ? (t.length > 28 ? t.slice(0, 28) + '…' : t) : ''; }
  function label(el) {
    if (isFrame(el)) return el.getAttribute('data-ae-frame') || 'frame';
    if (el.getAttribute('data-ae-name')) return el.getAttribute('data-ae-name');
    const t = shortText(el);
    if (t) return `“${t}”`;
    return el.tagName.toLowerCase() + (el.classList[0] ? '.' + el.classList[0] : '');
  }
  function ownName(el) {
    const role = () => /^H[1-6]$/.test(el.tagName) ? 'heading' : tagOf(el) === 'text' ? 'text' : el.tagName === 'IMG' ? 'image' : el.tagName.toLowerCase() === 'svg' ? 'icon' : (slug(el.classList[0]) || el.tagName.toLowerCase());
    return slug(el.getAttribute('data-ae-name')) || (tagOf(el) === 'component' ? 'component' : role());
  }
  function aeName(el) {
    if (isFrame(el)) return slug(el.getAttribute('data-ae-frame')) || 'frame';
    const own = ownName(el);
    if (tagOf(el) === 'component') return own;
    const c = nearestComp(el);
    return c ? aeName(c) + '-' + own : own;
  }

  // ---------- server ----------
  async function api(url, body) {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    return res.json().catch(() => ({ ok: false, error: res.statusText }));
  }

  // ---------- toasts ----------
  function toast(kind, title, lines, ms, button) {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = `<button class="x">✕</button><b></b>`;
    t.querySelector('b').textContent = title;
    if (lines && lines.length) { const ul = document.createElement('ul'); lines.slice(0, 8).forEach(l => { const li = document.createElement('li'); li.textContent = l; ul.appendChild(li); }); t.appendChild(ul); }
    if (button) { const b = document.createElement('button'); b.className = 'tbtn'; b.textContent = button.label; b.onclick = () => { t.remove(); button.action(); }; t.appendChild(b); }
    t.querySelector('.x').onclick = () => t.remove();
    $('#toasts').appendChild(t);
    if (ms !== 0) setTimeout(() => t.remove(), ms || 7000);
    return t;
  }

  // ---------- dialogs ----------
  function modal(build) {
    return new Promise(resolve => {
      const bg = document.createElement('div'); bg.className = 'modal-bg';
      const m = document.createElement('div'); m.className = 'modal'; bg.appendChild(m);
      const close = v => { bg.remove(); resolve(v); };
      build(m, close);
      bg.addEventListener('mousedown', e => { if (e.target === bg) close(null); });
      bg.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } });
      document.body.appendChild(bg);
      const f = m.querySelector('input') || m.querySelector('.btn.primary, .btn.danger'); if (f) { f.focus(); if (f.select) f.select(); }
    });
  }
  function askText(title, value, ok = 'OK') {
    return modal((m, close) => {
      m.innerHTML = `<h4></h4><input type="text"><div class="row-btns"><button class="btn">Cancel</button><button class="btn primary"></button></div>`;
      m.querySelector('h4').textContent = title; const i = m.querySelector('input'); i.value = value || '';
      m.querySelector('.primary').textContent = ok;
      m.querySelector('.btn').onclick = () => close(null);
      m.querySelector('.primary').onclick = () => close(i.value.trim() || null);
      i.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') close(i.value.trim() || null); if (e.key === 'Escape') close(null); });
    });
  }
  function confirmBox(title, msg, ok, danger) {
    return modal((m, close) => {
      m.innerHTML = `<h4></h4><p></p><div class="row-btns"><button class="btn">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}"></button></div>`;
      m.querySelector('h4').textContent = title; m.querySelector('p').textContent = msg;
      const b = m.querySelector(danger ? '.danger' : '.primary'); b.textContent = ok;
      m.querySelector('.btn').onclick = () => close(false);
      b.onclick = () => close(true);
      m.addEventListener('keydown', e => { if (e.key === 'Enter') close(true); });
    });
  }

  // ---------- menus ----------
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } document.querySelectorAll('.menu').forEach(m => m.remove()); }
  function buildMenu(items, x, y, isSub) {
    const m = document.createElement('div'); m.className = 'menu';
    for (const it of items) {
      if (!it) continue;
      if (it.sep) { m.appendChild(Object.assign(document.createElement('div'), { className: 'msep' })); continue; }
      if (it.head) { const h = document.createElement('div'); h.className = 'mhead'; h.textContent = it.head; m.appendChild(h); continue; }
      const r = document.createElement('div'); r.className = 'mi' + (it.disabled ? ' off' : '') + (it.danger ? ' danger' : '');
      r.innerHTML = `<span class="ck"></span><span class="ml"></span><span class="mk"></span>`;
      r.querySelector('.ck').textContent = it.check ? '✓' : '';
      r.querySelector('.ml').textContent = it.label;
      r.querySelector('.mk').textContent = it.sub ? '' : (it.key || '');
      if (it.sub) { const a = document.createElement('span'); a.className = 'arrow'; a.textContent = '▶'; r.appendChild(a); }
      let subEl = null;
      r.addEventListener('mouseenter', () => {
        m.querySelectorAll(':scope > .mi').forEach(o => { if (o !== r && o._sub) { o._sub.remove(); o._sub = null; } });
        if (it.sub && !r._sub) { const rr = r.getBoundingClientRect(); subEl = buildMenu(it.sub, rr.right - 4, rr.top - 5, true); r._sub = subEl; }
      });
      if (!it.disabled && !it.sub) r.addEventListener('mouseup', e => { e.stopPropagation(); closeMenu(); setTimeout(() => it.action && it.action(), 0); });
      m.appendChild(r);
    }
    document.body.appendChild(m);
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + 'px';
    if (!isSub) menuEl = m;
    return m;
  }
  function showMenu(items, x, y) { closeMenu(); buildMenu(items, x, y); }
  document.addEventListener('mousedown', e => { if (!e.target.closest('.menu')) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);

  // ---------- edits (always in the active frame) ----------
  function setAttr(el, name, value) {
    let e = edits.get(el); if (!e) { e = { set: {}, remove: new Set() }; edits.set(el, e); }
    if (value === null || value === undefined || value === '') {
      if (!el.hasAttribute(name)) return;
      el.removeAttribute(name); delete e.set[name]; e.remove.add(name);
    } else {
      if (el.getAttribute(name) === String(value)) return;
      el.setAttribute(name, value); e.set[name] = String(value); e.remove.delete(name);
    }
    markDirty();
  }
  function ensureUid(el) { if (!el.getAttribute('data-ae-uid')) setAttr(el, 'data-ae-uid', newUid()); }
  let saveTimer = null, saving = null;
  function markDirty() {
    const st = $('#saveState');
    st.textContent = edits.size ? 'Saving…' : 'Saved';
    st.classList.toggle('busy', edits.size > 0);
    clearTimeout(saveTimer);
    if (edits.size) saveTimer = setTimeout(save, 400);
  }
  function setHistory(r) {
    if (!r) return;
    if ('canUndo' in r) $('#undoBtn').disabled = !r.canUndo;
    if ('canRedo' in r) $('#redoBtn').disabled = !r.canRedo;
  }
  async function save() {
    clearTimeout(saveTimer);
    if (saving) await saving;
    if (!edits.size || !act) { edits.clear(); markDirty(); return true; }
    const list = [];
    for (const [el, e] of edits) list.push({ path: pathOf(el), tag: el.tagName.toLowerCase(), set: e.set, remove: [...e.remove] });
    edits.clear();
    saving = api('/api/save', { frame: act.id, edits: list });
    const r = await saving;
    saving = null;
    setHistory(r);
    markDirty();
    if (!r.ok) { toast('err', 'Some tags could not be saved', r.errors || [r.error]); return false; }
    return true;
  }

  // ---------- canvas view ----------
  function applyView() {
    world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    $('#zoomPct').textContent = Math.round(zoom * 100) + '%';
    for (const F of frames.values()) {
      F.title.style.transform = `scale(${1 / zoom})`;
      F.stage.querySelectorAll('.fold span').forEach(s => s.style.transform = `scale(${1 / zoom})`);
    }
    drawOverlay();
  }
  function toWorld(cx, cy) { const r = canvas.getBoundingClientRect(); return { x: (cx - r.left - panX) / zoom, y: (cy - r.top - panY) / zoom }; }
  function zoomAt(z, cx, cy) {
    z = Math.max(0.02, Math.min(4, z));
    const r = canvas.getBoundingClientRect();
    const wx = (cx - r.left - panX) / zoom, wy = (cy - r.top - panY) / zoom;
    zoom = z; panX = cx - r.left - wx * zoom; panY = cy - r.top - wy * zoom;
    applyView();
  }
  function frameRect(F) { return { x: F.meta.x, y: F.meta.y - 28 / zoom, w: F.stageW || F.meta.w, h: (F.stageH || F.meta.h) + 28 / zoom }; }
  function fitTo(rects, maxZoom = 1) {
    if (!rects.length) return;
    const x1 = Math.min(...rects.map(r => r.x)), y1 = Math.min(...rects.map(r => r.y));
    const x2 = Math.max(...rects.map(r => r.x + r.w)), y2 = Math.max(...rects.map(r => r.y + r.h));
    const c = canvas.getBoundingClientRect();
    zoom = Math.max(0.02, Math.min(maxZoom, (c.width - 120) / (x2 - x1), (c.height - 120) / (y2 - y1)));
    panX = (c.width - (x2 - x1) * zoom) / 2 - x1 * zoom;
    panY = (c.height - (y2 - y1) * zoom) / 2 - y1 * zoom + 10;
    applyView();
  }
  const fitAll = () => fitTo([...frames.values()].map(frameRect));
  // a whole-page frame fits by its comp area, not its full scroll height
  const fitFrame = F => F && fitTo([{ x: F.meta.x, y: F.meta.y - 28 / zoom, w: F.stageW || F.meta.w, h: Math.min(F.stageH || F.meta.h, (F.size && F.size.h) || 1e9) + 40 }]);
  function onWheel(ev, cx, cy) {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) zoomAt(zoom * Math.exp(-ev.deltaY * 0.0025 * (ev.deltaMode ? 30 : 1)), cx, cy);
    else { panX -= ev.deltaX * (ev.deltaMode ? 30 : 1); panY -= ev.deltaY * (ev.deltaMode ? 30 : 1); applyView(); }
  }
  canvas.addEventListener('wheel', e => onWheel(e, e.clientX, e.clientY), { passive: false });
  $('#zoomIn').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(zoom * 1.25, r.left + r.width / 2, r.top + r.height / 2); };
  $('#zoomOut').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(zoom / 1.25, r.left + r.width / 2, r.top + r.height / 2); };
  $('#zoomPct').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(1, r.left + r.width / 2, r.top + r.height / 2); };
  $('#zoomFit').onclick = fitAll;
  window.addEventListener('resize', applyView);

  // drags that cross frames are tracked on a full-window layer
  // a drag that starts inside a frame's page keeps sending events to that page, so listen there too
  function dragSession(onMove, onUp, cursor, F) {
    const c = document.createElement('div'); c.className = 'capture'; if (cursor) c.style.cursor = cursor;
    document.body.appendChild(c);
    let done = false;
    const conv = ev => { const r = F.iframe.getBoundingClientRect(); return { clientX: r.left + ev.clientX * zoom, clientY: r.top + ev.clientY * zoom, altKey: ev.altKey }; };
    const move = e => onMove(e), fmove = e => onMove(conv(e));
    const end = e => {
      if (done) return; done = true;
      c.remove();
      if (F && F.doc) { F.doc.removeEventListener('mousemove', fmove, true); F.doc.removeEventListener('mouseup', fend, true); }
      Promise.resolve().then(() => onUp(e)).catch(err => { console.error(err); toast('err', 'Something went wrong', [err.message]); });
    };
    const fend = e => end(conv(e));
    c.addEventListener('mousemove', move);
    c.addEventListener('mouseup', end);
    window.addEventListener('mouseup', end, { once: true });
    if (F && F.doc) { F.doc.addEventListener('mousemove', fmove, true); F.doc.addEventListener('mouseup', fend, true); }
  }
  function startPan(cx, cy, F) {
    let lx = cx, ly = cy;
    canvas.classList.add('panning');
    dragSession(e => { panX += e.clientX - lx; panY += e.clientY - ly; lx = e.clientX; ly = e.clientY; applyView(); }, () => canvas.classList.remove('panning'), 'grabbing', F);
  }
  canvas.addEventListener('mousedown', e => {
    if (e.target !== canvas && e.target !== world) return;
    if (e.button === 1 || e.button === 0) { e.preventDefault(); startPan(e.clientX, e.clientY); }
  });
  canvas.addEventListener('contextmenu', e => {
    if (e.target !== canvas && e.target !== world) return;
    e.preventDefault();
    showMenu(canvasMenu(), e.clientX, e.clientY);
  });

  // ---------- frames on the canvas ----------
  function buildFrame(meta) {
    const box = document.createElement('div'); box.className = 'fbox';
    box.innerHTML = `<div class="ftitle"><span class="fname"></span><span class="fkind"></span><span class="fsize"></span></div><div class="stage"><div class="shift"><iframe></iframe><div class="overlay"></div></div></div>`;
    const F = { id: meta.id, meta, box, title: box.querySelector('.ftitle'), stage: box.querySelector('.stage'), shift: box.querySelector('.shift'),
      iframe: box.querySelector('iframe'), overlay: box.querySelector('.overlay'), doc: null, frameEl: null, size: null, loaded: false };
    world.appendChild(box);
    placeFrame(F);
    F.iframe.addEventListener('load', () => onFrameLoad(F));
    F.iframe.src = meta.url + '?t=' + Date.now();
    bindTitle(F);
    frames.set(F.id, F);
    return F;
  }
  function placeFrame(F) {
    F.box.style.left = F.meta.x + 'px'; F.box.style.top = F.meta.y + 'px';
    F.title.querySelector('.fname').textContent = F.meta.name;
    F.title.querySelector('.fkind').textContent = F.meta.kind === 'crop' ? 'crop' : 'page';
    F.title.style.transform = `scale(${1 / zoom})`;
  }
  function reloadFrame(F, state) {
    if (F === act) restore = state || captureState();
    F.loaded = false;
    F.iframe.src = F.meta.url + '?t=' + Date.now();
  }

  function applyPreviewStyle(F) {
    if (!F.doc) return;
    let st = F.doc.getElementById('ripple-ae-preview');
    if (!st) { st = F.doc.createElement('style'); st.id = 'ripple-ae-preview'; (F.doc.head || F.doc.documentElement).appendChild(st); }
    const alpha = $('#alphaToggle').checked;
    st.textContent = 'html{scrollbar-width:none}::-webkit-scrollbar{display:none}[data-ae-hidden]{visibility:hidden!important}.ripple-editing{outline:2px solid #3d6df0!important;outline-offset:2px;cursor:text!important;user-select:text!important;-webkit-user-select:text!important;caret-color:#3d6df0}.ripple-editing::selection{background:rgba(61,109,240,.35)}' + (alpha ?
      'html,body,[data-ae-frame]{background:transparent!important}[data-ae="component"]{background:transparent!important;box-shadow:none!important;border-color:transparent!important}' : '');
    F.stage.classList.toggle('alpha', alpha);
  }

  // the page lays out at its viewport width and at the frame's height, exactly as the exporter does;
  // a whole-page frame shows the full scroll height with a line where the comp ends,
  // a crop shows just its element
  function layoutFrame(F) {
    const d = F.doc; if (!d) return;
    const fe = F.frameEl;
    const w = parseInt((fe && fe.getAttribute('data-ae-width')) || d.documentElement.clientWidth || 1920, 10);
    const h = parseInt((fe && fe.getAttribute('data-ae-height')) || 1080, 10);
    const vw = parseInt((fe && fe.getAttribute('data-ae-viewport')) || w, 10);
    const offY = parseFloat((fe && fe.getAttribute('data-ae-offset-y')) || 0) || 0;
    F.iframe.style.width = Math.max(w, vw) + 'px';
    F.iframe.style.height = h + 'px';
    const dh = Math.max(h, Math.ceil(d.documentElement.scrollHeight));
    F.iframe.style.height = dh + 'px';
    const elementFrame = fe && fe !== d.documentElement && fe !== d.body;
    let fx = 0, fy = 0, sw = w, sh = dh;
    if (elementFrame) { const r = fe.getBoundingClientRect(); fx = Math.max(0, r.left); fy = Math.max(0, r.top); sh = h; }
    F.stage.style.width = sw + 'px'; F.stage.style.height = sh + 'px';
    F.shift.style.left = -fx + 'px'; F.shift.style.top = -fy + 'px';
    F.size = { w, h, vw, dh, fx, fy, offY, elementFrame };
    F.stageW = sw; F.stageH = sh;
    F.title.querySelector('.fsize').textContent = `${w} × ${h}` + (vw !== w ? ` · laid out at ${vw}` : '');
    if (Math.round(F.meta.w) !== Math.round(sw) || Math.round(F.meta.h) !== Math.round(sh)) { F.meta.w = sw; F.meta.h = sh; api('/api/frames/update', { frame: F.id, w: sw, h: sh }); }
  }

  function onFrameLoad(F) {
    F.doc = F.iframe.contentDocument;
    if (!F.doc) return;
    F.frameEl = F.doc.querySelector('[data-ae-frame]');
    applyPreviewStyle(F);
    layoutFrame(F);
    bindDoc(F);
    F.loaded = true;
    if (F === act) { doc = F.doc; frameEl = F.frameEl; restoreActive(); }
    else if (pendingActivate === F.id || (!act && project && project.active === F.id)) {
      const fresh = pendingActivate === F.id; pendingActivate = null;
      activate(F).then(() => { if (fresh) { fitFrame(F); select(F.frameEl); } });
    }
    if (fitPending && [...frames.values()].every(x => x.loaded)) { fitPending = false; fitAll(); }
    applyView();
  }

  function bindTitle(F) {
    F.title.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const sx = e.clientX, sy = e.clientY, ox = F.meta.x, oy = F.meta.y; let moved = false;
      dragSession(ev => {
        const dx = (ev.clientX - sx) / zoom, dy = (ev.clientY - sy) / zoom;
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        moved = true; F.meta.x = Math.round(ox + dx); F.meta.y = Math.round(oy + dy); placeFrame(F);
      }, async () => {
        if (moved) api('/api/frames/update', { frame: F.id, x: F.meta.x, y: F.meta.y });
        else { await activate(F); if (F.frameEl) select(F.frameEl); }
      });
    });
    F.title.addEventListener('dblclick', e => { e.stopPropagation(); renameFrame(F); });
    F.title.addEventListener('contextmenu', async e => { e.preventDefault(); e.stopPropagation(); await activate(F); showMenu(frameMenu(F), e.clientX, e.clientY); });
  }

  // events inside a frame's page
  // what a click picks: the nearest tagged layer. ⌘-click picks the deepest element, double-click goes one level in
  const pickOf = ev => { let el = ev.target; if (!el || el.nodeType !== 1) el = el && el.parentElement; return el; };
  function climbIn(F, el) { let p = el; while (p && p !== F.doc.body && p !== F.doc.documentElement) { if (tagOf(p) || isFrame(p)) return p; p = p.parentElement; } return el; }
  // one level inside `outer` towards `deep`: the nearest tagged layer on the way, else the direct child
  function stepIn(outer, deep) {
    if (!outer || !outer.contains(deep) || outer === deep) return null;
    const chain = []; let p = deep; while (p && p !== outer) { chain.unshift(p); p = p.parentElement; }
    return chain.find(n => tagOf(n)) || chain[0];
  }
  const isTextLeaf = el => !!el && !isFrame(el) && !Array.from(el.children).some(c => c.tagName !== 'BR') && el.textContent.trim().length > 0 && !/^(IMG|SVG|INPUT|TEXTAREA|SELECT|VIDEO|CANVAS)$/i.test(el.tagName);

  function bindDoc(F) {
    const d = F.doc;
    const pick = pickOf, climb = el => climbIn(F, el);
    const toParent = ev => { const r = F.iframe.getBoundingClientRect(); return { x: r.left + ev.clientX * zoom, y: r.top + ev.clientY * zoom }; };
    const inEdit = ev => editing && editing.F === F && editing.el.contains(ev.target);
    d.addEventListener('mousemove', ev => { if (inEdit(ev)) return; const el = pick(ev); if (el !== hoverEl || hoverF !== F) { hoverEl = el; hoverF = F; drawOverlay(); if (F === act) highlightRow(el); } }, true);
    d.addEventListener('mouseleave', () => { hoverEl = null; hoverF = null; drawOverlay(); }, true);
    d.addEventListener('mousedown', ev => {
      if (inEdit(ev)) return;                       // let the caret and text selection work
      if (editing) commitText();
      const p = toParent(ev);
      if (ev.button === 1 || (ev.button === 0 && spaceDown)) { ev.preventDefault(); startPan(p.x, p.y, F); return; }
      if (ev.button === 0 && ev.altKey) { ev.preventDefault(); ev.stopPropagation(); altGesture(F, pick(ev), p); return; }
      if (ev.button === 0) ev.preventDefault();      // no accidental text selection while picking layers
    }, true);
    d.addEventListener('click', async ev => {
      if (inEdit(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      if (ev.altKey || spaceDown || ev.detail > 1) return;
      const deep = pick(ev);
      const el = (ev.metaKey || ev.ctrlKey) ? deep : climb(deep);
      if (F !== act) await activate(F);
      select(el, ev.shiftKey);
      revealInTree(el);
    }, true);
    d.addEventListener('dblclick', async ev => {
      if (inEdit(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      const deep = pick(ev);
      if (F !== act) await activate(F);
      const cur = selection[selection.length - 1];
      // one level in from the selection (or the layer you double-clicked); words get edited
      let target = cur && cur.contains(deep) ? (stepIn(cur, deep) || deep) : climb(deep);
      if (!isTextLeaf(target) && target === cur && isTextLeaf(deep)) target = deep;
      if (isTextLeaf(target)) { select(target); editText(target); return; }
      select(target); revealInTree(target);
    }, true);
    d.addEventListener('contextmenu', async ev => {
      if (inEdit(ev)) return;                       // the normal Copy / Paste menu while editing text
      ev.preventDefault(); ev.stopPropagation();
      const p = toParent(ev);
      const deep = pick(ev);
      let el = (ev.metaKey || ev.ctrlKey) ? deep : climb(deep);
      if (F !== act) await activate(F);
      if (!selection.some(s => s === el || s.contains(deep) && !isFrame(s))) select(el);
      showMenu(isFrame(selection[0]) ? frameMenu(F, deep) : elementMenu(F, deep), p.x, p.y);
    }, true);
    d.addEventListener('wheel', ev => { const p = toParent(ev); onWheel(ev, p.x, p.y); }, { passive: false, capture: true });
    d.addEventListener('submit', ev => ev.preventDefault(), true);
    d.addEventListener('keydown', onKey, true);
    d.addEventListener('keyup', onKeyUp, true);
    bindClip(d);
  }

  // every layer under the cursor, top first: for picking a layer hidden under a big one (a browser window, a background)
  function layersUnder(F, deep) {
    const out = []; let p = deep;
    while (p && p !== F.doc.documentElement && p !== F.doc.body) { out.push(p); if (p === F.frameEl) break; p = p.parentElement; }
    return out.filter(n => n === deep || tagOf(n) || isFrame(n)).slice(0, 14);
  }

  // ---------- editing text right in the page ----------
  let editing = null;
  function editText(el) {
    const F = frameOfDoc(el.ownerDocument);
    if (!F || F !== act) return;
    if (!isTextLeaf(el)) { toast('warn', 'That layer has other layers inside', ['Double-click the words themselves to edit them.']); return; }
    if (editing) commitText();
    editing = { F, el, before: el.innerHTML, text: el.innerText };
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('spellcheck', 'false');
    el.classList.add('ripple-editing');
    el.focus();
    const r = F.doc.createRange(); r.selectNodeContents(el);
    const sel = F.doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    el.addEventListener('blur', onEditBlur);
    drawOverlay();
    $('#saveState').textContent = 'Editing text · Enter to save, Esc to cancel';
  }
  function onEditBlur() { setTimeout(() => { if (editing && editing.el.ownerDocument.activeElement !== editing.el) commitText(); }, 0); }
  function endEdit() {
    const { el, F } = editing;
    el.removeEventListener('blur', onEditBlur);
    el.removeAttribute('contenteditable'); el.removeAttribute('spellcheck'); el.classList.remove('ripple-editing');
    if (!el.getAttribute('class')) el.removeAttribute('class');
    const s = F.doc.getSelection(); if (s) s.removeAllRanges();
    editing = null;
    markDirty(); drawOverlay();
  }
  async function commitText() {
    if (!editing) return;
    const { el, F, text } = editing;
    const next = el.innerText.replace(/\n+$/, '');
    endEdit();
    if (next === text.replace(/\n+$/, '')) return;
    await setTextOf(F, el, next);
  }
  function cancelText() { if (!editing) return; editing.el.innerHTML = editing.before; endEdit(); }
  async function setTextOf(F, el, text) {
    await save();
    const state = captureState([{ uid: el.getAttribute('data-ae-uid'), path: pathOf(el) }]);
    const r = await api('/api/structure', { frame: F.id, op: 'text', path: pathOf(el), text });
    setHistory(r);
    if (!r.ok) { toast('err', 'Couldn’t change the text', r.errors); reloadFrame(F, state); return; }
    reloadFrame(F, state);
  }

  // ---------- copy / paste layers ----------
  let clip = null;
  function copyLayers(cut) {
    const els = selection.filter(el => !isFrame(el));
    if (!els.length) return false;
    clip = els.map(el => el.outerHTML.replace(/\s+contenteditable="[^"]*"/g, ''));
    try { localStorage.setItem('rippleae-clip', JSON.stringify(clip)); } catch (e) {}
    // the words go on the Mac clipboard too, so a text layer pastes as text in other apps
    const words = els.map(el => el.innerText.trim()).filter(Boolean).join('\n');
    if (words && navigator.clipboard) navigator.clipboard.writeText(words).catch(() => {});
    if (cut) structure('delete', true);
    else toast('', `Copied ${els.length} layer${els.length === 1 ? '' : 's'}`, ['⌘V to paste after the selection'], 1600);
    return true;
  }
  async function pasteLayers() {
    if (!clip) try { clip = JSON.parse(localStorage.getItem('rippleae-clip') || 'null'); } catch (e) {}
    if (!clip || !act) return;
    await save();
    const anchor = selection[selection.length - 1];
    const r = await api('/api/structure', { frame: act.id, op: 'paste', path: anchor ? pathOf(anchor) : null, html: clip });
    setHistory(r);
    if (!r.ok) { toast('err', 'Couldn’t paste', r.errors); return; }
    reloadFrame(act, captureState((r.created || []).map(uid => ({ uid }))));
  }

  // ⌥ + drag (as in Figma): drop inside the frame to duplicate the layer there,
  // drop it out on the canvas to make it its own crop frame. ⌥ + click picks the deepest element
  function altGesture(F, deep, p0) {
    let el = (F === act && selection.find(s => s.contains(deep) && !isFrame(s))) || climbIn(F, deep);
    if (isFrame(el)) el = deep;
    const r = el.getBoundingClientRect();
    const ew = { x: F.meta.x + r.left - F.size.fx, y: F.meta.y + r.top - F.size.fy };
    const w0 = toWorld(p0.x, p0.y);
    const grab = { x: w0.x - ew.x, y: w0.y - ew.y };
    const insideOwn = (gx, gy) => gx + r.width / 2 >= F.meta.x && gx + r.width / 2 <= F.meta.x + F.stageW && gy + r.height / 2 >= F.meta.y && gy + r.height / 2 <= F.meta.y + F.stageH;
    let ghost = null, tip = null;
    dragSession(e => {
      if (!ghost && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) < 6) return;
      if (!ghost) {
        ghost = document.createElement('div'); ghost.className = 'crop-ghost';
        ghost.style.width = r.width + 'px'; ghost.style.height = r.height + 'px';
        tip = document.createElement('span'); tip.className = 'ghost-tip'; ghost.appendChild(tip);
        world.appendChild(ghost);
      }
      const w = toWorld(e.clientX, e.clientY), gx = w.x - grab.x, gy = w.y - grab.y;
      ghost.style.left = gx + 'px'; ghost.style.top = gy + 'px';
      const inside = insideOwn(gx, gy);
      ghost.classList.toggle('dup', inside);
      tip.textContent = inside ? 'Duplicate here' : 'New crop frame';
      tip.style.transform = `scale(${1 / zoom})`;
    }, async e => {
      if (ghost) {
        const w = toWorld(e.clientX, e.clientY), gx = Math.round(w.x - grab.x), gy = Math.round(w.y - grab.y);
        ghost.remove();
        if (insideOwn(gx, gy)) await duplicateAt(F, el, gx - F.meta.x + F.size.fx, gy - F.meta.y + F.size.fy);
        else await createCrop(F, el, gx, gy);
      } else {
        if (F !== act) await activate(F);
        select(deep); revealInTree(deep);
      }
    }, 'copy', F);
  }

  // the copy sits next to the original (so it keeps its styling) but is placed where you dropped it,
  // without pushing the rest of the page around
  async function duplicateAt(F, el, x, y) {
    if (F !== act) await activate(F);
    await save();
    const win = F.doc.defaultView;
    let cb = el.parentElement;
    while (cb && cb !== F.doc.documentElement) { const cs = win.getComputedStyle(cb); if (cs.position !== 'static' || cs.transform !== 'none') break; cb = cb.parentElement; }
    let ox = 0, oy = 0;
    if (cb && cb !== F.doc.documentElement) { const cr = cb.getBoundingClientRect(); ox = cr.left + cb.clientLeft - cb.scrollLeft; oy = cr.top + cb.clientTop - cb.scrollTop; }
    const rr = el.getBoundingClientRect();
    const css = `position: absolute; left: ${Math.round(x - ox)}px; top: ${Math.round(y - oy)}px; width: ${Math.round(rr.width * 100) / 100}px; margin: 0; box-sizing: border-box`;
    const r = await api('/api/structure', { frame: F.id, op: 'duplicate', paths: [pathOf(el)], styles: [css] });
    setHistory(r);
    if (r.errors && r.errors.length) { toast('err', 'Couldn’t duplicate', r.errors); return; }
    reloadFrame(F, captureState((r.created || []).map(uid => ({ uid }))));
  }

  async function createCrop(F, el, x, y) {
    if (F !== act) await activate(F);
    await save();
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) { toast('warn', 'That element has no size to crop'); return; }
    const name = slug(el.getAttribute('data-ae-name')) || slug(shortText(el).split(/\s+/).slice(0, 3).join(' ')) || ownName(el);
    const res = await api('/api/frames/crop', { frame: F.id, path: pathOf(el), w: r.width, h: r.height, vw: Math.round(parseFloat(F.iframe.style.width)) || F.size.vw, x, y, name });
    if (!res.ok) { toast('err', 'Couldn’t make the crop', [res.error]); return; }
    pendingActivate = res.frame;
    await refresh();
    toast('ok', 'Crop made', ['Its own frame: tag it separately, Build makes it its own comp.'], 3500);
  }

  // ---------- active frame ----------
  async function activate(F) {
    if (!F || F === act) return;
    await save();
    if (act) act.box.classList.remove('active');
    act = F;
    F.box.classList.add('active');
    doc = F.doc; frameEl = F.frameEl;
    selection = []; anchorSel = null;
    if (F.frameEl) open.add(F.frameEl);
    if (F.doc && F.frameEl) F.frameEl.querySelectorAll('[data-ae]').forEach(t => { let p = t.parentElement; while (p && p !== F.frameEl.parentElement) { open.add(p); p = p.parentElement; } });
    project.active = F.id;
    try { $('#alphaToggle').checked = localStorage.getItem('rippleae-alpha:' + project.id) === '1'; } catch (e) {}
    setHistory(await api('/api/frames/activate', { frame: F.id }));
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }

  // ---------- reloading without losing your place ----------
  let restore = null;
  function captureState(selectUids) {
    const openPaths = [];
    if (doc) { const root = frameEl || doc.body; [root, ...root.querySelectorAll('*')].forEach(el => { if (open.has(el)) openPaths.push(pathOf(el).join('.')); }); }
    return { openPaths, sel: selectUids || selection.map(el => ({ uid: el.getAttribute('data-ae-uid'), path: pathOf(el) })), scroll: $('#tree').scrollTop };
  }
  const byPathIn = p => p.reduce((el, i) => el && el.children[i], doc.documentElement);
  function restoreActive() {
    edits.clear(); markDirty(); selection = [];
    const root = frameEl || doc.body;
    open.add(root);
    if (restore) {
      restore.openPaths.forEach(p => { const el = p === '' ? doc.documentElement : byPathIn(p.split('.').map(Number)); if (el) open.add(el); });
      selection = restore.sel.map(x => (x.uid && doc.querySelector(`[data-ae-uid="${x.uid}"]`)) || (x.path && byPathIn(x.path))).filter(Boolean);
      selection.forEach(el => { let p = el.parentElement; while (p && p !== doc.documentElement) { open.add(p); p = p.parentElement; } });
      anchorSel = selection[selection.length - 1] || null;
    } else root.querySelectorAll('[data-ae]').forEach(t => { let p = t.parentElement; while (p && p !== root.parentElement) { open.add(p); p = p.parentElement; } });
    renderTree(); renderInspector(); drawOverlay(); updateActions();
    if (restore) { $('#tree').scrollTop = restore.scroll; restore = null; }
  }

  // ---------- overlays ----------
  function boxFor(el, cls, color, text) {
    const r = el.getBoundingClientRect();
    const b = document.createElement('div');
    b.className = 'box ' + cls;
    Object.assign(b.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    if (color) b.style.borderColor = color;
    if (text) { const t = document.createElement('span'); t.className = 'tagname'; t.textContent = text; if (color) t.style.background = color; t.style.transform = `scale(${1 / zoom})`; t.style.transformOrigin = '0 100%'; b.appendChild(t); }
    b.style.borderWidth = (cls.includes('sel') ? 2 : 1) / zoom + 'px';
    return b;
  }
  function drawOverlay() {
    for (const F of frames.values()) {
      const ov = F.overlay; ov.innerHTML = '';
      if (!F.doc || !F.size) continue;
      // where the comp ends on a whole-page frame
      if (!F.size.elementFrame && F.size.dh > F.size.h + 1) {
        const lines = F.size.offY ? [[F.size.offY, 'comp starts'], [F.size.offY + F.size.h, 'comp ends']] : [[F.size.h, `comp ends · ${F.size.h}px`]];
        for (const [y, t] of lines) { const f = document.createElement('div'); f.className = 'fold'; f.style.top = y + 'px'; f.style.borderTopWidth = 1 / zoom + 'px'; f.innerHTML = `<span style="transform:scale(${1 / zoom})">${t}</span>`; ov.appendChild(f); }
      }
      if (hoverF === F && hoverEl && !(F === act && selection.includes(hoverEl)) && F.doc.contains(hoverEl)) ov.appendChild(boxFor(hoverEl, 'hover'));
      if (F === act) selection.forEach((el, i) => {
        if (!F.doc.contains(el) || isFrame(el) && F.size.elementFrame) return;
        const c = tagOf(el) === 'component' ? compColor(el) : nearestComp(el) ? compColor(nearestComp(el)) : null;
        ov.appendChild(boxFor(el, 'sel', c, i === selection.length - 1 ? aeName(el) : null));
      });
    }
  }

  // ---------- selection ----------
  function select(el, additive) {
    if (!el) { selection = []; }
    else if (additive) { selection = selection.includes(el) ? selection.filter(s => s !== el) : [...selection, el]; }
    else selection = [el];
    anchorSel = el;
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  function updateActions() {
    const realSel = selection.filter(el => !isFrame(el));
    document.querySelectorAll('[data-needs-sel]').forEach(b => b.disabled = !realSel.length);
    document.querySelector('[data-action="build"]').disabled = !act;
    document.querySelector('[data-action="empty"]').disabled = !act;
    ['#dupBtn', '#hideBtn', '#delBtn'].forEach(id => $(id).disabled = !realSel.length);
    $('#hideBtn').textContent = realSel.length && realSel.every(el => el.hasAttribute('data-ae-hidden')) ? 'Show' : 'Hide';
    $('#selInfo').textContent = selection.length ? (selection.length === 1 ? aeName(selection[0]) : `${selection.length} layers selected`) : (act ? act.meta.name : 'Nothing selected');
  }

  // ---------- tree: every frame, the active one expanded ----------
  let rowIndex = [];
  let lastClick = { el: null, t: 0 };
  function renderTree() {
    const tree = $('#tree');
    const scroll = tree.scrollTop;
    tree.innerHTML = ''; rowIndex = [];
    const frag = document.createDocumentFragment();
    const walk = (el, depth) => {
      const ch = kids(el);
      const row = document.createElement('div');
      const t = isFrame(el) ? 'frame' : tagOf(el);
      const hid = el.hasAttribute('data-ae-hidden');
      const underHid = !hid && el.parentElement && el.parentElement.closest('[data-ae-hidden]');
      row.className = 'row' + (t ? ' tagged' : '') + (selection.includes(el) ? ' sel' : '') + (hid ? ' hidden-el' : '') + (underHid ? ' under-hidden' : '') + (t === 'frame' ? ' frame-row' : '');
      row.style.paddingLeft = (6 + depth * 14) + 'px';
      const caret = document.createElement('span');
      caret.className = 'caret' + (open.has(el) ? ' open' : '');
      caret.textContent = ch.length ? '▶' : '';
      caret.onclick = ev => { ev.stopPropagation(); open.has(el) ? open.delete(el) : open.add(el); renderTree(); };
      const ico = document.createElement('span'); ico.className = 'ico'; ico.textContent = ICON[t] || ICON[''];
      const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = t === 'frame' && act ? act.meta.name : label(el);
      row.append(caret, ico, lbl);
      if (el.getAttribute('data-ae-preset')) { const p = document.createElement('span'); p.className = 'chip preset'; p.textContent = el.getAttribute('data-ae-preset'); row.appendChild(p); }
      if (t) {
        const chip = document.createElement('span'); chip.className = 'chip ' + t; chip.textContent = t === 'frame' ? (act.meta.kind === 'crop' ? 'crop' : 'frame') : TAG_LABEL[t];
        if (t === 'component') chip.style.background = compColor(el);
        row.appendChild(chip);
      }
      row.onclick = ev => {
        const now = Date.now();
        if (lastClick.el === el && now - lastClick.t < 450 && !ev.shiftKey && !ev.metaKey) {
          lastClick = { el: null, t: 0 };
          if (isFrame(el)) renameFrame(act); else { const r = Array.from($('#tree').children).find(x => x._el === el); if (r) rename(el, r.querySelector('.lbl')); }
          return;
        }
        lastClick = { el, t: now };
        if (ev.shiftKey && anchorSel && !ev.metaKey) {
          const a = rowIndex.indexOf(anchorSel), b = rowIndex.indexOf(el);
          selection = rowIndex.slice(Math.min(a, b), Math.max(a, b) + 1);
          renderTree(); renderInspector(); drawOverlay(); updateActions();
        } else select(el, ev.metaKey || ev.ctrlKey);
      };
      row.oncontextmenu = ev => { ev.preventDefault(); if (!selection.includes(el)) select(el); showMenu(isFrame(el) ? frameMenu(act) : elementMenu(act), ev.clientX, ev.clientY); };
      row.onmouseenter = () => { hoverEl = el; hoverF = act; drawOverlay(); };
      row.onmouseleave = () => { hoverEl = null; drawOverlay(); };
      if (!isFrame(el)) {
        const eye = document.createElement('span'); eye.className = 'eye'; eye.textContent = hid ? '◌' : '◉';
        eye.title = hid ? 'Show (⇧⌘H)' : 'Hide (⇧⌘H)';
        eye.onclick = ev => { ev.stopPropagation(); toggleHidden(selection.includes(el) ? selection : [el]); };
        row.appendChild(eye);
      }
      row._el = el;
      frag.appendChild(row); rowIndex.push(el);
      if (open.has(el)) ch.forEach(c => walk(c, depth + 1));
    };
    for (const id of order) {
      const F = frames.get(id); if (!F) continue;
      if (F === act && F.doc) { walk(F.frameEl || F.doc.body, 0); continue; }
      const row = document.createElement('div');
      row.className = 'row tagged frame-row';
      row.style.paddingLeft = '6px';
      row.innerHTML = `<span class="caret">▶</span><span class="ico">▭</span><span class="lbl"></span><span class="chip frame"></span>`;
      row.querySelector('.lbl').textContent = F.meta.name;
      row.querySelector('.chip').textContent = F.meta.kind === 'crop' ? 'crop' : 'frame';
      row.onclick = async () => { await activate(F); if (F.frameEl) select(F.frameEl); fitFrame(F); };
      row.oncontextmenu = async ev => { ev.preventDefault(); await activate(F); showMenu(frameMenu(F), ev.clientX, ev.clientY); };
      frag.appendChild(row);
    }
    tree.appendChild(frag);
    tree.scrollTop = scroll;
  }
  function revealInTree(el) {
    let p = el.parentElement;
    while (p && p !== doc.documentElement) { open.add(p); p = p.parentElement; }
    renderTree();
    const row = Array.from($('#tree').children).find(r => r._el === el);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
  function highlightRow(el) { Array.from($('#tree').children).forEach(r => r.style.outline = r._el === el ? '1px dashed rgba(91,140,255,.7)' : ''); }
  function rename(el, lbl) {
    const inp = document.createElement('input');
    inp.value = el.getAttribute('data-ae-name') || '';
    inp.placeholder = aeName(el);
    lbl.innerHTML = ''; lbl.appendChild(inp); inp.focus(); inp.select();
    let done = false;
    const finish = ok => { if (done) return; done = true; if (ok) setAttr(el, 'data-ae-name', slug(inp.value)); renderTree(); renderInspector(); drawOverlay(); };
    inp.onkeydown = e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
    inp.onblur = () => finish(true);
  }
  function renameSelected() {
    const el = selection[selection.length - 1]; if (!el) return;
    if (isFrame(el)) return renameFrame(act);
    revealInTree(el);
    const r = Array.from($('#tree').children).find(x => x._el === el);
    if (r) rename(el, r.querySelector('.lbl'));
  }
  $('#tree').addEventListener('keydown', ev => {
    if (!anchorSel) return;
    const i = rowIndex.indexOf(anchorSel);
    if (ev.key === 'ArrowDown' && i < rowIndex.length - 1) { select(rowIndex[i + 1]); ev.preventDefault(); }
    if (ev.key === 'ArrowUp' && i > 0) { select(rowIndex[i - 1]); ev.preventDefault(); }
    if (ev.key === 'ArrowRight') { open.add(anchorSel); renderTree(); ev.preventDefault(); }
    if (ev.key === 'ArrowLeft') { open.delete(anchorSel); renderTree(); ev.preventDefault(); }
  });

  // ---------- inspector ----------
  function setTag(els, t) {
    els.forEach(el => { if (isFrame(el)) return; setAttr(el, 'data-ae', t || null); if (t) ensureUid(el); });
    renderTree(); renderInspector(); drawOverlay();
  }
  function setPreset(els, v) { els.forEach(s => { if (isFrame(s)) return; setAttr(s, 'data-ae-preset', v || null); if (v) ensureUid(s); }); renderTree(); renderInspector(); }
  function field(labelText, control) { const f = document.createElement('label'); f.className = 'field'; const s = document.createElement('span'); s.textContent = labelText; f.append(s, control); return f; }
  function input(value, onChange, opts = {}) {
    const i = document.createElement('input'); i.value = value || ''; if (opts.placeholder) i.placeholder = opts.placeholder; if (opts.type) i.type = opts.type; if (opts.id) i.id = opts.id;
    i.onchange = () => onChange(i.value.trim()); i.onkeydown = e => e.stopPropagation(); return i;
  }
  function selectBox(options, value, onChange) {
    const s = document.createElement('select');
    options.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; if (v === value) o.selected = true; s.appendChild(o); });
    s.onchange = () => onChange(s.value); return s;
  }
  function renderInspector() {
    const box = $('#inspector'); box.innerHTML = '';
    if (!act || !doc) { box.innerHTML = `<div class="empty">Capture a page with the Ripple Capture button in your browser.</div>`; return; }
    if (!selection.length) {
      box.innerHTML = `<div class="empty">Select a layer in the tree or click a frame.<br>Keys: 1 Component · 2 PNG · 3 Vector · 4 Text · 5 Skip · 0 None<br>Double-click words to edit them · ⌘-click picks the deepest layer<br>⌥ drag to duplicate, out of the frame to crop · right-click for more<br>All the Figma keys work: ⌃⇧? shows them</div>`;
      return;
    }
    const el = selection[selection.length - 1];
    const multi = selection.length > 1;
    const h = document.createElement('h3'); h.textContent = multi ? `${selection.length} layers` : (isFrame(el) ? act.meta.name : aeName(el));
    const sub = document.createElement('div'); sub.className = 'sub';
    sub.textContent = multi ? 'Changes apply to every selected layer' : isFrame(el) ? (act.meta.kind === 'crop' ? 'Crop frame · its own comp' : 'Page frame · its own comp') + (act.meta.origin ? ' · ' + act.meta.origin : '') : `<${el.tagName.toLowerCase()}>${el.getAttribute('data-ae-uid') ? ' · id ' + el.getAttribute('data-ae-uid') : ''}`;
    box.append(h, sub);
    if (!multi && isFrame(el)) {
      const nameIn = input(act.meta.name, v => v && renameFrameTo(act, v));
      box.append(field('Name', nameIn),
        field('Width', input(el.getAttribute('data-ae-width'), v => { setAttr(el, 'data-ae-width', parseInt(v, 10) || 1920); layoutFrame(act); drawOverlay(); }, { type: 'number', id: 'frameW' })),
        field('Height', input(el.getAttribute('data-ae-height'), v => { setAttr(el, 'data-ae-height', parseInt(v, 10) || 1080); layoutFrame(act); drawOverlay(); }, { type: 'number' })));
      const note = document.createElement('div'); note.className = 'sub';
      note.textContent = act.meta.kind === 'crop' ? 'The page lays out at its original width; this frame shows just the cropped element.' : 'The page lays out at this width (responsive pages use the matching breakpoint). The whole page height is exported; the orange line marks where the comp ends.';
      box.append(note);
      return;
    }
    const seg = document.createElement('div'); seg.className = 'seg';
    const cur = multi ? (new Set(selection.map(tagOf)).size === 1 ? tagOf(el) : null) : tagOf(el);
    ['', ...TAGS].forEach(t => { const b = document.createElement('button'); b.textContent = TAG_LABEL[t]; if (cur === t) b.className = 'on'; b.onclick = () => setTag(selection, t); seg.appendChild(b); });
    box.append(field('Tag', seg));
    if (!multi && isTextLeaf(el)) {
      const ta = document.createElement('textarea'); ta.rows = Math.min(4, Math.max(1, el.innerText.split('\n').length)); ta.value = el.innerText.replace(/\n+$/, '');
      ta.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ta.blur(); } };
      ta.onchange = () => { if (ta.value !== el.innerText.replace(/\n+$/, '')) setTextOf(act, el, ta.value); };
      box.append(field('Text', ta));
    }
    if (!multi) box.append(field('Name', input(el.getAttribute('data-ae-name'), v => { setAttr(el, 'data-ae-name', slug(v)); renderTree(); renderInspector(); drawOverlay(); updateActions(); }, { placeholder: aeName(el).split('-').pop() })));
    const preset = el.getAttribute('data-ae-preset') || '';
    box.append(field('Preset', selectBox(PRESETS.map(p => [p, p || 'None']), preset, v => setPreset(selection, v))));
    const param = (name, ph, type) => input(el.getAttribute('data-ae-' + name), v => selection.forEach(s => setAttr(s, 'data-ae-' + name, v || null)), { placeholder: ph, type });
    if (preset === 'count-up' || preset === 'count-down') {
      const g = document.createElement('div'); g.className = 'grid2';
      g.append(field('From', param('from', '0', 'number')), field('To', param('to', '100', 'number')));
      box.append(g, field('Format', param('format', '$0,0 · 0.0% · 0,0')));
    }
    if (preset === 'slide-in') {
      box.append(field('Direction', selectBox([['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right']], el.getAttribute('data-ae-dir') || 'up', v => selection.forEach(s => setAttr(s, 'data-ae-dir', v)))),
        field('Distance', param('distance', '40 px', 'number')));
    }
    if (preset) box.append(field('Frames', param('frames', '18', 'number')));
  }

  // ---------- frame operations ----------
  async function renameFrameTo(F, name) {
    await save();
    F.meta.name = slug(name) || F.meta.name;
    placeFrame(F);
    await api('/api/frames/update', { frame: F.id, name: F.meta.name });
    reloadFrame(F);
  }
  async function renameFrame(F) { const n = await askText('Rename frame', F.meta.name, 'Rename'); if (n) renameFrameTo(F, n); }
  async function duplicateFrame(F) { await save(); const r = await api('/api/frames/duplicate', { frame: F.id }); if (r.ok) { pendingActivate = r.frame; refresh(); } }
  async function deleteFrame(F) {
    await save();
    const r = await api('/api/frames/delete', { frame: F.id });
    if (!r.ok) return;
    await refresh();
    toast('', `Deleted “${F.meta.name}”`, null, 8000, { label: 'Undo', action: async () => { await api('/api/frames/restore', { frame: F.id }); pendingActivate = F.id; refresh(); } });
  }

  // ---------- menus ----------
  function selectLayerMenu(F, deep) {
    if (!deep) return null;
    const list = layersUnder(F, deep);
    if (list.length < 2) return null;
    return { label: 'Select layer', sub: list.map(n => ({ label: isFrame(n) ? act.meta.name + '  (frame)' : aeName(n) + (tagOf(n) ? '' : '  (untagged)'), check: selection.includes(n), action: () => { select(n); revealInTree(n); } })) };
  }
  function elementMenu(F, deep) {
    const els = selection.filter(e => !isFrame(e));
    const el = els[els.length - 1];
    if (!el) return frameMenu(F, deep);
    const cur = new Set(els.map(tagOf)).size === 1 ? tagOf(el) : null;
    const pre = new Set(els.map(e => e.getAttribute('data-ae-preset') || '')).size === 1 ? (el.getAttribute('data-ae-preset') || '') : null;
    const hidden = els.every(e => e.hasAttribute('data-ae-hidden'));
    const parent = parentOf(el);
    return [
      selectLayerMenu(F, deep),
      { label: 'Tag as', sub: ['component', 'png', 'vector', 'text', 'skip', ''].map(t => ({ label: TAG_LABEL[t], key: TAG_KEY[t], check: cur === t, action: () => setTag(els, t) })) },
      { label: 'Preset', sub: PRESETS.map(p => ({ label: p || 'None', check: pre === p, action: () => setPreset(els, p) })) },
      isTextLeaf(el) && els.length === 1 ? { label: 'Edit text', key: 'Enter', action: () => editText(el) } : null,
      { label: 'Rename', key: '⌘R', disabled: els.length > 1, action: renameSelected },
      { sep: true },
      { label: 'Copy', key: '⌘C', action: () => copyLayers() },
      { label: 'Cut', key: '⌘X', action: () => copyLayers(true) },
      { label: 'Paste after', key: '⌘V', disabled: !hasClip(), action: pasteLayers },
      { label: 'Duplicate', key: '⌘D', action: () => structure('duplicate') },
      { label: 'Make crop', key: '⌥ drag out', disabled: els.length > 1, action: () => createCrop(F, el) },
      { sep: true },
      { label: hidden ? 'Show' : 'Hide', key: '⇧⌘H', action: () => toggleHidden(els) },
      { label: 'Select parent', key: '⇧Enter', disabled: !parent, action: () => { select(parent); revealInTree(parent); } },
      { label: 'Select children', key: 'Enter', disabled: !kids(el).length, action: selectChildren },
      { label: 'Delete', key: '⌫', danger: true, action: () => structure('delete') },
      { sep: true },
      { label: 'Export as Vector', action: () => runAction('vector') },
      { label: 'Vector + Motion', action: () => runAction('vector-motion') },
      { label: 'Export as Raster', action: () => runAction('raster') },
      { label: 'Export as Comp', action: () => runAction('comp') },
    ];
  }
  const hasClip = () => { if (clip) return true; try { return !!localStorage.getItem('rippleae-clip'); } catch (e) { return false; } };
  function frameMenu(F, deep) {
    return [
      { head: F.meta.name + (F.meta.kind === 'crop' ? ' · crop' : '') },
      deep ? selectLayerMenu(F, deep) : null,
      deep && hasClip() ? { label: 'Paste', key: '⌘V', action: () => { select(F.frameEl); pasteLayers(); } } : null,
      { label: 'Build this frame', action: async () => { await activate(F); runAction('build'); } },
      { label: 'Build empty comp', action: async () => { await activate(F); runAction('empty'); } },
      { sep: true },
      { label: 'Rename frame…', key: 'double-click', action: () => renameFrame(F) },
      { label: 'Frame size…', action: async () => { await activate(F); select(F.frameEl); setTimeout(() => { const w = $('#frameW'); if (w) { w.focus(); w.select(); } }, 0); } },
      { label: 'Duplicate frame', action: () => duplicateFrame(F) },
      { label: 'Zoom to frame', key: '⇧2', action: () => fitFrame(F) },
      { sep: true },
      { label: 'Delete frame', danger: true, action: () => deleteFrame(F) },
    ];
  }
  function canvasMenu() {
    return [
      { label: 'Zoom to fit', key: '⇧1', action: fitAll },
      { label: 'Zoom to 100%', key: '⇧0', action: () => $('#zoomPct').click() },
      { sep: true },
      { label: 'New project…', action: newProject },
      { label: 'Import .ripple file…', action: () => $('#importFile').click() },
      { sep: true },
      { label: 'Keyboard shortcuts', key: '⌃⇧?', action: showShortcuts },
    ];
  }

  // ---------- projects ----------
  async function newProject() { const n = await askText('New project', 'Untitled', 'Create'); if (!n) return; await save(); await api('/api/projects/new', { name: n }); refresh(); }
  async function projectsMenu() {
    const r = await api('/api/projects');
    const list = (r.list || []).slice(0, 15).map(p => ({ label: p.name, key: p.frames + (p.frames === 1 ? ' frame' : ' frames'), check: p.current, action: async () => { if (p.current) return; await save(); await api('/api/projects/open', { id: p.id }); refresh(); } }));
    const has = !!project;
    const b = $('#projBtn').getBoundingClientRect();
    showMenu([
      ...(list.length ? [{ head: 'Projects' }, ...list, { sep: true }] : []),
      { label: 'New project…', action: newProject },
      { label: 'Rename project…', disabled: !has, action: async () => { const n = await askText('Rename project', project.name, 'Rename'); if (n) { await api('/api/projects/rename', { id: project.id, name: n }); refresh(); } } },
      { label: 'Duplicate project', disabled: !has, action: async () => { await save(); await api('/api/projects/duplicate', { id: project.id }); refresh(); } },
      { label: 'Delete project…', disabled: !has, danger: true, action: async () => {
        if (await confirmBox(`Delete “${project.name}”?`, 'Its frames and tags are removed from Ripple. Comps already in After Effects stay as they are.', 'Delete', true)) { await api('/api/projects/delete', { id: project.id }); refresh(); }
      } },
      { sep: true },
      { label: 'Export as .ripple file…', disabled: !has, action: async () => { await save(); location.href = '/api/projects/export?id=' + encodeURIComponent(project.id); } },
      { label: 'Import .ripple file…', action: () => $('#importFile').click() },
    ], b.left, b.bottom + 4);
  }
  $('#projBtn').onclick = projectsMenu;
  $('#importFile').onchange = async () => {
    const f = $('#importFile').files[0]; $('#importFile').value = '';
    if (!f) return;
    const text = await f.text();
    await save();
    const r = await api('/api/projects/import', { content: text });
    if (!r.ok) { toast('err', 'Couldn’t import', [r.error || 'Not a Ripple project file']); return; }
    toast('ok', `Opened “${r.name}”`, null, 3000);
    refresh();
  };
  $('#esImport').onclick = () => $('#importFile').click();
  $('#esExample').onclick = async () => { await api('/api/setup', { action: 'open-example' }); refresh(); };

  // ---------- loading the project ----------
  async function refresh() {
    info = await api('/api/info');
    syncProject(info.project);
    setHistory(info);
  }
  function syncProject(p) {
    const switched = !project || !p || project.id !== p.id;
    if (switched) {
      for (const F of frames.values()) F.box.remove();
      frames.clear(); act = null; doc = null; frameEl = null; selection = []; edits.clear();
      fitPending = true;
    }
    project = p;
    $('#projName').textContent = p ? p.name : 'No project';
    document.title = p ? `Ripple · ${p.name}` : 'Ripple';
    const empty = !p || !p.frames.length;
    $('#emptyState').hidden = !empty;
    $('#hintBar').hidden = empty;
    try { $('#alphaToggle').checked = !!p && localStorage.getItem('rippleae-alpha:' + p.id) === '1'; } catch (e) {}
    if (!p) { order = []; renderTree(); renderInspector(); updateActions(); return; }
    const ids = new Set(p.frames.map(f => f.id));
    for (const [id, F] of [...frames]) if (!ids.has(id)) { F.box.remove(); frames.delete(id); if (act === F) { act = null; doc = null; frameEl = null; selection = []; } }
    let added = null;
    for (const meta of p.frames) {
      const F = frames.get(meta.id);
      if (!F) { buildFrame(meta); added = meta.id; }
      else {
        const nameChanged = F.meta.name !== meta.name;
        Object.assign(F.meta, { name: meta.name, x: meta.x, y: meta.y, kind: meta.kind, origin: meta.origin, url: meta.url });
        placeFrame(F);
        if (nameChanged && F.loaded) reloadFrame(F);
      }
    }
    order = p.frames.map(f => f.id);
    // a capture that just arrived becomes the active frame
    if (!switched && added && !pendingActivate && p.active === added) { pendingActivate = added; toast('ok', 'New capture', [frames.get(added).meta.origin || '', 'Auto-tagged: check the tags, then send it to After Effects.'].filter(Boolean), 5000); }
    if (!act && !pendingActivate) { const F = frames.get(p.active) || frames.get(order[order.length - 1]); if (F && F.loaded) activate(F); }
    if (pendingActivate && frames.get(pendingActivate) && frames.get(pendingActivate).loaded) { const F = frames.get(pendingActivate); pendingActivate = null; activate(F).then(() => { fitFrame(F); select(F.frameEl); }); }
    renderTree(); updateActions();
    applyView();
  }

  // ---------- actions ----------
  async function runAction(action, btn) {
    btn = btn || document.querySelector(`.act[data-action="${action}"]`);
    if (!act || !doc) { toast('warn', 'No frame selected', ['Capture a page with the Ripple Capture button first.']); return; }
    const els = selection.filter(el => !isFrame(el));
    if (action !== 'build' && action !== 'empty' && !els.length) { toast('warn', 'Select a layer first'); return; }
    if (!frameEl) { toast('err', 'This frame has no frame element'); return; }
    ensureUid(frameEl);
    frameEl.querySelectorAll('[data-ae]').forEach(ensureUid);
    els.forEach(ensureUid);
    if (!(await save())) return;
    btn.classList.add('busy'); btn.disabled = true;
    try {
      const r = await api('/api/export', { frame: act.id, action, paths: els.map(pathOf), alpha: $('#alphaToggle').checked });
      if (!r.ok) { toast('err', 'Export failed', [r.error]); return; }
      const t = toast(r.warnings && r.warnings.length ? 'warn' : '', r.summary, r.warnings, 0);
      trackJob(r.id, t, action);
    } finally { btn.classList.remove('busy'); btn.disabled = false; updateActions(); }
  }
  function trackJob(id, t, action) {
    const status = document.createElement('div'); status.style.marginTop = '6px'; status.style.color = 'var(--dim)';
    status.textContent = 'Sent. Waiting for After Effects…';
    t.appendChild(status);
    const more = document.createElement('button'); more.className = 'tbtn'; more.textContent = 'What’s happening?'; more.hidden = true;
    more.onclick = () => showDiagnostics();
    t.appendChild(more);
    let n = 0;
    const tick = async () => {
      const jobs = await api('/api/jobs');
      const j = jobs[id];
      if (j && j.state === 'done') {
        t.className = 'toast ok';
        t.querySelector('b').textContent = 'Done in After Effects ✓';
        status.textContent = (j.log || '').trim();
        more.hidden = true;
        if (action === 'build' || action === 'empty') api('/api/focus-ae', {});
        setTimeout(() => t.remove(), 9000);
        return;
      }
      if (j && j.state === 'failed') { t.className = 'toast err'; status.textContent = 'After Effects: ' + (j.error || 'failed'); more.hidden = false; return; }
      // still waiting: say why, from what Ripple knows about After Effects
      if (n >= 2 && n % 2 === 0) {
        const st = await api('/api/setup').catch(() => null);
        const d = st && st.aeLink;
        if (d) {
          status.textContent = d.reason || (d.heartbeatAge !== null && d.heartbeatAge < 6000 ? 'After Effects is listening: it should come in any second…' : 'Waiting for After Effects…');
          if (n >= 6) more.hidden = false;
          if (d.automation === 'denied') { t.className = 'toast warn'; more.hidden = false; }
        } else if (n >= 6) { status.textContent = 'Still waiting for After Effects.'; more.hidden = false; }
      }
      if (++n < 900) setTimeout(tick, 1000);
    };
    tick();
  }

  // ---------- After Effects connection: what's going on, and the log ----------
  async function showDiagnostics() {
    const load = () => api('/api/setup', { action: 'log' });
    let st = await load();
    modal((m, close) => {
      m.classList.add('diag');
      const render = () => {
        const d = st.aeLink || {};
        const sec = ms => ms == null ? 'never' : ms < 1500 ? 'just now' : Math.round(ms / 1000) + ' s ago';
        const rows = [
          ['After Effects open', d.running ? 'Yes' : 'No', d.running],
          ['Ripple engine in After Effects', d.heartbeatAge == null ? 'Not started' : `Last checked ${sec(d.heartbeatAge)}` + (d.engine ? ` · v${d.engine}` : ''), d.heartbeatAge != null && d.heartbeatAge < 6000],
          ['Engine up to date', d.engine ? (d.engine === d.engineExpected ? 'Yes' : `AE has ${d.engine}, Ripple ships ${d.engineExpected}: restart After Effects`) : '—', !d.engine || d.engine === d.engineExpected],
          ['Project saved', d.saved == null ? '—' : d.saved ? 'Yes' + (d.project ? ` (${d.project})` : '') : 'No: save it so images have a home', d.saved !== false],
          ['Scripts may write files (AE setting)', st.ae && st.ae.pref === 'on' ? 'On' : st.ae && st.ae.prefPending ? 'Turns on when After Effects quits' : st.ae && st.ae.pref === 'off' ? 'Off' : 'Unknown', !(st.ae && st.ae.pref === 'off')],
          ['Ripple may control After Effects', d.automation === 'denied' ? 'Not allowed' : d.automation === 'allowed' ? 'Allowed' : 'Not asked yet', d.automation !== 'denied'],
          ['Jobs waiting', d.waiting ? `${d.waiting} (oldest ${Math.round(d.oldestWaiting / 1000)} s)` : 'None', !d.waiting || d.oldestWaiting < 8000],
        ];
        m.innerHTML = `<h4>After Effects connection</h4><p class="diag-reason"></p><div class="diag-rows"></div><div class="diag-log-head">Log <span>newest at the bottom</span></div><pre class="diag-log"></pre>
          <div class="row-btns"><button class="btn" data-a="copy">Copy log</button><button class="btn" data-a="reveal">Show log file</button>${d.automation === 'denied' ? '<button class="btn" data-a="auto">Open Automation settings</button>' : ''}<span style="flex:1"></span><button class="btn" data-a="kick">Reconnect After Effects</button><button class="btn primary" data-a="close">Done</button></div>`;
        m.querySelector('.diag-reason').textContent = d.reason || (d.heartbeatAge != null && d.heartbeatAge < 6000 ? 'Connected: After Effects is checking for jobs.' : '');
        const box = m.querySelector('.diag-rows');
        for (const [k, v, ok] of rows) { const r = document.createElement('div'); r.className = 'diag-row' + (ok ? '' : ' bad'); r.innerHTML = '<span class="dot"></span><span class="k"></span><span class="v"></span>'; r.querySelector('.k').textContent = k; r.querySelector('.v').textContent = v; box.appendChild(r); }
        const pre = m.querySelector('.diag-log'); pre.textContent = (st.log || []).join('\n') || 'Nothing logged yet.'; pre.scrollTop = pre.scrollHeight;
        m.querySelector('[data-a="close"]').onclick = () => close(true);
        m.querySelector('[data-a="copy"]').onclick = async e => { try { await navigator.clipboard.writeText((st.log || []).join('\n')); e.target.textContent = 'Copied'; } catch (er) {} };
        m.querySelector('[data-a="reveal"]').onclick = () => api('/api/setup', { action: 'reveal-log' });
        const au = m.querySelector('[data-a="auto"]'); if (au) au.onclick = () => api('/api/setup', { action: 'automation-settings' });
        m.querySelector('[data-a="kick"]').onclick = async e => { e.target.textContent = 'Reconnecting…'; e.target.disabled = true; await api('/api/setup', { action: 'kick-ae' }); st = await load(); render(); };
      };
      render();
      const iv = setInterval(async () => { if (!document.body.contains(m)) return clearInterval(iv); const sel = window.getSelection(); if (sel && String(sel)) return; st = await load(); if (!m.querySelector('[data-a="kick"]:disabled')) render(); }, 3000);
    });
  }
  $('#aeStatus').onclick = showDiagnostics;
  $('#aeStatus').style.cursor = 'pointer';

  document.querySelectorAll('.act').forEach(b => b.onclick = () => runAction(b.dataset.action, b));

  // ---------- hide / duplicate / delete / undo ----------
  function toggleHidden(els) {
    els = els.filter(el => !isFrame(el));
    if (!els.length) return;
    const hide = !els.every(el => el.hasAttribute('data-ae-hidden'));
    els.forEach(el => { setAttr(el, 'data-ae-hidden', hide ? '1' : null); if (tagOf(el)) ensureUid(el); });
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  async function structure(op, quiet) {
    const els = selection.filter(el => !isFrame(el));
    if (!els.length || !act) return;
    await save();
    const r = await api('/api/structure', { frame: act.id, op, paths: els.map(pathOf) });
    setHistory(r);
    if (r.errors && r.errors.length) toast('err', op === 'delete' ? 'Couldn’t delete' : 'Couldn’t duplicate', r.errors);
    reloadFrame(act, captureState(op === 'duplicate' && r.created ? r.created.map(uid => ({ uid })) : []));
    toast('', op === 'delete' ? `${quiet ? 'Cut' : 'Deleted'} ${els.length} layer${els.length === 1 ? '' : 's'}` : `Duplicated ${els.length} layer${els.length === 1 ? '' : 's'}`, ['⌘Z to undo'], 2500);
  }
  async function history(op) {
    if (!act) return;
    await save();
    const r = await api('/api/history', { frame: act.id, op });
    setHistory(r);
    if (!r.ok) return;
    reloadFrame(act);
    toast('', (op === 'undo' ? 'Undid ' : 'Redid ') + (r.label || 'change').toLowerCase(), null, 1800);
  }
  $('#dupBtn').onclick = () => structure('duplicate');
  $('#delBtn').onclick = () => structure('delete');
  $('#hideBtn').onclick = () => toggleHidden(selection);
  $('#undoBtn').onclick = () => history('undo');
  $('#redoBtn').onclick = () => history('redo');

  // ---------- moving the selection around the layer tree (Figma keys) ----------
  function parentOf(el) { if (!el || isFrame(el)) return null; const p = el.parentElement; return p && p !== doc.documentElement ? p : null; }
  function selectChildren() {
    const el = selection[selection.length - 1]; if (!el) return;
    const ch = kids(el); if (!ch.length) return;
    open.add(el); selection = ch; anchorSel = ch[ch.length - 1];
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  function selectSibling(dir) {
    const el = selection[selection.length - 1]; if (!el || isFrame(el)) return;
    const sib = kids(el.parentElement); if (sib.length < 2) return;
    const n = sib[(sib.indexOf(el) + dir + sib.length) % sib.length];
    select(n); revealInTree(n);
  }
  function selectAll() {
    if (!act || !frameEl) return;
    const el = selection[selection.length - 1];
    const level = el && !isFrame(el) ? kids(el.parentElement) : kids(frameEl);
    selection = level; anchorSel = level[level.length - 1];
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  function zoomToSelection() {
    const els = selection.filter(e => !isFrame(e));
    if (!els.length || !act) return fitFrame(act);
    const rs = els.map(e => e.getBoundingClientRect());
    const x1 = Math.min(...rs.map(r => r.left)), y1 = Math.min(...rs.map(r => r.top)), x2 = Math.max(...rs.map(r => r.right)), y2 = Math.max(...rs.map(r => r.bottom));
    fitTo([{ x: act.meta.x + x1 - act.size.fx, y: act.meta.y + y1 - act.size.fy, w: x2 - x1, h: y2 - y1 }], 4);
  }

  const SHORTCUTS = [
    ['Select', [['Click', 'Select a layer'], ['⌘ Click', 'Select the deepest layer under the cursor'], ['Double-click', 'Go one level in · edit text'], ['⇧ Click', 'Add to selection'], ['Right-click › Select layer', 'Pick any layer under the cursor'], ['Enter', 'Select children · edit text'], ['⇧Enter or \\', 'Select parent'], ['Tab / ⇧Tab', 'Next / previous layer'], ['⌘A', 'Select all at this level'], ['Esc', 'Deselect · stop editing']]],
    ['Edit', [['⌘C / ⌘X / ⌘V', 'Copy, cut, paste after the selection'], ['⌘D', 'Duplicate'], ['⌥ Drag', 'Duplicate where you drop it'], ['⌥ Drag out of the frame', 'Make it its own crop frame'], ['⌫', 'Delete'], ['⌘R', 'Rename'], ['⇧⌘H', 'Hide / show'], ['⌘Z / ⇧⌘Z', 'Undo / redo']]],
    ['Tag', [['1 2 3 4 5', 'Component, PNG, Vector, Text, Skip'], ['0', 'Remove tag']]],
    ['View', [['Space Drag', 'Pan'], ['⌘ Scroll · ⌘+ / ⌘−', 'Zoom'], ['⇧1', 'Zoom to fit'], ['⇧2', 'Zoom to selection'], ['⇧0', 'Zoom to 100%'], ['⌃⇧?', 'These shortcuts']]],
  ];
  function showShortcuts() {
    modal((m, close) => {
      m.classList.add('shortcuts');
      m.innerHTML = '<h4>Keyboard shortcuts</h4><div class="sc-grid"></div><div class="row-btns"><button class="btn primary">Done</button></div>';
      const g = m.querySelector('.sc-grid');
      for (const [title, rows] of SHORTCUTS) {
        const col = document.createElement('div'); col.className = 'sc-col';
        col.innerHTML = '<div class="sc-title"></div>'; col.firstChild.textContent = title;
        for (const [k, d] of rows) { const r = document.createElement('div'); r.className = 'sc-row'; r.innerHTML = '<span class="sc-d"></span><kbd></kbd>'; r.firstChild.textContent = d; r.lastChild.textContent = k; col.appendChild(r); }
        g.appendChild(col);
      }
      m.querySelector('.primary').onclick = () => close(true);
    });
  }

  // ⌘C / ⌘X / ⌘V: handled on the key, and on the copy/cut/paste events in case the app menu takes the key first
  let clipKeyAt = 0;
  const typingIn = t => t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  function onClipEvent(ev) {
    if (editing || typingIn(ev.target) || document.querySelector('.modal-bg')) return;
    if (Date.now() - clipKeyAt < 400) { ev.preventDefault(); return; }
    if (ev.type === 'paste') { ev.preventDefault(); pasteLayers(); return; }
    const els = selection.filter(el => !isFrame(el));
    if (!els.length) return;
    ev.preventDefault();
    if (ev.clipboardData) ev.clipboardData.setData('text/plain', els.map(el => el.innerText.trim()).filter(Boolean).join('\n'));
    copyLayers(ev.type === 'cut');
  }
  function bindClip(d) { ['copy', 'cut', 'paste'].forEach(t => d.addEventListener(t, onClipEvent, true)); }
  bindClip(document);

  function onKey(ev) {
    const t = ev.target;
    if (editing) {
      if (ev.key === 'Escape') { ev.preventDefault(); cancelText(); }
      else if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commitText(); }
      return;                                   // everything else (⌘C, ⌘A, arrows…) works as normal text editing
    }
    if (typingIn(t)) return;
    if (document.querySelector('.modal-bg')) return;
    const mod = ev.metaKey || ev.ctrlKey, k = ev.key.toLowerCase();
    if (ev.key === 'Escape') { closeMenu(); if (selection.length) select(null); return; }
    if (ev.key === ' ' && !mod) { ev.preventDefault(); if (!spaceDown) { spaceDown = true; canvas.classList.add('space'); } return; }
    if ((ev.key === '?' || (ev.code === 'Slash' && ev.shiftKey)) && (ev.ctrlKey || !mod)) { ev.preventDefault(); showShortcuts(); return; }
    if (mod && !ev.shiftKey && !ev.altKey && (k === 'c' || k === 'x')) { if (selection.some(e => !isFrame(e))) { ev.preventDefault(); clipKeyAt = Date.now(); copyLayers(k === 'x'); } return; }
    if (mod && !ev.shiftKey && !ev.altKey && k === 'v') { ev.preventDefault(); clipKeyAt = Date.now(); pasteLayers(); return; }
    if (mod && k === 's') { ev.preventDefault(); save(); return; }
    if (mod && k === 'z') { ev.preventDefault(); history(ev.shiftKey ? 'redo' : 'undo'); return; }
    if (mod && k === 'y') { ev.preventDefault(); history('redo'); return; }
    if (mod && k === 'd') { ev.preventDefault(); structure('duplicate'); return; }
    if (mod && k === 'r') { ev.preventDefault(); renameSelected(); return; }
    if (mod && k === 'a') { ev.preventDefault(); selectAll(); return; }
    if (mod && (k === '=' || k === '+')) { ev.preventDefault(); $('#zoomIn').click(); return; }
    if (mod && k === '-') { ev.preventDefault(); $('#zoomOut').click(); return; }
    if (mod && k === '0') { ev.preventDefault(); $('#zoomPct').click(); return; }
    if (mod && ev.shiftKey && k === 'h') { ev.preventDefault(); toggleHidden(selection); return; }
    if (ev.shiftKey && !mod && ev.code === 'Digit1') { ev.preventDefault(); fitAll(); return; }
    if (ev.shiftKey && !mod && ev.code === 'Digit2') { ev.preventDefault(); zoomToSelection(); return; }
    if (ev.shiftKey && !mod && ev.code === 'Digit0') { ev.preventDefault(); $('#zoomPct').click(); return; }
    if (!mod && (ev.key === 'Backspace' || ev.key === 'Delete')) { ev.preventDefault(); structure('delete'); return; }
    if (!mod && ev.key === 'Tab') { ev.preventDefault(); selectSibling(ev.shiftKey ? -1 : 1); return; }
    if (!mod && (ev.key === '\\' || (ev.key === 'Enter' && ev.shiftKey))) { ev.preventDefault(); const p = parentOf(selection[selection.length - 1]); if (p) { select(p); revealInTree(p); } return; }
    if (!mod && ev.key === 'Enter') {
      ev.preventDefault();
      const el = selection[selection.length - 1];
      if (selection.length === 1 && isTextLeaf(el)) editText(el); else selectChildren();
      return;
    }
    if (!mod && !ev.altKey && !ev.shiftKey) {
      const keys = { '1': 'component', '2': 'png', '3': 'vector', '4': 'text', '5': 'skip', '0': '' };
      if (keys[ev.key] !== undefined && selection.length) { setTag(selection, keys[ev.key]); ev.preventDefault(); }
    }
  }
  function onKeyUp(ev) { if (ev.key === ' ') { spaceDown = false; canvas.classList.remove('space'); } }
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);
  window.addEventListener('beforeunload', () => { if (edits.size) save(); });

  // ---------- alpha ----------
  $('#alphaToggle').onchange = () => {
    if (project) try { localStorage.setItem('rippleae-alpha:' + project.id, $('#alphaToggle').checked ? '1' : '0'); } catch (e) {}
    for (const F of frames.values()) applyPreviewStyle(F);
    toast('', $('#alphaToggle').checked ? 'Alpha on' : 'Alpha off',
      [$('#alphaToggle').checked ? 'Exports leave out the page background and each component’s own background. Build Entire Comp switches an existing comp.' : 'Backgrounds are back in exports. Build Entire Comp switches the comp back.'], 4000);
  };

  async function poll() {
    try {
      const i = await api('/api/info');
      if (!info || i.version !== info.version) { await save().catch(() => {}); info = i; syncProject(i.project); setHistory(i); }
      else info.ae = i.ae;
      const s = $('#aeStatus');
      const on = !!(i.ae && i.ae.connected), saved = !i.ae || i.ae.saved !== false;
      s.classList.toggle('on', on && saved);
      s.textContent = !on ? 'After Effects not connected' : saved ? 'After Effects connected' : 'Save your After Effects project';
      s.title = !on ? 'Click to see what’s going on' : saved ? 'Ripple is connected to After Effects' : 'Jobs wait until the project is saved: images are stored in ripple-assets next to the .aep';
    } catch (e) {}
    setTimeout(poll, 1500);
  }

  // updates: shown right in the window (the menu-bar icon can be hidden behind the notch)
  async function pollUpdate() {
    try {
      const st = await api('/api/setup');
      const u = st && st.update, b = $('#updateBtn');
      if (u && u.status === 'ready') { b.hidden = false; b.className = 'update-btn'; b.disabled = false; b.textContent = `Update to ${u.version} · Restart`; b.title = 'Restarts Ripple on the new version. Your work is saved.'; }
      else if (u && u.status === 'downloading') { b.hidden = false; b.className = 'update-btn dl'; b.disabled = true; b.textContent = `Downloading ${u.version}…`; }
      else b.hidden = true;
    } catch (e) {}
    setTimeout(pollUpdate, 20000);
  }
  $('#updateBtn').onclick = async () => { await save(); $('#updateBtn').textContent = 'Restarting…'; api('/api/setup', { action: 'install-update' }); };

  refresh().then(() => { updateActions(); renderInspector(); poll(); pollUpdate(); });
})();
