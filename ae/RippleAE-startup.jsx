/*  Ripple - starts the Ripple engine when After Effects launches, so jobs arrive
    without opening any panel. Installed by the Ripple app; it loads RippleAE.jsx
    from the ScriptUI Panels folder next to this one.                               */
(function () {
    try {
        var panel = new File(File($.fileName).parent.parent.fsName + "/ScriptUI Panels/RippleAE.jsx");
        if (!panel.exists) return;
        $.global.RippleAE = $.global.RippleAE || {};
        $.global.RippleAE.noUI = true;
        $.evalFile(panel);
        var R = $.global.RippleAE;
        delete R.noUI;
        R.loadedBy = "startup";
        R.fileLog("Engine loaded when After Effects started");
        R.setAuto(true);
    } catch (e) {}
})();
