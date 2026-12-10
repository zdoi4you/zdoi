/*
 * В раздела на ЕПЕП: чете делата и документите със сесията на потребителя (същите заявки като самия портал).
 * Изпълнява само заявки от ADM, предадени през background.js, и само за записи, които вече е показало.
 */
(() => {
  const P = globalThis.EpepParse;
  const PAGE = 50, MAX_PAGES = 20, MAX_FILE = 50 * 1048576, CHUNK = 3 * 1048576;
  const paths = new Map();   // дело → адрес
  const items = new Map();   // запис → { type, gid, direct, serves }
  const known = new Set();   // файлове от прегледаните записи
  let held = null;           // един свален файл, предава се на части

  const err = (code, message) => Object.assign(new Error(message), { code });

  async function get(url, opts) {
    let r;
    try { r = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts)); } catch (_) { throw err('net', 'Няма връзка с ЕПЕП.'); }
    if (r.redirected && /\/user\/(login|logoff|registration)/i.test(new URL(r.url).pathname)) throw err('login', 'Сесията в ЕПЕП е изтекла. Влезте отново с КЕП.');
    if (!r.ok) throw err('epep', 'ЕПЕП върна грешка ' + r.status + '. Опитайте отново.');
    return r;
  }
  const page = async url => (await get(url)).text();

  async function rows(g, max = MAX_PAGES) {
    const out = [];
    for (let n = 1, total = 1; n <= Math.min(total, max); n++) {
      const r = await get(g.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: JSON.stringify(g.data), page: n, size: PAGE }) });
      let d;
      try { d = await r.json(); } catch (_) { throw err('epep', 'ЕПЕП не върна списъка. Презаредете портала и опитайте отново.'); }
      out.push(...(d.data || []));
      total = Number(d.total_pages) || 1;
    }
    return out;
  }

  const ops = {
    async status() {
      const loginPage = /^\/user\/(login|registration)/i.test(location.pathname);
      if (loginPage) return { connected: false, loginPage };
      try { await page('/Case/MyCases'); return { connected: true }; } catch (e) { if (e.code === 'login') return { connected: false }; throw e; }
    },

    async cases() {
      const grids = P.grids(await page('/Case/MyCases')).filter(g => /CaseDetail|\{\{\s*regNumber/i.test(g.template));
      if (!grids.length) throw err('epep', 'Страницата „Моите дела“ в ЕПЕП е променена и списъкът не може да се прочете.');
      const out = new Map();
      for (const g of grids) for (const x of await rows(g)) {
        const c = P.caseRow(x, g.template);
        if (c && !out.has(c.gid)) { paths.set(c.gid, c.path); delete c.path; out.set(c.gid, c); }
      }
      return { cases: [...out.values()] };
    },

    async items({ gid }) {
      if (!paths.has(gid)) throw err('epep', 'Презаредете списъка с делата.');
      const html = await page(paths.get(gid)), grids = P.grids(html), blocked = P.servedTypes(grids), out = [], problems = [];
      for (const g of grids.filter(P.gridAllowed)) {
        const section = P.sectionName(html, g.container) || 'Документи';
        if (P.SERVES.test(section)) continue;
        try {
          for (const x of await rows(g, 6)) {
            const it = P.item(g, x, section, blocked);
            if (it.key) items.set(it.key, { type: it.type, gid: it.gid, direct: it.direct, serves: it.serves });
            out.push({ key: it.key, section, title: it.title, date: it.date, hearing: it.hearing, canceled: it.canceled, serves: it.serves, fields: it.fields });
          }
        } catch (e) { if (e.code === 'login') throw e; problems.push(section); }
      }
      return { items: out, problems };
    },

    async files({ key }) {
      const it = items.get(key);
      if (!it) throw err('epep', 'Отворете делото отново.');
      if (it.serves) throw err('serves', 'Призовките и съобщенията се отварят само в самия ЕПЕП, защото отварянето се смята за връчване.');
      const list = it.direct.length ? it.direct : P.files(await page('/case/preview?' + new URLSearchParams({ type: it.type, gid: it.gid }))).filter(f => !P.SERVES.test(f.name));
      list.forEach(f => known.add(f.id));
      return { files: list };
    },

    async open({ id }) {
      if (!known.has(id)) throw err('epep', 'Файлът не е от избраните документи.');
      const r = await get('/api/file/download/' + id);
      const big = err('size', 'Файлът е над 50 MB. Свалете го от ЕПЕП.');
      if (Number(r.headers.get('Content-Length')) > MAX_FILE) { if (r.body) r.body.cancel(); throw big; }
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!bytes.length) throw err('epep', 'ЕПЕП върна празен файл.');
      if (bytes.length > MAX_FILE) throw big;
      const cd = r.headers.get('Content-Disposition') || '', star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd), plain = /filename="?([^";]+)"?/i.exec(cd);
      let name = '';
      try { name = star ? decodeURIComponent(star[1].trim()) : plain ? plain[1].trim() : ''; } catch (_) { /* без име */ }
      held = { id: crypto.randomUUID(), bytes };
      return { handle: held.id, size: bytes.length, chunks: Math.ceil(bytes.length / CHUNK), type: (r.headers.get('Content-Type') || '').split(';')[0], name };
    },

    async chunk({ handle, index }) {
      if (!held || held.id !== handle) throw err('epep', 'Прехвърлянето е прекъснато. Опитайте отново.');
      const part = held.bytes.subarray(index * CHUNK, (index + 1) * CHUNK);
      let s = '';
      for (let i = 0; i < part.length; i += 0x8000) s += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
      if ((index + 1) * CHUNK >= held.bytes.length) held = null;
      return { data: btoa(s) };
    }
  };

  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (sender.id !== chrome.runtime.id || !msg || !Object.prototype.hasOwnProperty.call(ops, msg.op)) return false;
    ops[msg.op](msg.args || {}).then(result => send({ ok: true, result }), e => send({ ok: false, code: e.code || 'epep', message: e.message }));
    return true;
  });
})();
