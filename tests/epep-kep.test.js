/* ЕПЕП: разчитане на страниците на портала, избор на документи без отваряне на призовки, запис на дела и файлове */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { IDS, PDF, portal, myCasesPage, casePage, ROWS } from './epep-portal.js';
import { ready, addUser, caseData, ORIGIN } from './helpers.js';
import worker from '../worker/src/index.js';
import '../extension/parse.js';

const P = globalThis.EpepParse;

/* epep.js, както работи в раздела на портала, с fetch към имитацията */
function inTab(state) {
  let listener;
  const fetchPortal = async (url, o = {}) => {
    let r = portal(state, o.method || 'GET', url, o.body), at = url, redirected = false;
    if (r.location) { at = r.location; redirected = true; r = portal(state, 'GET', at); }
    const res = new Response(r.body, { status: r.status, headers: Object.assign({ 'Content-Type': r.type }, r.name ? { 'Content-Disposition': 'attachment; filename="' + r.name + '"' } : {}) });
    Object.defineProperty(res, 'url', { value: new URL(at, 'https://ecase.justice.bg').href });
    Object.defineProperty(res, 'redirected', { value: redirected });
    return res;
  };
  vm.runInNewContext(readFileSync(new URL('../extension/epep.js', import.meta.url), 'utf8'), {
    EpepParse: P, fetch: fetchPortal, URL, URLSearchParams, location: { pathname: '/Case/MyCases' }, crypto, btoa,
    chrome: { runtime: { id: 'ext', onMessage: { addListener: f => { listener = f; } } } }
  });
  return (op, args, sender = { id: 'ext' }) => new Promise(res => { if (!listener({ op, args }, sender, r => res(JSON.parse(JSON.stringify(r))))) res(undefined); });
}

test('ЕПЕП: списъците, полетата от формата и шаблоните се четат от страницата', () => {
  const [g] = P.grids(myCasesPage);
  assert.deepEqual([g.container, g.url], ['#gvMain', '/Case/LoadData']);
  assert.deepEqual(g.data, { CourtId: '-1', RegNumber: '', RegYear: '2026', CheckMeInSides: false, MyCasesOnly: true });
  const html = casePage(IDS.case1), all = P.grids(html);
  assert.deepEqual(all.map(x => [P.sectionName(html, x.container), P.gridAllowed(x)]), [['Документи', true], ['Призовки', false], ['Заседания', true], ['Актове', true]]);
  assert.deepEqual(all[0].data, { gid: IDS.case1, public: 'False' });
  const it = P.item(all[0], ROWS['/Case/DocumentsLoadData'][0], 'Документи', P.servedTypes(all));
  assert.equal(it.title, 'Жалба № 2001');
  assert.equal(it.date, '2026-03-01');
  assert.deepEqual(it.fields, [['Кореспондент', 'Сдружение „Пример“ <офис>']]);
});

test('ЕПЕП: делата и избраните файлове; призовка или съобщение никога не се отваря', async () => {
  const state = { logged: false, opened: [], downloads: [] }, call = inTab(state);
  assert.deepEqual((await call('status')).result, { connected: false });
  assert.equal((await call('cases')).code, 'login');
  assert.equal(await call('cases', {}, { id: 'друго' }), undefined);
  state.logged = true;
  const { cases } = (await call('cases')).result;
  assert.deepEqual(cases.map(c => c.caseNo + '/' + c.year), ['4521/2026', '77/2025']);
  assert.equal((await call('items', { gid: IDS.act })).ok, false);
  const { items, problems } = (await call('items', { gid: IDS.case1 })).result;
  assert.equal(problems.length, 0);
  assert.deepEqual(items.map(x => [x.title, x.serves]), [['Жалба № 2001', false], ['Съобщение № 2002', true], ['Изходящ документ № 2003', true], ['Заседание – открито', false], ['Определение № 3262', false]]);
  assert.ok(!state.queries.some(q => /Summon/.test(q.path)));
  assert.deepEqual(state.opened, []); // списъкът не отваря нищо
  for (const x of items.filter(y => y.serves)) assert.equal((await call('files', { key: x.key })).code, 'serves');
  assert.deepEqual(state.opened, []);
  assert.equal((await call('open', { id: IDS.actFile })).ok, false); // непоказан файл
  const { files } = (await call('files', { key: items[4].key })).result;
  assert.deepEqual(files.map(f => ({ ...f })), [{ id: IDS.actFile, name: 'Определение – пълен текст' }]);
  const f = (await call('open', { id: IDS.actFile })).result;
  assert.deepEqual([f.size, f.chunks, f.type, f.name], [PDF.length, 3, 'application/pdf', 'act.pdf']);
  const parts = [];
  for (let index = 0; index < f.chunks; index++) parts.push(Buffer.from((await call('chunk', { handle: f.handle, index })).result.data, 'base64'));
  assert.ok(Buffer.concat(parts).equals(PDF));
  assert.equal((await call('chunk', { handle: f.handle, index: 0 })).ok, false);
});

const EPEP_CASE = { gid: IDS.case1, court: 'Административен съд - София-град', kind: 'Административно дело', caseNo: '4521', year: '2026', formed: '2026-03-02', left: 'Сдружение', right: 'Община', judge: 'Съдия' };

const upload = async (env, c, meta, body = PDF.subarray(0, 2000), headers = {}) => (await worker.fetch(new Request(ORIGIN + '/api/epep/file', {
  method: 'POST', headers: Object.assign({ Origin: ORIGIN, Cookie: c.cookie, 'X-Meta': encodeURIComponent(JSON.stringify(meta)) }, headers), body
}), env)).json();
const download = (env, c, id, headers = { 'Sec-Fetch-Site': 'same-origin' }) => worker.fetch(new Request(ORIGIN + '/api/epep/file?id=' + id, { headers: Object.assign({ Cookie: c.cookie }, headers) }), env);

/* публичните данни на портала за същото дело */
const publicEpep = state => async (url, init) => {
  state.calls = (state.calls || 0) + 1;
  if (state.down) return new Response('', { status: 403 });
  const rows = ROWS[new URL(url).pathname] || [], data = JSON.parse(JSON.parse(init.body).data);
  const out = data.gid ? (data.gid === IDS.case1 ? rows : []) : rows.filter(r => String(r.regNumber) === data.RegNumber);
  return new Response(JSON.stringify({ page: 1, data: out }), { headers: { 'Content-Type': 'application/json' } });
};

test('ЕПЕП с КЕП: ново дело, вече въведено дело, лице, връзка с преписка, недостъпен портал', async () => {
  const { env, admin } = await ready(), state = {};
  env.__epep = publicEpep(state);
  const { regNo } = await admin.call('case.create', caseData());
  const old = await admin.call('court.save', { court: 'Административен съд – София-град', caseNo: '4521', year: '2026', kind: 'Жалба срещу решение', instance: 'Първа инстанция', status: 'Образувано', note: 'моя бележка', epep: false });
  let r = await admin.call('epep.save', EPEP_CASE);
  assert.deepEqual([r.id, r.created], [old.id, false], JSON.stringify(r));
  let g = await admin.call('court.get', { id: r.id });
  assert.deepEqual([g.court.kind, g.details.text, g.details.epep.gid, g.details.epep.access, g.court.nextHearing, g.details.acts.length], ['Жалба срещу решение', 'моя бележка', IDS.case1, 'Предоставен', '2099-05-04', 1]);
  // различно изписан съд: делото се посочва, а не се дублира; вече свързано дело не се пресвързва
  state.down = true;
  const odd = await admin.call('court.save', { court: 'РС Пример', caseNo: '15', year: '2026', kind: 'Друго', instance: 'Първа инстанция', status: 'Образувано', epep: false });
  const oddCase = { gid: IDS.docFile, court: 'Районен съд - Пример', kind: 'Гражданско дело', caseNo: '15', year: '2026' };
  r = await admin.call('epep.save', Object.assign({ courtId: odd.id }, oddCase));
  assert.deepEqual([r.id, r.created], [odd.id, false], JSON.stringify(r));
  assert.equal((await admin.call('court.get', { id: odd.id })).court.court, 'РС Пример');
  assert.equal((await admin.call('epep.save', Object.assign({ courtId: odd.id }, oddCase, { gid: IDS.docFile2 }))).error, 'duplicate');
  r = await admin.call('epep.save', { gid: IDS.case2, court: 'Районен съд - Пример', kind: 'Гражданско дело', caseNo: '77', year: '2025', judge: 'Съдия Б', regNo, courtKind: 'Друго' });
  assert.equal(r.created, true, JSON.stringify(r));
  g = await admin.call('court.get', { id: r.id });
  assert.deepEqual([g.court.court, g.court.regNo, g.details.procedure, g.details.panel.reporter, g.details.epep.gid], ['Районен съд – Пример', regNo, 'ГПК', 'Съдия Б', IDS.case2]);
  assert.equal((await admin.call('epep.save', Object.assign({}, EPEP_CASE, { gid: 'x' }))).error, 'value');
  assert.equal((await admin.call('epep.save', Object.assign({}, EPEP_CASE, { gid: IDS.doc, caseNo: '9', regNo: 'ВХ-2000-0001' }))).error, 'notfound');
});

test('ЕПЕП: файл – запис, повторение, сваляне, права и чужди дела', async () => {
  const { env, outbox, admin } = await ready();
  env.__epep = publicEpep({ down: true });
  const ana = await addUser(env, outbox, admin, 'ana', 'Служител', { perms: ['courts'] });
  const ivo = await addUser(env, outbox, admin, 'ivo', 'Служител', { perms: ['courts'] });
  const viewer = await addUser(env, outbox, admin, 'viewer', 'Наблюдател');
  const { id } = await ana.call('epep.save', EPEP_CASE);
  const meta = { courtId: id, fileId: IDS.actFile, itemId: '7:' + IDS.act, section: 'Актове', title: 'Определение № 3262', name: 'Определение', date: '2026-04-01', type: 'text/html', fileName: 'x.html' };
  const r = await upload(env, ana, meta);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.name, '2026-04-01 Определение № 3262 – Определение.pdf');
  assert.equal((await upload(env, ana, meta)).duplicate, true);
  const { docs } = await ana.call('court.docs', { id });
  assert.equal(docs.length, 1);
  assert.equal(docs[0].fileId, undefined);
  // описът е в съществуващ списък и не излиза в историята на делото; друг ред от него не се отваря като файл
  const history = (await ana.call('court.get', { id })).events;
  assert.ok(history.length && history.every(e => e.kind !== 'Файл от ЕПЕП'));
  assert.equal((await (await download(env, ana, history[0]._id)).json()).error, 'notfound');
  assert.match([...env.__store.files.values()][0].path, /^Дела\/Административен съд – София-град № 4521_2026\/Актове\//);
  const got = await download(env, ana, r.id);
  assert.match(got.headers.get('Content-Disposition'), /^attachment;/);
  assert.equal((await got.arrayBuffer()).byteLength, 2000);
  // без връзка с преписка делото се вижда само от извлеклия го и от хората с право „всички преписки“
  assert.equal((await ivo.call('court.list')).courts.length, 0);
  assert.equal((await ivo.call('court.docs', { id })).error, 'notfound');
  assert.equal((await (await download(env, ivo, r.id)).json()).error, 'notfound');
  assert.equal((await upload(env, ivo, meta)).error, 'notfound');
  assert.equal((await ivo.call('epep.save', EPEP_CASE)).error, 'duplicate');
  assert.equal((await ivo.call('court.save', Object.assign({ id }, (await ana.call('court.get', { id })).court, { id }))).error, 'notfound');
  assert.equal((await viewer.call('court.list')).courts.length, 1);
  assert.equal((await upload(env, viewer, meta)).error, 'role');
  // чужд сайт и липса на сесия
  assert.equal((await upload(env, ana, meta, PDF.subarray(0, 100), { Origin: 'https://evil.example' })).error, 'origin');
  assert.equal((await download(env, ana, r.id, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await upload(env, { cookie: '' }, meta)).error, 'session');
  assert.equal((await upload(env, ana, Object.assign({}, meta, { fileId: IDS.docFile }), Buffer.alloc(0))).error, 'value');
  assert.equal((await ivo.call('epep.docDelete', { id: r.id })).error, 'notfound');
  assert.equal((await ana.call('epep.docDelete', { id: r.id })).ok, true);
  assert.equal((await ana.call('court.docs', { id })).docs.length, 0);
  assert.equal(env.__store.files.size, 0); // и файлът
});
