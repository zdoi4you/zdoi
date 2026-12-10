/* изтриване на документ с Изх. №: записът и файловете; изпратен, насрочен или с индекси – не */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ready, addUser } from './helpers.js';

test('документ: изтриване от базата', async () => {
  const { env, outbox, admin } = await ready();
  const ivan = await addUser(env, outbox, admin, 'ivan', 'Служител', { perms: ['casesAll', 'docs'] });
  const c = await admin.call('req.create', { title: 'Т', entity: { name: 'Община Пример', email: 'o@example.org' }, points: ['а'], access: ['Предоставяне на копия на електронен носител'] }), { regNo } = c;
  assert.equal(c.ok, true, JSON.stringify(c));
  const make = async kind => (await admin.call('doc.reserve', { regNo, kind, payload: {} })).outNo;
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(200)]).toString('base64');
  const main = await make('Заявление'), sub = await make('Уточнение');
  for (const outNo of [main, main, sub]) { const f = await admin.call('doc.file', { outNo, pdf }); assert.equal(f.ok, true, JSON.stringify(f)); }
  assert.equal(env.__store.files.size, 3);
  assert.equal((await ivan.call('doc.delete', { outNo: sub })).error, 'role');
  assert.match((await admin.call('doc.delete', { outNo: main })).message, /Първо изтрийте/);
  const docId = (await env.__store.list('docs', { outNo: sub }))[0]._id;
  const sched = await env.__store.insert('mail', { regNo, direction: 'Насрочена', docOutNo: main + ', ' + sub });
  assert.match((await admin.call('doc.delete', { outNo: sub })).message, /насрочено писмо/);
  await env.__store.remove('mail', sched._id);
  await env.__store.patch('docs', docId, { sentAt: '2026-12-01T10:00:00' });
  assert.match((await admin.call('doc.delete', { outNo: sub })).message, /изпратен/);
  await env.__store.patch('docs', docId, { sentAt: '' });
  assert.equal((await admin.call('doc.delete', { outNo: sub })).ok, true);
  assert.equal(env.__store.files.size, 2); // файловете на главния документ остават
  assert.equal((await admin.call('doc.delete', { outNo: main })).ok, true);
  assert.equal(env.__store.files.size, 0);
  const g = await admin.call('req.get', { regNo });
  assert.deepEqual([g.docs.length, g.request.outNo], [0, '']);
  assert.equal(await make('Заявление'), main); // номерът е свободен
});
