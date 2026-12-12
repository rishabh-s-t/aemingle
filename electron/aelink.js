// Keeps jobs flowing into After Effects and records why when they don't.
// The engine in AE checks the inbox on its own; when it stops (AE asleep in the background, the task dropped,
// the engine never loaded) Ripple wakes it up directly with AppleScript ("DoScript"), which also delivers the job.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

function createAeLink({ home, resources, aeRunning, engineVersion }) {
  const logFile = path.join(home, 'ripple-log.txt');
  const state = { kicking: false, lastKick: 0, lastKickResult: null, automation: 'unknown', lastKickError: null };

  function log(msg) {
    try {
      fs.mkdirSync(home, { recursive: true });
      try { if (fs.statSync(logFile).size > 400000) { const t = fs.readFileSync(logFile, 'utf8'); fs.writeFileSync(logFile, t.slice(-200000)); } } catch (e) {}
      const d = new Date(), p = n => String(n).padStart(2, '0');
      fs.appendFileSync(logFile, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  APP ${msg}\n`);
    } catch (e) {}
  }

  function heartbeat() { try { return JSON.parse(fs.readFileSync(path.join(home, 'ae-heartbeat.json'), 'utf8')); } catch (e) { return null; } }
  function waiting() {
    const inbox = path.join(home, 'inbox');
    try {
      return fs.readdirSync(inbox).filter(n => /^job-/.test(n)).map(n => {
        let t = 0; try { t = fs.statSync(path.join(inbox, n)).mtimeMs; } catch (e) {}
        return { id: n.slice(4), age: Date.now() - t };
      });
    } catch (e) { return []; }
  }
  // the running After Effects app bundle, e.g. /Applications/Adobe After Effects 2026/Adobe After Effects 2026.app
  function aeAppPath() {
    try {
      const out = execFileSync('ps', ['-axo', 'comm='], { encoding: 'utf8' });
      const line = out.split('\n').find(l => /Adobe After Effects[^/]*\.app\/Contents\/MacOS\/After Effects$/.test(l.trim()));
      return line ? line.trim().replace(/\/Contents\/MacOS\/After Effects$/, '') : null;
    } catch (e) { return null; }
  }

  function kick(reason) {
    if (state.kicking) return Promise.resolve(state.lastKickResult);
    if (process.platform !== 'darwin') return Promise.resolve({ ok: false, error: 'mac only' });
    const app = aeAppPath();
    if (!app) { state.lastKickResult = { ok: false, error: 'After Effects isn’t open' }; return Promise.resolve(state.lastKickResult); }
    const kickFile = path.join(resources, 'ae', 'RippleAE-kick.jsx');
    const code = `$.global.RippleKickReason = "${reason.replace(/["\\]/g, '')}"; $.global.RippleKickVersion = "${engineVersion}"; $.evalFile(File("${kickFile.replace(/["\\]/g, '')}"));`;
    const script = `tell application "${app.replace(/"/g, '')}" to DoScript "${code.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    state.kicking = true; state.lastKick = Date.now();
    log(`Waking After Effects (${reason})`);
    return new Promise(done => {
      execFile('osascript', ['-e', script], { timeout: 180000 }, (err, stdout, stderr) => {
        state.kicking = false;
        if (err) {
          const msg = String(stderr || err.message).trim();
          if (/-1743|not allowed|Not authorized/i.test(msg)) { state.automation = 'denied'; state.lastKickError = 'Ripple isn’t allowed to control After Effects. Turn it on in System Settings › Privacy & Security › Automation › Ripple › After Effects.'; }
          else if (/-1712|timed out/i.test(msg)) state.lastKickError = 'After Effects didn’t answer: it may be busy, rendering, or showing a dialog.';
          else state.lastKickError = msg;
          log(`Couldn’t wake After Effects: ${msg}`);
          state.lastKickResult = { ok: false, error: state.lastKickError };
        } else {
          state.automation = 'allowed'; state.lastKickError = null;
          log(`After Effects answered: ${String(stdout).trim() || 'ok'}`);
          state.lastKickResult = { ok: true };
        }
        done(state.lastKickResult);
      });
    });
  }

  // every 2 s: a job waiting while After Effects is open but not checking gets delivered directly
  const seen = new Set();
  function tick() {
    const jobs = waiting();
    for (const j of jobs) if (!seen.has(j.id)) {
      seen.add(j.id);
      const hb = heartbeat(), age = hb ? Date.now() - hb.t : null;
      log(`Job ${j.id} waiting in the inbox · After Effects ${!aeRunning() ? 'not open' : age === null ? 'open, engine never started' : age > 6000 ? `open, silent for ${Math.round(age / 1000)} s` : hb.saved ? 'listening' : 'listening, project not saved'}`);
    }
    if (!jobs.length || state.kicking) return;
    const oldest = Math.max(...jobs.map(j => j.age));
    if (oldest < 3500) return;
    if (!aeRunning()) return;
    const hb = heartbeat();
    const silent = !hb || Date.now() - hb.t > 6000;
    if (hb && !silent && (hb.busy || hb.waitingForSave)) return;       // it's working on it, or asking to save
    const stuck = hb && !silent && oldest > 12000;                     // listening but not taking it
    if (!silent && !stuck) return;
    if (Date.now() - state.lastKick < (state.lastKickResult && !state.lastKickResult.ok ? 30000 : 8000)) return;
    kick(silent ? (hb ? `no word from After Effects for ${Math.round((Date.now() - hb.t) / 1000)} s` : 'engine never started') : 'job not taken');
  }
  setInterval(tick, 2000);

  function diagnostics() {
    const hb = heartbeat(), jobs = waiting(), running = aeRunning();
    const age = hb ? Date.now() - hb.t : null;
    let reason = null;
    if (!running) reason = 'After Effects isn’t open. Jobs wait and come in when you open it.';
    else if (state.kicking) reason = 'Waking After Effects up to take the job…';
    else if (state.lastKickError) reason = state.lastKickError;
    else if (age === null) reason = 'The Ripple engine hasn’t started in After Effects yet.';
    else if (age > 6000) reason = `After Effects hasn’t checked for jobs for ${Math.round(age / 1000)} s.`;
    else if (!hb.saved) reason = 'Save your After Effects project: jobs come in once it has a place for its images.';
    else if (hb.busy) reason = `After Effects is busy with a job or dialog (${Math.round((Date.now() - hb.busySince) / 1000)} s).`;
    return {
      running, heartbeatAge: age, engine: hb && hb.v, engineExpected: engineVersion, auto: hb && hb.auto, saved: hb && hb.saved, busy: hb && hb.busy,
      project: hb && hb.project, waiting: jobs.length, oldestWaiting: jobs.length ? Math.max(...jobs.map(j => j.age)) : 0,
      automation: state.automation, kicking: state.kicking, lastKick: state.lastKick, lastKickError: state.lastKickError, reason,
    };
  }

  function logTail(lines = 80) {
    const read = f => { try { return fs.readFileSync(path.join(home, f), 'utf8').split('\n').filter(Boolean).slice(-lines); } catch (e) { return []; } };
    return read('ae-log.txt').concat(read('ripple-log.txt')).sort().slice(-lines);
  }

  return { kick, diagnostics, logTail, log, logFile };
}

module.exports = { createAeLink };
