/*  Ripple - run by the Ripple app inside After Effects (AppleScript DoScript) when the engine
    stopped checking for jobs. Loads the engine if it isn't loaded, then takes waiting jobs.   */
(function () {
    var R = $.global.RippleAE;
    var engine = new File(Folder.appPackage.parent.fsName + "/Scripts/ScriptUI Panels/RippleAE.jsx");
    if (!engine.exists) engine = new File(Folder.appPackage.fsName + "/../Scripts/ScriptUI Panels/RippleAE.jsx");
    var why = $.global.RippleKickReason || "";
    if (!R || !R.kick || R.version !== $.global.RippleKickVersion) {
        if (!engine.exists) return "no-engine";
        $.global.RippleAE = $.global.RippleAE || {};
        $.global.RippleAE.noUI = true;
        $.evalFile(engine);
        R = $.global.RippleAE;
        delete R.noUI;
        R.loadedBy = "ripple";
        R.fileLog("Engine (re)loaded by Ripple" + (why ? " (" + why + ")" : ""));
    }
    return R.kick(why);
})();
