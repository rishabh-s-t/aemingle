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

function structureEdit(src, op, paths) {
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const targets = [];
  const errors = [];
  for (const p of paths) {
    const el = findByPath(doc, p);
    const loc = el && el.sourceCodeLocation;
    if (!el || !loc || loc.startOffset === undefined) { errors.push(`No element at ${p.join('.')} in the source.`); continue; }
    if (el.attrs.some(a => a.name === 'data-ae-frame')) { errors.push('The frame itself can’t be deleted or duplicated.'); continue; }
    targets.push({ el, start: loc.startOffset, end: loc.endOffset });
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
