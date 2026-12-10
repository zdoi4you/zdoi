/* В страницата на ADM: предава заявките ѝ към разширението и връща отговорите. Други страници нямат достъп. */
(() => {
  const OPS = ['connect', 'status', 'focus', 'cases', 'items', 'files', 'open', 'chunk'];
  const reply = (id, body) => window.postMessage(Object.assign({ admEpep: 'res', id }, body), location.origin);
  window.addEventListener('message', async e => {
    if (e.source !== window || e.origin !== location.origin || !e.data || e.data.admEpep !== 'req') return;
    const { id, op, args } = e.data;
    try {
      if (op === 'ping') return reply(id, { ok: true, result: { version: chrome.runtime.getManifest().version } });
      if (!OPS.includes(op)) throw new Error('Непозната заявка.');
      reply(id, (await chrome.runtime.sendMessage({ op, args })) || { ok: false, code: 'ext', message: 'Разширението не отговори.' });
    } catch (ex) {
      // след обновяване на разширението старата страница трябва да се презареди
      const stale = /context invalidated|getManifest/i.test(ex.message);
      reply(id, { ok: false, code: 'ext', message: stale ? 'Разширението е обновено. Презаредете страницата.' : ex.message });
    }
  });
})();
