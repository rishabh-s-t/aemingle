// Writes data-ae-* attribute edits back into the HTML source with minimal changes:
// only the edited attributes are touched, the rest of the file stays byte-for-byte the same.
const parse5 = require('parse5');

const isEl = n => n && n.tagName;
const esc = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

function findByPath(doc, p) {
  let el = doc.childNodes.find(n => n.tagName === 'html');
  for (const i of p) {
    if (!el) return null;
    el = el.childNodes.filter(isEl)[i];
  }
  return el || null;
}

function patchHtml(src, edits) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const ops = [];
  const errors = [];
  for (const e of edits) {
    const el = findByPath(doc, e.path);
    if (!el || (e.tag && el.tagName !== e.tag)) { errors.push(`No <${e.tag || '?'}> at ${e.path.join('.')} in the source (does the page build itself with JavaScript?)`); continue; }
    const loc = el.sourceCodeLocation && el.sourceCodeLocation.startTag;
    if (!loc) { errors.push(`<${el.tagName}> at ${e.path.join('.')} isn't written in the source, so it can't hold tags.`); continue; }
    const attrLoc = loc.attrs || {};
    const tagText = src.slice(loc.startOffset, loc.endOffset);
    const insertAt = loc.endOffset - (tagText.endsWith('/>') ? 2 : 1);
    for (const [name, value] of Object.entries(e.set || {})) {
      const text = value === '' ? name : `${name}="${esc(value)}"`;
      if (attrLoc[name]) ops.push({ start: attrLoc[name].startOffset, end: attrLoc[name].endOffset, text });
      else ops.push({ start: insertAt, end: insertAt, text: ' ' + text, order: Object.keys(e.set).indexOf(name) });
    }
    for (const name of e.remove || []) {
      const a = attrLoc[name];
      if (!a) continue;
      let s = a.startOffset;
      while (s > 0 && /\s/.test(src[s - 1])) s--;
      ops.push({ start: s, end: a.endOffset, text: '' });
    }
  }
  // apply from the end so earlier offsets stay valid; inserts at the same spot keep their order
  ops.sort((a, b) => b.start - a.start || (b.order || 0) - (a.order || 0));
  let out = src;
  for (const op of ops) out = out.slice(0, op.start) + op.text + out.slice(op.end);
  return { html: out, errors };
}

module.exports = { patchHtml };

// Structural edits: delete or duplicate whole elements in the source.
function newUid() { return 'u' + Math.random().toString(36).slice(2, 10); }

function structureEdit(src, op, paths, styles) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const targets = [];
  const errors = [];
  for (const p of paths) {
    const el = findByPath(doc, p);
    const loc = el && el.sourceCodeLocation;
    if (!el || !loc || loc.startOffset === undefined) { errors.push(`No element at ${p.join('.')} in the source.`); continue; }
    if (el.attrs.some(a => a.name === 'data-ae-frame')) { errors.push('The frame itself can’t be deleted or duplicated.'); continue; }
    targets.push({ el, start: loc.startOffset, end: loc.endOffset, style: styles && styles[paths.indexOf(p)] });
  }
  // drop targets nested inside other targets
  const outer = targets.filter(t => !targets.some(o => o !== t && o.start <= t.start && o.end >= t.end));
  outer.sort((a, b) => b.start - a.start);
  let out = src;
  const created = [];
  for (const t of outer) {
    const lineStart = out.lastIndexOf('\n', t.start - 1) + 1;
    const before = out.slice(lineStart, t.start);
    const indent = /^\s*$/.test(before) ? before : '';
    if (op === 'delete') {
      let s = t.start, e = t.end;
      // remove the whole line if the element was alone on it
      const lineEnd = out.indexOf('\n', e);
      if (indent === before && /^\s*$/.test(out.slice(e, lineEnd < 0 ? out.length : lineEnd))) { s = lineStart; e = lineEnd < 0 ? out.length : lineEnd + 1; }
      out = out.slice(0, s) + out.slice(e);
    } else if (op === 'duplicate') {
      let copy = out.slice(t.start, t.end).replace(/\s+data-ae-uid\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, '');
      const uid = newUid();
      const tagEnd = copy.indexOf('>');
      let startTag = copy.slice(0, tagEnd), rest = copy.slice(tagEnd);
      startTag = startTag.replace(/data-ae-name\s*=\s*"([^"]*)"/, (m, n) => `data-ae-name="${n}-copy"`);
      if (t.style) startTag = addStyle(startTag, t.style);
      if (startTag.endsWith('/')) startTag = startTag.slice(0, -1).trimEnd() + ` data-ae-uid="${uid}" /`;
      else startTag += ` data-ae-uid="${uid}"`;
      copy = startTag + rest;
      out = out.slice(0, t.end) + (indent ? '\n' + indent : '') + copy + out.slice(t.end);
      created.push(uid);
    }
  }
  return { html: out, errors, created };
}

module.exports.structureEdit = structureEdit;

// add CSS declarations to a start tag (as text, "<div class=..." without the closing ">")
function addStyle(startTag, css) {
  const self = startTag.endsWith('/');
  let t = self ? startTag.slice(0, -1).trimEnd() : startTag;
  const m = t.match(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/);
  if (m) {
    const cur = (m[2] !== undefined ? m[2] : m[3]).trim().replace(/;?$/, ';');
    t = t.replace(m[0], ` style="${esc((cur === ';' ? '' : cur + ' ') + css)}"`);
  } else t += ` style="${esc(css)}"`;
  return self ? t + ' /' : t;
}

const escText = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Change the words of a text layer: replaces what's between its start and end tags
function setText(src, path, text) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const el = findByPath(doc, path);
  const loc = el && el.sourceCodeLocation;
  if (!el || !loc || !loc.startTag) return { html: src, error: 'That text isn’t written in the page source, so it can’t be edited here.' };
  if (el.childNodes.some(n => n.tagName && n.tagName !== 'br')) return { html: src, error: 'This layer has other layers inside it: double-click the words themselves.' };
  if (!loc.endTag) return { html: src, error: 'That element has no closing tag in the source.' };
  const body = String(text).split('\n').map(escText).join('<br>');
  return { html: src.slice(0, loc.startTag.endOffset) + body + src.slice(loc.endTag.startOffset) };
}

// Paste copied layers: each piece of HTML goes in after the anchor (or at the end of the frame)
function pasteHtml(src, anchorPath, pieces) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  let at, indent = '';
  const anchor = anchorPath && findByPath(doc, anchorPath);
  const isFrameEl = anchor && anchor.attrs.some(a => a.name === 'data-ae-frame');
  if (anchor && !isFrameEl && anchor.sourceCodeLocation) {
    at = anchor.sourceCodeLocation.endOffset;
    const ls = src.lastIndexOf('\n', anchor.sourceCodeLocation.startOffset - 1) + 1;
    const before = src.slice(ls, anchor.sourceCodeLocation.startOffset);
    if (/^\s*$/.test(before)) indent = before;
  } else {
    const fr = isFrameEl ? anchor : findFrameNode(doc);
    const l = fr && fr.sourceCodeLocation;
    if (!l || !l.endTag) return { html: src, errors: ['Couldn’t find where to paste.'], created: [] };
    at = l.endTag.startOffset;
  }
  const created = [];
  const out = pieces.map(h => {
    let c = String(h).replace(/\s+data-ae-uid\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, '');
    const uid = newUid(); created.push(uid);
    const e = c.indexOf('>');
    let st = c.slice(0, e);
    st = st.endsWith('/') ? st.slice(0, -1).trimEnd() + ` data-ae-uid="${uid}" /` : st + ` data-ae-uid="${uid}"`;
    return st + c.slice(e);
  });
  const text = out.map(c => (indent ? '\n' + indent : '\n') + c).join('');
  return { html: src.slice(0, at) + text + src.slice(at), errors: [], created };
}
module.exports.setText = setText;
module.exports.pasteHtml = pasteHtml;


// ---------- frames ----------
const FRAME_ATTRS = ['data-ae-frame', 'data-ae-width', 'data-ae-height', 'data-ae-viewport', 'data-ae-offset-y', 'data-ae-uid'];

function pathOfNode(node) {
  const p = [];
  while (node && node.parentNode && node.tagName !== 'html') {
    p.unshift(node.parentNode.childNodes.filter(isEl).indexOf(node));
    node = node.parentNode;
  }
  return p;
}
function findFrameNode(doc) {
  const stack = [doc];
  while (stack.length) {
    const n = stack.shift();
    if (n.attrs && n.attrs.some(a => a.name === 'data-ae-frame')) return n;
    if (n.childNodes) stack.push(...n.childNodes);
    if (n.content && n.content.childNodes) {}            // <template> contents aren't frames
  }
  return null;
}

// what the page's frame element says about itself
function frameInfo(src) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const n = findFrameNode(doc);
  if (!n) return null;
  const a = Object.fromEntries(n.attrs.map(x => [x.name, x.value]));
  return { path: pathOfNode(n), name: a['data-ae-frame'], width: parseInt(a['data-ae-width'], 10) || null, height: parseInt(a['data-ae-height'], 10) || null, uid: a['data-ae-uid'] || null };
}

function setFrameAttrs(src, set) {
  const fi = frameInfo(src);
  if (!fi) return src;
  return patchHtml(src, [{ path: fi.path, set }]).html;
}

// A crop: the same page, with the frame moved onto one element (laid out at the source's width)
function makeCrop(src, elPath, { name, width, height, viewport }) {
  const fi = frameInfo(src);
  const edits = [];
  const same = fi && fi.path.join('.') === elPath.join('.');
  if (fi && !same) edits.push({ path: fi.path, remove: FRAME_ATTRS });
  edits.push({ path: elPath, set: { 'data-ae-frame': name, 'data-ae-width': String(Math.round(width)), 'data-ae-height': String(Math.round(height)),
    'data-ae-viewport': String(Math.round(viewport)), 'data-ae-uid': 'f' + Math.random().toString(36).slice(2, 10) }, remove: same ? [] : ['data-ae-offset-y'] });
  const r = patchHtml(src, edits);
  if (r.errors.length) throw new Error(r.errors[0]);
  return r.html;
}

module.exports.frameInfo = frameInfo;
module.exports.setFrameAttrs = setFrameAttrs;
module.exports.makeCrop = makeCrop;
