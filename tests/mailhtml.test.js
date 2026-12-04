import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailHtml } from '../worker/src/mailhtml.js';

test('оформление на имейлите: заглавие, бутон към системата, код, екраниране', () => {
  const a = { appUrl: 'https://adm.zdoi.eu/', appName: 'ADM ЗДОИ4You', footer: 'Вътрешна система.', support: 'priemna@zdoi.eu' };
  const h = mailHtml(Object.assign({ subject: 'ADM ЗДОИ4You – преписка П-2026-0004', body: 'Текст <b>\n\nhttps://adm.zdoi.eu/#/request/X' }, a));
  assert.match(h, /<h1[^>]*>Преписка П-2026-0004<\/h1>/);
  assert.match(h, />Отвори преписката</);
  assert.match(h, /Текст &lt;b&gt;/);
  const c = mailHtml(Object.assign({ subject: 'ADM ЗДОИ4You – код за вход', body: 'Код: 12345678\n\nВажи 5 минути.' }, a));
  assert.match(c, /letter-spacing:6px[^>]*>12345678</);
  // чужда връзка – само активна, без бутон
  assert.doesNotMatch(mailHtml(Object.assign({ subject: 'x', body: 'https://example.org/a' }, a)), /Отвори/);
});
