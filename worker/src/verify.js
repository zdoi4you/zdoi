/*
 * Проверка по ЕИК/БУЛСТАТ в официалните регистри:
 *  – Търговски регистър и регистър на ЮЛНЦ (Агенция по вписванията): JSON на партидата, както я ползва порталът
 *    portal.registryagency.bg/CR/Reports/ActiveConditionTabResult?uic=…  →  GET /CR/api/Deeds/{ЕИК}
 *    (празен отговор – няма такава партида); надписите на полетата – GET /Api/nomenclatures/labels/bg?prefixes=CR_F_
 *  – Регистър БУЛСТАТ: справката „Справка за субект на БУЛСТАТ“ (BIRT) в изгледа preview (HTML без рамки).
 * Резултатът се пази 12 часа в KV. Само публични данни; лични данни на физически лица не се съхраняват отделно.
 */

import { fail, str, stamp, fetchRetry } from './util.js';
import { audit } from './core.js';
import { procForEik, procForEiks } from './procure.js';

const UA = 'ADM-ZDOI4You/1.0 (+https://adm.zdoi.eu)';
const CR = 'https://portal.registryagency.bg';
const BS = 'https://reports.bulstat.bg/bulstat-ireports';
const BS_REPORT = '__report=https%3A%2F%2Freports.bulstat.bg%2Fbulstat-ireports%2Fv_rpt1.rptdesign';
export const crLink = eik => CR + '/CR/Reports/ActiveConditionTabResult?uic=' + eik;
export const bulstatLink = eik => BS + '/frameset?' + BS_REPORT + '&__format=html&uic=' + eik + '&__overwrite=true&__locale=bg&__svg=true&__designer=false';

const ent = s => String(s || '').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const text = html => ent(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')).split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');

/* ---------- Търговски регистър и регистър на ЮЛНЦ ---------- */

async function crLabels(app) {
  const hit = await app.kv.get('c:crlabels');
  if (hit) return JSON.parse(hit);
  const f = app.env.__cr || fetch;
  const r = await fetchRetry(f, CR + '/Api/nomenclatures/labels/bg?prefixes=CR_F_,CR_APP_IN', { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'bg' } }, 'Търговският регистър (portal.registryagency.bg)', app.env.__cr ? [] : undefined);
  const j = await r.json().catch(() => ({}));
  await app.kv.put('c:crlabels', JSON.stringify(j), { expirationTtl: 30 * 86400 });
  return j;
}

/* партидата: основните полета (без заличените), състоянието и представителите */
export function parseDeed(deed, labels = {}) {
  if (!deed || !deed.uic) return { found: false };
  const general = (deed.sections || []).find(s => /GENERAL_STATUS/.test(s.nameCode || '')) || (deed.sections || [])[0] || {};
  const fields = [];
  for (const sd of general.subDeeds || []) for (const g of sd.groups || []) for (const f of g.fields || []) {
    if (/erasure-text|ui-icon-erased/.test(f.htmlData || '')) continue; // заличено обстоятелство
    const v = text(f.htmlData);
    if (!v) continue;
    fields.push({ code: f.nameCode, label: String(labels[f.nameCode] || f.nameCode).replace(/^\d+[а-я]?\.\s*/, ''), value: v, since: String(f.fieldEntryDate || '').slice(0, 10) });
  }
  const get = n => (fields.find(f => f.code === 'CR_F_' + n + '_L') || {}).value || '';
  const seat = get(5);
  const contacts = seatContacts(seat);
  const closed = [3, 4].includes(Number(deed.deedStatus));
  // особени състояния: ликвидация, несъстоятелност, прекратяване, заличаване
  const flags = fields.filter(f => /ликвидац|несъстоятелн|прекратяване|заличаване|особен надзор|преобразуване/i.test(f.label)).map(f => f.label + ': ' + f.value.split('\n')[0]);
  const people = deedPeople(fields);
  // за съвместимост: представители и органи – по един ред „ИМЕ – роля“
  const reps = [...new Set(people.filter(p => p.group !== 'owner').map(p => p.name + (p.position ? ' – ' + p.position : p.role ? ' – ' + p.role : '')))].join('\n');
  const legalForm = get(3);
  const name = deed.companyName || get(2);
  return {
    found: true, closed, status: closed ? 'заличен' : flags.length ? 'вписан – ' + flags[0] : 'вписан (активен)', flags,
    name, fullName: deed.fullName || '', displayName: displayName(name, legalForm, deed.fullName), legalForm, npo: NPO_FORM.test(legalForm),
    seat: seat.replace(/\s*(Телефон|Адрес на електронна поща|Интернет страница):.*$/s, '').replace(/\n/g, ', ').replace(/^Държава: БЪЛГАРИЯ,\s*/, '').replace(/,\s*$/, ''),
    address: seatParts(seat), email: contacts.email, phone: contacts.phone, web: contacts.web,
    people, representatives: reps, representation: get(11), owner: get(23) || get('23a'), subject: (get(6) || get('6b')).slice(0, 600),
    fields: fields.slice(0, 60), link: crLink(deed.uic)
  };
}

/* ---------- данни от партидата: хора, наименование, адрес ---------- */

/* правните форми с нестопанска цел: наименованието е след формата – Сдружение „…“ */
const NPO_FORM = /сдружение|фондация|читалище|клон на чуждестранно юридическо лице с нестопанска цел|юридическо лице с нестопанска цел/i;
const ABBR = { 'еднолично дружество с ограничена отговорност': 'ЕООД', 'дружество с ограничена отговорност': 'ООД', 'еднолично акционерно дружество': 'ЕАД', 'акционерно дружество': 'АД',
  'командитно дружество с акции': 'КДА', 'командитно дружество': 'КД', 'събирателно дружество': 'СД', 'едноличен търговец': 'ЕТ', 'кооперация': 'Кооперация' };
const quoteBg = s => String(s || '').replace(/"([^"]*)"/g, '„$1“').replace(/^"|"$/g, '').trim();

/* както се пишат адресатите в системата: Сдружение „Просвета за демокрация“, „Напоителни системи“ ЕАД, ЕТ „…“ */
export function displayName(name, legalForm, fullName) {
  const n = quoteBg(String(name || '').trim().replace(/^["„]([^"„“]*)["“]$/, '$1'));
  const form = String(legalForm || '').trim();
  if (!n) return quoteBg(fullName || '');
  if (/[„"]/.test(n)) return n; // вече с кавички (напр. от БУЛСТАТ)
  if (NPO_FORM.test(form)) return (form.charAt(0).toUpperCase() + form.slice(1).toLowerCase()) + ' „' + n + '“';
  const abbr = ABBR[form.toLowerCase()] || (/\b(ЕООД|ООД|ЕАД|АД|КДА|КД|СД|ЕТ)\b/.exec(fullName || '') || [])[1] || '';
  if (abbr === 'ЕТ') return 'ЕТ „' + n + '“';
  return '„' + n + '“' + (abbr ? ' ' + abbr : form ? ' ' + form : '');
}

/* имейл, телефон и сайт от полето „Седалище и адрес на управление“ */
function seatContacts(seat) {
  const s = String(seat || '');
  return {
    email: ((/Адрес на електронна поща:\s*([^\s,\n]+@[^\s,\n]+)/.exec(s) || [])[1] || '').toLowerCase(),
    phone: ((/Телефон:\s*([+\d][\d\s()\-/]{4,}\d)/.exec(s) || [])[1] || '').trim(),
    web: (/Интернет страница:\s*(\S+)/.exec(s) || [])[1] || ''
  };
}

/* адресът на части – интерфейсът го сглобява по правилата на системата (п.к., населено място, област, община, улица) */
export function seatParts(seat) {
  const s = String(seat || '').replace(/\s*(Телефон|Адрес на електронна поща|Интернет страница):.*$/s, '');
  const one = re => ((re.exec(s) || [])[1] || '').trim();
  const lines = s.split('\n').map(x => x.trim()).filter(Boolean);
  const street = lines.filter(l => !/^(Държава|Област|Населено място):/.test(l)).join(', ').replace(/,\s*$/, '');
  return {
    country: one(/Държава:\s*([^,\n]+)/), oblast: one(/Област:\s*([^,\n]+)/), muni: one(/Община:\s*([^,\n]+)/),
    place: one(/Населено място:\s*([^,\n]+?)(?:,\s*п\.к\.|\n|$)/), postcode: one(/п\.к\.\s*(\d{4})/), street
  };
}

/* хората в партидата: представляващи, управители, органи (с членовете), съдружници, собственик */
const PEOPLE_FIELDS = [
  ['7', 'Управител', 'rep'], ['7a', 'Лице, на което е възложено управлението', 'rep'], ['9', 'Председател', 'rep'], ['10', 'Представител', 'rep'], ['10a', 'Представляващ', 'rep'],
  ['12', 'Съвет на директорите', 'body'], ['12a', 'Управителен орган', 'body'], ['12b', 'Административен орган', 'body'], ['12d', '', 'body'], ['13', 'Управителен съвет', 'body'],
  ['13b', 'Ръководен орган', 'body'], ['13g', 'Настоятелство', 'body'], ['14', 'Надзорен съвет', 'body'], ['14b', 'Надзорен орган', 'body'], ['15', 'Контролен съвет', 'body'], ['15b', 'Проверителна комисия', 'body'],
  ['18', 'Физическо лице – търговец', 'owner'], ['19', 'Съдружник', 'partner'], ['20', 'Неограничено отговорен съдружник', 'partner'], ['21', 'Ограничено отговорен съдружник', 'partner'],
  ['23', 'Едноличен собственик на капитала', 'owner'], ['23a', 'Собственик', 'owner']
];
export function deedPeople(fields) {
  const out = [];
  for (const [n, role, group] of PEOPLE_FIELDS) {
    const f = fields.find(x => x.code === 'CR_F_' + n + '_L');
    if (!f) continue;
    let body = role, mandate = '';
    for (const raw of f.value.split('\n')) {
      const l = raw.trim();
      if (!l) continue;
      const bn = /Наименование на органа на управление:\s*(.+)$/.exec(l);
      if (bn) body = bn[1].trim();
      const md = /мандата:\s*(\d{2}\.\d{2}\.\d{4})/i.exec(l);
      if (md) mandate = md[1];
      if (bn || md || /^(Начин, по който|Дата на|Мандат|Размер на дяла|Дял|Вноска)/i.test(l)) continue;
      // „ИМЕ ПРЕЗИМЕ ФАМИЛИЯ, Държава: БЪЛГАРИЯ, Длъжност: …“ или „ФИРМА ООД, ЕИК 123456789, …“
      const m = /^([^,]{3,160}?)(?:,\s*(?:ЕИК|ЕИК\/ПИК|Идентификационен код|ЕГН|ЛНЧ)[:\s]*([\d*]{9,13}))?(?:,\s*Държава:\s*([^,]+))?(?:,\s*Длъжност:\s*([^,]+))?(?:,.*)?$/.exec(l);
      if (!m) continue;
      const nm = m[1].replace(/\s+/g, ' ').trim();
      if (!/[А-ЯA-Z]/.test(nm) || /^\d/.test(nm) || nm.length < 3) continue;
      const eik = m[2] && !m[2].includes('*') && /^(\d{9}|\d{13})$/.test(m[2]) ? m[2] : '';
      const legal = !!eik || /\b(ООД|ЕООД|АД|ЕАД|ЕТ|КД|СД|Сдружение|Фондация|Община|Министерство)\b/i.test(nm);
      out.push({ name: nm, role: group === 'body' ? body : role, body: group === 'body' ? body : '', position: (m[4] || '').trim(), country: (m[3] || '').trim(), eik, legal, mandate, group });
    }
  }
  const seen = new Set();
  return out.filter(p => { const k = p.name + '|' + p.role; if (seen.has(k)) return false; seen.add(k); return true; });
}

export async function checkCR(app, eik) {
  const f = app.env.__cr || fetch;
  const r = await fetchRetry(f, CR + '/CR/api/Deeds/' + eik, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'bg' } }, 'Търговският регистър (portal.registryagency.bg)', app.env.__cr ? [] : undefined);
  const body = await r.text();
  if (!body.trim()) return { found: false, link: crLink(eik) };
  let deed;
  try { deed = JSON.parse(body); } catch (_) { fail('external', 'Търговският регистър върна неочакван отговор.'); }
  return parseDeed(deed, await crLabels(app).catch(() => ({})));
}

/* ---------- регистър БУЛСТАТ ---------- */

/* редовете на справката: [етикет, стойност, „История“, „Документи“] или раздел [етикет, „История“, „Документи“] + следващи редове */
export function parseBulstat(html) {
  if (/ReportServiceException|Няма намерен субект/.test(html) || !/Код по БУЛСТАТ/.test(ent(html))) return { found: false };
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => text(c[1]).replace(/\n/g, ' ')).filter(Boolean))
    .filter(r => r.length && !/^function /.test(r[0]));
  const out = {};
  let section = null;
  for (const r of rows) {
    const tail = r.slice(-2).join('|') === 'История|Документи';
    const cells = tail ? r.slice(0, -2) : r;
    if (tail && cells.length === 1) { section = cells[0]; out[section] = out[section] || []; continue; }
    if (tail && cells.length >= 2) { section = null; out[cells[0]] = [cells.slice(1).join(' ')]; continue; }
    if (section && cells.length === 1 && !/^(Действителни собственици|Юридически лица|Физически лица|Няма намерен)/.test(cells[0])) out[section].push(cells[0]);
    else section = null;
  }
  const one = k => (out[k] || []).filter(v => !/^\*+$/.test(v)).join('; ');
  const subj = one('Нефизическо лице') || one('Физическо лице');
  const m = /^(.*?), държава: ([^,]+)(?:, правна форма: (.*))?$/.exec(subj) || [];
  // адресът е в раздела „Адрес“ или под „Дело“ – търси се по началото „седалище и адрес на управление“
  const address = (Object.values(out).flat().find(v => /^седалище и адрес на управление:/i.test(v)) || one('Адрес')).replace(/^седалище и адрес на управление:\s*/i, '').replace(/^БЪЛГАРИЯ,\s*/, '');
  const contacts = one('Комуникации');
  return {
    found: true, eik: one('Код по БУЛСТАТ'), name: m[1] || subj, displayName: quoteBg(m[1] || subj), legalForm: m[3] || '', state: one('Състояние'),
    // без вписано състояние (напр. търговец от Търговския регистър) – неизвестно, не „неактивен“
    active: one('Състояние') ? /развиващ дейност/i.test(one('Състояние')) : undefined,
    address, addressParts: bulstatAddressParts(address),
    email: ((/[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(contacts) || [])[0] || '').toLowerCase(), phone: ((/(?:тел[^:]*:\s*)?(\+?\d[\d\s/()-]{5,}\d)/i.exec(contacts) || [])[1] || '').trim(),
    contacts, management: one('Управление'), owners: one('Участие в собствеността'), parent: one('Принадлежност'),
    activity: one('Икономическа дейност (КИД 2025)') || one('Икономическа дейност (КИД 2008)'),
    fields: Object.entries(out).map(([label, v]) => ({ label, value: v.filter(x => !/^\*+$/.test(x)).join('\n') })).filter(f => f.value && f.label !== 'Действителни собственици').slice(0, 40)
  };
}

/* „пощенски код 5800, гр.Плевен, жк.СТОРГОЗИЯ №97“ или „област Плевен, община Плевен, гр. Плевен 5800, ул. …“ */
export function bulstatAddressParts(a) {
  const s = String(a || '');
  const one = re => ((re.exec(s) || [])[1] || '').trim();
  const placeM = /(?:^|[\s,])(гр|с)\.\s*([^,\d]+?)(?:\s+(\d{4}))?(?=,|$)/.exec(s);
  const place = placeM ? placeM[1] + '. ' + placeM[2].trim() : '';
  const after = placeM ? s.slice(placeM.index + placeM[0].length).replace(/^\s*,\s*/, '') : '';
  return {
    oblast: one(/област\s+([^,]+)/i), muni: one(/община\s+([^,]+)/i), place,
    postcode: one(/пощенски код\s*(\d{4})/i) || one(/п\.\s?к\.\s*(\d{4})/i) || (placeM && placeM[3]) || '', street: after.replace(/^БЪЛГАРИЯ,?\s*/, '')
  };
}

export async function checkBulstat(app, eik) {
  const f = app.env.__bulstat || fetch;
  const r = await fetchRetry(f, BS + '/preview?' + BS_REPORT + '&__format=html&uic=' + eik + '&__locale=bg', { headers: { 'User-Agent': UA, Accept: 'text/html' } },
    'Регистър БУЛСТАТ (reports.bulstat.bg)', app.env.__bulstat ? [] : undefined);
  return Object.assign(parseBulstat(await r.text()), { link: bulstatLink(eik) });
}

/* ---------- участие в организации (справка „Проверка на лице/организация“ на Агенцията по вписванията) ---------- */

/*
 * GET /CR/api/Deeds/Subjects?name&ident(ЕГН)&selectedSearchFilter=0  – физически лица (кодиран идентификатор)
 * GET /CR/api/Deeds/Summary?name&ident(ЕИК)&selectedSearchFilter=1   – юридически лица
 * GET /CR/api/Deeds/SubjectInFields?uid&name&searchInHistory&type     – партидите и полетата, в които лицето е вписано
 * Обхваща Търговския регистър и регистъра на ЮЛНЦ. ЕГН се ползва само за заявката – не се пази в кеша и в дневника.
 */
async function crGet(app, path) {
  const f = app.env.__cr || fetch;
  const r = await fetchRetry(f, CR + '/CR/api/Deeds/' + path, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'bg' } },
    'Търговският регистър (portal.registryagency.bg)', app.env.__cr ? [] : undefined);
  const body = await r.text();
  if (!body.trim()) return [];
  try { return JSON.parse(body); } catch (_) { fail('external', 'Търговският регистър върна неочакван отговор.'); }
}
const qs = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

/* партидите, в които субектът участва, групирани по дружество/организация */
async function participation(app, uid, name, physical, history) {
  const labels = await crLabels(app).catch(() => ({}));
  const rows = await crGet(app, 'SubjectInFields?' + qs({ uid, name: physical ? name : '', searchInHistory: history ? 'true' : 'false', type: physical ? 1 : 0 }));
  const map = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r.uic) continue;
    const o = map.get(r.uic) || { uic: r.uic, name: t(r.companyFullName), roles: [], flag: '', link: crLink(r.uic) };
    const role = String(labels[r.fieldName] || r.fieldName || '').replace(/^\d+[а-я]?\.\s*/, '');
    if (role && !o.roles.includes(role)) o.roles.push(role);
    if (r.companyNameSuffixFlag) o.flag = labels[r.companyNameSuffixFlag] || (/LIQUIDATION/.test(r.companyNameSuffixFlag) ? 'в ликвидация' : /BANKRUPT|INSOLV/.test(r.companyNameSuffixFlag) ? 'в несъстоятелност' : r.companyNameSuffixFlag);
    map.set(r.uic, o);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'bg'));
}

/* ЕГН: 10 цифри, валидна дата и контролна цифра */
export function egnValid(egn) {
  if (!/^\d{10}$/.test(egn)) return false;
  let y = Number(egn.slice(0, 2)), m = Number(egn.slice(2, 4));
  const d = Number(egn.slice(4, 6));
  if (m > 40) { m -= 40; y += 2000; } else if (m > 20) { m -= 20; y += 1800; } else y += 1900;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  const w = [2, 4, 8, 5, 10, 9, 7, 3, 6];
  const c = w.reduce((s, k, i) => s + k * Number(egn[i]), 0) % 11;
  return (c === 10 ? 0 : c) === Number(egn[9]);
}
const t = v => String(v || '').replace(/\s+/g, ' ').trim();

/* ---------- регистър БУЛСТАТ: свързаност на физическо лице (rpt3 → v_rpt3) ---------- */

/*
 * rpt3 „Справка за свързаност на физическо лице“ – по имена на кирилица (cyrNames), дата на раждане (birthDate,
 * ГГГГ-ММ-ДД) и/или ЕГН; връща лицата (до 999) с връзка към v_rpt3?subjectId – основни данни и в управлението
 * на кои субекти участва (код, наименование, длъжност, роля, орган, от, до, представлява).
 */
const cellsOf = (row, tag) => [...row.matchAll(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'g'))].map(c => t(text(c[1])));
const BS_V3 = BS + '/preview?__report=https%3A%2F%2Freports.bulstat.bg%2Fbulstat-ireports%2Fv_rpt3.rptdesign&__format=html&__locale=bg&subjectId=';

export function parseBulstatPeople(html) {
  const items = [];
  for (const m of String(html || '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const a = /<a[^>]*href="[^"]*v_rpt3\.rptdesign[^"]*subjectId=(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(m[1]);
    if (!a) continue;
    const cells = cellsOf(m[1], 'td');
    items.push({ subjectId: a[1], name: t(text(a[2])), birthDate: cells[1] || '', citizenship: cells[2] || '' });
  }
  const total = Number((/Общо:[\s\S]*?<div[^>]*>\s*(\d+)\s*<\/div>/.exec(html) || [])[1]) || items.length;
  return { total, items };
}

/* дд.мм.гггг → гггг-мм-дд (за сравнение „до“ с днес) */
const isoOf = v => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v || ''); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };

export function parseBulstatRelations(html, today = stamp().slice(0, 10)) {
  const out = { name: '', citizenship: '', birthDate: '', code: '', groups: [] };
  let group = null, cols = null;
  for (const m of String(html || '').replace(/<style[\s\S]*?<\/style>/g, '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const th = cellsOf(m[1], 'th'), td = cellsOf(m[1], 'td');
    if (th.length === 1 && th[0]) { cols = null; group = /^Основни данни$/.test(th[0]) ? null : { title: th[0], rows: [] }; if (group) out.groups.push(group); continue; }
    if (th.length > 1) { cols = th; continue; }
    if (!td.length) continue;
    if (group && cols && td.length >= cols.length - 1) {
      const r = {};
      cols.forEach((c, i) => { r[c] = td[i] || ''; });
      const full = r['Пълно наименование'] || r['Наименование'] || '';
      const fm = /^(?:[А-ЯA-Z ]+,\s*)?(.*?)(?:,\s*правна форма:\s*([^,]*))?(?:,\s*(?:юридическо лице|неперсонифицирано дружество|клон|поделение)[^,]*)?$/.exec(full) || [];
      const to = r['До'] || '';
      group.rows.push({
        eik: (r['Код по БУЛСТАТ'] || '').replace(/\D/g, ''), name: fm[1] || full, legalForm: fm[2] || '',
        position: r['Длъжност'] || '', role: r['Роля'] || '', body: r['Вид на колективен орган'] || '',
        from: r['От'] || '', to, represents: r['Представлява в управлението'] || '', active: !to || isoOf(to) >= today
      });
      continue;
    }
    if (!group && td.length >= 1) {
      const [k, v] = td;
      if (k === 'Имена на кирилица') out.name = v || '';
      else if (k === 'Гражданство') out.citizenship = v || '';
      else if (k === 'Дата на раждане') out.birthDate = v || '';
      else if (k === 'Код по БУЛСТАТ') out.code = (v || '').replace(/\D/g, '');
    }
  }
  out.groups = out.groups.filter(g => g.rows.length);
  return out;
}

async function bsGet(app, url) {
  const f = app.env.__bulstat || fetch;
  const r = await fetchRetry(f, url, { headers: { 'User-Agent': UA, Accept: 'text/html' } }, 'Регистър БУЛСТАТ (reports.bulstat.bg)', app.env.__bulstat ? [] : undefined);
  const html = await r.text();
  if (/ReportServiceException|Exception:/.test(html) && !/Няма намерен/.test(html)) fail('external', 'Регистър БУЛСТАТ отказа справката: ' + t(text((/Exception:([^<]{0,160})/.exec(html) || [])[1] || 'невалидни данни')));
  return html;
}

/* до 8 лица – с участията им в управлението; ЕГН се ползва само в заявката към регистъра */
export async function searchBulstatPersons(app, { name, birth, egn }, max = 8) {
  const params = [name ? 'cyrNames=' + encodeURIComponent(name.toUpperCase()) : '', birth ? 'birthDate=' + birth : '', egn ? 'EGN=' + egn : ''].filter(Boolean).join('&');
  const list = parseBulstatPeople(await bsGet(app, BS + '/preview?__format=html&__locale=bg&__report=https%3A%2F%2Freports.bulstat.bg%2Fbulstat-ireports%2Frpt3.rptdesign&' + params));
  const people = [];
  for (let i = 0; i < Math.min(max, list.items.length); i += 4) {
    const part = await Promise.all(list.items.slice(i, Math.min(i + 4, max)).map(async x => {
      try {
        const rel = parseBulstatRelations(await bsGet(app, BS_V3 + x.subjectId));
        return Object.assign({}, x, { birthDate: rel.birthDate || x.birthDate, code: rel.code, groups: rel.groups, link: BS_V3 + x.subjectId });
      } catch (e) { return Object.assign({}, x, { groups: [], error: e.message, link: BS_V3 + x.subjectId }); }
    }));
    people.push(...part);
  }
  return { total: list.total, people };
}

/* физическо лице: по име и/или ЕГН (и дата на раждане – за БУЛСТАТ) */
export async function verifyPerson(d, ctx, app) {
  const name = t(str(d.name, 120));
  const egn = str(d.egn, 12).replace(/\D/g, '');
  if (!name && !egn) fail('required', 'Въведете име или ЕГН.');
  if (name && (!/^[А-Яа-яA-Za-z' -]+$/.test(name) || name.split(' ').length < 2)) fail('value', 'Въведете поне собствено и фамилно име (само букви).');
  if (egn && !egnValid(egn)) fail('value', 'Невалидно ЕГН.');
  const birth = str(d.birth, 10);
  if (birth && !/^(19|20)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(birth)) fail('value', 'Невалидна дата на раждане.');
  const history = d.history === true;
  const [subjects, bulstat, bsPeople] = await Promise.all([
    crGet(app, 'Subjects?' + qs({ page: 1, pageSize: 20, name, ident: egn, includeHistory: history ? 'true' : 'false', selectedSearchFilter: 0 })).catch(e => ({ error: e.message })),
    egn ? checkBulstat(app, egn).catch(e => ({ error: e.message })) : Promise.resolve(null),
    searchBulstatPersons(app, { name, birth, egn }).catch(e => ({ error: e.message, total: 0, people: [] }))
  ]);
  let people = [];
  if (Array.isArray(subjects)) {
    // до 8 съвпадения по име – за всяко партидите, в които участва
    for (const s of subjects.slice(0, 8)) {
      try { people.push({ name: t(s.name), orgs: await participation(app, s.ident, s.name, true, history) }); } catch (e) { people.push({ name: t(s.name), error: e.message }); }
    }
  }
  // спечелените обществени поръчки на организациите, в които участва
  const procurement = ctx.perms.procView ? await procForEiks(app, people.flatMap(p => (p.orgs || []).map(o => o.uic))) : null;
  if (bulstat && bulstat.found) bulstat.link = ''; // справката по ЕГН не се отваря с връзка (би показала ЕГН в адреса)
  await audit(app, ctx.username, 'Проверка на участие на физическо лице', '', (name || '—') + (birth ? ' · роден(а) ' + birth.slice(0, 4) : '') + (egn ? ' · ЕГН ' + egn.slice(0, 2) + '********' : ''));
  return {
    birthGiven: !!birth, bulstatPeople: bsPeople, procurement,
    at: stamp(), name, egnGiven: !!egn, history, total: Array.isArray(subjects) ? subjects.length : 0, shown: people.length,
    people, crError: subjects && subjects.error ? subjects.error : '', bulstat: bulstat ? (bulstat.found ? bulstat : { found: false, error: bulstat.error }) : null
  };
}

/* юридическо лице: в кои други организации участва (собственик, съдружник, член на органи) */
export async function orgParticipation(app, eik, history) {
  const orgs = await participation(app, eik, '', false, history);
  return orgs.filter(o => o.uic !== eik);
}

/* ---------- действие ---------- */

const safe = p => p.catch(e => ({ error: e.message }));

/* ---------- търсене на организация по наименование ---------- */

/* Търговски регистър и регистър на ЮЛНЦ: GET /CR/api/Deeds/Summary?name&selectedSearchFilter=1 – до 25 на страница (повече – 400), общият брой е в заглавката count */
export async function searchCR(app, name, size = 25) {
  const f = app.env.__cr || fetch;
  const r = await fetchRetry(f, CR + '/CR/api/Deeds/Summary?' + qs({ page: 1, pageSize: size, name, ident: '', selectedSearchFilter: 1 }), { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'bg' } },
    'Търговският регистър (portal.registryagency.bg)', app.env.__cr ? [] : undefined);
  const body = await r.text();
  let rows = [];
  if (body.trim()) { try { rows = JSON.parse(body); } catch (_) { fail('external', 'Търговският регистър върна неочакван отговор.'); } }
  const items = (Array.isArray(rows) ? rows : []).filter(x => x && !x.isPhysical && x.ident).map(x => ({ eik: String(x.ident), name: t(x.companyFullName || x.name), link: crLink(x.ident) }));
  return { total: Number(r.headers.get('count')) || items.length, items };
}

/* регистър БУЛСТАТ: „Справка за свързаност на нефизическо лице“ (rpt2) по пълно наименование – наименование, код, стари кодове */
export function parseBulstatList(html) {
  const items = [];
  for (const m of String(html || '').matchAll(/<tr[^>]*id="__TOC_\d+"[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1]);
    const a = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(cells[0] || '');
    if (!a) continue;
    const eik = text(cells[1]).replace(/\D/g, '');
    items.push({ eik, name: t(text(a[2])), old: t(text(cells[2])), link: eik ? bulstatLink(eik) : ent(a[1]) });
  }
  const total = Number((/Общо:[\s\S]*?<div[^>]*>\s*(\d+)\s*<\/div>/.exec(html) || [])[1]) || items.length;
  return { total, items };
}

export async function searchBulstat(app, name) {
  const f = app.env.__bulstat || fetch;
  const r = await fetchRetry(f, BS + '/preview?__report=https%3A%2F%2Freports.bulstat.bg%2Fbulstat-ireports%2Frpt2.rptdesign&__format=html&__locale=bg&fullName=' + encodeURIComponent(name),
    { headers: { 'User-Agent': UA, Accept: 'text/html' } }, 'Регистър БУЛСТАТ (reports.bulstat.bg)', app.env.__bulstat ? [] : undefined);
  return parseBulstatList(await r.text());
}

export async function verifyName(d, ctx, app) {
  const name = t(str(d.name, 120));
  if (!name) fail('required', 'Въведете наименование.');
  if (name.replace(/[^\p{L}\p{N}]/gu, '').length < 3) fail('value', 'Въведете поне 3 букви или цифри от наименованието.');
  const key = 'chkn:' + name.toLowerCase();
  if (!d.fresh) { const hit = await app.kv.get(key); if (hit) return Object.assign(JSON.parse(hit), { cached: true }); }
  const [cr, bulstat] = await Promise.all([safe(searchCR(app, name)), safe(searchBulstat(app, name))]);
  const res = { name, at: stamp(), cr, bulstat };
  if (!cr.error && !bulstat.error) await app.kv.put(key, JSON.stringify(res), { expirationTtl: 12 * 3600 });
  return res;
}


export async function verifyEik(d, ctx, app) {
  const eik = str(d.eik, 20).replace(/\D/g, '');
  if (!/^(\d{9}|\d{13})$/.test(eik)) fail('value', 'Въведете ЕИК/БУЛСТАТ от 9 или 13 цифри.');
  const key = 'chk2:' + eik; // chk2: с хората, адреса на части и наименованието по правилата на системата
  // обществените поръчки – винаги от базата (не се кешират с регистрите)
  const proc = ctx.perms.procView ? procForEik(app, eik) : Promise.resolve(null);
  if (!d.fresh) { const hit = await app.kv.get(key); if (hit) return Object.assign(JSON.parse(hit), { cached: true, procurement: await proc }); }
  const [cr, bulstat, part] = await Promise.all([safe(checkCR(app, eik)), safe(checkBulstat(app, eik)), safe(orgParticipation(app, eik, false))]);
  const warnings = [];
  if (cr.found && cr.closed) warnings.push('Партидата в Търговския регистър е заличена.');
  if (cr.found && cr.flags && cr.flags.length) warnings.push(...cr.flags.map(x => 'Търговски регистър – ' + x));
  if (bulstat.found && bulstat.state && !bulstat.active) warnings.push('Регистър БУЛСТАТ – състояние: ' + bulstat.state);
  if (!cr.found && !bulstat.found && !cr.error && !bulstat.error) warnings.push('Няма субект с този код нито в Търговския регистър, нито в регистър БУЛСТАТ.');
  const res = { eik, at: stamp(), cr, bulstat, warnings, participation: Array.isArray(part) ? part : [], participationError: part && part.error ? part.error : '' };
  if (!cr.error && !bulstat.error) await app.kv.put(key, JSON.stringify(res), { expirationTtl: 12 * 3600 });
  return Object.assign(res, { procurement: await proc });
}
