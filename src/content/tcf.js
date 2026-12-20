/* Read only the CMP's decision. Never persist a consent string, listener ID or vendor list. */
(function (root) {
  'use strict';
  const DE = (root.DE ||= /** @type {ConsentModules} */ ({}));

  function outcome(data) {
    if (!data || data.eventStatus !== 'useractioncomplete' || data.cmpStatus !== 'loaded' ||
        data.gdprApplies !== true) return null;
    const groups = [data.purpose?.consents, data.purpose?.legitimateInterests,
      data.vendor?.consents, data.vendor?.legitimateInterests, data.specialFeatureOptins];
    if (data.publisher) {
      for (const section of [data.publisher, data.publisher.customPurpose]) {
        if (section) for (const key of ['consents','legitimateInterests']) {
          if (key in section) groups.push(section[key]);
        }
      }
    }
    const valid = g => g && typeof g === 'object' && !Array.isArray(g) &&
      Object.entries(g).every(([k,v]) => /^[1-9]\d*$/.test(k) && typeof v === 'boolean');
    const known = groups.filter(valid);
    const allowed = known.reduce((n, g) => n + Object.values(g).filter(Boolean).length, 0);
    const vendors = new Set(groups.slice(2, 4).filter(valid).flatMap(Object.keys)).size;
    // TCF uses sparse vendor maps. Missing IDs mean false, missing maps are unknown.
    if (!allowed && (!groups.every(valid) || !Object.keys(groups[0]).length || !Object.keys(groups[1]).length)) return null;
    return { verification: allowed ? 'partial' : 'verified', allowed, vendors };
  }

  function watch(win, restored = false) {
    let cmp = win;
    try {
      while (!(cmp === win && win.document.querySelector('iframe[name="__tcfapiLocator"]')) && !cmp.frames['__tcfapiLocator']) {
        if (cmp === cmp.parent) return null;
        cmp = cmp.parent;
      }
    } catch { return null; }
    const id = Array.from(win.crypto.getRandomValues(new Uint32Array(4))).join('-');
    let listener, result, armed = restored;
    const call = (command, parameter) => cmp.postMessage({
      __tcfapiCall: { command, parameter, version: 2, callId: id }
    }, '*');
    function read(event) {
      if (event.source !== cmp) return;
      let msg = event.data;
      if (typeof msg === 'string') {
        if (msg.length > 1000000 || !msg.includes(id)) return;
        try { msg = JSON.parse(msg); } catch { return; }
      }
      const reply = msg?.__tcfapiReturn;
      if (reply?.callId !== id || reply.success !== true) return;
      const data = reply.returnValue;
      if (Number.isSafeInteger(data?.listenerId)) listener = data.listenerId;
      if (armed && data?.eventStatus === 'useractioncomplete') result = outcome(data);
      if (restored && data?.eventStatus === 'tcloaded') result = outcome({ ...data, eventStatus: 'useractioncomplete' });
    }
    win.addEventListener('message', read);
    call('addEventListener');
    return {
      arm() { armed = true; result = null; },
      get result() { return result; },
      close() {
        win.removeEventListener('message', read);
        if (listener !== undefined) call('removeEventListener', listener);
      }
    };
  }
  DE.tcf = { outcome, watch };
  if (typeof module !== 'undefined' && module.exports) module.exports = DE.tcf;
})(globalThis);
