/*
 * Посредник между ADM и отворения раздел на ЕПЕП. Не пази данни и не чете бисквитки: заявките към ЕПЕП се правят
 * в самия раздел (epep.js), през сесията, която потребителят е отворил с КЕП.
 */
const ADM = 'https://adm.zdoi.eu', EPEP = 'https://ecase.justice.bg';
const IN_TAB = ['status', 'cases', 'items', 'files', 'open', 'chunk'];

/* подредени по идентификатор: последователните заявки отиват в един и същ раздел */
async function epepTabs() {
  return (await chrome.tabs.query({ url: EPEP + '/*' })).sort((a, b) => a.id - b.id);
}

/* първият раздел на ЕПЕП, в който разширението работи; при status – първият с активна сесия, ако има */
async function ask(op, args) {
  let first = null;
  for (const t of await epepTabs()) {
    try {
      const r = await chrome.tabs.sendMessage(t.id, { op, args });
      if (!r) continue;
      r.tabId = t.id;
      if (op !== 'status' || (r.ok && r.result.connected)) return r;
      if (!first || (r.ok && r.result.loginPage)) first = r;
    } catch (_) { /* разделът е отворен преди инсталирането или е приспан */ }
  }
  return first;
}

const show = async t => { await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); };

async function connect(sender) {
  const s = await ask('status');
  if (s && s.ok && s.result.connected) return { connected: true };
  if (s && s.ok && s.result.loginPage) await show(await chrome.tabs.get(s.tabId));
  // чужди раздели на ЕПЕП не се пренасочват: в тях може да има незаписан документ
  else await chrome.tabs.create({ url: EPEP + '/Case/MyCases', openerTabId: sender.tab.id, index: sender.tab.index + 1 });
  return { connected: false };
}

async function handle(msg, sender) {
  if (!sender.tab || sender.frameId !== 0 || new URL(sender.url).origin !== ADM) throw new Error('Заявката не е от ADM.');
  if (msg.op === 'connect') return { ok: true, result: await connect(sender) };
  if (msg.op === 'focus') { await show(sender.tab); return { ok: true, result: {} }; }
  if (!IN_TAB.includes(msg.op)) throw new Error('Непозната заявка.');
  const r = await ask(msg.op, msg.args);
  if (r) { delete r.tabId; return r; }
  if (msg.op === 'status') return { ok: true, result: { connected: false } };
  return { ok: false, code: 'login', message: 'Няма отворен раздел на ЕПЕП. Свържете профила отново и не затваряйте раздела.' };
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  handle(msg || {}, sender).then(send, e => send({ ok: false, code: 'ext', message: e.message }));
  return true;
});
