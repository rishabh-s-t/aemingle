const $ = s => document.querySelector(s);

async function settings() {
  const s = await chrome.storage.local.get({ port: 4777, autotag: true, preset: '1920x1080', w: 1920, h: 1080 });
  $('#port').value = s.port; $('#autotag').checked = s.autotag; $('#preset').value = s.preset;
  $('#w').value = s.w; $('#h').value = s.h; $('#customRow').hidden = s.preset !== 'custom';
  return s;
}
function save() {
  chrome.storage.local.set({ port: +$('#port').value || 4777, autotag: $('#autotag').checked, preset: $('#preset').value, w: +$('#w').value, h: +$('#h').value });
}

async function ping() {
  const st = $('#status');
  try {
    const r = await fetch(`http://localhost:${+$('#port').value || 4777}/api/ping?ext=${chrome.runtime.getManifest().version}`, { cache: 'no-store' });
    const j = await r.json();
    if (j.app !== 'ripple-ae') throw new Error();
    st.textContent = 'Ready'; st.className = 'ok';
    return true;
  } catch (e) {
    st.textContent = 'Ripple will open when you capture'; st.className = '';
    return false;
  }
}

function size() {
  const v = $('#preset').value;
  if (v === 'custom') return { w: +$('#w').value || 1920, h: +$('#h').value || 1080 };
  const [w, h] = v.split('x').map(Number);
  return { w, h };
}

document.querySelectorAll('button[data-mode]').forEach(b => b.onclick = async () => {
  save();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:|^file:/.test(tab.url || '')) { const m = $('#msg'); m.hidden = false; m.textContent = 'This tab can’t be captured (browser pages are off limits).'; return; }
  chrome.runtime.sendMessage({ type: 'ripple-begin', tabId: tab.id, mode: b.dataset.mode, size: size(), autotag: $('#autotag').checked, port: +$('#port').value || 4777 });
  window.close();
});
$('#preset').onchange = () => { $('#customRow').hidden = $('#preset').value !== 'custom'; save(); };
['#w', '#h', '#port', '#autotag'].forEach(id => $(id).onchange = save);

settings().then(ping);
