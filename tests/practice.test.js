import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ready, addUser } from './helpers.js';
import { htmlToText, decodeBytes, guessFromText, parseActPreview, parseCasePage, courtTypeOf, instanceOf } from '../worker/src/practice.js';

const CASE = '6fa9a273-63ba-4607-b23b-14dd16a5f19a';
const ACT = '49c2131d-630d-4a06-bd53-d069742e2355';
const FILE = '36ac6325-fe2c-4d55-a8c9-d9483a7f5a7b';

const ACT_HTML = `<html><head><style>p{margin:0}</style></head><body>
<p align=center><b>Р Е Ш Е Н И Е</b></p><p>№ 6901</p><p>София, 24.06.2025 г.</p>
<p>Производството е по реда на чл. 208 и сл. от АПК във връзка с чл. 40, ал. 1 от ЗДОИ.</p>
<p>Съдът намира, че исканата информация е обществена по смисъла на чл. 2, ал. 1 от ЗДОИ, а отказът по чл. 37, ал. 1, т. 1 от ЗДОИ е незаконосъобразен.&nbsp;Закона за достъп до обществена информация</p>
<p>Р Е Ш И:</p>
<p>ОСТАВЯ В СИЛА решение № 11355 от 02.04.2025 г. на Административен съд – София-град.</p>
<p>Решението е окончателно.</p>
<p>Председател: (п)</p></body></html>`;
const utf16 = s => { const b = Buffer.alloc(2 + s.length * 2); b[0] = 0xfe; b[1] = 0xff; for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2); return b; };
const enc = s => s.replace(/[^\x00-\x7f]/g, c => '&#x' + c.charCodeAt(0).toString(16).toUpperCase() + ';');

const PREVIEW = enc(`<div class="list__label">Вид</div>
<div class="list__output">Решение</div><div class="list__label">Номер</div>
<div class="list__output">6901</div><div class="list__label">Дата</div>
<div class="list__output">24 юни 2025г.</div>
<span class="list__label">Председател</span>
<div class="list__output">Тодор Тодоров</div>
<span class="list__label">Докладчик</span>
<div class="list__output">Веселина Николова</div>
<a href="/api/file/download/${FILE}" class="info-bubble"><div class="row"><div class="col-md-12"><span class="list__output">Решение - Обезличен</span></div></div></a>`);

const CASE_PAGE = enc(`<h1 class="page-title"> Дело № 1200 <span class="page-title__right">2025</span> </h1>
<div class="heading__subheading"> <h2>Касационно административно дело</h2> </div>
<div class="list__label"> Инициираща страна </div> <div class="d-flex"> <div class="list__output">К.И.И.</div> </div>
<div class="list__label"> Ответна страна </div> <div class="list__output">Кмет на район „Сердика“</div>
<div class="list__label">Съд</div> <div class="list__output">Върховен административен съд</div>
<div class="list__label">Съдия докладчик</div> <div class="list__output">Веселина Николова</div>
<div class="list__label">Дата на образуване</div> <div class="list__output">05.05.2025</div>`);

function fakeEpep() {
  return async (url, init = {}) => {
    const u = new URL(url);
    const json = rows => new Response(JSON.stringify({ data: rows }), { headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/Case/LoadData') {
      const d = JSON.parse(JSON.parse(init.body).data);
      return json(d.RegNumber === '1200' && d.RegYear === '2025' ? [
        { gid: CASE, courtName: 'Върховен административен съд', caseKindName: 'Касационно административно дело', regNumber: 1200, regYear: 2025, formationDate: '2025-05-05T10:00:00', judgeReporter: 'Веселина Николова' },
        { gid: '11111111-2222-3333-4444-555555555555', courtName: 'Районен съд - Трявна', caseKindName: 'Гражданско дело', regNumber: 1200, regYear: 2025 }] : []);
    }
    if (u.pathname === '/Case/ActsLoadData') return json([{ gid: ACT, actKindName: 'Решение', number: 6901, dateSigned: '2025-06-24T10:00:00', dateInPower: '2025-06-24T00:00:00', preparators: [{ judgeName: 'Веселина Николова', judgeRole: 'Докладчик' }] }]);
    if (u.pathname === '/Case/SidesLoadData') return json([{ subjectName: 'К.И.И.', sideInvolvementKindName: 'Касатор' }]);
    if (u.pathname === '/Case/CaseDetail/' + CASE) return new Response(CASE_PAGE, { headers: { 'Content-Type': 'text/html' } });
    if (u.pathname === '/case/preview' && u.searchParams.get('gid') === ACT) return new Response(PREVIEW, { headers: { 'Content-Type': 'text/html' } });
    if (u.pathname === '/api/file/download/' + FILE) return new Response(utf16(ACT_HTML), { headers: { 'Content-Type': 'text/html', 'Content-Disposition': 'attachment; filename=act_2025_6_24..html' } });
    return new Response('', { status: 404 });
  };
}

test('съдебна практика: текст от HTML (UTF-16), подсказки, вид съд', () => {
  const text = htmlToText(decodeBytes(utf16(ACT_HTML)));
  assert.match(text, /^Р Е Ш Е Н И Е\n\n№ 6901/);
  assert.ok(!/margin/.test(text));
  const g = guessFromText(text);
  assert.equal(g.law, 'ЗДОИ');
  assert.ok(g.articles.includes('чл. 2, ал. 1 ЗДОИ'));
  assert.ok(g.articles.includes('чл. 37, ал. 1, т. 1 ЗДОИ'));
  assert.equal(g.outcome, 'Оставено в сила');
  assert.match(g.dispositive, /^ОСТАВЯ В СИЛА решение № 11355/);
  assert.ok(!/Председател/.test(g.dispositive));
  assert.equal(courtTypeOf('Административен съд - София-град'), 'Административен съд');
  assert.equal(courtTypeOf('Софийски градски съд'), 'Окръжен съд');
  assert.equal(courtTypeOf('Европейски съд по правата на човека'), 'Европейски съд по правата на човека');
  assert.equal(courtTypeOf('Общ съд на Европейския съюз'), 'Съд на ЕС');
  assert.equal(instanceOf('Съд на Европейския съюз', ''), '');
  assert.equal(instanceOf('Върховен административен съд', 'Касационно административно дело'), 'Касационна инстанция');
  assert.equal(instanceOf('Административен съд - Варна', 'Административно дело'), 'Първа инстанция');
  const pv = parseActPreview(PREVIEW);
  assert.deepEqual([pv.kind, pv.no, pv.date], ['Решение', '6901', '2025-06-24']);
  assert.deepEqual(pv.judges.map(j => j.role), ['Председател', 'Докладчик']);
  assert.deepEqual(pv.files, [{ id: FILE, name: 'Решение - Обезличен' }]);
  const cp = parseCasePage(CASE_PAGE);
  assert.deepEqual([cp.court, cp.no, cp.year, cp.kind, cp.instituted, cp.right], ['Върховен административен съд', '1200', '2025', 'Касационно административно дело', '2025-05-05', 'Кмет на район „Сердика“']);
});

test('съдебна практика: от ЕПЕП, предложение, одобрение, видимост, дубликати', async () => {
  const { env, outbox, admin } = await ready();
  env.__epep = fakeEpep();
  const staff = await addUser(env, outbox, admin, 'staff1', 'Служител');
  const other = await addUser(env, outbox, admin, 'staff2', 'Служител');

  // по № и година – няколко съдилища → избор; със съд – едно дело и актовете
  let e = await staff.call('practice.epep', { caseNo: '1200', year: '2025' });
  assert.equal(e.ok, true, JSON.stringify(e));
  assert.equal(e.found, 2);
  e = await staff.call('practice.epep', { caseNo: '1200', year: '2025', court: 'Върховен административен съд' });
  assert.equal(e.case.gid, CASE);
  assert.equal(e.case.courtType, 'Върховен административен съд');
  assert.equal(e.case.instance, 'Касационна инстанция');
  assert.equal(e.acts[0].gid, ACT);
  // по връзка – данните от страницата на делото
  e = await staff.call('practice.epep', { link: 'https://ecase.justice.bg/Case/CaseDetail/' + CASE });
  assert.equal(e.case.court, 'Върховен административен съд');
  assert.equal(e.case.no, '1200');

  const a = await staff.call('practice.act', { gid: ACT });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.file.name, 'Решение - Обезличен');
  assert.match(a.text, /исканата информация е обществена/);
  assert.equal(a.guess.law, 'ЗДОИ');

  const item = {
    law: 'ЗДОИ', categories: ['Понятие за обществена информация (чл. 2)', 'Класифицирана информация и друга защитена тайна (чл. 37, ал. 1, т. 1)'],
    court: e.case.court, instance: e.case.instance, actKind: 'Решение', actNo: '6901', actDate: '2025-06-24', inPower: '2025-06-24',
    caseKind: e.case.kind, caseNo: '1200', caseYear: '2025', title: 'Информацията за осиновяването е обществена', summary: 'Резюме', outcome: a.guess.outcome,
    epepCase: CASE, epepAct: ACT, fileUrl: a.file.url, text: a.text + '\n' + 'х'.repeat(70000)
  };
  outbox.length = 0;
  const s = await staff.call('practice.save', item);
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.status, 'Чака одобрение');
  assert.ok(outbox.some(m => m.to === 'admin@example.org' && /за одобрение/.test(m.subject)));
  // неодобреното не се вижда от другите служители
  assert.equal((await other.call('practice.list')).items.length, 0);
  assert.equal((await other.call('practice.get', { no: s.no })).ok, false);
  assert.equal((await staff.call('practice.list')).items.length, 1);
  assert.equal((await admin.call('practice.count')).count, 1);
  assert.equal((await staff.call('practice.review', { no: s.no, decision: 'Одобрена' })).ok, false);
  // същият акт не се предлага втори път
  const dup = await other.call('practice.save', item);
  assert.equal(dup.ok, false);
  assert.match(dup.message, /вече е в съдебната практика/);
  // отказ без причина – не; с причина – известие
  assert.equal((await admin.call('practice.review', { no: s.no, decision: 'Отхвърлена' })).ok, false);
  await admin.call('practice.review', { no: s.no, decision: 'Отхвърлена', note: 'Добавете резюме' });
  assert.ok(outbox.some(m => m.to === 'staff1@example.org' && /не е одобрена/.test(m.subject)));
  // поправеното отново чака одобрение; одобрено – вижда се от всички, с целия текст (две колони)
  await staff.call('practice.save', Object.assign({}, item, { no: s.no, summary: 'Подробно резюме' }));
  assert.equal((await admin.call('practice.get', { no: s.no })).item.status, 'Чака одобрение');
  await admin.call('practice.review', { no: s.no, decision: 'Одобрена' });
  const g = await other.call('practice.get', { no: s.no });
  assert.equal(g.item.status, 'Одобрена');
  // текстът на акт от ЕПЕП не се пази – чете се от ЕПЕП при преглед
  assert.equal(g.item.text, '');
  assert.equal(g.item.live, true);
  assert.equal((await other.call('practice.act', { gid: g.item.epepAct })).text.length > 100, true);
  assert.deepEqual(g.item.categories, item.categories);
  // одобреното не се променя от подателя
  assert.equal((await staff.call('practice.save', Object.assign({}, item, { no: s.no, title: 'Друго' }))).ok, false);
  // търсене в текста
  const f = await other.call('practice.list', { q: 'Информацията за осиновяването' });
  assert.equal(f.items.length, 1);
  assert.equal(f.items[0].text, undefined);
  assert.equal((await other.call('practice.list', { q: 'несъществуващо' })).items.length, 0);
  // в списъка ЕПЕП показва, че актът вече е в практиката
  e = await other.call('practice.epep', { link: CASE });
  assert.equal(e.acts[0].existing.no, s.no);
  // категория от другия закон – грешка
  assert.equal((await admin.call('practice.save', Object.assign({}, item, { law: 'АПК', epepAct: '', actNo: '1' }))).ok, false);
  // администраторът добавя направо одобрено (АПК)
  const ap = await admin.call('practice.save', { law: 'АПК', categories: ['Разноски и юрисконсултско възнаграждение (чл. 143)'], court: 'Административен съд – Варна', actKind: 'Определение', actNo: '55', actDate: '2025-01-10', title: 'Разноски при оттегляне' });
  assert.equal(ap.status, 'Одобрена');
  // международен съд: ЕСПЧ – без инстанция и година, жалба №, наименование на делото
  const ech = await admin.call('practice.save', { law: 'ЗДОИ', categories: ['Право на достъп и правен интерес (чл. 4)'], courtType: 'Европейски съд по правата на човека', court: 'Европейски съд по правата на човека',
    actKind: 'Решение (Голямо отделение)', actDate: '2016-11-08', caseNo: '18030/11', caseKind: 'Магяр Хелшинки Бизотшаг срещу Унгария', title: 'Достъпът до информация е част от свободата на изразяване (чл. 10 ЕКПЧ)' });
  assert.equal(ech.ok, true, JSON.stringify(ech));
  const eg = (await other.call('practice.get', { no: ech.no })).item;
  assert.equal(eg.courtType, 'Европейски съд по правата на човека');
  assert.equal(eg.instance, '');
  // задължителна практика: тълкувателни решения и решения на КС – със значение за ЗДОИ/АПК
  const tr = await admin.call('practice.save', { law: 'Тълкувателни и КС', categories: ['Тълкувателно решение на ВАС', 'Значение за ЗДОИ', 'Значение за АПК'], court: 'Върховен административен съд',
    actKind: 'Тълкувателно решение', actNo: '2', actDate: '2016-06-02', caseKind: 'Тълкувателно дело', caseNo: '2', caseYear: '2016', outcome: 'Дава задължително тълкуване', title: 'Съдебната практика по ЗДОИ' });
  assert.equal(tr.ok, true, JSON.stringify(tr));
  // стари актове (КС от 1996 г.)
  const ks = await admin.call('practice.save', { law: 'Тълкувателни и КС', categories: ['Решение на Конституционния съд', 'Значение за ЗДОИ'], court: 'Конституционен съд на Република България', actKind: 'Решение', actNo: '7', actDate: '1996-06-04', caseKind: 'Конституционно дело', caseNo: '1', caseYear: '1996', title: 'Право на информация (чл. 41 от Конституцията)' });
  assert.equal(ks.ok, true, JSON.stringify(ks));
  assert.equal((await admin.call('practice.save', { law: 'Тълкувателни и КС', categories: ['Мълчалив отказ'], court: 'ВАС', actDate: '2016-06-02', title: 'x' })).ok, false);
  assert.equal(guessFromText('Р Е Ш Е Н И Е № 3 КОНСТИТУЦИОННИЯТ СЪД в състав…').law, 'Тълкувателни и КС');
  // ръчен текст (без ЕПЕП или PDF) се пази – в две колони
  const man = await admin.call('practice.save', { law: 'АПК', categories: ['Държавна такса'], court: 'Административен съд – Русе', actKind: 'Определение', actNo: '7', actDate: '2025-02-01', title: 'Такса', text: 'я'.repeat(70000) });
  assert.equal((await other.call('practice.get', { no: man.no })).item.text.length, 70000);
  assert.equal((await other.call('practice.get', { no: man.no })).item.live, false);
  assert.equal((await other.call('practice.list')).items.find(x => x.no === ap.no).courtType, 'Административен съд');
});
