// Ripple Capture: runs inside the page. Freezes the page (or one element) into a static,
// self-contained HTML document, auto-tags it for Ripple AE, and hands it to the background worker.
(() => {
  if (window.__rippleCapture) return;
  window.__rippleCapture = true;

  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const words = (s, n) => slug(String(s || '').trim().split(/\s+/).slice(0, n).join(' '));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const alphaOf = c => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return 0; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };

  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type !== 'ripple-start') return;
    if (msg.mode === 'element') pick(msg);
    else run(msg, null);
  });

  // ---------------------------------------------------------------- pick an element
  function pick(opts) {
    const box = document.createElement('div');
    const tip = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #3d6df0;background:rgba(61,109,240,.08);border-radius:2px;transition:all .05s';
    tip.style.cssText = 'position:fixed;z-index:2147483647;left:50%;top:14px;transform:translateX(-50%);background:#1b1c1f;color:#fff;font:12px -apple-system,Inter,sans-serif;padding:8px 12px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.35);pointer-events:none';
    tip.textContent = 'Click an element to capture it · ↑ selects the parent · Esc cancels';
    document.documentElement.append(box, tip);
    let cur = null;
    const show = el => {
      cur = el;
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      tip.textContent = `${el.tagName.toLowerCase()}${el.classList[0] ? '.' + el.classList[0] : ''} · ${Math.round(r.width)}×${Math.round(r.height)}  — click to capture · ↑ parent · Esc cancel`;
    };
    const move = e => { const el = document.elementFromPoint(e.clientX, e.clientY); if (el && el !== box && el !== tip) show(el); };
    const done = () => { document.removeEventListener('mousemove', move, true); document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true); box.remove(); tip.remove(); };
    const click = e => { e.preventDefault(); e.stopPropagation(); const el = cur; done(); if (el) run(opts, el); };
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); done(); }
      if (e.key === 'ArrowUp' && cur && cur.parentElement && cur.parentElement !== document.documentElement) { e.preventDefault(); show(cur.parentElement); }
    };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
  }

  // ---------------------------------------------------------------- capture
  async function run(opts, target) {
    const banner = note('Capturing…');
    try {
      const sx = scrollX, sy = scrollY;
      if (opts.mode === 'page' || opts.mode === 'custom') await loadLazy();
      window.scrollTo(sx, sy);
      await sleep(60);
      const payload = capture(opts, target, sx, sy);
      banner.textContent = 'Sending to Ripple AE…';
      chrome.runtime.sendMessage({ type: 'ripple-captured', payload, port: opts.port }, r => {
        banner.textContent = r && r.ok ? 'Captured ✓ Opening the layers panel' : 'Capture failed: ' + ((r && r.error) || 'is the Ripple AE app running?');
        setTimeout(() => banner.remove(), r && r.ok ? 1500 : 5000);
      });
    } catch (e) {
      banner.textContent = 'Capture failed: ' + e.message;
      setTimeout(() => banner.remove(), 5000);
    }
  }

  function note(text) {
    const n = document.createElement('div');
    n.setAttribute('data-ripple-ui', '');
    n.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;background:#1b1c1f;color:#fff;font:12px -apple-system,Inter,sans-serif;padding:10px 14px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.35)';
    n.textContent = text;
    document.documentElement.appendChild(n);
    return n;
  }

  // scroll through the page once so lazy-loaded images and sections are there
  async function loadLazy() {
    const h = () => document.documentElement.scrollHeight;
    for (let y = 0, i = 0; y < h() && i < 30; y += innerHeight * 0.9, i++) { window.scrollTo(0, y); await sleep(120); }
    window.scrollTo(0, 0);
    await sleep(150);
  }

  function capture(opts, target, sx, sy) {
    const doc = document.documentElement;
    const frame = target || doc;
    const title = document.title || location.hostname;
    const frameAttrs = { 'data-ae-frame': (target ? words(target.getAttribute('aria-label') || target.id || (target.innerText || '').slice(0, 60), 3) : '') || words(title, 4) || 'capture' };
    frameAttrs['data-ae-uid'] = 'cap' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);   // every capture is its own comp
    if (opts.mode === 'element') {
      const r = target.getBoundingClientRect();
      Object.assign(frameAttrs, { 'data-ae-width': Math.round(r.width), 'data-ae-height': Math.round(r.height), 'data-ae-viewport': innerWidth });
    } else if (opts.mode === 'custom') {
      Object.assign(frameAttrs, { 'data-ae-width': opts.size.w, 'data-ae-height': opts.size.h });
    } else {
      Object.assign(frameAttrs, { 'data-ae-width': innerWidth, 'data-ae-height': innerHeight });
      if (opts.mode === 'visible' && sy > 0) frameAttrs['data-ae-offset-y'] = Math.round(sy);
    }

    // 1. tag on the live page, where the layout can be measured
    const tagged = opts.autotag ? autoTag(frame) : [];

    // 2. clone and freeze
    const origAll = [doc, ...doc.querySelectorAll('*')];
    const clone = doc.cloneNode(true);
    const cloneAll = [clone, ...clone.querySelectorAll('*')];
    const fixedShift = opts.mode === 'visible' ? sy : 0;
    for (let i = 0; i < origAll.length; i++) freeze(origAll[i], cloneAll[i], fixedShift);
    tagged.forEach(el => Array.from(el.attributes).forEach(a => { if (a.name.startsWith('data-ae')) el.removeAttribute(a.name); }));

    const cFrame = target ? cloneAll[origAll.indexOf(target)] : clone;
    for (const [k, v] of Object.entries(frameAttrs)) cFrame.setAttribute(k, String(v));

    clone.querySelectorAll('script, noscript, link[rel~="stylesheet"], link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="dns-prefetch"], link[rel~="preconnect"], style, meta[http-equiv], base, [data-ripple-ui]').forEach(e => e.remove());
    let head = clone.querySelector('head');
    if (!head) { head = document.createElement('head'); clone.insertBefore(head, clone.firstChild); }
    const pre = document.createElement('div');
    pre.innerHTML = `<meta charset="utf-8"><base href="${esc(location.href)}"><meta name="ripple-origin" content="${esc(location.href)}"><meta name="ripple-captured" content="${new Date().toISOString()}">`;
    head.prepend(...pre.childNodes);
    head.appendChild(document.createComment('RIPPLE-STYLES'));
    // scrolling containers show their scrolled position; the page itself starts at the top
    clone.style.setProperty('scroll-behavior', 'auto');

    const body = clone.querySelector('body') || clone;
    const restore = document.createElement('script');
    restore.setAttribute('data-ripple', 'scroll');
    restore.textContent = "document.querySelectorAll('[data-ripple-scroll]').forEach(function(e){var p=e.getAttribute('data-ripple-scroll').split(',');e.scrollLeft=+p[0];e.scrollTop=+p[1];});";
    body.appendChild(restore);
    const html = '<!DOCTYPE html>\n' + clone.outerHTML;
    return { html, sheets: collectCss(), url: location.href, title, mode: opts.mode, tagged: tagged.length };
  }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

  function freeze(o, c, fixedShift) {
    if (!c || o.nodeType !== 1) return;
    const tag = o.tagName;
    for (const a of Array.from(c.attributes)) if (/^on/i.test(a.name)) c.removeAttribute(a.name);
    if (tag === 'IMG') {
      const src = o.currentSrc || o.src;
      if (src) c.setAttribute('src', src);
      ['srcset', 'sizes', 'loading', 'decoding'].forEach(a => c.removeAttribute(a));
      return;
    }
    if (tag === 'SOURCE' && o.parentElement && o.parentElement.tagName === 'PICTURE') { c.remove(); return; }
    if (tag === 'CANVAS' || tag === 'VIDEO') {
      const r = o.getBoundingClientRect(), img = document.createElement('img');
      try {
        let url;
        if (tag === 'CANVAS') url = o.toDataURL('image/png');
        else { const cv = document.createElement('canvas'); cv.width = o.videoWidth || r.width; cv.height = o.videoHeight || r.height; cv.getContext('2d').drawImage(o, 0, 0, cv.width, cv.height); url = cv.toDataURL('image/png'); }
        img.src = url;
      } catch (e) { if (tag === 'VIDEO' && o.poster) img.src = o.poster; }
      img.setAttribute('style', (o.getAttribute('style') || '') + `;width:${r.width}px;height:${r.height}px;object-fit:cover;display:${getComputedStyle(o).display === 'inline' ? 'inline-block' : getComputedStyle(o).display}`);
      if (o.className && typeof o.className === 'string') img.className = o.className;
      Array.from(o.attributes).filter(a => a.name.startsWith('data-ae')).forEach(a => img.setAttribute(a.name, a.value));
      c.replaceWith(img);
      return;
    }
    if (tag === 'IFRAME' || tag === 'EMBED' || tag === 'OBJECT') {
      const r = o.getBoundingClientRect(), d = document.createElement('div');
      d.setAttribute('style', `width:${r.width}px;height:${r.height}px;background:#eceef2;display:${getComputedStyle(o).display === 'inline' ? 'inline-block' : getComputedStyle(o).display}`);
      d.className = o.className && typeof o.className === 'string' ? o.className : '';
      c.replaceWith(d);
      return;
    }
    if (tag === 'INPUT') {
      if (o.type === 'checkbox' || o.type === 'radio') { if (o.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); }
      else if (o.type !== 'password' && o.type !== 'file') c.setAttribute('value', o.value);
      else if (o.type === 'password') c.setAttribute('value', o.value ? '••••••••' : '');
    } else if (tag === 'TEXTAREA') c.textContent = o.value;
    else if (tag === 'SELECT') Array.from(c.options).forEach((opt, i) => { if (o.options[i] && o.options[i].selected) opt.setAttribute('selected', ''); else opt.removeAttribute('selected'); });
    else if (tag === 'DETAILS' && o.open) c.setAttribute('open', '');
    else if (tag === 'DIALOG' && o.open) c.setAttribute('open', '');

    const cs = getComputedStyle(o);
    // position: fixed would stick to the exporter's tall viewport: pin it where it is
    if (cs.position === 'fixed') {
      const r = o.getBoundingClientRect();
      c.style.setProperty('position', 'absolute', 'important');
      c.style.setProperty('top', (r.top + fixedShift) + 'px', 'important');
      c.style.setProperty('left', (r.left + scrollX) + 'px', 'important');
      c.style.setProperty('width', r.width + 'px', 'important');
      c.style.setProperty('height', r.height + 'px', 'important');
      c.style.setProperty('right', 'auto', 'important');
      c.style.setProperty('bottom', 'auto', 'important');
      c.style.setProperty('margin', '0', 'important');
      c.style.setProperty('box-sizing', 'border-box', 'important');
    }
    // inner scroll positions (carousels, scrolled panels) are restored by a tiny script in the capture
    if ((o.scrollTop || o.scrollLeft) && o !== document.documentElement && o !== document.body) c.setAttribute('data-ripple-scroll', `${Math.round(o.scrollLeft)},${Math.round(o.scrollTop)}`);
    // open shadow DOM (web components) becomes declarative shadow DOM, which renders without JavaScript
    if (o.shadowRoot) {
      const t = document.createElement('template');
      t.setAttribute('shadowrootmode', 'open');
      let css = '';
      try { (o.shadowRoot.adoptedStyleSheets || []).forEach(sh => { css += Array.from(sh.cssRules).map(r => r.cssText).join('\n'); }); } catch (e) {}
      t.innerHTML = (css ? `<style>${css}</style>` : '') + o.shadowRoot.innerHTML;
      c.insertBefore(t, c.firstChild);
    }
  }

  // every stylesheet in order, read from the CSSOM (so CSS-in-JS rules come along too)
  function collectCss() {
    const out = [];
    const read = sheet => {
      try {
        let t = '';
        for (const r of sheet.cssRules) {
          if (r.type === 3 && r.styleSheet) { const inner = read(r.styleSheet); t += inner !== null ? (r.media && r.media.mediaText ? `@media ${r.media.mediaText}{${inner}}` : inner) : r.cssText; }
          else t += r.cssText + '\n';
        }
        return t;
      } catch (e) { return null; }
    };
    for (const s of Array.from(document.styleSheets)) {
      if (s.disabled) continue;
      const owner = s.ownerNode;
      if (owner && owner.closest && owner.closest('[data-ripple-ui]')) continue;
      out.push({ href: s.href, base: s.href || location.href, media: s.media ? s.media.mediaText : '', text: read(s) });
    }
    try { (document.adoptedStyleSheets || []).forEach(s => out.push({ href: null, base: location.href, media: '', text: read(s) })); } catch (e) {}
    return out;
  }

  // ---------------------------------------------------------------- auto-tag
  // Cards and major sections become components; headings, big text and numbers become live text
  // (numbers get a count-up); images, icons and buttons become PNGs. Everything else bakes in.
  function autoTag(frame) {
    const tagged = [];
    const fr = frame.getBoundingClientRect();
    const frameArea = Math.max(1, fr.width * Math.max(fr.height, 1));
    const set = (el, attrs) => { for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== '') el.setAttribute(k, String(v)); tagged.push(el); };
    const visible = el => { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    const effBg = el => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (alphaOf(c) > 0) return c; } return 'rgb(255, 255, 255)'; };
    const boxy = el => {
      const cs = getComputedStyle(el);
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && !/url\(/.test(cs.backgroundImage)) return true;
      if (cs.boxShadow && cs.boxShadow !== 'none') return true;
      if (['Top', 'Right', 'Bottom', 'Left'].filter(s => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none' && alphaOf(cs['border' + s + 'Color']) > 0.05).length >= 3) return true;
      return alphaOf(cs.backgroundColor) > 0.05 && el.parentElement && cs.backgroundColor !== effBg(el.parentElement);
    };
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'BR', 'HEAD', 'META', 'LINK']);
    const MEDIA = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'PICTURE', 'IFRAME']);
    const isButton = el => el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || (el.tagName === 'A' && boxy(el));
    const nameOf = el => {
      const h = el.querySelector('h1,h2,h3,h4,h5,h6,[class*="title" i],strong,b');
      const firstLine = (el.innerText || '').split('\n').map(t => t.trim()).find(t => t && t.length <= 40 && /[a-z]/i.test(t));
      return words(el.getAttribute('aria-label'), 3) || (h && words(h.textContent, 3)) || (firstLine && words(firstLine, 3)) || slug(el.id) ||
        slug(Array.from(el.classList).find(c => c.length > 2 && !/[0-9]{3}|^css-|^sc-|^_|jsx|[A-Z].*[0-9]/.test(c)) || '') || el.tagName.toLowerCase();
    };
    const T = el => el.tagName.toUpperCase();
    const isComp = el => {
      if (!visible(el) || MEDIA.has(T(el)) || isButton(el) || el.tagName === 'A') return false;
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 44) return false;
      if (r.width * r.height > frameArea * 0.8) return false;
      if (!el.textContent.trim() && !el.querySelector('img,svg,canvas,video')) return false;
      if (['NAV', 'HEADER', 'FOOTER', 'ASIDE'].includes(T(el)) && r.width > fr.width * 0.5) return true;
      return boxy(el);
    };
    const NUM = /^([^\d\s-]{0,3})\s?(-?\d[\d,]*(?:\.\d+)?)\s?([%a-zA-Z+×x]{0,4})$/;
    const numberPreset = text => {
      const m = NUM.exec(text.trim());
      if (!m) return null;
      const raw = m[2], val = parseFloat(raw.replace(/,/g, ''));
      if (!isFinite(val) || (/^(19|20)\d\d$/.test(raw) && !m[1] && !m[3])) return null;
      const dec = raw.includes('.') ? raw.split('.')[1].length : 0;
      return { 'data-ae-preset': 'count-up', 'data-ae-from': 0, 'data-ae-to': val, 'data-ae-format': m[1] + (raw.includes(',') ? '0,0' : '0') + (dec ? '.' + '0'.repeat(dec) : '') + m[3] };
    };
    const textOnly = el => Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim()) &&
      Array.from(el.children).every(c => getComputedStyle(c).display.startsWith('inline') && !MEDIA.has(c.tagName.toUpperCase()) && !boxy(c));

    // elements inside a component (or loose on the page)
    function inner(root, comp) {
      for (const el of root.children) {
        if (SKIP.has(T(el)) || !visible(el)) continue;
        if (comp === null && isComp(el)) { set(el, { 'data-ae': 'component', 'data-ae-name': nameOf(el) }); inner(el, el); continue; }
        const r = el.getBoundingClientRect();
        if (MEDIA.has(T(el))) { if (r.width >= 20 && r.height >= 20) set(el, { 'data-ae': 'png', 'data-ae-name': words(el.getAttribute('alt') || el.getAttribute('aria-label'), 3) || (T(el) === 'SVG' ? 'icon' : 'image') }); continue; }
        if (isButton(el) && r.width >= 36) { set(el, { 'data-ae': 'png', 'data-ae-name': (words(el.textContent, 3) || 'button') }); continue; }
        if (textOnly(el)) {
          const cs = getComputedStyle(el), text = el.innerText.trim();
          const big = parseFloat(cs.fontSize) >= 18 || parseInt(cs.fontWeight, 10) >= 600 || /^H[1-6]$/.test(el.tagName);
          const num = numberPreset(text);
          if (text && text.length <= 90 && (big || num)) {
            set(el, Object.assign({ 'data-ae': 'text', 'data-ae-name': words(text, 3) || 'text' }, num || {}));
            continue;
          }
        }
        inner(el, comp);
      }
    }
    inner(frame, null);
    // keep the layer count sane on huge pages: only the 30 biggest components stay components
    const comps = tagged.filter(e => e.getAttribute('data-ae') === 'component');
    if (comps.length > 30) {
      comps.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; })
        .slice(30).forEach(c => { c.removeAttribute('data-ae'); c.removeAttribute('data-ae-name'); });
    }
    return tagged;
  }
})();
