'use strict';
const byId = id => document.getElementById(id);
const checkbox = id => /** @type {HTMLInputElement} */ (byId(id));
const send = (type, options = {}) => browser.runtime.sendMessage({ type: 'popup:' + type, ...options });
const text = (id, value) => { byId(id).textContent = value; };
const reasons = {
  'no-safe-action': 'No safe refusal found', open: 'Dialog still open', remaining: 'Active flags remain',
  existing: 'Existing permissions found', reload: 'Reloaded without confirmation', unchanged: 'Switch did not change', ambiguous: 'Ambiguous choice', limit: 'Scan limit reached',
  pagination: 'List stopped responding', error: 'Could not finish'
};
let tab, host;
function show(panel) {
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== panel;
  byId('back').hidden = panel === 'home';
  byId(panel).scrollTop = 0;
  text('notice', '');
}

function entries(id, items) {
  byId(id).replaceChildren(...items.map(r => {
    const row = document.createElement('div');
    row.className = 'entry';
    const when = new Date(r.time).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
    row.textContent = (r.host ? r.host + '\n' : '') + r.cmp + ' · ' + when + '\n' +
      (reasons[r.reason] || (r.status === 'verified' ? 'Verified by TCF' : 'Closed, unverified')) +
      (r.action ? ' · ' + r.action : '') + '\n' + r.toggles + ' changed · ' +
      (r.vendors || '–') + ' vendors · ' + (r.allowed ?? '–') + ' allowed flags';
    return row;
  }));
}

async function refresh() {
  const d = await send('get', { tabId:tab.id, url:tab.url });
  if (!d) throw new Error('No background response');
  host = d.host;
  const s = d.stats;
  const r = s.receipts.find(item => item.status === 'unresolved') || s.receipts[0];
  const verified = !!s.dialogs && !s.stuck && s.verified === s.dialogs;
  const headline = !host ? 'Restricted\npage' : !d.active ? 'Protection\npaused' : s.stuck ? 'Needs\nreview' :
    verified ? 'Denied.\nVerified.' : s.dialogs ? 'Closed.\nUnverified.' : 'Watching\nfor banners';
  text('host', host || 'Firefox');
  byId('host').title = host;
  text('domain',host);
  text('headline',headline);
  text('source', !host ? 'No access to this page' : !d.active ? 'Banner handling off' :
    r ? reasons[r.reason] || (r.cmp + (verified ? ' · TCF ✓' : ' · No confirmation')) : 'No result yet');
  document.querySelector('main').classList.toggle('warning', !!s.stuck && d.active);
  text('toggles', r ? s.toggles : '–');
  text('vendors', s.vendors || '–');
  text('allowed', r?.allowed > 0 ? r.allowed : verified ? '0' : '–');
  byId('remaining').className = s.stuck ? 'warning' : verified ? 'good' : '';
  for (const key of ['enabled','siteEnabled','gpc','history','debug']) checkbox(key).checked = d[key];
  for (const input of document.querySelectorAll('[name=mode]')) if (input instanceof HTMLInputElement) input.checked = input.value === d.mode;
  checkbox('siteEnabled').disabled = !host || !d.enabled;
  /** @type {HTMLButtonElement} */ (byId('rescan')).disabled = !d.active;
  checkbox('gpc').disabled = !d.enabled;
  /** @type {HTMLButtonElement} */ (document.querySelector('[data-panel=rules]')).disabled = !host;
  text('receipt', r ? 'Page receipts (' + s.receipts.length + ')  ›' : 'How verification works  ›');
  entries('receipts', s.receipts);
  entries('records', d.records);
  const c = d.counts;
  text('counts', c.verified + ' verified · ' + c.unverified + ' unverified · ' + c.unresolved +
    ' unresolved. ' + (d.history ? 'Last 100 results on this device.' : 'Site history is off.'));
  byId('clear').hidden = !d.records.length;
}

function fail() { text('notice', 'Firefox could not complete this action. Try reopening the popup.'); }
async function change(options) {
  try {
    await send('set', options);
    await refresh();
  } catch { fail(); await refresh().catch(fail); }
}
function confirmClear(button, action) {
  const label = button.textContent;
  button.textContent = 'Confirm clearing local history';
  button.onclick = () => { button.onclick = askClear; button.textContent = label; action(); };
  setTimeout(() => { button.onclick = askClear; button.textContent = label; }, 5000);
}
function askClear() { confirmClear(byId('clear'), () => change({ clearHistory:true })); }
byId('clear').onclick = askClear;

for (const el of document.querySelectorAll('[data-panel]')) if (el instanceof HTMLButtonElement) el.onclick = () => show(el.dataset.panel);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && byId('home').hidden) show('home'); });
document.addEventListener('change', e => {
  const input = e.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (input.name === 'mode') change({ mode:input.value, host });
  else if (input.id === 'siteEnabled') change({ siteEnabled:input.checked, host });
  else if (input.id === 'history' && !input.checked && !byId('clear').hidden) {
    input.checked = true;
    show('historyPanel');
    text('notice', 'Clear local history first to turn recording off.');
  } else change({ [input.id]:input.checked });
});
byId('rescan').onclick = async () => {
  try {
    const ok = await send('scan', { tabId:tab.id });
    text('notice', ok ? 'Scanning this page again…' : 'This tab cannot be scanned. Try reloading it.');
    if (ok) setTimeout(() => text('notice',''), 2200);
  } catch { fail(); }
};
async function init() {
  [tab] = await browser.tabs.query({ active:true, currentWindow:true });
  await refresh();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes['tab' + tab.id]) refresh().catch(fail);
  });
}
init().catch(fail);
