// Ripple AE layers panel
(() => {
  const $ = s => document.querySelector(s);
  const TAGS = ['component', 'png', 'vector', 'text', 'skip'];
  const TAG_LABEL = { '': 'None', component: 'Component', png: 'PNG', vector: 'Vector', text: 'Text', skip: 'Skip' };
  const ICON = { frame: '▭', component: '◆', png: '▣', vector: '⬠', text: 'T', skip: '⊘', '': '·' };
  const PRESETS = ['', 'count-up', 'count-down', 'chart-grow', 'progress-fill', 'fade-in', 'slide-in'];
  // After Effects label colours, in the order the importer hands them to components
  const AE_LABEL_HEX = { 1: '#B53838', 2: '#E4D84C', 3: '#A9CBC7', 4: '#E5BCC9', 5: '#A9A9CA', 6: '#E7C19E', 7: '#B3C7B3', 8: '#677DE0', 9: '#4AA44C', 10: '#8E2C9A', 11: '#E8920D', 12: '#7F452A', 13: '#F46DD6', 14: '#3DA2A5', 15: '#A89677', 16: '#1E401E' };
  const LABELS = [8, 9, 11, 10, 14, 13, 6, 3, 2, 7, 4, 12, 5, 15, 16, 1];
  const SKIP_EL = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'BR', 'HEAD', 'TITLE']);

  let info = null, doc = null, frameEl = null, scale = 1;
  let selection = [];                // elements
  let anchorSel = null;
  const open = new WeakSet();         // expanded tree nodes
  const edits = new Map();            // element -> {set:{}, remove:Set}
  let hoverEl = null;
  const iframe = $('#preview');

  // ---------- helpers ----------
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const tagOf = el => { const t = el.getAttribute('data-ae'); return TAGS.includes(t) ? t : ''; };
  const isFrame = el => el && el.hasAttribute('data-ae-frame');
  const newUid = () => 'u' + Math.random().toString(36).slice(2, 10);
  function pathOf(el) { const p = []; while (el && el !== doc.documentElement) { p.unshift(Array.prototype.indexOf.call(el.parentElement.children, el)); el = el.parentElement; } return p; }
  function kids(el) { return Array.from(el.children).filter(c => !SKIP_EL.has(c.tagName)); }
  function nearestComp(el) { let p = el.parentElement; while (p && p !== frameEl && p !== doc.body.parentElement) { if (tagOf(p) === 'component') return p; p = p.parentElement; } return null; }
  function comps() { return frameEl ? Array.from(frameEl.querySelectorAll('[data-ae="component"]')) : []; }
  function compColor(c) { const i = comps().indexOf(c); return i < 0 ? '#888' : AE_LABEL_HEX[LABELS[i % LABELS.length]]; }
  function shortText(el) { const t = (el.childElementCount === 0 ? el.textContent : Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.data).join(' ')).trim().replace(/\s+/g, ' '); return t ? (t.length > 28 ? t.slice(0, 28) + '…' : t) : ''; }
  function label(el) {
    if (isFrame(el)) return el.getAttribute('data-ae-frame') || 'frame';
    if (el.getAttribute('data-ae-name')) return el.getAttribute('data-ae-name');
    const t = shortText(el);
    if (t) return `“${t}”`;
    return el.tagName.toLowerCase() + (el.classList[0] ? '.' + el.classList[0] : '');
  }
  function aeName(el) {
    if (isFrame(el)) return slug(el.getAttribute('data-ae-frame')) || 'frame';
    const role = () => /^H[1-6]$/.test(el.tagName) ? 'heading' : tagOf(el) === 'text' ? 'text' : el.tagName === 'IMG' ? 'image' : el.tagName === 'svg' ? 'icon' : (slug(el.classList[0]) || el.tagName.toLowerCase());
    const own = slug(el.getAttribute('data-ae-name')) || (tagOf(el) === 'component' ? 'component' : role());
    if (tagOf(el) === 'component') return own;
    const c = nearestComp(el);
    return c ? aeName(c) + '-' + own : own;
  }

  // ---------- edits ----------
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

  // every change is written into the HTML a moment later (no Save button), and can be undone with ⌘Z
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
    if (!edits.size) { markDirty(); return true; }
    const list = [];
    for (const [el, e] of edits) list.push({ path: pathOf(el), tag: el.tagName.toLowerCase(), set: e.set, remove: [...e.remove] });
    edits.clear();
    saving = api('/api/save', { edits: list });
    const r = await saving;
    saving = null;
    setHistory(r);
    markDirty();
    if (!r.ok) { toast('err', 'Some tags could not be saved', r.errors || [r.error]); return false; }
    return true;
  }

  // ---------- server ----------
  async function api(url, body) {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    return res.json().catch(() => ({ ok: false, error: res.statusText }));
  }

  // ---------- toasts ----------
  function toast(kind, title, lines, ms) {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = `<button class="x">✕</button><b></b><span class="msg"></span>`;
    t.querySelector('b').textContent = title;
    if (lines && lines.length) { const ul = document.createElement('ul'); lines.slice(0, 8).forEach(l => { const li = document.createElement('li'); li.textContent = l; ul.appendChild(li); }); t.appendChild(ul); }
    t.querySelector('.x').onclick = () => t.remove();
    $('#toasts').appendChild(t);
    if (ms !== 0) setTimeout(() => t.remove(), ms || 7000);
    return t;
  }

  // ---------- loading ----------
  async function load() {
    info = await api('/api/info');
    const has = !!info.page;
    $('#emptyState').hidden = has;
    $('#stage').hidden = !has;
    $('#pageName').textContent = has ? info.page : 'No page';
    $('#origin').textContent = info.origin ? '· ' + info.origin : '';
    setHistory(info);
    loadCaptures();
    if (!has) { doc = null; selection = []; renderTree(); renderInspector(); updateActions(); $('#frameLabel').textContent = ''; document.title = 'Ripple AE'; return; }
    try { $('#alphaToggle').checked = localStorage.getItem('rippleae-alpha:' + info.page) === '1'; } catch (e) {}
    document.title = 'Ripple AE · ' + info.page;
    iframe.src = info.pageUrl + '?t=' + Date.now();
  }

  // ---------- captures menu ----------
  async function loadCaptures() {
    const r = await api('/api/captures');
    const sel = $('#captures');
    sel.innerHTML = '<option value="">Captures…</option>';
    (r.list || []).slice(0, 40).forEach(c => {
      const o = document.createElement('option');
      let host = c.origin || c.file;
      try { host = new URL(c.origin).hostname.replace(/^www\./, '') + new URL(c.origin).pathname.replace(/\/$/, ''); } catch (e) {}
      o.value = c.file;
      o.textContent = `${c.current ? '● ' : ''}${host} · ${new Date(c.mtime).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
      sel.appendChild(o);
    });
  }
  $('#captures').onchange = async () => {
    const f = $('#captures').value;
    if (!f) return;
    await save();
    await api('/api/open', { file: f });
    restore = null;
    await load();
  };
  // ---------- reloading without losing your place ----------
  let restore = null;
  function captureState(selectUids) {
    const openPaths = [];
    if (doc) { const root = frameEl || doc.body; [root, ...root.querySelectorAll('*')].forEach(el => { if (open.has(el)) openPaths.push(pathOf(el).join('.')); }); }
    return { openPaths, sel: selectUids || selection.map(el => ({ uid: el.getAttribute('data-ae-uid'), path: pathOf(el) })), scroll: $('#tree').scrollTop };
  }
  function reloadPage(state) { if (!info || !info.pageUrl) return; restore = state || captureState(); iframe.src = info.pageUrl + '?t=' + Date.now(); }
  const byPathIn = p => p.reduce((el, i) => el && el.children[i], doc.documentElement);

  function applyPreviewStyle() {
    if (!doc) return;
    let st = doc.getElementById('ripple-ae-preview');
    if (!st) { st = doc.createElement('style'); st.id = 'ripple-ae-preview'; (doc.head || doc.documentElement).appendChild(st); }
    const alpha = $('#alphaToggle').checked;
    st.textContent = '[data-ae-hidden]{visibility:hidden!important}' + (alpha ?
      'html,body,[data-ae-frame]{background:transparent!important}[data-ae="component"]{background:transparent!important;box-shadow:none!important;border-color:transparent!important}' : '');
    $('#stage').classList.toggle('alpha', alpha);
  }

  iframe.addEventListener('load', () => {
    doc = iframe.contentDocument;
    frameEl = doc.querySelector('[data-ae-frame]');
    edits.clear(); markDirty(); selection = [];
    applyPreviewStyle();
    const root = frameEl || doc.body;
    open.add(root);
    if (restore) {
      restore.openPaths.forEach(p => { const el = byPathIn(p.split('.').map(Number)); if (el) open.add(el); });
      selection = restore.sel.map(x => (x.uid && doc.querySelector(`[data-ae-uid="${x.uid}"]`)) || (x.path && byPathIn(x.path))).filter(Boolean);
      selection.forEach(el => { let p = el.parentElement; while (p && p !== doc.documentElement) { open.add(p); p = p.parentElement; } });
      anchorSel = selection[selection.length - 1] || null;
    } else {
      // open everything that leads to a tag
      root.querySelectorAll('[data-ae]').forEach(t => { let p = t.parentElement; while (p && p !== root.parentElement) { open.add(p); p = p.parentElement; } });
    }
    sizeFrame();
    if (!restore) scrollToFrame();
    bindPreview();
    renderTree(); renderInspector(); drawOverlay(); updateActions();
    if (restore) { $('#tree').scrollTop = restore.scroll; restore = null; }
    if (!frameEl) toast('warn', 'No frame on this page', ['Select the element that is your screen (usually the top-level wrapper) and press “Make frame” in the inspector.'], 0);
  });

  function frameSize() {
    if (!frameEl) return { w: doc.documentElement.clientWidth || 1920, h: 1080, vw: doc.documentElement.clientWidth || 1920 };
    const w = parseInt(frameEl.getAttribute('data-ae-width') || frameEl.getBoundingClientRect().width || 1920, 10);
    return { w, h: parseInt(frameEl.getAttribute('data-ae-height') || 1080, 10), vw: parseInt(frameEl.getAttribute('data-ae-viewport') || w, 10) };
  }
  // element captures and "visible screen" captures open scrolled to their part of the page
  function scrollToFrame() {
    if (!doc || !frameEl) return;
    const win = iframe.contentWindow;
    if (frameEl !== doc.documentElement && frameEl !== doc.body) { const r = frameEl.getBoundingClientRect(); win.scrollTo(0, r.top + win.scrollY); }
    else if (frameEl.getAttribute('data-ae-offset-y')) win.scrollTo(0, parseFloat(frameEl.getAttribute('data-ae-offset-y')));
  }
  function sizeFrame() {
    if (!doc) return;
    const { w, h, vw } = frameSize();
    // the page lays out at its viewport width; the stage shows just the frame (an element capture is cropped to the element)
    const elementFrame = frameEl && frameEl !== doc.documentElement && frameEl !== doc.body;
    const fx = elementFrame ? Math.max(0, frameEl.getBoundingClientRect().left + iframe.contentWindow.scrollX) : 0;
    const W = w;
    iframe.style.width = Math.max(w, vw) + 'px'; iframe.style.height = h + 'px';
    $('#shift').style.left = -fx + 'px';
    const c = $('#canvas').getBoundingClientRect();
    scale = Math.min((c.width - 64) / W, (c.height - 64) / h, 1);
    const st = $('#stage');
    st.style.width = W + 'px'; st.style.height = h + 'px';
    st.style.transform = `scale(${scale})`;
    st.style.left = Math.max(32, (c.width - W * scale) / 2) + 'px';
    st.style.top = Math.max(32, (c.height - h * scale) / 2) + 'px';
    $('#frameLabel').textContent = `${frameEl ? frameEl.getAttribute('data-ae-frame') : 'no frame'} · ${w}×${h}${vw !== w ? ` (page laid out at ${vw}px)` : ''} · ${Math.round(scale * 100)}%`;
    drawOverlay();
  }
  window.addEventListener('resize', sizeFrame);

  // ---------- preview interaction ----------
  function bindPreview() {
    const pick = ev => { let el = ev.target; if (el.nodeType !== 1) el = el.parentElement; return el; };
    doc.addEventListener('mousemove', ev => { const el = pick(ev); if (el !== hoverEl) { hoverEl = el; drawOverlay(); highlightRow(el); } }, true);
    doc.addEventListener('mouseleave', () => { hoverEl = null; drawOverlay(); }, true);
    doc.addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation();
      let el = pick(ev);
      // Alt-click picks the deepest element; a plain click climbs to the nearest tagged ancestor if there is one
      if (!ev.altKey) { let p = el; while (p && p !== doc.body) { if (tagOf(p) || isFrame(p)) { el = p; break; } p = p.parentElement; } }
      select(el, ev.shiftKey || ev.metaKey || ev.ctrlKey);
      revealInTree(el);
    }, true);
    doc.addEventListener('submit', ev => ev.preventDefault(), true);
    doc.addEventListener('keydown', onKey, true);
    iframe.contentWindow.addEventListener('scroll', drawOverlay);
  }

  function boxFor(el, cls, color, text) {
    const r = el.getBoundingClientRect();
    const b = document.createElement('div');
    b.className = 'box ' + cls;
    Object.assign(b.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    if (color) b.style.borderColor = color;
    if (text) { const t = document.createElement('span'); t.className = 'tagname'; t.textContent = text; if (color) t.style.background = color; t.style.transform = `scale(${1 / scale})`; t.style.transformOrigin = '0 100%'; b.appendChild(t); }
    b.style.borderWidth = (cls.includes('sel') ? 2 : 1) / scale + 'px';
    return b;
  }
  function drawOverlay() {
    const ov = $('#overlay'); ov.innerHTML = '';
    if (!doc) return;
    if (frameEl && frameEl !== doc.documentElement && frameEl !== doc.body) ov.appendChild(boxFor(frameEl, 'frame-outline'));
    if (hoverEl && !selection.includes(hoverEl)) ov.appendChild(boxFor(hoverEl, 'hover'));
    selection.forEach((el, i) => {
      const c = tagOf(el) === 'component' ? compColor(el) : nearestComp(el) ? compColor(nearestComp(el)) : null;
      ov.appendChild(boxFor(el, 'sel', c, i === selection.length - 1 ? aeName(el) : null));
    });
  }

  // ---------- selection ----------
  function select(el, additive) {
    if (additive) { selection = selection.includes(el) ? selection.filter(s => s !== el) : [...selection, el]; }
    else selection = el ? [el] : [];
    anchorSel = el;
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  function updateActions() {
    const realSel = selection.filter(el => !isFrame(el));
    document.querySelectorAll('[data-needs-sel]').forEach(b => b.disabled = !realSel.length);
    ['#dupBtn', '#hideBtn', '#delBtn'].forEach(id => $(id).disabled = !realSel.length);
    $('#hideBtn').textContent = realSel.length && realSel.every(el => el.hasAttribute('data-ae-hidden')) ? 'Show' : 'Hide';
    $('#selInfo').textContent = selection.length ? (selection.length === 1 ? aeName(selection[0]) : `${selection.length} layers selected`) : 'Nothing selected';
  }

  // ---------- tree ----------
  let rowIndex = [];
  let lastClick = { el: null, t: 0 };
  function renderTree() {
    const tree = $('#tree');
    const scroll = tree.scrollTop;
    tree.innerHTML = ''; rowIndex = [];
    if (!doc) return;
    const root = frameEl || doc.body;
    const frag = document.createDocumentFragment();
    const walk = (el, depth) => {
      const ch = kids(el);
      const row = document.createElement('div');
      const t = isFrame(el) ? 'frame' : tagOf(el);
      const hid = el.hasAttribute('data-ae-hidden');
      const underHid = !hid && el.parentElement && el.parentElement.closest('[data-ae-hidden]');
      row.className = 'row' + (t ? ' tagged' : '') + (selection.includes(el) ? ' sel' : '') + (hid ? ' hidden-el' : '') + (underHid ? ' under-hidden' : '');
      row.style.paddingLeft = (6 + depth * 14) + 'px';
      const caret = document.createElement('span');
      caret.className = 'caret' + (open.has(el) ? ' open' : '');
      caret.textContent = ch.length ? '▶' : '';
      caret.onclick = ev => { ev.stopPropagation(); open.has(el) ? open.delete(el) : open.add(el); renderTree(); };
      const ico = document.createElement('span'); ico.className = 'ico'; ico.textContent = ICON[t] || ICON[''];
      const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = label(el);
      row.append(caret, ico, lbl);
      if (el.getAttribute('data-ae-preset')) { const p = document.createElement('span'); p.className = 'chip preset'; p.textContent = el.getAttribute('data-ae-preset'); row.appendChild(p); }
      if (t) {
        const chip = document.createElement('span'); chip.className = 'chip ' + t; chip.textContent = t === 'frame' ? 'frame' : TAG_LABEL[t];
        if (t === 'component') chip.style.background = compColor(el);
        row.appendChild(chip);
      }
      row.onclick = ev => {
        // rows are rebuilt on every click, so double-click is detected here
        const now = Date.now();
        if (lastClick.el === el && now - lastClick.t < 450 && !ev.shiftKey && !ev.metaKey && !isFrame(el)) {
          lastClick = { el: null, t: 0 };
          const r = Array.from($('#tree').children).find(x => x._el === el);
          if (r) rename(el, r.querySelector('.lbl'));
          return;
        }
        lastClick = { el, t: now };
        if (ev.shiftKey && anchorSel && !ev.metaKey) {
          const a = rowIndex.indexOf(anchorSel), b = rowIndex.indexOf(el);
          selection = rowIndex.slice(Math.min(a, b), Math.max(a, b) + 1);
          renderTree(); renderInspector(); drawOverlay(); updateActions();
        } else select(el, ev.metaKey || ev.ctrlKey);
      };
      row.onmouseenter = () => { hoverEl = el; drawOverlay(); };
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
    walk(root, 0);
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
  function highlightRow(el) {
    Array.from($('#tree').children).forEach(r => r.style.outline = r._el === el ? '1px dashed rgba(91,140,255,.7)' : '');
  }
  function rename(el, lbl) {
    const inp = document.createElement('input');
    inp.value = el.getAttribute('data-ae-name') || '';
    inp.placeholder = aeName(el);
    lbl.innerHTML = ''; lbl.appendChild(inp); inp.focus(); inp.select();
    const done = ok => { if (ok) setAttr(el, 'data-ae-name', slug(inp.value)); renderTree(); renderInspector(); drawOverlay(); };
    inp.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
    inp.onblur = () => done(true);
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
  function field(labelText, control) { const f = document.createElement('label'); f.className = 'field'; const s = document.createElement('span'); s.textContent = labelText; f.append(s, control); return f; }
  function input(value, onChange, opts = {}) {
    const i = document.createElement('input'); i.value = value || ''; if (opts.placeholder) i.placeholder = opts.placeholder; if (opts.type) i.type = opts.type;
    i.onchange = () => onChange(i.value.trim()); i.onkeydown = e => e.stopPropagation(); return i;
  }
  function selectBox(options, value, onChange) {
    const s = document.createElement('select');
    options.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; if (v === value) o.selected = true; s.appendChild(o); });
    s.onchange = () => onChange(s.value); return s;
  }

  function renderInspector() {
    const box = $('#inspector'); box.innerHTML = '';
    if (!doc) return;
    if (!selection.length) {
      box.innerHTML = `<div class="empty">Select a layer in the tree or click the preview.<br>Keys: 1 Component · 2 PNG · 3 Vector · 4 Text · 5 Skip · 0 None<br>⌘D duplicate · ⌫ delete · ⇧⌘H hide · ⌘Z undo<br>Alt-click the preview to pick the deepest element.</div>`;
      return;
    }
    const el = selection[selection.length - 1];
    const multi = selection.length > 1;
    const h = document.createElement('h3'); h.textContent = multi ? `${selection.length} layers` : aeName(el);
    const sub = document.createElement('div'); sub.className = 'sub';
    sub.textContent = multi ? 'Changes apply to every selected layer' : `<${el.tagName.toLowerCase()}>${el.getAttribute('data-ae-uid') ? ' · id ' + el.getAttribute('data-ae-uid') : ''}`;
    box.append(h, sub);

    if (!multi && isFrame(el)) {
      box.append(
        field('Name', input(el.getAttribute('data-ae-frame'), v => { setAttr(el, 'data-ae-frame', slug(v) || 'frame'); renderTree(); renderInspector(); sizeFrame(); })),
        field('Width', input(el.getAttribute('data-ae-width'), v => { setAttr(el, 'data-ae-width', parseInt(v, 10) || 1920); sizeFrame(); }, { type: 'number' })),
        field('Height', input(el.getAttribute('data-ae-height'), v => { setAttr(el, 'data-ae-height', parseInt(v, 10) || 1080); sizeFrame(); }, { type: 'number' })));
      const note = document.createElement('div'); note.className = 'sub'; note.textContent = 'The page lays out at this width (responsive pages use the matching breakpoint). The whole page height is exported.';
      box.append(note);
      return;
    }

    const seg = document.createElement('div'); seg.className = 'seg';
    const cur = multi ? (new Set(selection.map(tagOf)).size === 1 ? tagOf(el) : null) : tagOf(el);
    ['', ...TAGS].forEach(t => { const b = document.createElement('button'); b.textContent = TAG_LABEL[t]; if (cur === t) b.className = 'on'; b.onclick = () => setTag(selection, t); seg.appendChild(b); });
    box.append(field('Tag', seg));

    if (!multi) box.append(field('Name', input(el.getAttribute('data-ae-name'), v => { setAttr(el, 'data-ae-name', slug(v)); renderTree(); renderInspector(); drawOverlay(); updateActions(); }, { placeholder: aeName(el).split('-').pop() })));

    const preset = el.getAttribute('data-ae-preset') || '';
    box.append(field('Preset', selectBox(PRESETS.map(p => [p, p || 'None']), preset, v => {
      selection.forEach(s => { setAttr(s, 'data-ae-preset', v || null); if (v) ensureUid(s); });
      renderTree(); renderInspector();
    })));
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

    if (!multi && !frameEl) {
      const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Make frame';
      b.onclick = () => {
        const r = el.getBoundingClientRect();
        setAttr(el, 'data-ae-frame', slug(doc.title) || 'frame'); setAttr(el, 'data-ae-width', Math.round(r.width) || 1920); setAttr(el, 'data-ae-height', 1080); ensureUid(el);
        frameEl = el; open.add(el); sizeFrame(); renderTree(); renderInspector();
      };
      box.append(b);
    }
  }

  // ---------- actions ----------
  async function runAction(action, btn) {
    if (!doc) { toast('warn', 'No page open', ['Capture one with the Ripple Capture extension first.']); return; }
    const els = selection.filter(el => !isFrame(el));
    if (action !== 'build' && !els.length) { toast('warn', 'Select a layer first'); return; }
    if (!frameEl) { toast('err', 'This page has no frame yet', ['Select the screen element and press “Make frame”.']); return; }
    // stable ids let After Effects find these layers again on the next update
    ensureUid(frameEl);
    frameEl.querySelectorAll('[data-ae]').forEach(ensureUid);
    els.forEach(ensureUid);
    if (!(await save())) return;
    btn.classList.add('busy'); btn.disabled = true;
    try {
      const r = await api('/api/export', { action, paths: els.map(pathOf), alpha: $('#alphaToggle').checked });
      if (!r.ok) { toast('err', 'Export failed', [r.error]); return; }
      const t = toast(r.warnings && r.warnings.length ? 'warn' : '', r.summary, r.warnings, 0);
      trackJob(r.id, t, action);
    } finally { btn.classList.remove('busy'); btn.disabled = false; updateActions(); }
  }
  function trackJob(id, t, action) {
    const status = document.createElement('div'); status.style.marginTop = '6px'; status.style.color = 'var(--dim)';
    const ae = info && info.ae;
    status.textContent = !(ae && ae.connected) ? 'Ready. Open After Effects and it comes in by itself.'
      : ae.saved === false ? 'Waiting: save your After Effects project and it will import (images go next to the .aep).'
      : 'Waiting for After Effects…';
    t.appendChild(status);
    let n = 0;
    const tick = async () => {
      const jobs = await api('/api/jobs');
      const j = jobs[id];
      if (j && j.state === 'done') {
        t.className = 'toast ok';
        t.querySelector('b').textContent = 'Done in After Effects ✓';
        status.textContent = (j.log || '').trim();
        if (action === 'build') api('/api/focus-ae', {});          // Build Entire Comp: jump to After Effects
        setTimeout(() => t.remove(), 9000);
        return;
      }
      if (j && j.state === 'failed') { t.className = 'toast err'; status.textContent = 'After Effects: ' + (j.error || 'failed'); return; }
      if (++n < 600) setTimeout(tick, 1000);
    };
    tick();
  }
  document.querySelectorAll('.act').forEach(b => b.onclick = () => runAction(b.dataset.action, b));

  // ---------- top bar ----------
  $('#reloadBtn').onclick = async () => { await save(); reloadPage(); };

  // ---------- hide / duplicate / delete / undo ----------
  function toggleHidden(els) {
    els = els.filter(el => !isFrame(el));
    if (!els.length) return;
    const hide = !els.every(el => el.hasAttribute('data-ae-hidden'));
    els.forEach(el => { setAttr(el, 'data-ae-hidden', hide ? '1' : null); if (tagOf(el)) ensureUid(el); });
    renderTree(); renderInspector(); drawOverlay(); updateActions();
  }
  async function structure(op) {
    const els = selection.filter(el => !isFrame(el));
    if (!els.length) return;
    await save();
    const r = await api('/api/structure', { op, paths: els.map(pathOf) });
    setHistory(r);
    if (r.errors && r.errors.length) toast('err', op === 'delete' ? 'Couldn’t delete' : 'Couldn’t duplicate', r.errors);
    const state = captureState(op === 'duplicate' && r.created ? r.created.map(uid => ({ uid })) : []);
    reloadPage(state);
    toast('', op === 'delete' ? `Deleted ${els.length} layer${els.length === 1 ? '' : 's'}` : `Duplicated ${els.length} layer${els.length === 1 ? '' : 's'}`, ['⌘Z to undo'], 2500);
  }
  async function history(op) {
    await save();
    const r = await api('/api/history', { op });
    setHistory(r);
    if (!r.ok) return;
    reloadPage();
    toast('', (op === 'undo' ? 'Undid ' : 'Redid ') + (r.label || 'change').toLowerCase(), null, 1800);
  }
  $('#dupBtn').onclick = () => structure('duplicate');
  $('#delBtn').onclick = () => structure('delete');
  $('#hideBtn').onclick = () => toggleHidden(selection);
  $('#undoBtn').onclick = () => history('undo');
  $('#redoBtn').onclick = () => history('redo');

  function onKey(ev) {
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && t.ownerDocument === document) return;
    const mod = ev.metaKey || ev.ctrlKey, k = ev.key.toLowerCase();
    if (mod && k === 's') { ev.preventDefault(); save(); return; }
    if (mod && k === 'z') { ev.preventDefault(); history(ev.shiftKey ? 'redo' : 'undo'); return; }
    if (mod && k === 'y') { ev.preventDefault(); history('redo'); return; }
    if (mod && k === 'd') { ev.preventDefault(); structure('duplicate'); return; }
    if (mod && ev.shiftKey && k === 'h') { ev.preventDefault(); toggleHidden(selection); return; }
    if (!mod && (ev.key === 'Backspace' || ev.key === 'Delete')) { ev.preventDefault(); structure('delete'); return; }
    if (!mod && !ev.altKey) {
      const keys = { '1': 'component', '2': 'png', '3': 'vector', '4': 'text', '5': 'skip', '0': '' };
      if (keys[ev.key] !== undefined && selection.length) { setTag(selection, keys[ev.key]); ev.preventDefault(); }
    }
  }
  document.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', () => { if (edits.size) save(); });

  // ---------- alpha ----------
  $('#alphaToggle').onchange = () => {
    try { localStorage.setItem('rippleae-alpha:' + info.page, $('#alphaToggle').checked ? '1' : '0'); } catch (e) {}
    applyPreviewStyle();
    toast('', $('#alphaToggle').checked ? 'Alpha on' : 'Alpha off',
      [$('#alphaToggle').checked ? 'Exports leave out the page background and each component’s own background. Run Build Entire Comp to switch an existing comp.' : 'Backgrounds are back in exports. Build Entire Comp switches the comp back.'], 4000);
  };

  async function pollAE() {
    try {
      const i = await api('/api/info');
      if (info && i.version !== info.version) {
        // a new capture arrived (or another page was opened)
        await save().catch(() => {});
        restore = null;
        const fresh = i.isCapture && i.origin;
        await load();
        if (fresh) toast('ok', 'New capture', [i.origin, 'Auto-tagged: check the tags, then send it to After Effects.'], 5000);
        setTimeout(pollAE, 1500);
        return;
      }
      info.ae = i.ae;
      const s = $('#aeStatus');
      const on = !!(i.ae && i.ae.connected), saved = !i.ae || i.ae.saved !== false;
      s.classList.toggle('on', on && saved);
      s.textContent = !on ? 'After Effects not open' : saved ? 'After Effects connected' : 'Save your After Effects project';
      s.title = !on ? 'Open After Effects. Ripple connects to it by itself.'
        : saved ? 'The Ripple AE panel is running and receiving'
        : 'Jobs wait until the project is saved: images are stored in ripple-assets next to the .aep';
    } catch (e) {}
    setTimeout(pollAE, 1500);
  }

  const ex = document.getElementById('openExample');
  if (ex) ex.onclick = async e => { e.preventDefault(); await api('/api/setup', { action: 'open-example' }); };
  load().then(() => { updateActions(); pollAE(); });
})();
