/*
 * Deny Everything - the engine.
 *
 * What it does when a consent dialog shows up:
 *
 *   1. Prefer detailed controls where a direct refusal can leave interests active.
 *   2. Disable optional purposes, enable opt-outs and visit nested vendor choices.
 *   3. Check changed switches, save, then check visibility and any TCF response.
 *
 * Safety rules the code keeps:
 *   - Only things inside a detected consent dialog are touched. Never the rest of the page.
 *   - Anything that reads like "accept" / "agree" / "allow" is never clicked
 *     (except "allow selection", which is how some dialogs name "save").
 *   - Links that would leave the page are never clicked.
 *   - Strictly-necessary rows and "remember my choice" boxes are left alone.
 */
(function (root) {
  'use strict';

  const DE = (root.DE ||= /** @type {ConsentModules} */ ({}));
  const T = DE.text;
  const D = DE.dom;

  const isTop = (() => {
    try {
      return window === window.top;
    } catch (e) {
      return false;
    }
  })();

  const BUDGET_MS = 15000; // longest a single dialog may keep us busy

  const state = {
    busy: false,
    tries: new WeakMap(),
    report: (_info) => {},
    debug: false,
    observer: null,
    epoch: 0,
    mode: "deep",
    pending: false,
    beforeAction: null,
    lastScan: 0,
    scheduled: null
  };

  const log = (...args) => {
    if (state.debug) console.debug('[Deny Everything +' + Math.round(performance.now()) + 'ms]', ...args);
  };

  // ------------------------------------------------------------------ finding things

  // Clickable things in `scope`. When `predicate` is given the cheap text test runs first, so the
  // layout-forcing visibility check only happens for the few elements that matter.
  function actionables(scope, predicate) {
    let list = D.collect(scope, D.ACTION_SEL).filter((el) => !D.leavesPage(el));
    if (predicate) list = list.filter((el) => D.texts(el).some(predicate));
    return list.filter(D.isVisible);
  }

  // innermost elements only: a wrapper <div class="btn"> around a <span> counts once
  function innermost(list) {
    return list.filter((el) => !list.some((other) => other !== el && el.contains(other)));
  }

  function safe(el, saving = false) {
    if (D.leavesPage(el) || D.isLocked(el) || !D.isVisible(el) ||
        el.matches(D.TOGGLE_SEL + ',' + D.RADIO_SEL)) return false;
    const owner = el.closest('button,a,[role="button"],input');
    const labels = D.texts(el);
    if (owner && owner !== el) labels.push(...D.texts(owner));
    return labels.length && !labels.some(t => T.veto(t, saving));
  }

  function findAction(scope, selectors, predicate) {
    const saving = predicate === T.isSave;
    for (const sel of selectors || []) {
      const hits = scope.matches(sel) ? [scope] : D.collect(scope, sel);
      const hit = hits.find(el => safe(el, saving) &&
        !D.texts(el).some(t => (predicate !== T.isSave && T.isSave(t)) ||
          (predicate !== T.isReject && T.isReject(t)) || (predicate !== T.isSettings && T.isSettings(t))));
      if (hit) return hit;
    }
    return innermost(actionables(scope, predicate).filter(el => safe(el, saving)))[0] || null;
  }

  // Switches and radio buttons the person could see right now (hidden panels do not count).
  function controlCount(scope, limit = Infinity) {
    let n = 0;
    for (const el of [...D.collect(scope, D.TOGGLE_SEL), ...D.collect(scope, D.RADIO_SEL)]) {
      if (!D.isLocked(el) && D.isRendered(el) && ++n >= limit) break;
    }
    return n;
  }

  // Is there anything on this screen for us to work through: switches, radios, tabs or collapsed sections?
  function hasWork(scope) {
    return (
      controlCount(scope, 1) > 0 ||
      !!nextTab(scope, new Set()) || actionables(scope, T.isMore).length > 0 ||
      D.collect(scope, '[aria-expanded="false"]').some((el) => D.isVisible(el) && !D.leavesPage(el))
    );
  }

  function describeActions(scope) {
    const has = (pred) => actionables(scope, pred).length > 0;
    return { reject: has(T.isReject), settings: has(T.isSettings), accept: has(T.isAcceptLike), save: has(T.isSave) };
  }

  function resolveRoot(rule, hit) {
    if (!rule.root) return hit;
    for (const sel of [].concat(rule.root)) {
      const el = sel === 'body' ? hit.closest('[role="dialog"],dialog') || (!isTop ? document.body : hit.closest('form') || hit) : hit.closest(sel);
      if (el) return el;
    }
    return hit;
  }

  function findKnown() {
    for (const rule of DE.RULES) {
      for (const sel of rule.detect) {
        let hit = null;
        try {
          hit = document.querySelector(sel);
        } catch (e) {
          continue;
        }
        if (!hit) continue;
        const rootEl = resolveRoot(rule, hit);
        const wanted = [].concat(rule.reject || [], rule.settings || [], rule.save || []);
        const visible = wanted.length
          ? wanted.some(s => (rootEl.matches(s) && D.isVisible(rootEl)) || D.collect(rootEl, s).some(D.isVisible))
          : D.isVisible(rootEl);
        if (visible && !state.tries.has(rootEl)) return { rule, root: rootEl };
      }
    }
    return null;
  }

  const CANDIDATES =
    '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], ' +
    '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], ' +
    '[id*="gdpr" i], [class*="gdpr" i], [id^="cmp" i], [class^="cmp" i], [id*="privacy" i], [class*="privacy" i], ' +
    '[id*="banner" i], [class*="banner" i], [class*="overlay" i], [class*="modal" i], [class*="popup" i], ' +
    '[id*="notice" i], [class*="notice" i]';

  function qualifies(el, nameHit) {
    if (!el || !el.childElementCount || !D.isVisible(el)) return false;
    if (!nameHit && !['fixed', 'sticky', 'absolute'].includes(getComputedStyle(el).position)) return false;
    const text = el.innerText || '';
    if (text.length < 15 || text.length > (isTop ? 6000 : 9000)) return false;
    if (!T.looksLikeConsentText(text)) return false;

    const a = describeActions(el);
    // nothing we could deny with: no reject, no settings, and no preferences screen with a save button
    if (!a.reject && !a.settings && !a.accept && !(a.save && hasWork(el))) return false;

    const cs = getComputedStyle(el);
    const modal =
      el.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]') ||
      cs.position === 'fixed' ||
      cs.position === 'sticky' ||
      (cs.position === 'absolute' && parseInt(cs.zIndex, 10) >= 10);
    if (modal) return true;
    // an in-flow bar: only if it is named like a cookie bar and clearly offers a yes/no choice
    return !!nameHit && text.length < 2500 && (a.reject || (a.accept && a.settings));
  }

  function genericDialogs() {
    if (!document.body) return [];
    const seen = new Set();
    const found = [];
    const consider = (el, nameHit) => {
      if (seen.has(el) || el === document.body || el === document.documentElement) return;
      seen.add(el);
      if (qualifies(el, nameHit)) found.push(el);
    };

    let named = [];
    try {
      named = [...document.querySelectorAll(CANDIDATES)];
    } catch (e) {}
    named.slice(0, 80).forEach((el) => consider(el, true));

    // fixed overlays that carry no telling name
    const top = [...document.body.children].slice(0, 40);
    for (const el of top) {
      consider(el, false);
      [...el.children].slice(0, 20).forEach((child) => consider(child, false));
    }

    if (!found.length && !isTop && qualifies(document.body, true)) found.push(document.body); // a consent iframe: the whole frame is the dialog

    return found.filter(el => !found.some(other => other !== el && el.contains(other) && !actionables(el).some(a => !other.contains(a))));
  }

  // Everything that looks like a floating dialog right now (named like a banner, or role=dialog, or position:fixed).
  function overlays() {
    if (!document.body) return [];
    const list = new Set();
    let named = [];
    try {
      named = [...document.querySelectorAll(CANDIDATES)].slice(0, 120);
    } catch (e) {}
    const plain = [...document.body.children].slice(0, 40).flatMap((el) => [el, ...[...el.children].slice(0, 20)]);
    for (const el of [...named, ...plain]) {
      if (el === document.body || el === document.documentElement || !D.isVisible(el)) continue;
      const cs = getComputedStyle(el);
      if (
        el.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]') ||
        cs.position === 'fixed' ||
        cs.position === 'sticky'
      ) {
        list.add(el);
      }
    }
    return [...list];
  }

  function findGeneric() {
    const el = genericDialogs().find(el => {
      for (let p = el; p; p = p.parentElement) if (state.tries.has(p)) return false;
      return true;
    });
    return el ? { rule: null, root: el } : null;
  }

  function pickPanel(found, before) {
    // Funding Choices and OneTrust swap sibling panels within a persistent root.
    if (found.rule && found.root.isConnected && hasWork(found.root)) return found.root;
    for (const el of overlays()) {
      if (before.has(el) || el.contains(found.root) || !hasWork(el)) continue;
      const title = (el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '').slice(0, 500);
      if (T.looksLikeConsentText(title) || /privacy preferences|privacy settings|cookie|legitimate interest|privacy center/i.test(title)) return el;
    }
    return found.root;
  }

  // ------------------------------------------------------------------ switching things off

  const TAB_SEL = '[role="tab"], [aria-selected], [class*="tab" i], li, button, a, div[tabindex], span[tabindex], summary';

  function nextTab(panel, seen) {
    const looksLikeTab = (el) => D.texts(el).some(T.isTabLabel) || (el.getAttribute('role') === 'tab' && D.texts(el).some(T.isVendor));
    const found = D.collect(panel, TAB_SEL).filter((el) => {
      if (el.getAttribute('aria-selected') === 'true') {
        seen.add(T.norm(D.texts(el)[0]));
        return false;
      }
      if (!looksLikeTab(el)) return false;
      const labels = D.texts(el);
      return safe(el) && !labels.some(t => T.isSave(t) || T.isReject(t) || T.isObject(t)) && !el.hasAttribute('aria-expanded');
    });
    for (const el of innermost(found)) {
      const key = T.norm(D.texts(el)[0]);
      if (!seen.has(key)) {
        seen.add(key);
        return el;
      }
    }
    return null;
  }

  function hasAcceptSibling(el) {
    const row = el.parentElement;
    return row && [...row.querySelectorAll(D.ACTION_SEL)].some(b => b !== el && D.texts(b).some(T.isAcceptLike));
  }

  const available = el => D.isRendered(el) || (el.labels && [...el.labels].some(D.isVisible)) ||
    (el.matches('input') && el.parentElement && D.isVisible(el.parentElement) && !el.closest('[hidden],[aria-hidden="true"]'));
  const expandable = el => safe(el) && !el.matches('[role="tab"]') &&
    !D.texts(el).some(t => T.isSave(t) || T.isReject(t) || T.isObject(t));

  // Observe only the panel while it is changing. Wait longer for a lazy list with no new rows yet.
  async function change(panel, act, lazy, memo) {
    let last = performance.now(), changed = false;
    const start = last;
    const observer = new MutationObserver(records => {
      last = performance.now();
      const controls = D.TOGGLE_SEL + ',' + D.RADIO_SEL + ',[aria-expanded],button';
      if (records.some(r => [...r.addedNodes].some(el => el instanceof Element &&
          (el.matches(controls) || el.querySelector(controls))) ||
          (['hidden','style'].includes(r.attributeName) && r.target instanceof Element && r.target.querySelector(controls) && D.isVisible(r.target)))) changed = true;
    });
    observer.observe(panel, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['aria-busy','aria-expanded','aria-checked','hidden','style'] });
    try {
      act();
      while (memo.live() && panel.isConnected) {
        await D.sleep(45);
        const now = performance.now();
        if (now - start > 1800) { memo.problem = 'limit'; break; }
        if (now - last >= 90 && (!lazy || changed || now - start >= 900) &&
            !panel.querySelector('[aria-busy="true"]')) break;
      }
    } finally { observer.disconnect(); D.invalidate(); }
  }

  function toggles(panel, memo) {
    const list = [];
    for (const el of D.collect(panel, D.TOGGLE_SEL)) {
      if (!el.isConnected || D.isLocked(el) || !available(el) || el.querySelector(D.TOGGLE_SEL)) continue;
      const label = D.labelOf(el);
      const row = D.rowText(el);
      if (T.isKeep(label) || T.isAlwaysOn(label) || T.isKeep(row) || T.isAlwaysOn(row)) continue;
      const wanted = T.target(label || row);
      const current = () => D.toggleState(el);
      if (wanted === null || current() === null || D.leavesPage(el)) { memo.problem = 'ambiguous'; continue; }
      if (memo.vendor || el.closest('[data-vendor-id],[class*="vendor-row" i],[id*="vendor-list" i]')) {
        const name = (el.matches('.gvl-vendor,.atp-vendor') && el.getAttribute('data-id')) || el.closest('[data-vendor-id]')?.getAttribute('data-vendor-id') || T.norm(row || label);
        if (name) memo.vendors.add(name);
      }
      if (current() !== wanted) list.push({ el, ok: () => current() === wanted });
    }
    for (const group of D.radioGroups(panel)) {
      if (group.length < 2 || group.some(D.isLocked)) continue;
      const el = group.find(e => T.isNegativeChoice(D.labelOf(e)) && !T.veto(D.labelOf(e)));
      if (!el || !available(el) || D.radioChecked(el)) continue;
      const row = D.rowText(el, group);
      if (!T.isKeep(row) && !T.isAlwaysOn(row)) list.push({ el, ok: () => D.radioChecked(el) });
    }
    return list;
  }

  async function sweep(panel, memo) {
    const pairs = innermost(actionables(panel, T.isChoiceNo)).filter(el => safe(el) && hasAcceptSibling(el));
    const bulk = innermost(actionables(panel, t => T.isObject(t) || T.isDisableAll(t))).filter(el => safe(el));
    const actions = (pairs.length >= 2 || (pairs.length && !D.collect(panel,D.TOGGLE_SEL).length && actionables(panel,T.isSave).length) ? pairs : []).concat(bulk);
    for (const el of actions) {
      if (!memo.live() || memo.buttons.has(el) || !safe(el)) continue;
      memo.buttons.add(el);
      D.click(el);
    }
    if (actions.length) await D.sleep(80);
    for (let pass = 0; pass < 10 && memo.live(); pass++) {
      const wrong = toggles(panel, memo);
      if (!wrong.length) return;
      const pending = [];
      for (const item of wrong) {
        const { el, ok } = item;
        if (!memo.live() || !el.isConnected || ok() || memo.clicked.has(el)) continue;
        memo.clicked.add(el);
        D.click(el);
        if (ok()) memo.flips++;
        else pending.push(item);
        if (memo.flips && memo.flips % 100 === 0) await D.sleep(0);
      }
      await D.sleep(pending.length ? 320 : 80);
      for (const { el, ok } of pending) if (el.isConnected && ok()) memo.flips++;
      if (wrong.every(item => !item.el.isConnected || item.ok())) continue;
      if (toggles(panel, memo).some(item => memo.clicked.has(item.el))) {
        memo.problem = 'unchanged';
        return;
      }
    }
    if (toggles(panel, memo).length) memo.problem = 'limit';
  }

  async function walk(panel, memo) {
    const tabs = new Set();
    const seenPages = new Set();
    const touched = new WeakSet();
    for (let step = 0; step < 80 && memo.live(); step++) {
      await sweep(panel, memo);
      if (!memo.live() || !panel.isConnected) break;
      // Funding Choices has a separate vendor screen. Its "show more" links
      // display data disclosures, not additional switches.
      if (panel.matches('.fc-consent-root')) {
        const vendors = D.collect(panel, '.fc-manage-vendors').find(el => !touched.has(el) && safe(el));
        if (!vendors) return;
        touched.add(vendors);
        memo.vendor = true;
        await change(panel, () => D.click(vendors), true, memo);
        if (!D.collect(panel, '.fc-vendor-preferences-dialog').some(D.isVisible)) memo.problem = 'unchanged';
        continue;
      }
      const more = D.collect(panel,'[aria-expanded="false"],details:not([open]) > summary')
        .filter(el => !touched.has(el) && expandable(el)).slice(0, 1);
      if (more.length) {
        await change(panel, () => {
          for (const el of more) if (memo.live() && expandable(el)) {
            touched.add(el);
            D.click(el);
          }
        }, true, memo);
        continue;
      }
      const load = actionables(panel, T.isMore).find(expandable);
      const page = actionables(panel, T.isNext).find(el => expandable(el) &&
        (memo.vendor || el.closest('[class*="pagin" i],nav,[role="navigation"]') || D.texts(el).some(T.isVendor)));
      const next = load || page || nextTab(panel, tabs);
      if (!next) return;
      const label = D.texts(next).join(' ');
      if (load || page) {
        const key = label + ':' + (panel.innerText || '').slice(-1500) + ':' + D.collect(panel, D.TOGGLE_SEL).length;
        if (seenPages.has(key)) { memo.problem = 'pagination'; return; }
        seenPages.add(key);
      }
      if (!load && !page) memo.vendor = T.isVendor(label);
      else if (T.isVendor(label)) memo.vendor = true;
      await change(panel, () => D.click(next), true, memo);
    }
    memo.problem = 'limit';
  }

  async function handle(found) {
    const { rule } = found, banner = found.root;
    const epoch = state.epoch, deadline = Date.now() + BUDGET_MS;
    const memo = { clicked: new WeakSet(), buttons: new WeakSet(), vendors: new Set(), vendor: false,
      flips: 0, problem: '', live: () => epoch === state.epoch && Date.now() < deadline };
    const result = { id: '', cmp: rule?.name || 'generic', toggles: 0, vendors: 0, action: '', verification: 'unverified', reason: '' };
    let panel = banner;
    const reject = scope => findAction(scope, rule?.reject, T.isReject);
    const save = scope => findAction(scope, rule?.save, T.isSave);
    const showing = el => el.isConnected && ((D.isVisible(el) && el !== document.body && !el.matches("#onetrust-consent-sdk, #usercentrics-root, .fc-consent-root")) || actionables(el).length > 0);
    const visible = () => showing(banner) || showing(panel);
    const watcher = DE.tcf?.watch(window);
    try {
      // Consume the CMP's initial snapshot before arming the listener.
      if (watcher) await D.sleep(65);
      const quick = state.mode === 'quick' || (rule?.quick && reject(banner));
      if (!quick && !controlCount(banner, 1)) {
        const open = findAction(banner, rule?.settings, T.isSettings);
        if (open && memo.live()) {
          const before = new Set(overlays());
          D.click(open);
          for (let i = 0; i < 12 && memo.live(); i++) {
            await D.sleep(i < 3 ? 90 : 175);
            panel = pickPanel(found, before);
            if (panel !== banner) state.tries.set(panel, true);
            if (hasWork(panel)) break;
          }
        }
      }
      let button;
      if (!quick && hasWork(panel)) {
        await walk(panel, memo);
        result.toggles = memo.flips;
        result.vendors = memo.vendors.size;
        if (!memo.problem && memo.live()) button = save(panel) || (panel !== banner && save(banner));
      }
      if (button) result.action = 'save';
      else {
        button = reject(panel) || (panel !== banner && reject(banner));
        if (button) result.action = 'reject';
      }
      if (!button || !memo.live()) {
        result.reason = memo.problem || (!memo.live() ? 'limit' : 'no-safe-action');
        return result;
      }
      if (state.beforeAction) {
        result.id = Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-');
        await state.beforeAction({ ...result });
        if (!memo.live() || !safe(button, result.action === 'save')) {
          result.reason = 'unchanged';
          return result;
        }
      }
      watcher?.arm();
      D.click(button);
      for (let i = 0; i < 15 && memo.live(); i++) {
        await D.sleep(80);
        if (!visible() && i >= 2 && (!watcher || watcher.result)) break;
      }
      if (watcher?.result) Object.assign(result, watcher.result, { vendors: watcher.result.vendors || result.vendors });
      if (visible()) result.reason = 'open';
      else if (result.verification === 'partial') result.reason = 'remaining';
      else if (memo.problem && result.verification !== 'verified') result.reason = memo.problem;
      else if (!memo.live()) result.reason = 'limit';
      return result;
    } finally { watcher?.close(); }
  }

  async function scan() {
    if (state.busy) { state.pending = true; return; }
    const found = findKnown() || findGeneric();
    if (!found) return;
    state.tries.set(found.root, true);
    const epoch = state.epoch;
    state.busy = true;
    try {
      const result = await handle(found);
      if (epoch !== state.epoch) return;
      log(result);
      state.report({ ...result, kind: result.reason ? 'stuck' : 'denied' });
      if (!result.reason) state.pending = true;
    } catch (e) {
      log('error', e);
      if (epoch === state.epoch) state.report({kind:'stuck', cmp: found.rule?.name || 'generic', reason:'error'});
    } finally {
      state.busy = false;
      if (state.pending && state.observer) { state.pending = false; schedule(); }
    }
  }

  function schedule() {
    if (state.scheduled || !state.observer) return;
    const wait = Math.max(0, (state.busy ? 800 : 400) - (Date.now() - state.lastScan));
    state.scheduled = setTimeout(() => {
      state.scheduled = null;
      state.lastScan = Date.now();
      scan();
    }, wait);
  }

  const signal = CANDIDATES + ',' + DE.RULES.flatMap(rule => rule.detect).join(',');
  function changed(records) {
    for (const r of records) {
      const el = r.target;
      if (el.nodeType === 1 && el.matches(CANDIDATES)) {
        if (!state.busy && state.tries.has(el) && !D.isVisible(el)) state.tries.delete(el);
        schedule();
        return;
      }
      for (const node of r.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(signal) || node.querySelector(signal) ||
            (node.childElementCount && T.looksLikeConsentText((node.textContent || '').slice(0,600)))) {
          schedule();
          return;
        }
      }
    }
  }

  function stop() {
    state.epoch++;
    state.observer?.disconnect();
    state.observer = null;
    clearTimeout(state.scheduled);
    state.scheduled = null;
    state.pending = false;
  }

  function start(options = {}) {
    stop();
    state.tries = new WeakMap();
    state.report = options.report || state.report;
    state.beforeAction = options.beforeAction;
    state.debug = !!options.debug;
    state.mode = options.mode || 'deep';
    if (!document.documentElement) return;
    state.observer = new MutationObserver(changed);
    state.observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open']
    });
    schedule();
  }

  DE.engine = { start, stop, scan, handle, findKnown, findGeneric, _state: state };
})(typeof globalThis !== 'undefined' ? globalThis : this);
