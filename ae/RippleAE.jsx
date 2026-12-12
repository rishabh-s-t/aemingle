/*  Ripple - After Effects engine and panel.
    Installed and kept up to date by the Ripple app (Scripts/ScriptUI Panels and Scripts/Startup).
    It watches ~/Library/Application Support/RippleAE/inbox for jobs sent from Ripple
    and builds or updates layers. It never changes existing keyframes.                     */

(function (thisObj) {
    var R = $.global.RippleAE = $.global.RippleAE || {};
    R.version = "2.2.0";
    R.home = R.home || (Folder.userData.fsName + "/RippleAE");
    R.IMPORT_FOLDER = "HTML Imports";

    // AE label colours: 0 none, 1 red, 2 yellow, 3 aqua, 4 pink, 5 lavender, 6 peach, 7 sea foam,
    // 8 blue, 9 green, 10 purple, 11 orange, 12 brown, 13 fuchsia, 14 cyan, 15 sandstone, 16 dark green
    var LABELS = [8, 9, 11, 10, 14, 13, 6, 3, 2, 7, 4, 12, 5, 15, 16, 1];
    var NEUTRAL = 0;
    var ACTION_NAMES = { build: "Build Entire Comp", empty: "Build Empty Comp", vector: "Export as Vector", "vector-motion": "Export as Vector + Motion", raster: "Export as Raster", comp: "Export as Comp" };

    // ------------------------------------------------------------------ small helpers
    function now() { return new Date().getTime(); }
    function inArr(a, v) { for (var i = 0; i < a.length; i++) if (a[i] === v) return true; return false; }
    function readText(f) { f.encoding = "UTF-8"; if (!f.open("r")) throw new Error("Can't read " + f.fsName); var s = f.read(); f.close(); return s; }
    function writeText(f, s) { f.encoding = "UTF-8"; if (f.open("w")) { f.write(s); f.close(); return true; } return false; }
    function readJSON(f) { return eval("(" + readText(f) + ")"); }
    function ensureFolder(p) { var f = new Folder(p); if (!f.exists) f.create(); return f; }
    function tp(l) { return l.property("ADBE Transform Group"); }
    function keyed(p) { return p && (p.numKeys > 0 || (p.expressionEnabled && p.expression !== "")); }
    function hasKeys(group) {
        if (!group) return false;
        if (group.propertyType === PropertyType.PROPERTY) return group.numKeys > 0;
        for (var i = 1; i <= group.numProperties; i++) if (hasKeys(group.property(i))) return true;
        return false;
    }
    // a log file both sides can read: ~/Library/Application Support/RippleAE/ae-log.txt
    function stamp() { var d = new Date(); function p(n) { return (n < 10 ? "0" : "") + n; } return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds()); }
    R.fileLog = function (msg) {
        try {
            var f = new File(R.home + "/ae-log.txt");
            ensureFolder(R.home);
            f.encoding = "UTF-8";
            if (f.exists && f.length > 400000) {           // keep it small: drop the older half
                if (f.open("r")) { var all = f.read(); f.close(); if (f.open("w")) { f.write(all.substring(all.length - 200000)); f.close(); } }
            }
            if (f.open("a")) { f.writeln(stamp() + "  AE  " + msg); f.close(); }
        } catch (e) {}
    };
    R.log = function (msg) {
        R.fileLog(msg);
        R.lines = R.lines || [];
        R.lines.unshift(msg);
        if (R.lines.length > 60) R.lines.length = 60;
        if (R.ui && R.ui.list) {
            try {
                R.ui.list.removeAll();
                for (var i = 0; i < R.lines.length; i++) R.ui.list.add("item", R.lines[i]);
            } catch (e) {}
        }
    };

    // ------------------------------------------------------------------ identity (layer comments)
    // A layer we manage carries "ripple:<uid>|<x>|<y>" in its comment: its id, plus where the HTML had it last time
    function parseTag(c) {
        if (!c || c.indexOf("ripple:") !== 0) return null;
        var p = c.substring(7).split("|");
        return { uid: p[0], x: p.length > 1 ? parseFloat(p[1]) : null, y: p.length > 2 ? parseFloat(p[2]) : null, hidden: p[3] === "h" };
    }
    function tagLayer(l, uid, x, y, hidden) { l.comment = "ripple:" + uid + "|" + Math.round(x * 100) / 100 + "|" + Math.round(y * 100) / 100 + (hidden ? "|h" : ""); }
    function indexComp(comp) {
        var map = {};
        for (var i = 1; i <= comp.numLayers; i++) { var t = parseTag(comp.layer(i).comment); if (t) map[t.uid] = comp.layer(i); }
        return map;
    }
    function kindOf(l) {
        if (l instanceof TextLayer) return "text";
        if (l instanceof ShapeLayer) return "shape";
        if (l.nullLayer) return "null";
        if (l.source && l.source instanceof CompItem) return "precomp";
        if (l.source && l.source.mainSource && l.source.mainSource instanceof SolidSource) return "solid";
        return "png";
    }
    function findItem(test) {
        for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); if (test(it)) return it; }
        return null;
    }
    // the "rest" value of a property: its last keyframe if animated (e.g. a pop-in ends at 100%), else its value
    function rest(p) { return p.numKeys > 0 ? p.keyValue(p.numKeys) : p.value; }
    function layerScale(l) { return rest(tp(l).property("ADBE Scale"))[0] / 100 || 1; }
    function parentScale(l) {
        var s = 1, p = l.parent;
        while (p) { s *= layerScale(p); p = p.parent; }
        return s || 1;
    }
    // parent a new layer to a rig layer by layout, not by where things happen to be at the current time,
    // so a new child lines up with an already-animated parent
    function attach(l, parent, ox, oy) {
        var tag = parseTag(parent.comment);
        if (!tag || tag.x === null) { l.parent = parent; return; }
        var tr = tp(l), pos = tr.property("ADBE Position"), scl = tr.property("ADBE Scale");
        var w = pos.value, ws = scl.value[0] / 100;
        var pws = layerScale(parent) * parentScale(parent);
        var pa = rest(tp(parent).property("ADBE Anchor Point"));
        l.setParentWithJump(parent);
        pos.setValue([pa[0] + (w[0] - (tag.x - ox)) / pws, pa[1] + (w[1] - (tag.y - oy)) / pws]);
        scl.setValue([100 * ws / pws, 100 * ws / pws]);
    }

    // ------------------------------------------------------------------ job runner
    function Run(job, folder) {
        this.job = job;
        this.folder = folder;
        this.n = { created: 0, updated: 0, unchanged: 0, retired: 0, presets: 0, presetSkips: 0, keptPos: 0 };
        this.notes = [];
        this.missingFonts = {};
        var F = job.frame;
        // everything Ripple brings in lives in one folder at the top of the project
        this.projFolder = findItem(function (it) { return it instanceof FolderItem && it.name === R.IMPORT_FOLDER && it.parentFolder === app.project.rootFolder; });
        if (!this.projFolder) this.projFolder = app.project.items.addFolder(R.IMPORT_FOLDER);
        this.assetFolder = this.projFolder;
        this.tidyOldFolders(F.name);
        // images always live next to the saved project: <project folder>/ripple-assets/<frame>/
        var projFile = app.project.file;
        if (!projFile) throw new Error("Save the After Effects project first");
        ensureFolder(projFile.parent.fsName + "/ripple-assets");
        this.lib = ensureFolder(projFile.parent.fsName + "/ripple-assets/" + F.name);
        this.migrateLibrary(projFile.parent.fsName + "/ripple-assets");
    }

    // older versions made a "<frame>" folder (with "<frame>-assets" inside) per import: fold them into the one folder
    Run.prototype.tidyOldFolders = function (name) {
        var root = app.project.rootFolder, target = this.projFolder, moved = 0;
        var olds = [];
        for (var i = 1; i <= root.numItems; i++) {
            var f = root.item(i);
            if (!(f instanceof FolderItem) || f === target || f.name !== name) continue;
            var hasAssets = false;
            for (var j = 1; j <= f.numItems; j++) if (f.item(j) instanceof FolderItem && f.item(j).name === name + "-assets") hasAssets = true;
            if (hasAssets) olds.push(f);
        }
        for (var k = 0; k < olds.length; k++) {
            var f2 = olds[k], items = [], subs = [];
            for (var a = 1; a <= f2.numItems; a++) { var it = f2.item(a); if (it instanceof FolderItem && it.name === name + "-assets") { subs.push(it); for (var b = 1; b <= it.numItems; b++) items.push(it.item(b)); } else items.push(it); }
            for (var c = 0; c < items.length; c++) { items[c].parentFolder = target; moved++; }
            for (var d = 0; d < subs.length; d++) if (subs[d].numItems === 0) subs[d].remove();
            if (f2.numItems === 0) f2.remove();
        }
        if (moved) this.notes.push("Moved " + moved + " item" + (moved === 1 ? "" : "s") + " from the old \"" + name + "\" folder into \"" + R.IMPORT_FOLDER + "\"");
    };

    // images imported by older versions into ~/Documents/RippleAE/library move next to the project
    Run.prototype.migrateLibrary = function (assetsRoot) {
        var libRoot = new Folder(Folder.myDocuments.fsName + "/RippleAE/library").fsName, moved = 0;
        for (var i = 1; i <= app.project.numItems; i++) {
            var it = app.project.item(i);
            if (!(it instanceof FootageItem) || !it.file) continue;
            var f = it.file.fsName;
            if (f.indexOf(libRoot + "/") !== 0) continue;
            var rel = f.substring(libRoot.length + 1);
            var dest = new File(assetsRoot + "/" + rel);
            ensureFolder(dest.parent.fsName);
            if (!dest.exists && !it.file.copy(dest.fsName)) continue;
            try { it.replace(dest); moved++; } catch (e) {}
        }
        if (moved) this.notes.push("Moved " + moved + " image" + (moved === 1 ? "" : "s") + " into ripple-assets next to the project");
    };

    Run.prototype.importPng = function (png) {
        var src = new File(this.folder.fsName + "/assets/" + png.file);
        if (!src.exists) throw new Error("Missing image " + png.file);
        var dest = new File(this.lib.fsName + "/" + png.file.replace(/\.png$/i, "") + "-" + this.job.id + ".png");
        if (!src.copy(dest.fsName)) throw new Error("Couldn't copy " + png.file + " (allow scripts to write files in AE settings)");
        var item = app.project.importFile(new ImportOptions(dest));
        item.parentFolder = this.assetFolder;
        return item;
    };

    // ---- target: the main comp, or a component's own precomp (with its offset) ----
    Run.prototype.target = function (comp, ox, oy) { return { comp: comp, ox: ox || 0, oy: oy || 0, map: indexComp(comp) }; };

    Run.prototype.frameComp = function () {
        var F = this.job.frame, tag = "ripple-frame:" + F.uid;
        var c = findItem(function (it) { return it instanceof CompItem && (it.comment === tag || it.comment.indexOf(tag + "|") === 0); });
        var isNew = !c;
        if (!c) {
            c = app.project.items.addComp(F.name, F.width, F.height, 1, 10, this.job.fps);
            c.comment = tag;
            c.parentFolder = this.projFolder;
            this.notes.push("Created comp \"" + F.name + "\"");
        }
        // Alpha switched since the last Build: background layers may change type (solid <-> null, image <-> null)
        var wasAlpha = c.comment.indexOf("|alpha") > 0;
        this.alphaChanged = !isNew && wasAlpha !== !!this.job.alpha;
        if (this.job.action === "build" || (this.job.action === "empty" && isNew)) c.comment = tag + (this.job.alpha ? "|alpha" : "");
        if (this.job.action === "empty" && !isNew) this.notes.push("\"" + c.name + "\" already exists: opened it, nothing changed");
        if (this.alphaChanged && this.job.action === "build") this.notes.push(this.job.alpha ? "Alpha on: page and component backgrounds left out" : "Alpha off: backgrounds back in");
        return c;
    };

    Run.prototype.precompFor = function (cuid) {
        var pre = "ripple-precomp:" + this.job.frame.uid + ":" + cuid + ":";
        var c = findItem(function (it) { return it instanceof CompItem && it.comment.indexOf(pre) === 0; });
        if (!c) return null;
        var p = c.comment.substring(pre.length).split(":");
        return this.target(c, parseFloat(p[0]), parseFloat(p[1]));
    };

    // ---- creating layers (positions in world/page pixels, converted to the target comp) ----
    Run.prototype.createLayer = function (t, s) {
        var comp = t.comp, l, tr;
        if (s.kind === "png") {
            l = comp.layers.add(this.importPng(s.png));
            var k = 100 / this.job.pngScale;
            tp(l).property("ADBE Scale").setValue([k, k]);
            tp(l).property("ADBE Position").setValue([s.png.box.x + s.png.box.w / 2 - t.ox, s.png.box.y + s.png.box.h / 2 - t.oy]);
        } else if (s.kind === "shape") {
            l = comp.layers.addShape();
            this.buildShape(l, s.shape);
            tr = tp(l);
            tr.property("ADBE Anchor Point").setValue([0, 0]);
            tr.property("ADBE Position").setValue([s.rect.x + s.rect.w / 2 - t.ox, s.rect.y + s.rect.h / 2 - t.oy]);
        } else if (s.kind === "text") {
            l = comp.layers.addText(s.text.content);
            this.styleText(l, s.text);
            var b = l.sourceRectAtTime(0, false), ax = b.left + b.width / 2, ay = b.top + b.height / 2;
            tr = tp(l);
            tr.property("ADBE Anchor Point").setValue([ax, ay]);
            tr.property("ADBE Position").setValue([s.text.x + ax - t.ox, s.text.baseline + ay - t.oy]);
        } else if (s.kind === "null") {
            l = comp.layers.addNull();
            tp(l).property("ADBE Position").setValue([s.x - t.ox, s.y - t.oy]);
        } else if (s.kind === "solid") {
            l = comp.layers.addSolid(s.color, s.name, s.w, s.h, 1);
            tp(l).property("ADBE Position").setValue([s.w / 2, s.h / 2]);
            l.source.parentFolder = this.assetFolder;
        }
        l.name = s.name;
        if (s.opacity !== undefined && s.opacity < 1 && s.kind !== "png") tp(l).property("ADBE Opacity").setValue(Math.round(s.opacity * 1000) / 10);
        return l;
    };

    Run.prototype.buildShape = function (l, sh) {
        var root = l.property("ADBE Root Vectors Group");
        var grp = root.addProperty("ADBE Vector Group");
        grp.name = "rect";
        var c = grp.property("ADBE Vectors Group");
        var inset = sh.stroke ? sh.stroke.width : 0;
        var rect = c.addProperty("ADBE Vector Shape - Rect");
        rect.property("ADBE Vector Rect Size").setValue([sh.w - inset, sh.h - inset]);
        rect.property("ADBE Vector Rect Roundness").setValue(Math.max(0, sh.radius - inset / 2));
        if (sh.stroke) {
            var st = c.addProperty("ADBE Vector Graphic - Stroke");
            st.property("ADBE Vector Stroke Color").setValue(sh.stroke.color);
            st.property("ADBE Vector Stroke Width").setValue(sh.stroke.width);
        }
        if (sh.fill) {
            var f = c.addProperty("ADBE Vector Graphic - Fill");
            f.property("ADBE Vector Fill Color").setValue([sh.fill[0], sh.fill[1], sh.fill[2]]);
            f.property("ADBE Vector Fill Opacity").setValue(sh.fill[3] * 100);
        }
        if (sh.sides) {
            for (var i = 0; i < sh.sides.length; i++) {
                var sd = sh.sides[i];
                var g = root.addProperty("ADBE Vector Group");
                g.name = "border-" + (i + 1);
                var gc = g.property("ADBE Vectors Group");
                var r = gc.addProperty("ADBE Vector Shape - Rect");
                r.property("ADBE Vector Rect Size").setValue([sd.w, sd.h]);
                r.property("ADBE Vector Rect Position").setValue([sd.x, sd.y]);
                var sf = gc.addProperty("ADBE Vector Graphic - Fill");
                sf.property("ADBE Vector Fill Color").setValue(sd.color);
                sf.property("ADBE Vector Fill Opacity").setValue(sd.alpha * 100);
                g.moveTo(1);
            }
        }
        if (sh.shadow) {
            try {
                var ds = l.property("ADBE Effect Parade").addProperty("ADBE Drop Shadow");
                ds.property("ADBE Drop Shadow-0001").setValue(sh.shadow.color);
                ds.property("ADBE Drop Shadow-0002").setValue(sh.shadow.opacity * 255);
                ds.property("ADBE Drop Shadow-0003").setValue(sh.shadow.direction);
                ds.property("ADBE Drop Shadow-0004").setValue(sh.shadow.distance);
                ds.property("ADBE Drop Shadow-0005").setValue(sh.shadow.softness);
            } catch (e) { this.notes.push(l.name + ": drop shadow not applied"); }
        }
    };

    Run.prototype.findFont = function (t) {
        try {
            if (app.fonts) {
                var a = app.fonts.getFontsByPostScriptName(t.postscript);
                if (a && a.length) return a[0].postScriptName;
                a = app.fonts.getFontsByFamilyNameAndStyleName(t.family, t.style);
                if (a && a.length) return a[0].postScriptName;
                a = app.fonts.getFontsByFamilyNameAndStyleName(t.family, t.style.replace(/([a-z])([A-Z])/g, "$1 $2"));
                if (a && a.length) return a[0].postScriptName;
            }
        } catch (e) {}
        return null;
    };

    Run.prototype.styleText = function (l, t) {
        var src = l.property("ADBE Text Properties").property("ADBE Text Document");
        var td = src.value;
        td.text = t.content;
        td.resetCharStyle();
        td.resetParagraphStyle();
        var ps = this.findFont(t);
        if (ps) td.font = ps;
        else { this.missingFonts[t.family + " " + t.style] = 1; try { td.font = t.postscript; } catch (e) {} }
        td.fontSize = t.size;
        td.applyFill = true;
        td.fillColor = t.color;
        td.applyStroke = false;
        td.tracking = Math.round(t.tracking);
        if (t.lines > 1) { try { td.autoLeading = false; td.leading = t.leading; } catch (e2) {} }
        td.justification = t.justify === "center" ? ParagraphJustification.CENTER_JUSTIFY :
                           t.justify === "right" ? ParagraphJustification.RIGHT_JUSTIFY : ParagraphJustification.LEFT_JUSTIFY;
        src.setValue(td);
    };

    // where the HTML puts this layer (the point we remember in the comment)
    function layoutPoint(s) {
        if (s.kind === "png") return [s.png.box.x + s.png.box.w / 2, s.png.box.y + s.png.box.h / 2];
        if (s.kind === "text") return [s.text.x, s.text.baseline];
        if (s.kind === "null") return [s.x, s.y];
        if (s.kind === "solid") return [s.w / 2, s.h / 2];
        return [s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2];
    }

    // ---- updating an existing layer in place: content changes, keyframes never do ----
    Run.prototype.updateLayer = function (t, l, s) {
        var tag = parseTag(l.comment);
        var pt = layoutPoint(s);
        var dx = tag && tag.x !== null ? pt[0] - tag.x : 0, dy = tag && tag.y !== null ? pt[1] - tag.y : 0;
        if (Math.abs(dx) < 0.05) dx = 0;
        if (Math.abs(dy) < 0.05) dy = 0;
        var tr = tp(l), pos = tr.property("ADBE Position"), anc = tr.property("ADBE Anchor Point");
        var ps = parentScale(l), ls = layerScale(l);
        var movable = !keyed(pos);
        if (s.kind === "png") {
            var old = l.source, ow = old.width, oh = old.height;
            var item = this.importPng(s.png);
            l.replaceSource(item, false);
            if (old && old.usedIn && old.usedIn.length === 0 && old.parentFolder === this.assetFolder) { try { old.remove(); } catch (e) {} }
            // keep the image centred where it was, then follow any layout change
            if (!keyed(anc) && movable) {
                var a = anc.value, na = [item.width / 2, item.height / 2];
                var cx = pos.value[0] + (ow / 2 - a[0]) * ls, cy = pos.value[1] + (oh / 2 - a[1]) * ls;
                anc.setValue(na);
                pos.setValue([cx + dx / ps, cy + dy / ps]);
                dx = dy = 0;
            } else if (dx || dy) { this.n.keptPos++; this.notes.push(l.name + ": animated, so its position wasn't moved"); }
        } else if (s.kind === "shape") {
            var grp = l.property("ADBE Root Vectors Group");
            if (hasKeys(grp)) this.notes.push(l.name + ": shape is animated, kept as is");
            else {
                for (var i = grp.numProperties; i >= 1; i--) { var g = grp.property(i); if (g.name === "rect" || g.name.indexOf("border-") === 0) g.remove(); }
                var fx = l.property("ADBE Effect Parade").property("ADBE Drop Shadow");
                if (fx && !hasKeys(fx)) fx.remove();
                this.buildShape(l, s.shape);
            }
        } else if (s.kind === "text") {
            var src = l.property("ADBE Text Properties").property("ADBE Text Document");
            if (src.numKeys > 0) this.notes.push(l.name + ": text is keyframed, kept as is");
            else this.styleText(l, s.text);
        } else if (s.kind === "solid") {
            try { l.source.mainSource.color = s.color; } catch (e3) {}
        }
        if (dx || dy) {
            if (movable) pos.setValue([pos.value[0] + dx / ps, pos.value[1] + dy / ps]);
            else { this.n.keptPos++; this.notes.push(l.name + ": animated, so its position wasn't moved (" + Math.round(dx) + ", " + Math.round(dy) + " px)"); }
        }
        if (tag && tag.hidden) { l.enabled = true; this.n.shown = (this.n.shown || 0) + 1; }   // eye back on in the panel
        tagLayer(l, s.uid, pt[0], pt[1]);
    };

    // eye off in the panel: switch the layer off (it keeps everything, and comes back when you unhide)
    Run.prototype.hideUids = function (uids) {
        if (!uids || !uids.length) return;
        var targets = [indexComp(this.comp)], pre = "ripple-precomp:" + this.job.frame.uid + ":";
        for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); if (it instanceof CompItem && it.comment.indexOf(pre) === 0) targets.push(indexComp(it)); }
        for (var u = 0; u < uids.length; u++) {
            for (var k = 0; k < targets.length; k++) {
                var l = targets[k][uids[u]];
                if (!l) continue;
                var tag = parseTag(l.comment);
                if (tag.hidden && !l.enabled) continue;
                l.enabled = false;
                tagLayer(l, tag.uid, tag.x, tag.y, true);
                this.n.hidden = (this.n.hidden || 0) + 1;
            }
        }
    };

    Run.prototype.findRetired = function (comp, uid, kind) {
        var pre = "ripple-old:ripple:" + uid + "|";
        for (var i = 1; i <= comp.numLayers; i++) {
            var l = comp.layer(i);
            if ((l.comment + "|").indexOf(pre) === 0 || l.comment === "ripple-old:ripple:" + uid) { if (kindOf(l) === kind) return l; }
        }
        return null;
    };

    Run.prototype.retire = function (l) {
        l.enabled = false;
        l.name = l.name + " (old)";
        l.comment = "ripple-old:" + l.comment;
        this.n.retired++;
    };

    // create or update one layer. s: {uid, name, kind, ..., parent, label, above}
    Run.prototype.upsert = function (t, s, opts) {
        opts = opts || {};
        var l = t.map[s.uid], placeRef = null;
        this.lastCreated = false;
        if (l && kindOf(l) !== s.kind) {
            if (this.job.action === "build" && !opts.allowKind) {
                // Build follows the tags but never undoes a Vector/Raster/Comp you chose for this layer
                this.n.unchanged++;
                this.notes.push(l.name + ": kept as " + kindOf(l) + " (Build doesn't change a layer's type)");
                return l;
            }
            placeRef = l; this.notes.push(l.name + ": now " + s.kind + ", old layer switched off"); this.retire(l); l = null;
            // switching back (e.g. Alpha off again): bring back the layer that was switched off, with everything on it
            var back = this.findRetired(t.comp, s.uid, s.kind);
            if (back) {
                back.enabled = true;
                back.name = back.name.replace(/ \(old\)$/, "");
                back.comment = back.comment.substring("ripple-old:".length);
                for (var j = 1; j <= t.comp.numLayers; j++) { var c2 = t.comp.layer(j); if (c2.parent === placeRef && c2 !== back) c2.parent = back; }
                t.map[s.uid] = back;
                this.n.retired--; this.n.restored = (this.n.restored || 0) + 1;
                this.notes[this.notes.length - 1] = back.name + ": switched back to the earlier " + s.kind + " layer";
                this.updateLayer(t, back, s);
                return back;
            }
        }
        if (l) {
            if (opts.ensureOnly) { this.n.unchanged++; return l; }
            this.updateLayer(t, l, s);
            this.n.updated++;
            return l;
        }
        l = this.createLayer(t, s);
        var pt = layoutPoint(s);
        tagLayer(l, s.uid, pt[0], pt[1]);
        l.label = s.label;
        if (placeRef) l.moveBefore(placeRef);
        else if (s.above) l.moveBefore(s.above);
        else if (opts.toEnd) l.moveToEnd();
        else if (opts.afterLayer) l.moveAfter(opts.afterLayer);
        if (s.parent) attach(l, s.parent, t.ox, t.oy);
        if (placeRef) {
            // the old layer's children move to the new one, keeping where they are
            for (var i = 1; i <= t.comp.numLayers; i++) { var ch = t.comp.layer(i); if (ch.parent === placeRef && ch !== l) ch.parent = l; }
        }
        t.map[s.uid] = l;
        this.lastCreated = true;
        this.n.created++;
        return l;
    };

    function topContent(comp, except) {
        for (var i = 1; i <= comp.numLayers; i++) { var l = comp.layer(i); if (l !== except && !l.nullLayer) return l; }
        return null;
    }
    function topChildOf(comp, parent) {
        for (var i = 1; i <= comp.numLayers; i++) if (comp.layer(i).parent === parent) return comp.layer(i);
        return null;
    }

    // ---- the rig: main-controller > base-plate > component-null > component > elements ----
    Run.prototype.ensureRig = function (t) {
        var J = this.job, F = J.frame;
        var main = this.upsert(t, { uid: F.uid + ":main", name: "main-controller", kind: "null", x: F.width / 2, y: F.height / 2, label: NEUTRAL }, { ensureOnly: true });
        // "visible screen" captures: the comp starts at the part of the page that was on screen
        if (this.lastCreated && F.offsetY) this.mainOffsetY = F.offsetY;
        var b = J.base, bs;
        if (b.kind === "png") bs = { uid: F.uid + ":base", name: "base-plate", kind: "png", png: b.png, label: NEUTRAL, parent: main };
        else if (b.kind === "null") bs = { uid: F.uid + ":base", name: "base-plate", kind: "null", x: F.width / 2, y: F.pageHeight / 2, label: NEUTRAL, parent: main };
        else bs = { uid: F.uid + ":base", name: "base-plate", kind: "solid", color: b.color, w: F.width, h: F.pageHeight, label: NEUTRAL, parent: main };
        var base = this.upsert(t, bs, { ensureOnly: b.ensureOnly, toEnd: true, allowKind: this.alphaChanged });
        t.base = base;
        main.moveToBeginning();
        return { main: main, base: base };
    };

    Run.prototype.ensureComponent = function (t, c, parentLayer, mainLayer) {
        var label = LABELS[(c.index >= 0 ? c.index : 0) % LABELS.length];
        var cx = c.rect.x + c.rect.w / 2, cy = c.rect.y + c.rect.h / 2;
        var nul = this.upsert(t, { uid: c.uid + ":null", name: c.name + "-null", kind: "null", x: cx, y: cy, label: label, parent: parentLayer },
            { ensureOnly: c.ensureOnly, afterLayer: mainLayer });
        var nulIsNew = this.lastCreated;
        var L = c.layer, s = { uid: c.uid, name: c.name, label: label, parent: nul, rect: c.rect, kind: L.kind };
        if (L.kind === "png") s.png = L.png;
        else if (L.kind === "shape") s.shape = L.shape;
        else { s.x = cx; s.y = cy; }
        if (!t.map[c.uid]) s.above = topContent(t.comp, null) || t.base || null;
        var layer = this.upsert(t, s, { ensureOnly: c.ensureOnly, allowKind: this.alphaChanged });
        if (nulIsNew && !mainLayer) nul.moveToBeginning();      // inside a component's own comp the null sits on top
        return { layer: layer, nul: nul, label: label };
    };

    // ---- presets: setup only. Any property that already has keyframes is left alone ----
    Run.prototype.linear = function (prop, v0, v1, frames) {
        var t1 = frames / this.job.fps;
        prop.setValueAtTime(0, v0);
        prop.setValueAtTime(t1, v1);
        for (var k = 1; k <= prop.numKeys; k++) prop.setInterpolationTypeAtKey(k, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
    };
    function lit(s) { return "\"" + String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\""; }
    function countExpr(p) {
        return "var v = effect(\"count\")(\"Slider\").value;\n" +
               "var dec = " + p.decimals + ", pre = " + lit(p.prefix) + ", suf = " + lit(p.suffix) + ", commas = " + (p.commas ? "true" : "false") + ";\n" +
               "var s = Math.abs(v).toFixed(dec).split(\".\");\n" +
               "if (commas) s[0] = s[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, \",\");\n" +
               "(v < 0 ? \"-\" : \"\") + pre + s.join(\".\") + suf;";
    }
    Run.prototype.preset = function (l, p) {
        var tr = tp(l), pos = tr.property("ADBE Position"), scl = tr.property("ADBE Scale"), anc = tr.property("ADBE Anchor Point"), op = tr.property("ADBE Opacity");
        var f = p.frames || this.job.presetFrames, did = false, skipped = false;
        if (p.type === "count-up" || p.type === "count-down") {
            var fxp = l.property("ADBE Effect Parade");
            var src = l.property("ADBE Text Properties").property("ADBE Text Document");
            if (fxp.property("count") || src.numKeys > 0 || (src.expression && src.expression !== "")) skipped = true;
            else {
                var sl = fxp.addProperty("ADBE Slider Control");
                sl.name = "count";
                this.linear(sl.property("ADBE Slider Control-0001"), p.from, p.to, f);
                src.expression = countExpr(p);
                did = true;
            }
        } else if (p.type === "chart-grow" || p.type === "progress-fill") {
            if (keyed(scl) || keyed(anc) || keyed(pos)) skipped = true;
            else {
                var b = l.sourceRectAtTime(0, false), a = anc.value, ls = scl.value[0] / 100;
                var na = p.type === "chart-grow" ? [b.left + b.width / 2, b.top + b.height] : [b.left, b.top + b.height / 2];
                anc.setValue(na);
                pos.setValue([pos.value[0] + (na[0] - a[0]) * ls, pos.value[1] + (na[1] - a[1]) * ls]);
                var sv = scl.value;
                if (p.type === "chart-grow") this.linear(scl, [sv[0], 0], [sv[0], sv[1]], f);
                else this.linear(scl, [0, sv[1]], [sv[0], sv[1]], f);
                did = true;
            }
        } else if (p.type === "fade-in") {
            if (keyed(op)) skipped = true; else { this.linear(op, 0, op.value, f); did = true; }
        } else if (p.type === "slide-in") {
            if (keyed(pos) || keyed(op)) skipped = true;
            else {
                var d = p.distance / parentScale(l), cur = pos.value;
                var off = { up: [0, d], down: [0, -d], left: [d, 0], right: [-d, 0] }[p.dir] || [0, d];
                this.linear(pos, [cur[0] + off[0], cur[1] + off[1]], cur, f);
                this.linear(op, 0, op.value, f);
                did = true;
            }
        }
        if (did) this.n.presets++;
        if (skipped) this.n.presetSkips++;
    };

    // ---- the whole job ----
    Run.prototype.frameCompExists = function () {
        var tag = "ripple-frame:" + this.job.frame.uid;
        return !!findItem(function (it) { return it instanceof CompItem && (it.comment === tag || it.comment.indexOf(tag + "|") === 0); });
    };

    // One element exported before its page has been built: it goes into the comp you have open,
    // centred (or into a new comp at the element's size when no comp is open). No rig, no base plate.
    Run.prototype.goLoose = function () {
        var J = this.job, i, c, it;
        var comps = [], box = null;
        function grow(x, y, w, h) {
            if (!box) box = { x1: x, y1: y, x2: x + w, y2: y + h };
            else { box.x1 = Math.min(box.x1, x); box.y1 = Math.min(box.y1, y); box.x2 = Math.max(box.x2, x + w); box.y2 = Math.max(box.y2, y + h); }
        }
        for (i = 0; i < J.components.length; i++) {
            c = J.components[i];
            if (c.ensureOnly) continue;
            comps.push(c);
            if (c.layer && c.layer.png) grow(c.layer.png.box.x, c.layer.png.box.y, c.layer.png.box.w, c.layer.png.box.h);
            else grow(c.rect.x, c.rect.y, c.rect.w, c.rect.h);
        }
        for (i = 0; i < J.items.length; i++) {
            it = J.items[i];
            if (it.kind === "png" && it.png) grow(it.png.box.x, it.png.box.y, it.png.box.w, it.png.box.h);
            else grow(it.rect.x, it.rect.y, it.rect.w, it.rect.h);
        }
        if (!box) return "Nothing to place";
        var bw = box.x2 - box.x1, bh = box.y2 - box.y1, cx = (box.x1 + box.x2) / 2, cy = (box.y1 + box.y2) / 2;
        var comp = app.project.activeItem, made = false;
        if (!(comp && comp instanceof CompItem)) {
            var first = comps.length ? comps[0].name : J.items[0].name;
            comp = app.project.items.addComp(first, Math.max(4, Math.ceil(bw)), Math.max(4, Math.ceil(bh)), 1, 10, J.fps);
            comp.parentFolder = this.projFolder;
            made = true;
        }
        var t = this.target(comp, cx - comp.width / 2, cy - comp.height / 2);
        var done = {};
        for (i = 0; i < comps.length; i++) {
            c = comps[i];
            if (inArr(J.precomps, c.uid)) done[c.uid] = this.loosePrecomp(c, t);
            else { var r = this.ensureComponent(t, c, null, null); r.target = t; done[c.uid] = r; }
        }
        // elements of no exported component share one group null, so they move together
        var loose = [];
        for (i = 0; i < J.items.length; i++) if (!(J.items[i].comp && done[J.items[i].comp])) loose.push(J.items[i]);
        var group = null;
        if (loose.length > 1) {
            group = this.upsert(t, { uid: loose[0].uid + ":group", name: loose[0].name + "-null", kind: "null", x: cx, y: cy, label: LABELS[0] }, { ensureOnly: true });
            if (this.lastCreated) group.moveToBeginning();
        }
        var anchors = {}, withPreset = [];
        for (i = 0; i < J.items.length; i++) {
            it = J.items[i];
            var host = it.comp ? done[it.comp] : null;
            var tt = host ? host.target : t;
            var parent = host ? host.layer : group;
            var label = host ? host.label : LABELS[0];
            var key = host ? it.comp : "_loose";
            if (!anchors[key]) anchors[key] = (host ? topChildOf(tt.comp, host.layer) || host.layer : (group ? null : topContent(tt.comp, null)));
            var s = { uid: it.uid, name: it.name, kind: it.kind, rect: it.rect, opacity: it.opacity, png: it.png, shape: it.shape, text: it.text, parent: parent, label: label };
            if (!tt.map[it.uid] && anchors[key]) s.above = anchors[key];
            var l = this.upsert(tt, s);
            if (this.lastCreated) anchors[key] = l;
            if (it.preset) withPreset.push([l, it.preset]);
        }
        for (i = 0; i < withPreset.length; i++) {
            try { this.preset(withPreset[i][0], withPreset[i][1]); } catch (e) { this.notes.push(withPreset[i][0].name + ": preset failed (" + e.toString() + ")"); }
        }
        if (made) { try { comp.openInViewer(); } catch (e2) {} }
        this.notes.push(made ? "No comp was open, so Ripple made \"" + comp.name + "\" at the element's size" : "Placed in \"" + comp.name + "\", centred");
        return this.report();
    };

    Run.prototype.loosePrecomp = function (c, t) {
        var J = this.job, F = J.frame;
        var box = c.layer && c.layer.png ? c.layer.png.box : { x: c.rect.x, y: c.rect.y, w: c.rect.w, h: c.rect.h };
        var pt = this.precompFor(c.uid);
        if (!pt) {
            var pc = app.project.items.addComp(c.name + "-comp", Math.max(4, Math.ceil(box.w)), Math.max(4, Math.ceil(box.h)), 1, t.comp.duration, J.fps);
            pc.parentFolder = this.projFolder;
            pc.comment = "ripple-precomp:" + F.uid + ":" + c.uid + ":" + box.x + ":" + box.y;
            pt = this.target(pc, box.x, box.y);
        }
        var r = this.ensureComponent(pt, c, null, null);
        r.target = pt;
        var preUid = c.uid + ":pre";
        if (!t.map[preUid]) {
            var pl = t.comp.layers.add(pt.comp);
            pl.name = c.name;
            tp(pl).property("ADBE Position").setValue([box.x + box.w / 2 - t.ox, box.y + box.h / 2 - t.oy]);
            tagLayer(pl, preUid, box.x + box.w / 2, box.y + box.h / 2);
            pl.label = r.label;
            pl.collapseTransformation = true;
            t.map[preUid] = pl;
            this.n.created++;
        }
        return r;
    };

    Run.prototype.go = function () {
        var J = this.job, self = this, i;
        if (J.action !== "build" && J.action !== "empty" && !this.frameCompExists()) return this.goLoose();
        var comp = this.frameComp();
        comp.time = 0;                        // parenting compensates at the current time: use the start
        var main = this.target(comp);
        var rig = this.ensureRig(main);
        var comps = {}, byUid = {};
        for (i = 0; i < J.components.length; i++) byUid[J.components[i].uid] = J.components[i];

        // components: parents first, each in its own precomp if it has one
        var done = {};
        function ensureC(c) {
            if (done[c.uid]) return done[c.uid];
            if (inArr(J.precomps, c.uid)) return null;          // built below
            var outer = c.parentComp && byUid[c.parentComp] ? ensureC(byUid[c.parentComp]) : null;
            var pre = self.precompFor(c.uid);
            var r;
            if (pre) {
                // it already has its own comp (Export as Comp): update it and make sure it sits in the page comp
                r = self.buildPrecomp(c, main, rig, done);
            } else {
                r = self.ensureComponent(main, c, outer ? outer.layer : rig.base, rig.main);
                r.target = main;
            }
            done[c.uid] = r;
            return r;
        }
        for (i = 0; i < J.components.length; i++) ensureC(J.components[i]);

        // Export as Comp: the component gets its own comp, at its own size
        for (i = 0; i < J.precomps.length; i++) done[J.precomps[i]] = this.buildPrecomp(byUid[J.precomps[i]], main, rig, done);

        // elements, in page order, stacked above their component
        var anchors = {}, withPreset = [];
        for (i = 0; i < J.items.length; i++) {
            var it = J.items[i];
            var host = it.comp ? done[it.comp] : null;
            var t = host ? host.target : main;
            var parent = host ? host.layer : rig.base;
            var label = host ? host.label : NEUTRAL;
            var key = it.comp || "_base";
            if (!anchors[key]) anchors[key] = (host ? topChildOf(t.comp, host.layer) : null) || parent;
            var s = { uid: it.uid, name: it.name, kind: it.kind, rect: it.rect, opacity: it.opacity, png: it.png, shape: it.shape, text: it.text, parent: parent, label: label };
            if (!t.map[it.uid]) s.above = anchors[key];
            var l = this.upsert(t, s);
            if (this.lastCreated) anchors[key] = l;
            if (it.preset) withPreset.push([l, it.preset]);
        }
        for (i = 0; i < withPreset.length; i++) {
            try { this.preset(withPreset[i][0], withPreset[i][1]); } catch (e) { this.notes.push(withPreset[i][0].name + ": preset failed (" + e.toString() + ")"); }
        }
        this.comp = comp;
        this.hideUids(J.hidden);
        if (this.mainOffsetY) { var mp = tp(rig.main).property("ADBE Position"); if (!keyed(mp)) mp.setValue([mp.value[0], mp.value[1] - this.mainOffsetY]); }
        comp.time = 0;
        try { comp.openInViewer(); } catch (e2) {}
        return this.report();
    };

    Run.prototype.buildPrecomp = function (c, main, rig, done) {
        var J = this.job, F = J.frame;
        var box = c.layer && c.layer.png ? c.layer.png.box : { x: c.rect.x, y: c.rect.y, w: c.rect.w, h: c.rect.h };
        var t = this.precompFor(c.uid);
        if (!t) {
            var pc = app.project.items.addComp(c.name + "-comp", Math.max(4, Math.ceil(box.w)), Math.max(4, Math.ceil(box.h)), 1, main.comp.duration, J.fps);
            pc.parentFolder = this.projFolder;
            pc.comment = "ripple-precomp:" + F.uid + ":" + c.uid + ":" + box.x + ":" + box.y;
            t = this.target(pc, box.x, box.y);
            this.notes.push("Created comp \"" + pc.name + "\"");
        }
        var r = this.ensureComponent(t, c, null, null);
        r.target = t;
        // place the precomp in the main comp, on the component's null
        var outer = c.parentComp && done[c.parentComp] ? done[c.parentComp].layer : rig.base;
        var nul = this.upsert(main, { uid: c.uid + ":null", name: c.name + "-null", kind: "null", x: c.rect.x + c.rect.w / 2, y: c.rect.y + c.rect.h / 2, label: r.label, parent: outer }, { ensureOnly: true, afterLayer: rig.main });
        var preUid = c.uid + ":pre";
        if (!main.map[preUid]) {
            // the component's old loose layers in the main comp are switched off (kept, with their animation)
            var old = main.map[c.uid];
            if (old) {
                for (var i = 1; i <= main.comp.numLayers; i++) { var ch = main.comp.layer(i); if (ch.parent === old && ch.enabled) this.retire(ch); }
                this.retire(old);
                delete main.map[c.uid];
                this.notes.push(c.name + ": loose layers switched off, now lives in " + t.comp.name);
            }
            var pl = main.comp.layers.add(t.comp);
            pl.name = c.name;
            tp(pl).property("ADBE Position").setValue([box.x + box.w / 2, box.y + box.h / 2]);
            tagLayer(pl, preUid, box.x + box.w / 2, box.y + box.h / 2);
            pl.label = r.label;
            var top = topContent(main.comp, pl);
            if (top) pl.moveBefore(top);
            attach(pl, nul, 0, 0);
            pl.collapseTransformation = true;
            main.map[preUid] = pl;
            this.n.created++;
        }
        return r;
    };

    Run.prototype.report = function () {
        var n = this.n, parts = [];
        if (n.created) parts.push(n.created + " created");
        if (n.updated) parts.push(n.updated + " updated");
        if (n.retired) parts.push(n.retired + " switched off");
        if (n.restored) parts.push(n.restored + " switched back");
        if (n.presets) parts.push(n.presets + " presets set up");
        if (n.hidden) parts.push(n.hidden + " hidden");
        if (n.shown) parts.push(n.shown + " shown again");
        if (n.presetSkips) parts.push(n.presetSkips + " presets skipped (already animated)");
        if (n.keptPos) parts.push(n.keptPos + " kept their animated position");
        var fonts = [];
        for (var f in this.missingFonts) fonts.push(f);
        var s = (ACTION_NAMES[this.job.action] || this.job.action) + ": " + (parts.join(", ") || "nothing to change");
        if (fonts.length) s += "\nMissing fonts: " + fonts.join(", ");
        if (this.notes.length) s += "\n" + this.notes.join("\n");
        return s;
    };

    // ------------------------------------------------------------------ inbox
    R.inbox = function () { return ensureFolder(R.home + "/inbox"); };
    R.pendingJobs = function () {
        var list = R.inbox().getFiles(function (f) { return f instanceof Folder && /^job-/.test(f.name); });
        list.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
        return list;
    };
    R.processJob = function (folder) {
        if (!R.saved()) return { ok: false, waiting: true, message: "Save the project first; the job is still waiting in the inbox." };
        var id = folder.name.replace(/^job-/, "");
        var job = readJSON(new File(folder.fsName + "/job.json"));
        R.fileLog("Taking job " + id + " (" + (ACTION_NAMES[job.action] || job.action) + ", frame \"" + (job.frame && job.frame.name) + "\", active comp: " + (app.project.activeItem ? "\"" + app.project.activeItem.name + "\"" : "none") + ")");
        R.lastJob = { id: id, at: now() };
        app.beginUndoGroup("Ripple: " + (ACTION_NAMES[job.action] || job.action));
        var msg, ok = true;
        try {
            msg = new Run(job, folder).go();
        } catch (e) {
            ok = false;
            msg = e.toString() + (e.line ? " (line " + e.line + ")" : "");
        } finally {
            app.endUndoGroup();
        }
        writeText(new File(folder.fsName + (ok ? "/result.txt" : "/error.txt")), msg);
        folder.rename((ok ? "done-" : "failed-") + id);
        R.log((ok ? "OK  " : "FAILED  ") + id + "  " + msg.replace(/\n/g, " | "));
        R.lastJob.ok = ok;
        return { ok: ok, message: msg };
    };
    R.saved = function () { return !!app.project.file; };
    R.setStatus = function (txt) { if (R.ui && R.ui.status) try { R.ui.status.text = txt; } catch (e) {} };
    R.heartbeat = function (pending) {
        var saved = R.saved();
        var proj = ""; try { proj = app.project.file ? app.project.file.name : ""; } catch (e0) {}
        writeText(new File(R.home + "/ae-heartbeat.json"), "{\"t\":" + now() + ",\"auto\":" + (R.auto ? "true" : "false") + ",\"saved\":" + (saved ? "true" : "false") +
            ",\"v\":\"" + R.version + "\",\"busy\":" + (R.busy ? "true" : "false") + ",\"busySince\":" + (R.busySince || 0) + ",\"pending\":" + (pending || 0) +
            ",\"waitingForSave\":" + (R.waitingForSave ? "true" : "false") + ",\"project\":\"" + proj.replace(/["\\]/g, "") + "\",\"pid\":\"" + (R.loadedBy || "") + "\"}");
    };
    function setBusy(on) { R.busy = on; R.busySince = on ? now() : 0; }
    R.poll = function () {
        try {
            var jobs = R.pendingJobs();
            // a dialog or job that never finished must not stop jobs forever
            if (R.busy && R.busySince && now() - R.busySince > 180000) { R.fileLog("Was busy for 3 minutes: carrying on"); setBusy(false); }
            R.heartbeat(jobs.length);
            if (R.busy) return;
            var saved = R.saved();
            if (!jobs.length) { R.waitingForSave = false; if (saved) R.setStatus(R.watchText); return; }
            if (!saved) {
                // jobs wait in the inbox until the project has a home for its images: ask once per job
                R.waitingForSave = true;
                R.setStatus("Save your project (File > Save) to receive " + jobs.length + " waiting job" + (jobs.length === 1 ? "" : "s") + ". Images are stored next to it.");
                R.asked = R.asked || {};
                if (R.asked[jobs[0].name]) return;
                R.asked[jobs[0].name] = true;
                R.fileLog("Job waiting: the project isn't saved yet, asking to save");
                setBusy(true);
                try {
                    if (confirm("Ripple has a comp ready.\n\nSave this project to bring it in? Ripple keeps its images in a folder next to the project file.")) app.project.saveWithDialog();
                } catch (eS) {} finally { setBusy(false); }
                if (!R.saved()) { R.fileLog("Project still not saved: job keeps waiting"); return; }
            }
            R.waitingForSave = false;
            R.setStatus(R.watchText);
            setBusy(true);
            R.heartbeat(jobs.length);
            try { R.processJob(jobs[0]); } catch (e) { R.log("FAILED  " + jobs[0].name + "  " + e.toString() + (e.line ? " (line " + e.line + ")" : "")); try { jobs[0].rename("failed-" + jobs[0].name.replace(/^job-/, "")); } catch (e3) {} } finally { setBusy(false); }
            R.heartbeat(R.pendingJobs().length);
        } catch (eP) {
            setBusy(false);
            R.fileLog("Error while checking for jobs: " + eP.toString() + (eP.line ? " (line " + eP.line + ")" : ""));
        }
    };
    // Ripple wakes the engine up directly when After Effects stopped checking (asleep in the background, task dropped)
    R.kick = function (why) {
        R.fileLog("Woken up by Ripple" + (why ? " (" + why + ")" : "") + (R.taskId ? "" : ": checking for jobs had stopped, restarting it"));
        if (!R.auto || !R.taskId) R.setAuto(true);
        R.asked = {};
        var guard = 0;
        while (guard++ < 10) { var n = R.pendingJobs().length; if (!n) break; R.poll(); if (R.busy || R.waitingForSave || R.pendingJobs().length >= n) break; }
        R.heartbeat(R.pendingJobs().length);
        return "ok";
    };
    R.setAuto = function (on) {
        if (R.taskId) { try { app.cancelTask(R.taskId); } catch (e) {} R.taskId = null; }
        R.auto = !!on;
        if (on) R.taskId = app.scheduleTask("$.global.RippleAE.poll()", 1500, true);
        R.fileLog("Auto-receive " + (on ? "on" : "off") + " (engine " + R.version + ")");
        try { app.settings.saveSetting("RippleAE", "auto", on ? "1" : "0"); } catch (e2) {}
    };

    // ------------------------------------------------------------------ panel UI
    if (typeof ScriptUI === "undefined" || R.noUI) return;
    var w = (thisObj instanceof Panel) ? thisObj : new Window("palette", "Ripple AE", undefined, { resizeable: true });
    w.orientation = "column";
    w.alignChildren = ["fill", "top"];
    w.spacing = 6;
    w.margins = 10;
    var head = w.add("group");
    head.add("statictext", undefined, "Ripple AE " + R.version);
    var status = w.add("statictext", undefined, "", { multiline: true });
    status.preferredSize = [260, 34];
    var row = w.add("group");
    var auto = row.add("checkbox", undefined, "Auto-receive");
    var now1 = row.add("button", undefined, "Receive now");
    var openB = row.add("button", undefined, "Inbox");
    var list = w.add("listbox", undefined, [], { multiselect: false });
    list.preferredSize = [260, 160];
    list.alignment = ["fill", "fill"];
    R.ui = { list: list, status: status };

    var canWrite = true;
    try { canWrite = app.preferences.getPrefAsLong("Main Pref Section", "Pref_SCRIPTING_FILE_NETWORK_SECURITY") === 1; } catch (e) {}
    R.watchText = "Connected to Ripple";
    status.text = canWrite ? (R.saved() ? R.watchText : "Save your project (File > Save) before sending. Images go in ripple-assets next to it.")
                           : "Turn on Settings > Scripting & Expressions > Allow Scripts to Write Files and Access Network, then reopen this panel.";

    auto.onClick = function () { R.setAuto(auto.value); };
    now1.onClick = function () {
        var jobs = R.pendingJobs();
        if (!jobs.length) { R.log("Inbox is empty"); return; }
        if (!R.saved()) {
            alert("Save your project first: Ripple AE stores its images in a ripple-assets folder next to the .aep.");
            try { app.project.saveWithDialog(); } catch (e) {}
            if (!R.saved()) { R.log("Not saved yet, jobs are waiting"); return; }
        }
        for (var i = 0; i < jobs.length; i++) R.processJob(jobs[i]);
    };
    openB.onClick = function () { R.inbox().execute(); };
    w.onResizing = w.onResize = function () { this.layout.resize(); };

    var saved = "1";
    try { if (app.settings.haveSetting("RippleAE", "auto")) saved = app.settings.getSetting("RippleAE", "auto"); } catch (e3) {}
    auto.value = saved === "1" && canWrite;
    if (auto.value) R.setAuto(true);
    R.log(R.lines && R.lines.length ? R.lines[0] : "Ready");

    if (w instanceof Window) { w.center(); w.show(); } else w.layout.layout(true);
})(this);
