/*
 * Дела и документи от електронната папка в ЕПЕП, достъпна само след вход с КЕП. Публичните данни се четат от epep.js;
 * тук се записва избраното от потребителя през разширението за браузър (extension/). Сървърът не влиза в ЕПЕП с профила
 * и не получава бисквитки или данни за вход.
 */

import { fail, line, stamp, isoDate, oneOf, byDesc } from './util.js';
import { audit } from './core.js';
import { courtKey, caseUrl } from './epep.js';
import { COURTS, COURT_KIND, courtTitle, courtEvent, courtSave, courtScope, detailsOf, fileRows, filesKey, findCourt, packDetails, syncCourt } from './courts.js';

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_FILE = 50 * 1048576;
const guid = (v, label) => { const t = line(v, 40).toLowerCase(); if (!GUID.test(t)) fail('value', 'Невалиден идентификатор на ' + label + '.'); return t; };

/* „Административен съд - София-град“ в ЕПЕП → името, с което съдът се води в системата */
const courtName = v => COURTS.find(c => courtKey(c) === courtKey(v)) || line(v, 160).replace(/\s+[-–—]\s+/, ' – ');

/* ред от „ADM Събития“ → описание на файл; чужд или повреден ред – null */
function docOf(row) {
  const m = /^ДЕЛО-(\d+)-ФАЙЛОВЕ$/.exec(row.regNo);
  try { return m ? Object.assign(JSON.parse(row.text), { _id: row._id, courtId: m[1], by: row.user, at: row.at }) : null; } catch (_) { return null; }
}
const docsOf = async (app, courtId) => (await fileRows(app, courtId)).map(docOf).filter(Boolean);

export async function courtDocs(d, ctx, app) {
  const x = await findCourt(app, ctx, d.id);
  const docs = (await docsOf(app, x._id)).map(o => { delete o.fileId; return o; });
  return { docs: docs.sort(byDesc('date')) };
}

/* записва избраното дело или намира вече въведеното (само или посочено от потребителя с courtId); после го свързва с ЕПЕП и попълва публичните данни */
export async function epepSave(d, ctx, app) {
  const gid = guid(d.gid, 'делото'), court = courtName(d.court), caseNo = line(d.caseNo, 40), year = line(d.year, 4);
  if (!court || !caseNo || !/^20\d\d$/.test(year)) fail('required', 'ЕПЕП не върна съд, номер и година на делото.');
  const rows = await app.store.list('courts');
  const linked = rows.find(x => detailsOf(x).epep.gid === gid), chosen = !linked && d.courtId ? await findCourt(app, ctx, d.courtId) : null;
  if (chosen && detailsOf(chosen).epep.gid) fail('duplicate', 'Избраното дело вече е свързано с друго дело в ЕПЕП.');
  let cur = linked || chosen || rows.find(x => courtKey(x.court) === courtKey(court) && x.caseNo === caseNo && x.year === year);
  if (cur && !(await courtScope(app, ctx)).seen(cur)) fail('duplicate', 'Делото вече е въведено, но нямате достъп до него. Обърнете се към администратор.');
  const created = !cur;
  if (created) {
    const r = await courtSave({
      court, caseNo, year, kind: oneOf(d.courtKind || 'Друго', COURT_KIND, 'Вид'), status: 'Образувано', regNo: d.regNo, person: d.person, epep: false,
      instance: /^(Върховен|Апелативен)/.test(court) ? 'Касационна инстанция' : 'Първа инстанция',
      procedure: /гражд|търг/i.test(d.kind || '') ? 'ГПК' : 'АПК'
    }, ctx, app);
    cur = await app.store.get('courts', r.id);
  }
  // данните от профила попълват само празното; нашите полета не се променят
  const det = detailsOf(cur), was = JSON.stringify(det), fill = (o, k, v) => { if (v && !o[k]) o[k] = v; };
  det.epep = Object.assign({}, det.epep, { gid, url: caseUrl(gid), access: 'Предоставен' });
  fill(det, 'instituted', isoDate(d.formed, 'Образувано на')); fill(det, 'inNo', line(d.incoming, 60)); fill(det, 'epepKind', line(d.kind, 160));
  fill(det.panel, 'reporter', line(d.judge, 120)); fill(det.panel, 'division', line(d.panel, 120));
  if (JSON.stringify(det) !== was) {
    await app.store.patch('courts', cur._id, { note: packDetails(det), updatedAt: stamp() });
    cur = await app.store.get('courts', cur._id);
  }
  // ЕПЕП понякога отказва на сървъра; тогава данните идват с ежедневното обновяване
  try { await syncCourt(app, cur, ctx.username, { quiet: true }); } catch (e) { console.error('epep: ' + e.message); }
  await audit(app, ctx.username, created ? 'Ново дело от ЕПЕП' : 'Свързано с профил в ЕПЕП', courtTitle(cur), '');
  return { id: cur._id, created };
}

/* ---------- файлове ---------- */

const EXT = { 'application/pdf': 'pdf', 'text/html': 'html', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/rtf': 'rtf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/tiff': 'tif', 'application/zip': 'zip', 'text/plain': 'txt', 'text/xml': 'xml', 'application/xml': 'xml' };
const fileName = v => line(v, 400).replace(/[\\/:*?"<>|#%]/g, '_').replace(/^[.\s]+/, '');

function nameFor(meta, type) {
  const given = fileName(meta.fileName), m = /\.([a-z0-9]{2,5})$/i.exec(given);
  const ext = EXT[type] || (m ? m[1].toLowerCase() : 'bin');
  const base = fileName([meta.title, meta.name].filter((x, i, a) => x && a.indexOf(x) === i).join(' – ')) || given.replace(/\.[^.]*$/, '') || 'документ';
  return (meta.date ? meta.date + ' ' : '') + base.slice(0, 110).trim() + '.' + ext;
}

export async function epepUpload(app, ctx, req) {
  let m;
  try { m = JSON.parse(decodeURIComponent(req.headers.get('X-Meta') || '')); } catch (_) { m = null; }
  if (!m || typeof m !== 'object') fail('bad', 'Невалидна заявка.');
  const big = () => fail('size', 'Файлът е над 50 MB.');
  if (Number(req.headers.get('Content-Length')) > MAX_FILE) big();
  const court = await findCourt(app, ctx, m.courtId), epepId = guid(m.fileId, 'файла');
  const meta = { title: line(m.title, 200), name: line(m.name, 200), section: line(m.section, 80), date: isoDate(m.date, 'Дата'), fileName: m.fileName };
  const same = (await docsOf(app, court._id)).find(x => x.epepId === epepId);
  if (same) return { id: same._id, duplicate: true };
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) fail('value', 'Празен файл.');
  if (bytes.length > MAX_FILE) big();
  const sent = line(m.type, 100).toLowerCase();
  const pdf = String.fromCharCode(...bytes.subarray(0, 4)) === '%PDF';
  const type = pdf ? 'application/pdf' : /^[a-z]+\/[a-z0-9.+-]+$/.test(sent) && sent !== 'application/pdf' ? sent : 'application/octet-stream';
  const name = nameFor(meta, type);
  const f = await app.store.uploadFile('Дела/' + fileName(courtTitle(court)) + '/' + (fileName(meta.section) || 'Документи') + '/' + name, bytes, type);
  const rec = await app.store.insert('events', { regNo: filesKey(court._id), at: stamp(), user: ctx.username, kind: 'Файл от ЕПЕП', text: JSON.stringify({
    epepId, itemId: line(m.itemId, 60), section: meta.section, title: meta.title || meta.name, date: meta.date, name, size: bytes.length,
    contentType: type, fileId: f.id, fileUrl: f.webUrl
  }) });
  await courtEvent(app, court, ctx.username, 'Документ от ЕПЕП', name);
  await audit(app, ctx.username, 'Документ от ЕПЕП', courtTitle(court), name);
  return { id: rec._id, name };
}

async function findDoc(app, ctx, id) {
  const row = /^\d{1,12}$/.test(String(id || '')) ? await app.store.get('events', String(id)) : null, x = row && docOf(row);
  if (!x) fail('notfound', 'Документът не е намерен.');
  return { doc: x, court: await findCourt(app, ctx, x.courtId) };
}

/* винаги се сваля, а не се отваря в страницата: файловете са външни и може да са html */
export async function epepDownload(app, ctx, id, headers) {
  const { doc } = await findDoc(app, ctx, id);
  const bytes = await app.store.downloadFile(doc.fileId);
  return new Response(bytes, { headers: Object.assign({}, headers, {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(doc.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
  }) });
}

/* изтрива документа от делото заедно с файла в SharePoint; в ЕПЕП не се променя нищо и може да се извлече отново */
export async function epepDocDelete(d, ctx, app) {
  const { doc, court } = await findDoc(app, ctx, d.id);
  if (!ctx.admin && doc.by !== ctx.username) fail('role', 'Документът се изтрива от извлеклия го или от администратор.');
  await app.store.removeFile(doc.fileId);
  await app.store.remove('events', doc._id);
  await courtEvent(app, court, ctx.username, 'Документ от ЕПЕП', 'Изтрит: ' + doc.name);
  await audit(app, ctx.username, 'Изтрит документ от дело', courtTitle(court), doc.name);
  return {};
}
