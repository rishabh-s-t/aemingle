// Runs inside the rendered page (Playwright). Reads tags, measures elements and text,
// and builds the node lists the exporter turns into After Effects layers.
// Exposed as window.AEKit.
(function () {
  const TAGS = ['component', 'png', 'vector', 'text', 'skip'];
  const RASTER_TAGS = ['img', 'svg', 'canvas', 'video', 'picture', 'iframe', 'object', 'embed', 'input', 'textarea', 'select'];
  let K = 0;

  const frameEl = () => document.querySelector('[data-ae-frame]') || document.body;
  const fr = () => frameEl().getBoundingClientRect();
  const rel = r => { const f = fr(); return { x: r.left - f.left, y: r.top - f.top, w: r.width, h: r.height }; };

  function path(el) {
    const p = [];
    while (el && el !== document.documentElement) {
      p.unshift(Array.prototype.indexOf.call(el.parentElement.children, el));
      el = el.parentElement;
    }
    return p;
  }
  const byPath = p => p.reduce((el, i) => el && el.children[i], document.documentElement);
  const uid = el => el.getAttribute('data-ae-uid') || ('p' + path(el).join('-'));
  const key = el => { if (!el.hasAttribute('data-ae-k')) el.setAttribute('data-ae-k', String(++K)); return el.getAttribute('data-ae-k'); };
  const tagOf = el => { const t = el.getAttribute('data-ae'); return TAGS.includes(t) ? t : null; };

  function nearestComp(el) {
    const f = frameEl();
    let p = el.parentElement;
    while (p && p !== f) { if (tagOf(p) === 'component') return p; p = p.parentElement; }
    return null;
  }
  const isHidden = el => !!(el.closest && el.closest('[data-ae-hidden]'));
  const allComps = () => Array.from(frameEl().querySelectorAll('[data-ae="component"]')).filter(c => !isHidden(c));
  const taggedIn = root => Array.from(root.querySelectorAll('[data-ae]')).filter(e => !isHidden(e));

  function shadowPad(cs) {
    if (!cs.boxShadow || cs.boxShadow === 'none') return 0;
    let pad = 0;
    for (const part of cs.boxShadow.split(/,(?![^(]*\))/)) {
      if (part.includes('inset')) continue;
      const nums = (part.replace(/rgba?\([^)]*\)/, '').match(/-?[\d.]+px/g) || []).map(parseFloat);
      const [x = 0, y = 0, b = 0, s = 0] = nums;
      pad = Math.max(pad, Math.abs(x) + b + s, Math.abs(y) + b + s);
    }
    return Math.ceil(pad + 2);
  }

  function cumOpacity(el) {
    let o = 1;
    while (el && el.nodeType === 1) { o *= parseFloat(getComputedStyle(el).opacity); el = el.parentElement; }
    return o;
  }

  function visible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  }

  function boxStyle(el) {
    const cs = getComputedStyle(el);
    const pseudo = ['::before', '::after'].some(p => { const c = getComputedStyle(el, p).content; return c && c !== 'none' && c !== 'normal'; });
    return {
      bg: cs.backgroundColor, bgImage: cs.backgroundImage,
      radii: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
      borderW: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
      borderC: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor],
      borderS: [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle],
      shadow: cs.boxShadow, opacity: parseFloat(cs.opacity), pseudo,
      transform: cs.transform,
    };
  }

  function hasVisibleBox(el) {
    const s = boxStyle(el);
    const alpha = c => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return 0; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
    if (alpha(s.bg) > 0) return true;
    if (s.bgImage && s.bgImage !== 'none') return true;
    if (s.borderW.some((w, i) => parseFloat(w) > 0 && s.borderS[i] !== 'none' && alpha(s.borderC[i]) > 0)) return true;
    if (s.shadow && s.shadow !== 'none') return true;
    return s.pseudo;
  }

  // ---- text: lines, baseline, style, measured from the browser's own layout ----
  function textNodesOf(el) {
    const out = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) if (n.data.trim()) out.push(n);
    return out;
  }

  function measureText(nodes, styleEl) {
    const cs = getComputedStyle(styleEl);
    const f = fr();
    const range = document.createRange();
    const lines = [];       // {top, left, right, text}
    let cur = null;
    const transform = s => cs.textTransform === 'uppercase' ? s.toUpperCase() : cs.textTransform === 'lowercase' ? s.toLowerCase() : s;
    for (const node of nodes) {
      for (let i = 0; i < node.data.length; i++) {
        range.setStart(node, i); range.setEnd(node, i + 1);
        const rs = range.getClientRects();
        const ch = node.data[i];
        if (!rs.length || rs[0].width === 0) { if (cur && /\s/.test(ch)) cur.pending = true; continue; }
        const r = rs[0];
        if (!cur || Math.abs(r.top - cur.top) > r.height * 0.5) {
          cur = { top: r.top, left: r.left, right: r.right, text: '', pending: false };
          lines.push(cur);
        }
        if (cur.pending && cur.text) cur.text += ' ';
        cur.pending = false;
        if (/\s/.test(ch)) { cur.pending = true; continue; }
        cur.text += ch;
        cur.left = Math.min(cur.left, r.left); cur.right = Math.max(cur.right, r.right);
      }
    }
    if (!lines.length) return null;
    // baseline of the first line: a zero-size inline-block sits exactly on it
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline;';
    nodes[0].parentNode.insertBefore(probe, nodes[0]);
    const baseline = probe.getBoundingClientRect().bottom - f.top;
    probe.remove();
    const lh = cs.lineHeight === 'normal' ? parseFloat(cs.fontSize) * 1.2 : parseFloat(cs.lineHeight);
    const leading = lines.length > 1 ? (lines[1].top - lines[0].top) : lh;
    const align = { center: 'center', right: 'right', end: 'right' }[cs.textAlign] || 'left';
    const l0 = lines[0];
    const x = (align === 'left' ? l0.left : align === 'right' ? l0.right : (l0.left + l0.right) / 2) - f.left;
    return {
      content: lines.map(l => transform(l.text)).join('\r'),
      lines: lines.length,
      family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      weight: parseInt(cs.fontWeight, 10), italic: cs.fontStyle === 'italic',
      size: parseFloat(cs.fontSize), color: cs.color,
      letterSpacing: cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing),
      align, x, baseline, leading,
      rect: { x: Math.min(...lines.map(l => l.left)) - f.left, y: l0.top - f.top, w: Math.max(...lines.map(l => l.right)) - Math.min(...lines.map(l => l.left)), h: lines[lines.length - 1].top - l0.top + leading },
    };
  }

  function base(el, extra) {
    const cs = getComputedStyle(el);
    return Object.assign({
      k: key(el), uid: uid(el), path: path(el), tag: el.tagName.toLowerCase(), cls: el.classList[0] || '', aeTag: tagOf(el),
      name: el.getAttribute('data-ae-name') || '',
      preset: el.getAttribute('data-ae-preset') || null,
      params: Object.fromEntries(Array.from(el.attributes).filter(a => a.name.startsWith('data-ae-') && !['data-ae-uid', 'data-ae-name', 'data-ae-preset', 'data-ae-k'].includes(a.name)).map(a => [a.name.slice(8), a.value])),
      rect: rel(el.getBoundingClientRect()), pad: shadowPad(cs), opacity: cumOpacity(el), style: boxStyle(el),
    }, extra || {});
  }

  function compInfo(c) {
    if (!c) return null;
    const comps = allComps();
    return base(c, { index: comps.indexOf(c), taggedDesc: taggedIn(c).map(key), parentComp: nearestComp(c) ? uid(nearestComp(c)) : null });
  }

  // ---- node for an element exported by its tag (Build / Export as Comp) ----
  function tagged(el) {
    const n = base(el, { taggedDesc: taggedIn(el).map(key) });
    if (n.aeTag === 'text') n.text = measureText(textNodesOf(el), el);
    return n;
  }

  // ---- Export as Vector: rebuild an element and everything in it as native layers ----
  function explode(root) {
    const out = [];
    const rootUid = uid(root);
    function visit(el, relPath, opacity, isRoot) {
      if (!visible(el)) return;
      const t = tagOf(el);
      if (t === 'skip') return;
      const cs = getComputedStyle(el);
      const op = opacity * parseFloat(cs.opacity);
      const id = uid(el);   // same id as Build uses, so layers line up between buttons
      const common = { k: key(el), uid: id, path: path(el), tag: el.tagName.toLowerCase(), cls: el.classList[0] || '', aeTag: t, name: el.getAttribute('data-ae-name') || '',
        preset: el.getAttribute('data-ae-preset') || null, rect: rel(el.getBoundingClientRect()), pad: shadowPad(cs), opacity: op, style: boxStyle(el),
        params: Object.fromEntries(Array.from(el.attributes).filter(a => a.name.startsWith('data-ae-') && !['data-ae-uid', 'data-ae-name', 'data-ae-preset', 'data-ae-k'].includes(a.name)).map(a => [a.name.slice(8), a.value])) };
      // tagged descendants keep their tag
      if (!isRoot && t === 'png') { out.push(Object.assign(common, { mode: 'png', cutKeys: [] })); return; }
      if (!isRoot && t === 'text') { out.push(Object.assign(common, { mode: 'text', text: measureText(textNodesOf(el), el) })); return; }
      if (RASTER_TAGS.includes(common.tag)) { out.push(Object.assign(common, { mode: 'png', cutKeys: [] })); return; }
      const childEls = Array.from(el.children).filter(c => !['SCRIPT', 'STYLE', 'TEMPLATE', 'BR'].includes(c.tagName));
      const directText = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.data.trim());
      const boxOk = hasVisibleBox(el);
      const inlineOnly = directText.length > 0 && childEls.every(c => getComputedStyle(c).display.startsWith('inline') && !hasVisibleBox(c) && !RASTER_TAGS.includes(c.tagName.toLowerCase()));
      if (boxOk) {
        // if this box can't be a shape layer it becomes an image: its own text (and inline children) are baked into it
        out.push(Object.assign({}, common, { mode: 'box', cutKeys: childEls.map(key), inlineKeys: inlineOnly ? childEls.map(key) : [], hasText: directText.length > 0 }));
      }
      if (directText.length) {
        // inline-only content (text + <b>, <a>, <span>...) becomes one text layer; mixed block content splits per text run
        if (inlineOnly) {
          out.push(Object.assign({}, common, { uid: id + '#t', mode: 'text', text: measureText(textNodesOf(el), el), textOf: id }));
          return;
        }
        directText.forEach((n, i) => out.push(Object.assign({}, common, { uid: id + '#t' + i, mode: 'text', text: measureText([n], el), textOf: id })));
      }
      childEls.forEach((c, i) => visit(c, relPath ? relPath + '.' + i : String(i), op, false));
    }
    visit(root, '', cumOpacity(root.parentElement), true);
    return out;
  }

  window.AEKit = {
    collect(action, paths) {
      const f = frameEl();
      const fcs = getComputedStyle(f);
      const frame = {
        k: key(f), uid: uid(f),
        name: f.getAttribute('data-ae-frame') || document.title || 'frame',
        width: parseInt(f.getAttribute('data-ae-width') || f.getBoundingClientRect().width, 10),
        height: parseInt(f.getAttribute('data-ae-height') || window.innerHeight, 10),
        pageHeight: Math.ceil(Math.max(f.scrollHeight, f.getBoundingClientRect().height)),
        bg: fcs.backgroundColor, bgImage: fcs.backgroundImage,
        // where the frame sits on the page (an element capture isn't at 0,0)
        ox: f.getBoundingClientRect().left + window.scrollX, oy: f.getBoundingClientRect().top + window.scrollY,
        offsetY: parseFloat(f.getAttribute('data-ae-offset-y') || 0) || 0,
      };
      // the body's own colour is often on <html> or <body> rather than the frame element
      const clear = c => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
      if (clear(frame.bg)) {
        frame.bg = 'rgb(255, 255, 255)';
        for (const e of [f.parentElement, document.body, document.documentElement]) { if (!e) continue; const c = getComputedStyle(e).backgroundColor; if (!clear(c)) { frame.bg = c; break; } }
      }
      const comps = allComps().map(compInfo);
      const res = { frame, comps, topKeys: taggedIn(f).filter(e => !nearestComp(e)).map(key), roots: [], items: [], skippedHidden: 0 };
      if (action === 'build') {
        res.hiddenUids = Array.from(f.querySelectorAll('[data-ae]')).filter(isHidden).map(uid);
        res.items = taggedIn(f).filter(e => !['component', 'skip'].includes(tagOf(e)))
          .map(e => Object.assign(tagged(e), { comp: nearestComp(e) ? uid(nearestComp(e)) : null }));
      } else {
        for (const p of paths) {
          const el = byPath(p);
          if (!el) continue;
          if (isHidden(el)) { res.skippedHidden++; continue; }
          const c = tagOf(el) === 'component' ? el : nearestComp(el);
          const root = Object.assign(base(el), { isComp: tagOf(el) === 'component', comp: c ? uid(c) : null, outerComp: nearestComp(el) ? uid(nearestComp(el)) : null });
          if (action === 'vector' || action === 'vector-motion') root.nodes = explode(el);
          if (action === 'comp') {
            root.nodes = taggedIn(el).filter(e => !['component', 'skip'].includes(tagOf(e)) && nearestComp(e) === el)
              .map(e => tagged(e));
            root.taggedDesc = taggedIn(el).map(key);
          }
          res.roots.push(root);
        }
      }
      return res;
    },
  };
})();
