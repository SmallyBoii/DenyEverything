/* Serialize storage changes across frames. No URLs, receipt history or hostnames
 * are retained by default. Per-site exceptions are explicit user settings. */
'use strict';

const DEFAULTS = { enabled: true, disabledHosts: [], quickHosts: [], total: 0, debug: false,
  history: false, gpc: false, records: [], counts: { verified: 0, unverified: 0, unresolved: 0 } };
const settings = () => browser.storage.local.get(DEFAULTS);
const hostOf = url => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname : '';
  } catch { return ''; }
};

let writes = Promise.resolve();
function serialize(fn) {
  const operation = writes.then(fn);
  writes = operation.catch(() => {});
  return operation;
}

function config(s, host) {
  return { active: !!host && s.enabled && !s.disabledHosts.includes(host), debug: s.debug,
    mode: s.quickHosts.includes(host) ? 'quick' : 'deep' };
}

async function tabStats(id) {
  const key = 'tab' + id;
  return (await browser.storage.session.get(key))[key] ||
    { dialogs: 0, toggles: 0, vendors: 0, stuck: 0, verified: 0, receipts: [] };
}

async function badge(tabId, s) {
  const warning = s?.stuck > 0;
  const text = warning ? '!' : s?.dialogs ? String(s.dialogs) : '';
  const color = warning ? '#a34024' : s?.verified === s?.dialogs ? '#19603f' : '#63468c';
  try {
    await browser.action.setBadgeText({ tabId, text });
    await browser.action.setBadgeBackgroundColor({ tabId, color });
    await browser.action.setBadgeTextColor?.({ tabId, color: '#ffffff' });
  } catch { /* Tab closed during update. */ }
}

const pendingKey = id => 'pending' + id;
async function remember(m, tab) {
  const key = pendingKey(tab.id);
  await browser.storage.session.set({ [key]: { ...m, host:hostOf(tab.url), time:Date.now() } });
}
async function hello(sender) {
  const tab = sender.tab;
  const host = hostOf(tab?.url);
  const opts = config(await settings(),host);
  if (sender.frameId !== 0 || !opts.active) return opts;
  const key = pendingKey(tab.id);
  const p = (await browser.storage.session.get(key))[key];
  if (!p) return opts;
  if (p.host !== host || Date.now() - p.time > 12000) {
    await browser.storage.session.remove(key);
    return opts;
  }
  return { ...opts, pending: { cmp:p.cmp, toggles:p.toggles, vendors:p.vendors, id:p.id, action:p.action } };
}
async function report(m, tab) {
  if (m.id) {
    const key = pendingKey(tab.id);
    const p = (await browser.storage.session.get(key))[key];
    if (p?.id === m.id) await browser.storage.session.remove(key);
    else if (m.restored) return;
  }
  const host = hostOf(tab.url);
  const [s, t] = await Promise.all([settings(), tabStats(tab.id)]);
  if (!config(s, host).active) return;
  if (m.reason === 'existing' && t.receipts.length) return;
  // A later successful rescan can resolve a previous warning. Keep its original
  // receipt in local history, but reflect the new outcome on this page.
  if (m.verification === 'verified' && !m.reason) {
    t.receipts = t.receipts.filter(r => {
      if (r.status !== 'unresolved' || (r.cmp !== m.cmp && r.reason !== 'existing')) return true;
      t.stuck--;
      t.toggles -= r.toggles;
      t.vendors -= r.vendors;
      return false;
    });
  }
  const status = m.kind === 'stuck' ? 'unresolved' : m.verification === 'verified' ? 'verified' : 'unverified';
  const receipt = { status, cmp: m.cmp, action: m.action || '', reason: m.reason || '',
    toggles: m.toggles || 0, vendors: m.vendors || 0, allowed: m.allowed ?? null, time: Date.now() };
  if (status === 'unresolved') t.stuck++;
  else t.dialogs++;
  if (status === 'verified') t.verified++;
  t.toggles += receipt.toggles;
  t.vendors += receipt.vendors;
  t.receipts = [receipt, ...t.receipts].slice(0, 20);
  if (!tab.incognito) {
    const counts = { ...s.counts, [status]: s.counts[status] + 1 };
    const update = { counts, total: s.total + Number(status !== 'unresolved') };
    if (s.history) update.records = [{ host, ...receipt }, ...s.records].slice(0, 100);
    await browser.storage.local.set(update);
  }
  await browser.storage.session.set({ ['tab' + tab.id]: t });
  await badge(tab.id, t);
}

// One browser-managed rule, no request listener or navigation log. Removing
// this rule leaves the browser's own GPC preference untouched.
async function updateGPC(enabled) {
  const addRules = enabled ? [{
    id: 1, priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }] },
    condition: { regexFilter: '^https?://', excludedResourceTypes: ['websocket'] }
  }] : [];
  await browser.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1], addRules });
}

function membership(list, host, included) {
  const set = new Set(list);
  if (included) set.add(host);
  else set.delete(host);
  return [...set].sort();
}

async function configure(m) {
  const s = await settings();
  const next = {};
  for (const k of ['enabled','debug','history','gpc']) if (typeof m[k] === 'boolean') next[k] = m[k];
  if (m.clearHistory || m.history === false) next.records = [];
  if (m.host && hostOf('https://' + m.host) === m.host) {
    if ('siteEnabled' in m) next.disabledHosts = membership(s.disabledHosts, m.host, !m.siteEnabled);
    if ('mode' in m) next.quickHosts = membership(s.quickHosts, m.host, m.mode === 'quick');
  }
  const combined = { ...DEFAULTS, ...s, ...next };
  if ('gpc' in next || 'enabled' in next) await updateGPC(combined.enabled && combined.gpc);
  await browser.storage.local.set(next);
  if ('mode' in m || 'siteEnabled' in m || 'debug' in m || 'enabled' in m) {
    for (const tab of await browser.tabs.query({})) {
      const host = hostOf(tab.url);
      if (!host || (m.host && host !== m.host)) continue;
      browser.tabs.sendMessage(tab.id, { type: 'configure', ...config(combined, host) }).catch(() => {});
    }
  }
  return { ok: true };
}

async function reset(id) {
  await browser.storage.session.remove('tab' + id);
  await badge(id);
}

browser.runtime.onMessage.addListener((m, sender) => {
  if (m?.type === 'hello') return writes.then(() => hello(sender));
  if (m?.type === 'pending' && sender.tab) return serialize(() => remember(m, sender.tab));
  if (m?.type === 'report' && sender.tab) return serialize(() => report(m, sender.tab));
  if (sender.url !== browser.runtime.getURL('src/popup/popup.html')) return undefined;
  switch (m.type) {
    case 'popup:get':
      return writes.then(async () => {
        const [s, stats] = await Promise.all([settings(), tabStats(m.tabId)]);
        const host = hostOf(m.url);
        return { ...config(s, host), enabled: s.enabled, siteEnabled: !s.disabledHosts.includes(host),
          host, stats, total: s.total, counts: s.counts, history: s.history, records: s.records, gpc: s.gpc };
      });
    case 'popup:set': return serialize(() => configure(m));
    case 'popup:scan':
      return serialize(async () => {
        const tab = await browser.tabs.get(m.tabId);
        const opts = config(await settings(), hostOf(tab.url));
        if (!opts.active) return false;
        return browser.tabs.sendMessage(tab.id, { type: 'configure', ...opts, rescan: true }).catch(() => false);
      });
  }
});
browser.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading') serialize(() => reset(id));
}, { properties: ['status'] });
browser.tabs.onRemoved.addListener(id => serialize(() => browser.storage.session.remove(['tab' + id, pendingKey(id)])));
