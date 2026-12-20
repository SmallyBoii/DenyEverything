(function () {
  'use strict';
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const engine = globalThis.DE.engine;
  let previous, audit;
  async function checkExisting() {
    // A site may expose an existing decision without ever displaying a banner.
    if (!previous?.active || engine._state.busy) return;
    const watcher = globalThis.DE.tcf.watch(window, true);
    if (!watcher) return;
    try {
      await globalThis.DE.dom.sleep(800);
      const result = watcher.result;
      if (previous?.active && !engine._state.busy && result?.allowed) {
        await api.runtime.sendMessage({type:'report',kind:'stuck',cmp:'TCF',reason:'existing',...result});
      }
    } finally { watcher.close(); }
  }
  function configure(opts) {
    if (!opts) return;
    if (!opts.active) { clearTimeout(audit); engine.stop(); }
    else if (!previous?.active || previous.mode !== opts.mode || opts.rescan) {
      clearTimeout(audit);
      if (window === window.top && !opts.pending) {
        audit = setTimeout(() => checkExisting().catch(() => {}), opts.rescan ? 1000 : 4500);
      }
      engine.start({ ...opts,
        beforeAction: info => api.runtime.sendMessage({ type: 'pending', ...info }),
        report: info => api.runtime.sendMessage({ type: 'report', ...info }).catch(() => {}) });
    } else engine._state.debug = opts.debug;
    previous = opts;
  }
  api.runtime.onMessage.addListener(msg => {
    if (msg.type !== 'configure') return undefined;
    configure(msg);
    return Promise.resolve(true);
  });
  async function restore(info) {
    // A provider can navigate the tab synchronously inside its Save handler.
    let watcher;
    try {
      for (let i = 0; i < 30 && previous?.active; i++) {
        watcher ||= globalThis.DE.tcf.watch(window, true);
        await globalThis.DE.dom.sleep(200);
        if (watcher?.result) break;
      }
      const result = watcher?.result;
      const reason = !result ? 'reload' : result.allowed ? 'remaining' : '';
      await api.runtime.sendMessage({ type:'report', ...info, ...result,
        kind: reason ? 'stuck' : 'denied', reason, restored:true });
    } finally { watcher?.close(); }
  }
  api.runtime.sendMessage({ type: 'hello' }).then(opts => {
    if (!previous) configure(opts);
    if (opts?.pending && previous?.active) return restore(opts.pending);
  }).catch(() => {});
})();
