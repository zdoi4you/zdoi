import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ready, addUser } from './helpers.js';
import { d1 } from './d1mock.js';
import { makeApp } from '../worker/src/core.js';
import { procTick, procForEik, procForEiks, mapContract, ftsQuery, eurOf } from '../worker/src/procure.js';

const DAY = JSON.parse(readFileSync(new URL('./fixtures/eop-2026-12-02.json', import.meta.url), 'utf8'));
// отворените поръчки – с краен срок далеч напред, за да не зависи тестът от датата
DAY.tenders = DAY.tenders.map(t => Object.assign({}, t, { submissionDeadline: '2099-01-04T23:59:59' }));
const NAMES = { contracts: 'договори', annexes: 'анекси', tenders: 'поръчки' };

/* storage.eop.bg: списък на файловете за деня и самите файлове */
function fakeEop(days) {
  const calls = [];
  const f = async url => {
    calls.push(url);
    const m = /open-data-(\d{4}-\d{2}-\d{2})\/(.*)$/.exec(url);
    const data = m && days[m[1]];
    if (!data) return new Response('', { status: 404 });
    if (!m[2]) {
      const d = m[1].split('-').reverse().join('.');
      const keys = Object.values(NAMES).map(n => `<Contents><Key>Автоматично генерирани данни за ${n}, публикувани в ЦАИС ЕОП на ${d}.json</Key></Contents>`).join('');
      return new Response(`<?xml version="1.0"?><ListBucketResult>${keys}</ListBucketResult>`, { status: 200 });
    }
    const name = decodeURIComponent(m[2]);
    const kind = Object.keys(NAMES).find(k => name.includes('за ' + NAMES[k]));
    return new Response(JSON.stringify(data[kind] || []), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}

async function setup() {
  const r = await ready();
  r.env.EOP = d1();
  r.env.__eop = fakeEop({ '2026-12-02': DAY });
  return r;
}

test('обществени поръчки: преобразуване на редовете', () => {
  const grp = mapContract(DAY.contracts.find(x => /;/.test(x.supplierRegisterNumber || '')), '2026-12-02');
  assert.equal(grp.grp, 1);
  assert.equal(grp.sup_eik, '');
  assert.ok(grp.members.length >= 3 && grp.members.every(m => /^\d{9}$/.test(m.eik)));
  assert.equal(mapContract(DAY.contracts.find(x => x.noAwarding === 'Да'), 'x'), null);
  const p = mapContract(DAY.contracts.find(x => x.supplierRegisterNumber === '201109588'), 'x');
  assert.equal(p.cdate, '2026-11-26');
  assert.equal(p.eur, 4377712.24);
  assert.equal(eurOf(195583, 'BGN'), 100000);
  assert.equal(ftsQuery('доставка на "бензин" А95'), '"доставка"* "на"* "бензин"* "А95"*');
});

test('обществени поръчки: зареждане на ден, класации без удвояване, търсене, договор, анекс над 50%', async () => {
  const { admin } = await setup();
  const r = await admin.call('proc.load', { day: '2026-12-02' });
  assert.equal(r.contracts, 5);
  assert.equal(r.annexes, 3);
  assert.equal(r.tenders, 2); // обособената позиция не се пази отделно
  assert.ok(r.writes > 0);
  await admin.call('proc.load', { day: '2026-12-02' }); // повторно – класациите не се удвояват
  const o = await admin.call('proc.overview');
  assert.equal(o.years.find(y => y.y === '2026').n, 5);
  assert.equal(o.buyers[0].name, 'АЕЦ КОЗЛОДУЙ ЕАД');
  assert.equal(o.annexBig, 1);
  assert.equal(o.openTenders, 2);

  const s = await admin.call('proc.contracts', { q: 'бензин' });
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0].sup_eik, '201109588');
  assert.equal(s.total.n, 1);
  assert.ok(s.rows[0].ann_pct > 50);
  assert.equal((await admin.call('proc.contracts', { annex: true })).rows.length, 1);
  assert.equal((await admin.call('proc.contracts', { one: true })).rows.every(x => x.offers === 1), true);
  assert.equal((await admin.call('proc.contracts', { q: '00055-2026-0002' })).rows.length, 1);

  const c = await admin.call('proc.contract', { id: s.rows[0].id });
  assert.equal(c.annexes.length, 1);
  assert.match(c.annexes[0].reason, /116/);
  assert.equal(c.links.requests.length, 0);

  const b = await admin.call('proc.buyer', { eik: c.contract.buyer_eik });
  assert.equal(b.contracts.length, 1);
  assert.equal(b.suppliers[0].eik, '201109588');
  // член на обединение – намира се по своя ЕИК
  const member = DAY.contracts.find(x => /;/.test(x.supplierRegisterNumber || '')).supplierRegisterNumber.split(/;\s*/).find(x => /^\d{9}$/.test(x));
  const sup = await admin.call('proc.supplier', { eik: member });
  assert.equal(sup.totals.n, 1);
  assert.equal(sup.totals.grp, 1);
  assert.equal((await admin.call('proc.contracts', { q: member })).rows.length, 1);
  assert.equal((await admin.call('proc.tenders')).rows.length, 2);
  assert.equal((await admin.call('proc.status')).days.n, 1);
});

test('обществени поръчки: права, следене и известие при нов ден', async () => {
  const { env, outbox, admin } = await setup();
  const ivan = await addUser(env, outbox, admin, 'ivan', 'Служител', { perms: ['reqCreate'] });
  assert.equal((await ivan.call('proc.overview')).error, 'role');
  assert.equal((await ivan.call('proc.watch', { kind: 'eik', key: '201109588' })).error, 'role');
  assert.equal((await ivan.call('proc.load', {})).error, 'role');

  assert.equal((await admin.call('proc.watch', { kind: 'eik', key: '201109588', label: 'ПЕТРОЛ ЕНЕРДЖИ' })).on, true);
  assert.equal((await admin.call('proc.watch', { kind: 'eik', key: '12' })).error, 'value');
  assert.equal((await admin.call('proc.watches')).watches.length, 1);

  // автоматично: денят след последния зареден – зарежда се и следящият получава имейл
  const app = makeApp(env, env.__store, env.__kv, null);
  await env.__kv.put('eop:state', JSON.stringify({ hi: '2026-12-01', lo: '2026-12-01' }));
  const run = await procTick(app, Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(run.forward.day, '2026-12-02');
  assert.equal(run.notified.sent, 1);
  const m = outbox.find(x => /обществени поръчки/.test(x.subject));
  assert.match(m.text, /ПЕТРОЛ ЕНЕРДЖИ/);
  // следващото пускане: новият ден още не е публикуван → един ден от историята назад
  const next = await procTick(app, Date.parse('2026-12-03T10:20:00Z'));
  assert.equal(next.backMissing, '2026-11-30');
  assert.equal(JSON.parse(await env.__kv.get('eop:state')).lo, '2026-11-30');

  // проверка в регистрите: поръчките на организацията и на дружествата на физическо лице
  const p = await procForEik(app, '201109588');
  assert.equal(p.any, true);
  assert.equal(p.supplier.n, 1);
  assert.equal(p.recent[0].role, 'supplier');
  const many = await procForEiks(app, ['201109588', '000000000']);
  assert.equal(many['201109588'].won, 1);
  assert.equal(many['000000000'], undefined);
});
