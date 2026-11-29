/*
 * Съдебна практика по ЗДОИ и по АПК.
 *
 * Всеки потребител предлага съдебен акт: по дело в ЕПЕП (съд, № и година или връзка към делото) системата взема
 * данните за делото и акта (съд, вид, №, дата, влизане в сила, съдебен състав, страни) и обезличения текст на акта,
 * публикуван в ЕПЕП. Записът е „Чака одобрение“ и се вижда само от подателя и от администраторите с право „practice“;
 * след одобрение се вижда от всички. Практиката се разделя по закон (ЗДОИ, АПК), категории (въпроса, по който се
 * произнася съдът) и вид съд.
 *
 * Текстът на акт от ЕПЕП НЕ се пази в системата: при всеки преглед се чете наново от ЕПЕП (обезличения файл на акта).
 * Пази се само текст, въведен ръчно – за акт, който го няма в ЕПЕП или е публикуван там като PDF (две многоредови
 * колони по 63 000 знака).
 */

import { fail, str, line, stamp, oneOf, isoDate, view, byDesc, fetchRetry } from './util.js';
import { audit, mail } from './core.js';
import { permsOf } from './auth.js';
import { EPEP_BASE, epepSearch, gidOf, caseUrl, courtKey } from './epep.js';
import { ACT_KINDS, COURT_INSTANCE, COURTS } from './courts.js';

/* третата група – задължителната практика: не е по конкретен закон, но е задължителна при прилагането и тълкуването му */
export const BINDING = 'Тълкувателни и КС';
export const PRACTICE_LAWS = ['ЗДОИ', 'АПК', BINDING];
export const BINDING_FOR = ['Значение за ЗДОИ', 'Значение за АПК', 'Значение за други закони'];
export const PRACTICE_CATEGORIES = {
  'ЗДОИ': [
    'Понятие за обществена информация (чл. 2)',
    'Задължени субекти (чл. 3)',
    'Право на достъп и правен интерес (чл. 4)',
    'Мълчалив отказ',
    'Уточняване на искането (чл. 29)',
    'Срокове и удължаване (чл. 28, 30)',
    'Препращане към друг орган (чл. 32)',
    'Засягане на трето лице и съгласие (чл. 31)',
    'Надделяващ обществен интерес (чл. 31, ал. 5; § 1, т. 6)',
    'Класифицирана информация и друга защитена тайна (чл. 37, ал. 1, т. 1)',
    'Подготвителни документи (чл. 13, ал. 2, т. 1)',
    'Преговори (чл. 13, ал. 2, т. 2)',
    'Търговска тайна и интереси на трети лица (чл. 37, ал. 1, т. 2)',
    'Лични данни (чл. 2, ал. 5)',
    'Вече предоставена или публикувана информация (чл. 37, ал. 1, т. 3; чл. 12, ал. 4)',
    'Частичен достъп (чл. 37, ал. 2)',
    'Форма на достъп и разходи (чл. 20, 26)',
    'Мотиви и съдържание на решението (чл. 38)',
    'Публикуване в интернет и платформата (чл. 15, 15а, 15в)',
    'Повторно използване на информация от обществения сектор',
    'Административнонаказателна отговорност (чл. 42 и сл.)',
    'Друго'
  ],
  'АПК': [
    'Допустимост на жалбата и правен интерес (чл. 159)',
    'Срок за обжалване (чл. 140, 149)',
    'Мълчалив отказ (чл. 58)',
    'Компетентност на органа',
    'Форма и мотиви на акта (чл. 59)',
    'Съществени процесуални нарушения',
    'Връщане на преписката на органа (чл. 173)',
    'Разноски и юрисконсултско възнаграждение (чл. 143)',
    'Държавна такса',
    'Касационно производство (чл. 208 и сл.)',
    'Частни жалби (чл. 229 и сл.)',
    'Отмяна на влезли в сила актове (чл. 239 и сл.)',
    'Обезщетения (чл. 203 АПК, ЗОДОВ)',
    'Изпълнение на съдебни актове (чл. 290 и сл.)',
    'Подсъдност и спиране',
    'Друго'
  ],
  [BINDING]: [
    'Тълкувателно решение на ВАС',
    'Тълкувателно решение на ВКС',
    'Тълкувателно постановление на ВАС и ВКС',
    'Решение на Конституционния съд',
    'Определение на Конституционния съд',
    'Преюдициално решение на Съда на ЕС',
    ...BINDING_FOR
  ]
};
export const COURT_TYPES = ['Конституционен съд', 'Върховен административен съд', 'Върховен касационен съд', 'Административен съд', 'Апелативен съд', 'Окръжен съд', 'Районен съд', 'Съд на ЕС', 'Европейски съд по правата на човека', 'Друг'];
export const PRACTICE_OUTCOMES = ['Уважена жалба (отменен отказ)', 'Частично уважена', 'Отхвърлена жалба', 'Оставена без разглеждане / прекратено', 'Оставено в сила', 'Отменено от горната инстанция', 'Тълкувателно решение',
  'Дава задължително тълкуване', 'Обявява разпоредба за противоконституционна', 'Отхвърля искането (КС)', 'Друго'];
export const PRACTICE_STATUSES = ['Чака одобрение', 'Одобрена', 'Отхвърлена'];
/* съдилища извън съдебната система на Република България (и КС) – за подсказките */
export const INTL_COURTS = ['Европейски съд по правата на човека', 'Съд на Европейския съюз', 'Общ съд на Европейския съюз', 'Конституционен съд на Република България'];
export const INTL_TYPES = ['Европейски съд по правата на човека', 'Съд на ЕС'];
/* видове актове: българските (без протокол и изпълнителен лист) и на международните съдилища */
export const PRACTICE_ACT_KINDS = ACT_KINDS.filter(k => !['Протокол', 'Изпълнителен лист'].includes(k))
  .concat(['Тълкувателно постановление', 'Решение (Голямо отделение)', 'Решение за допустимост', 'Преюдициално заключение', 'Заключение на генералния адвокат', 'Консултативно мнение']);

export function courtTypeOf(court) {
  const c = String(court || '').toLowerCase();
  if (/конституционен/.test(c)) return 'Конституционен съд';
  if (/върховен административен/.test(c)) return 'Върховен административен съд';
  if (/върховен касационен/.test(c)) return 'Върховен касационен съд';
  if (/административен/.test(c)) return 'Административен съд';
  if (/апелативен/.test(c)) return 'Апелативен съд';
  if (/окръжен|градски/.test(c)) return 'Окръжен съд';
  if (/районен/.test(c)) return 'Районен съд';
  if (/правата на човека|еспч|страсбург/.test(c)) return 'Европейски съд по правата на човека';
  if (/европейския съюз|съд на ес|сес|люксембург/.test(c)) return 'Съд на ЕС';
  return court ? 'Друг' : '';
}
/* инстанцията по съда и вида на делото */
export function instanceOf(court, caseKind) {
  if (INTL_TYPES.includes(courtTypeOf(court))) return '';
  if (/касационно/i.test(caseKind || '') || /^Върховен/.test(courtTypeOf(court))) return 'Касационна инстанция';
  if (/въззивно/i.test(caseKind || '') || courtTypeOf(court) === 'Апелативен съд') return 'Въззивна инстанция';
  return court ? 'Първа инстанция' : '';
}

/* ---------- текстът на акта ---------- */

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', sect: '§', deg: '°', shy: '' };
export const decodeEntities = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
});

export function htmlToText(html) {
  const s = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title|xml)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li|table|blockquote)>/gi, '\n\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n')
    .split('\n').map(x => x.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/* байтове → текст: BOM (UTF-16/UTF-8), иначе кодировката от <meta charset> или UTF-8 */
export function decodeBytes(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dec = (enc, from) => { try { return new TextDecoder(enc).decode(b.subarray(from)); } catch (_) { return new TextDecoder('utf-8').decode(b.subarray(from)); } };
  if (b[0] === 0xfe && b[1] === 0xff) return dec('utf-16be', 2);
  if (b[0] === 0xff && b[1] === 0xfe) return dec('utf-16le', 2);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return dec('utf-8', 3);
  if (b.length > 3 && b[0] === 0 && b[1] !== 0) return dec('utf-16be', 0);
  if (b.length > 3 && b[1] === 0 && b[0] !== 0) return dec('utf-16le', 0);
  const head = new TextDecoder('latin1').decode(b.subarray(0, 2000));
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(head);
  return dec(m && !/utf-?8/i.test(m[1]) ? m[1].toLowerCase() : 'utf-8', 0);
}

/* подсказки от текста: закон, разпоредби, резултат и диспозитив */
export function guessFromText(text) {
  const t = String(text || '');
  const zdoi = (t.match(/ЗДОИ|Закона за достъп до обществена информация/g) || []).length;
  const head = t.slice(0, 1500).toUpperCase();
  const law = /ТЪЛКУВАТЕЛНО (РЕШЕНИЕ|ПОСТАНОВЛЕНИЕ)|КОНСТИТУЦИОНН(ИЯТ|ИЯ) СЪД|КОНСТИТУЦИОННО ДЕЛО/.test(head) ? BINDING : zdoi >= 2 ? 'ЗДОИ' : /АПК|Административнопроцесуалния кодекс/.test(t) ? 'АПК' : '';
  const arts = [];
  const re = /чл\.\s*(\d+[а-я]?)(?:,?\s*ал\.\s*(\d+))?(?:,?\s*т\.\s*(\d+))?\s*(?:от\s+)?(ЗДОИ|АПК)/g;
  let m;
  while ((m = re.exec(t)) && arts.length < 400) arts.push('чл. ' + m[1] + (m[2] ? ', ал. ' + m[2] : '') + (m[3] ? ', т. ' + m[3] : '') + ' ' + m[4]);
  const freq = {};
  arts.forEach(a => { freq[a] = (freq[a] || 0) + 1; });
  const articles = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 8);
  // диспозитивът: след последното „РЕШИ:“ / „ОПРЕДЕЛИ:“ (с разредени букви или без) до подписите
  const dm = /(?:^|\n)\s*(Р\s*Е\s*Ш\s*И|О\s*П\s*Р\s*Е\s*Д\s*Е\s*Л\s*И|Р\s*А\s*З\s*П\s*О\s*Р\s*Е\s*Д\s*И)\s*:?\s*\n/g;
  let last = null;
  while ((m = dm.exec(t))) last = m;
  let dispositive = '';
  if (last) dispositive = t.slice(last.index + last[0].length).split(/\n\s*(?:Председател|Съдия|Съдии|Членове|Вярно с оригинала)(?=[\s:,]|$)/i)[0].trim().slice(0, 4000);
  const d = dispositive.toUpperCase();
  const outcome = !d ? '' : /ТЪЛКУВАТЕЛНО/.test(t.slice(0, 600).toUpperCase()) ? 'Тълкувателно решение'
    : /ОСТАВЯ\s+В\s+СИЛА/.test(d) ? 'Оставено в сила'
      : /ОТМЕНЯ\s+РЕШЕНИЕ\s+№?.{0,80}(СЪД|СЪДА)/.test(d) ? 'Отменено от горната инстанция'
        : /ОСТАВЯ\s+БЕЗ\s+РАЗГЛЕЖДАНЕ|ПРЕКРАТЯВА/.test(d) ? 'Оставена без разглеждане / прекратено'
          : /ОТМЕНЯ|ОБЯВЯВА\s+ЗА\s+НИЩОЖ/.test(d) && /ОТХВЪРЛЯ/.test(d) ? 'Частично уважена'
            : /ОТМЕНЯ|ОБЯВЯВА\s+ЗА\s+НИЩОЖ/.test(d) ? 'Уважена жалба (отменен отказ)'
              : /ОТХВЪРЛЯ/.test(d) ? 'Отхвърлена жалба' : '';
  return { law, articles, outcome, dispositive };
}

/* ---------- ЕПЕП: делото и актът ---------- */

const UA = { 'User-Agent': 'ADM-ZDOI4You/1.0 (+https://adm.zdoi.eu)' };
const MAX_FILE = 3 * 1024 * 1024;
const GID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const epepFetchFn = env => env.__epep || fetch;

async function epepGet(env, path) {
  const r = await fetchRetry(epepFetchFn(env), EPEP_BASE + path, { headers: UA }, 'ЕПЕП (ecase.justice.bg)', env.__epep ? [] : undefined);
  return r;
}
async function epepPost(env, path, data, size = 100) {
  const r = await fetchRetry(epepFetchFn(env), EPEP_BASE + path, {
    method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }, UA),
    body: JSON.stringify({ data: JSON.stringify(data), page: 1, size })
  }, 'ЕПЕП (ecase.justice.bg)', env.__epep ? [] : undefined);
  let j;
  try { j = await r.json(); } catch (_) { fail('external', 'ЕПЕП върна неочакван отговор.'); }
  return Array.isArray(j && j.data) ? j.data : [];
}
const txt = v => (v === null || v === undefined ? '' : String(v).trim());
const day = v => (/^\d{4}-\d{2}-\d{2}/.test(v || '') ? String(v).slice(0, 10) : '');
const dmyIso = v => { const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(v || ''); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };

/* основните данни за делото от публичната му страница (когато е дадена само връзка) */
export function parseCasePage(html) {
  const s = decodeEntities(String(html || ''));
  const cell = label => { const m = new RegExp('list__label">\\s*' + label + '\\s*</div>[\\s\\S]*?list__output">([^<]*)<').exec(s); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
  const t = /page-title">\s*Дело\s*№\s*(\d+)\s*<span[^>]*>\s*(\d{4})/.exec(s);
  const k = /heading__subheading">\s*<h2>([^<]+)<\/h2>/.exec(s);
  return {
    court: cell('Съд'), no: t ? t[1] : '', year: t ? t[2] : '', kind: k ? k[1].trim() : '',
    reporter: cell('Съдия докладчик'), instituted: dmyIso(cell('Дата на образуване')), panel: cell('Съдебен състав'),
    left: cell('Инициираща страна'), right: cell('Ответна страна')
  };
}

/* прегледът на акта: вид, №, дата, състав и файловете към него */
export function parseActPreview(html) {
  const s = decodeEntities(String(html || ''));
  const head = {};
  const re = /list__label">\s*([^<]+?)\s*<\/(?:div|span)>\s*<div class="list__output">([^<]*)</g;
  let m;
  const judges = [];
  while ((m = re.exec(s))) {
    const k = m[1].trim(), v = m[2].replace(/\s+/g, ' ').trim();
    if (['Вид', 'Номер', 'Дата'].includes(k) && !head[k]) head[k] = v;
    else if (v) judges.push({ role: k, name: v });
  }
  const files = [];
  const fr = /href="\/api\/file\/download\/([0-9a-f-]{36})"[\s\S]*?list__output">([^<]*)</gi;
  while ((m = fr.exec(s))) files.push({ id: m[1].toLowerCase(), name: m[2].replace(/\s+/g, ' ').trim() });
  const MONTHS = ['януари', 'февруари', 'март', 'април', 'май', 'юни', 'юли', 'август', 'септември', 'октомври', 'ноември', 'декември'];
  const dm = /(\d{1,2})\s+([а-я]+)\s+(\d{4})/i.exec(head['Дата'] || '');
  const mi = dm ? MONTHS.indexOf(dm[2].toLowerCase()) : -1;
  return { kind: head['Вид'] || '', no: head['Номер'] || '', date: mi >= 0 ? dm[3] + '-' + String(mi + 1).padStart(2, '0') + '-' + dm[1].padStart(2, '0') : '', judges, files };
}

/* съдебните актове по делото */
async function caseActs(env, gid) {
  const q = { gid, public: 'True' };
  const [acts, sides] = await Promise.all([epepPost(env, '/Case/ActsLoadData', q), epepPost(env, '/Case/SidesLoadData', q).catch(() => [])]);
  return {
    acts: acts.map(x => ({ gid: txt(x.gid).toLowerCase(), kind: txt(x.actKindName), no: txt(x.number), date: day(x.dateSigned), inPower: day(x.dateInPower),
      judges: (Array.isArray(x.preparators) ? x.preparators : []).map(p => ({ name: txt(p.judgeName), role: txt(p.judgeRole) })).filter(p => p.name) }))
      .filter(x => GID.test(x.gid) && x.date).sort((a, b) => b.date.localeCompare(a.date)),
    sides: sides.map(x => ({ name: txt(x.subjectName), role: txt(x.sideInvolvementKindName) })).filter(x => x.name)
  };
}

/* търсене на делото: по връзка (gid) или по съд, № и година */
export async function practiceEpep(d, ctx, app) {
  const env = app.env;
  let gid = gidOf(d.link);
  let info = null;
  if (!gid) {
    const caseNo = line(d.caseNo, 20).replace(/^0+/, ''), year = line(d.year, 4);
    if (!/^\d{1,7}$/.test(caseNo) || !/^\d{4}$/.test(year)) fail('value', 'Посочете № и година на делото или връзка към делото в ЕПЕП.');
    const found = await epepSearch(env, { caseNo, year, court: line(d.court, 200) });
    if (!found.length) return { found: 0, candidates: [] };
    if (found.length > 1 && !d.court) return { found: found.length, candidates: found.slice(0, 30) };
    info = found[0];
    gid = info.gid;
  }
  if (!info) {
    const page = parseCasePage(await (await epepGet(env, '/Case/CaseDetail/' + gid)).text());
    info = { gid, court: page.court, kind: page.kind, no: page.no, year: page.year, instituted: page.instituted, reporter: page.reporter, panel: page.panel, left: page.left, right: page.right };
  }
  const { acts, sides } = await caseActs(env, gid);
  const rows = await app.store.list('practice');
  acts.forEach(a => { const ex = rows.find(r => r.epepAct === a.gid); if (ex) a.existing = { no: ex.no, status: ex.status }; });
  return { found: 1, case: Object.assign({}, info, { gid, url: caseUrl(gid), courtType: courtTypeOf(info.court), instance: instanceOf(info.court, info.kind) }), acts, sides };
}

/* текстът на акта – обезличеният файл от ЕПЕП */
export async function practiceAct(d, ctx, app) {
  const gid = String(d.gid || '').toLowerCase();
  if (!GID.test(gid)) fail('value', 'Невалиден идентификатор на акта.');
  const env = app.env;
  const pv = parseActPreview(await (await epepGet(env, '/case/preview?type=7&gid=' + gid)).text());
  const file = pv.files.find(f => /обезличен/i.test(f.name)) || pv.files[0];
  const out = { kind: pv.kind, no: pv.no, date: pv.date, judges: pv.judges, files: pv.files, file: null, text: '', textError: '' };
  if (!file) { out.textError = 'В ЕПЕП няма публикуван файл към акта. Поставете текста ръчно.'; return out; }
  out.file = { id: file.id, name: file.name, url: EPEP_BASE + '/api/file/download/' + file.id };
  const r = await epepGet(env, '/api/file/download/' + file.id);
  const type = (r.headers.get('content-type') || '').toLowerCase(), disp = r.headers.get('content-disposition') || '';
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_FILE) { out.textError = 'Файлът е твърде голям за автоматично четене. Поставете текста ръчно.'; return out; }
  const isPdf = /pdf/.test(type) || /\.pdf/i.test(disp) || (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46);
  if (isPdf) { out.textError = 'Актът е публикуван като PDF – текстът не се извлича автоматично. Отворете файла и поставете текста ръчно.'; return out; }
  const raw = decodeBytes(buf);
  const text = /html|xml/.test(type) || /\.html?/i.test(disp) || /^\s*</.test(raw) ? htmlToText(raw) : raw.replace(/\r\n?/g, '\n').trim();
  if (!text) { out.textError = 'Файлът е празен или в неподдържан формат. Поставете текста ръчно.'; return out; }
  out.text = text.slice(0, TEXT_MAX);
  out.guess = guessFromText(out.text);
  return out;
}

/* ---------- записите ---------- */

const PART = 63000;
const TEXT_MAX = PART * 2;
export const editorOf = ctx => !!(ctx.perms && ctx.perms.practice);
const textOf = r => (r.text || '') + (r.text2 || '');

function practiceView(r, full) {
  const o = view(r);
  delete o.text; delete o.text2;
  o.categories = String(r.categories || '').split(';').map(x => x.trim()).filter(Boolean);
  o.textLen = textOf(r).length;
  if (full) o.text = textOf(r);
  return o;
}

async function nextNo(app, rows) {
  const year = stamp().slice(0, 4);
  const max = rows.map(r => /^СП-(\d{4})-(\d+)$/.exec(r.no || '')).filter(m => m && m[1] === year).reduce((a, m) => Math.max(a, Number(m[2])), 0);
  return 'СП-' + year + '-' + String(max + 1).padStart(4, '0');
}

async function editors(app, except) {
  return (await app.store.list('users')).filter(u => u.active === 'Да' && u.email && u.username !== except && permsOf(u).practice);
}
async function userEmail(app, username) {
  const u = (await app.store.list('users', { username }))[0];
  return u && u.active === 'Да' ? u.email : '';
}
const link = (app, no) => app.cfg.appUrl + '#/practice/' + encodeURIComponent(no);
const actTitle = r => [r.actKind, r.actNo ? '№ ' + r.actNo : '', r.actDate ? 'от ' + r.actDate.split('-').reverse().join('.') : ''].filter(Boolean).join(' ') + (r.court ? ', ' + r.court : '');

function fieldsOf(d) {
  const law = oneOf(d.law, PRACTICE_LAWS, 'Закон');
  const cats = (Array.isArray(d.categories) ? d.categories : String(d.categories || '').split(';')).map(x => str(x, 200)).filter(Boolean);
  const bad = cats.find(c => !PRACTICE_CATEGORIES[law].includes(c));
  if (bad) fail('value', 'Невалидна категория „' + bad + '“ за ' + law + '.');
  if (!cats.length) fail('required', 'Изберете поне една категория.');
  const court = line(d.court, 200);
  if (!court) fail('required', 'Посочете съда.');
  const v = {
    law, categories: [...new Set(cats)].join('; '), court,
    courtType: d.courtType ? oneOf(d.courtType, COURT_TYPES, 'Вид съд') : courtTypeOf(court),
    instance: d.instance ? oneOf(d.instance, COURT_INSTANCE, 'Инстанция') : '',
    actKind: oneOf(d.actKind || 'Решение', PRACTICE_ACT_KINDS, 'Вид акт'), actNo: line(d.actNo, 30), actDate: isoDate(d.actDate, 'Дата на акта', 1950), inPower: isoDate(d.inPower, 'В сила от', 1950),
    caseKind: line(d.caseKind, 250), caseNo: line(d.caseNo, 30), caseYear: line(d.caseYear, 4),
    panel: line(d.panel, 250), parties: str(d.parties, 2000),
    title: line(d.title, 250), summary: str(d.summary, 20000), dispositive: str(d.dispositive, 8000),
    articles: line(d.articles, 250), keywords: line(d.keywords, 250),
    outcome: d.outcome ? oneOf(d.outcome, PRACTICE_OUTCOMES, 'Резултат') : '',
    related: str(d.related, 4000),
    epepCase: gidOf(d.epepCase), epepAct: gidOf(d.epepAct), fileUrl: /^https:\/\/ecase\.justice\.bg\/api\/file\/download\/[0-9a-f-]{36}$/i.test(String(d.fileUrl || '')) ? String(d.fileUrl) : '',
    sourceUrl: /^https:\/\/\S+$/.test(String(d.sourceUrl || '')) ? line(d.sourceUrl, 250) : ''
  };
  if (!v.title) fail('required', 'Посочете кратко заглавие (тезата на акта).');
  if (!v.actDate) fail('required', 'Посочете датата на акта.');
  if (v.caseYear && !/^\d{4}$/.test(v.caseYear)) fail('value', 'Невалидна година на делото.');
  const text = str(d.text, TEXT_MAX + 10).replace(/\r\n?/g, '\n');
  if (text.length > TEXT_MAX) fail('value', 'Текстът на акта е твърде дълъг (до ' + TEXT_MAX + ' знака).');
  // текстът на акт от ЕПЕП не се записва – чете се от ЕПЕП при преглед; ръчен текст – само ако ЕПЕП не го дава
  const keep = !v.epepAct || d.textManual === true ? text : '';
  v.text = keep.slice(0, PART); v.text2 = keep.slice(PART);
  return v;
}

function duplicateOf(rows, v, exceptId) {
  return rows.find(r => r._id !== exceptId && r.status !== 'Отхвърлена' && (
    (v.epepAct && r.epepAct === v.epepAct) ||
    (v.actNo && r.actNo === v.actNo && r.actDate === v.actDate && courtKey(r.court) === courtKey(v.court))));
}

export async function practiceList(d, ctx, app) {
  const ed = editorOf(ctx);
  const lists = {
    editor: ed, laws: PRACTICE_LAWS, categories: PRACTICE_CATEGORIES, courtTypes: COURT_TYPES, outcomes: PRACTICE_OUTCOMES,
    statuses: PRACTICE_STATUSES, actKinds: PRACTICE_ACT_KINDS, instances: COURT_INSTANCE, courts: COURTS.concat(INTL_COURTS), intlTypes: INTL_TYPES
  };
  if (d.meta === true) return lists;
  const q = line(d.q, 200).toLowerCase();
  let rows = (await app.store.list('practice')).filter(r => r.status === 'Одобрена' || ed || r.by === ctx.username);
  const hits = {};
  if (q) {
    rows = rows.filter(r => {
      const all = [r.no, r.title, r.summary, r.court, r.caseNo, r.actNo, r.articles, r.keywords, r.categories, r.dispositive, textOf(r)].join('\n');
      const i = all.toLowerCase().indexOf(q);
      if (i < 0) return false;
      hits[r._id] = all.slice(Math.max(0, i - 120), i + q.length + 160).replace(/\s+/g, ' ');
      return true;
    });
  }
  rows.sort(byDesc('actDate'));
  return Object.assign({ items: rows.map(r => Object.assign(practiceView(r), hits[r._id] ? { hit: hits[r._id] } : {})) }, lists);
}

async function findItem(app, ctx, no) {
  const r = (await app.store.list('practice', { no: line(no, 30) }))[0];
  if (!r) fail('notfound', 'Записът не е намерен.');
  if (r.status !== 'Одобрена' && !editorOf(ctx) && r.by !== ctx.username) fail('role', 'Записът още не е одобрен.');
  return r;
}

export async function practiceGet(d, ctx, app) {
  const r = await findItem(app, ctx, d.no);
  const item = practiceView(r, true);
  item.live = !!r.epepAct && !item.text;
  return { item, editor: editorOf(ctx), mine: r.by === ctx.username };
}

export async function practiceCount(d, ctx, app) {
  if (!editorOf(ctx)) return { count: 0 };
  return { count: (await app.store.list('practice')).filter(r => r.status === 'Чака одобрение').length };
}

export async function practiceSave(d, ctx, app) {
  const v = fieldsOf(d);
  const ed = editorOf(ctx);
  const rows = await app.store.list('practice');
  const at = stamp();
  if (d.no) {
    const cur = rows.find(r => r.no === String(d.no));
    if (!cur) fail('notfound', 'Записът не е намерен.');
    if (!ed && (cur.by !== ctx.username || cur.status === 'Одобрена')) fail('role', 'Одобрените записи се променят само от администратор.');
    const dup = duplicateOf(rows, v, cur._id);
    if (dup) fail('exists', 'Актът вече е в съдебната практика: ' + dup.no + '.');
    // поправеният от подателя отхвърлен запис отново чака одобрение
    const patch = Object.assign(v, { updatedAt: at }, !ed && cur.status === 'Отхвърлена' ? { status: 'Чака одобрение' } : {});
    await app.store.patch('practice', cur._id, patch);
    await audit(app, ctx.username, 'Промяна в съдебната практика', cur.no, v.title);
    if (patch.status === 'Чака одобрение') await notifyEditors(app, ctx, cur.no, v, 'отново');
    return { no: cur.no };
  }
  const dup = duplicateOf(rows, v, '');
  if (dup) fail('exists', 'Актът вече е в съдебната практика: ' + dup.no + (dup.status === 'Чака одобрение' ? ' (чака одобрение)' : '') + '.');
  const no = await nextNo(app, rows);
  const rec = Object.assign(v, { no, by: ctx.username, at, updatedAt: at, status: ed ? 'Одобрена' : 'Чака одобрение' },
    ed ? { reviewedBy: ctx.username, reviewedAt: at } : {});
  await app.store.insert('practice', rec);
  await audit(app, ctx.username, 'Нов запис в съдебната практика', no, actTitle(v));
  if (!ed) await notifyEditors(app, ctx, no, v, '');
  return { no, status: rec.status };
}

async function notifyEditors(app, ctx, no, v, again) {
  for (const u of await editors(app, ctx.username)) {
    await mail(app, u.email, app.cfg.appName + ' – съдебна практика за одобрение ' + no,
      (ctx.name || ctx.username) + ' ' + (again ? 'поправи и подаде отново' : 'предложи') + ' съдебен акт за съдебната практика.\n\n' + actTitle(v) + '\n' + v.law + ' · ' + v.categories + '\n„' + v.title + '“\n\nПрегледайте и одобрете: ' + link(app, no));
  }
}

export async function practiceReview(d, ctx, app) {
  const r = await findItem(app, ctx, d.no);
  const decision = oneOf(d.decision, ['Одобрена', 'Отхвърлена'], 'Решение');
  const note = str(d.note, 2000);
  if (decision === 'Отхвърлена' && !note) fail('required', 'Посочете причината за отказа – подателят ще я получи.');
  const at = stamp();
  await app.store.patch('practice', r._id, { status: decision, reviewedBy: ctx.username, reviewedAt: at, reviewNote: note, updatedAt: at });
  await audit(app, ctx.username, decision === 'Одобрена' ? 'Одобрена съдебна практика' : 'Отхвърлена съдебна практика', r.no, note);
  if (r.by !== ctx.username) {
    const to = await userEmail(app, r.by);
    if (to) await mail(app, to, app.cfg.appName + ' – съдебна практика ' + r.no + ': ' + (decision === 'Одобрена' ? 'одобрена' : 'не е одобрена'),
      'Предложеният от вас акт „' + r.title + '“ (' + actTitle(r) + ') ' + (decision === 'Одобрена' ? 'е одобрен и вече се вижда в съдебната практика.' : 'не е одобрен.') +
      (note ? '\n\nБележка: ' + note : '') + '\n\nОтворете: ' + link(app, r.no));
  }
  return { status: decision };
}

export async function practiceDelete(d, ctx, app) {
  const r = (await app.store.list('practice', { no: line(d.no, 30) }))[0];
  if (!r) fail('notfound', 'Записът не е намерен.');
  if (!editorOf(ctx) && !(r.by === ctx.username && r.status !== 'Одобрена')) fail('role', 'Само администратор изтрива одобрена практика.');
  await app.store.remove('practice', r._id);
  await audit(app, ctx.username, 'Изтрит запис от съдебната практика', r.no, r.title);
  return {};
}
