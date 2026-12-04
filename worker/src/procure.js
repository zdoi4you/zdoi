/*
 * Обществени поръчки: отворените данни на ЦАИС ЕОП (storage.eop.bg), заредени в отделна SQL база (Cloudflare D1, връзка EOP).
 *
 * Всеки ден ЦАИС ЕОП публикува файлове за сключените договори, анексите и обявените поръчки. Автоматичната задача зарежда
 * новия ден, а в оставащото време – историята назад до 2020 г. Безплатният план на D1 позволява ограничен брой записани реда
 * на ден, затова историята се зарежда с дневен лимит (EOP_DAILY_WRITES), а класациите се пазят готови (agg_*), за да не се
 * чете цялата база при всеки преглед.
 */

import { fail, str, line, stamp, fetchRetry } from './util.js';
import { mail } from './core.js';

export const START_DAY = '2020-03-01'; // първите данни в ЦАИС ЕОП
const BUCKET = 'https://storage.eop.bg/open-data-';
const UA = 'ADM-ZDOI4You/1.0 (+https://adm.zdoi.eu)';
const SCHEMA_VER = '3';
const BGN = 1.95583;
const PAGE = 50;
const DIRECT_SQL = "(instr(proc, 'без предварително обявление') > 0 OR instr(proc, 'Пряко') = 1 OR instr(proc, 'без публикуване') > 0)";
export const isDirect = p => /без предварително обявление|^Пряко|без публикуване/i.test(String(p || ''));

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, status TEXT, at TEXT, c0 INTEGER, a0 INTEGER, contracts INTEGER, annexes INTEGER, tenders INTEGER, writes INTEGER)`,
  `CREATE TABLE IF NOT EXISTS contracts (id TEXT PRIMARY KEY, day TEXT, unp TEXT, tender_id INTEGER, notice_id INTEGER, pub TEXT, cdate TEXT, cno TEXT, lot TEXT,
    subject TEXT, tender TEXT, cpv TEXT, cpv_desc TEXT, kind TEXT, proc TEXT, basis TEXT, award TEXT,
    buyer_eik TEXT, buyer TEXT, buyer_type TEXT, buyer_act TEXT, sup_key TEXT, sup_eik TEXT, sup TEXT, sup_size TEXT, sup_nuts TEXT, grp INTEGER,
    value REAL, cur TEXT, eur REAL, est REAL, est_cur TEXT, offers INTEGER, sme INTEGER, disq INTEGER, eu INTEGER, eu_prog TEXT, fw INTEGER, period INTEGER,
    subc TEXT, ted TEXT, ann INTEGER DEFAULT 0, ann_pct REAL)`,
  `CREATE INDEX IF NOT EXISTS c_buyer ON contracts(buyer_eik, cdate)`,
  `CREATE INDEX IF NOT EXISTS c_sup ON contracts(sup_eik, cdate)`,
  `CREATE INDEX IF NOT EXISTS c_date ON contracts(cdate)`,
  `CREATE INDEX IF NOT EXISTS c_unp ON contracts(unp, cno)`,
  `CREATE INDEX IF NOT EXISTS c_annbig ON contracts(ann_pct) WHERE ann_pct > 50`,
  `CREATE TABLE IF NOT EXISTS members (eik TEXT, cid TEXT, name TEXT, PRIMARY KEY (eik, cid)) WITHOUT ROWID`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS c_fts USING fts5(subject, buyer, sup, content='contracts', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2')`,
  `CREATE TRIGGER IF NOT EXISTS c_ai AFTER INSERT ON contracts BEGIN INSERT INTO c_fts(rowid, subject, buyer, sup) VALUES (new.rowid, new.subject, new.buyer, new.sup); END`,
  `CREATE TRIGGER IF NOT EXISTS c_ad AFTER DELETE ON contracts BEGIN INSERT INTO c_fts(c_fts, rowid, subject, buyer, sup) VALUES ('delete', old.rowid, old.subject, old.buyer, old.sup); END`,
  `CREATE TABLE IF NOT EXISTS annexes (id TEXT PRIMARY KEY, day TEXT, notice_id INTEGER, pub TEXT, unp TEXT, cno TEXT, lot TEXT, cdate TEXT, subject TEXT,
    buyer_eik TEXT, buyer TEXT, sup_eik TEXT, sup TEXT, before REAL, after REAL, diff REAL, cur TEXT, after_eur REAL, pct REAL, reason TEXT, reason_desc TEXT, descr TEXT)`,
  `CREATE INDEX IF NOT EXISTS a_unp ON annexes(unp, cno)`,
  `CREATE TABLE IF NOT EXISTS tenders (id TEXT PRIMARY KEY, day TEXT, pub TEXT, unp TEXT, tender_id INTEGER, subject TEXT, cpv TEXT, cpv_desc TEXT, kind TEXT, proc TEXT,
    buyer_eik TEXT, buyer TEXT, est REAL, cur TEXT, eur REAL, deadline TEXT, lots INTEGER, eu INTEGER, fw INTEGER, nuts TEXT, url TEXT, green INTEGER, social INTEGER, cancelled INTEGER)`,
  `CREATE INDEX IF NOT EXISTS t_deadline ON tenders(deadline)`,
  `CREATE INDEX IF NOT EXISTS t_buyer ON tenders(buyer_eik)`,
  `CREATE TABLE IF NOT EXISTS agg_buyer (eik TEXT PRIMARY KEY, name TEXT, n INTEGER, eur REAL, one INTEGER, last TEXT)`,
  `CREATE INDEX IF NOT EXISTS ab_eur ON agg_buyer(eur)`,
  `CREATE TABLE IF NOT EXISTS agg_sup (key TEXT PRIMARY KEY, eik TEXT, name TEXT, n INTEGER, eur REAL, one INTEGER, last TEXT)`,
  `CREATE INDEX IF NOT EXISTS as_eur ON agg_sup(eur)`,
  `CREATE TABLE IF NOT EXISTS agg_year (y TEXT PRIMARY KEY, n INTEGER, eur REAL, one INTEGER, known INTEGER, direct INTEGER, eu INTEGER)`,
  `CREATE TABLE IF NOT EXISTS watches (id INTEGER PRIMARY KEY, user TEXT, kind TEXT, key TEXT, label TEXT, at TEXT, last TEXT, UNIQUE (user, kind, key))`
];

/* ---------- база ---------- */

const dbOf = app => {
  if (!app.env.EOP) fail('external', 'Базата за обществените поръчки не е свързана.');
  return app.env.EOP;
};
export const procOn = app => !!app.env.EOP;

export async function ensureSchema(app) {
  const db = dbOf(app);
  if ((await app.kv.get('eop:schema')) === SCHEMA_VER) return;
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  await app.kv.put('eop:schema', SCHEMA_VER);
}

const all = (db, sql, ...args) => db.prepare(sql).bind(...args).all().then(r => r.results || []);

/* ---------- преобразуване на редовете от ЦАИС ЕОП ---------- */

const num = v => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const yes = v => (v === 'Да' ? 1 : 0);
const txt = (v, n = 2000) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, n));
const bgDate = v => { const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(String(v || '')); return m ? m[3] + '-' + m[2] + '-' + m[1] : (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null); };
const eik = v => String(v || '').replace(/[^\dA-Za-z]/g, '').slice(0, 20);
const normName = s => txt(s, 200).toLowerCase().replace(/["„“”'`]/g, '').replace(/\s+/g, ' ');
/* стойност в евро: левът – по фиксирания курс; други валути – без сравнима стойност */
export const eurOf = (v, cur) => (v === null ? null : cur === 'EUR' ? v : cur === 'BGN' ? Math.round(v / BGN * 100) / 100 : null);

export function mapContract(x, day) {
  const name = txt(x.supplierName, 600), regs = String(x.supplierRegisterNumber || '');
  if (!name && !regs) return null; // невъзложена позиция
  const names = name.split(/;\s*/).filter(Boolean), eiks = regs.split(/;\s*/).map(eik);
  const grp = names.length > 1 || eiks.filter(Boolean).length > 1;
  const supEik = grp ? '' : eiks[0] || '';
  const supKey = grp ? 'g:' + (eiks.filter(Boolean).sort().join(',') || normName(name)) : supEik || 'n:' + normName(name);
  const value = num(x.contractValue), cur = txt(x.contractCurrency, 5) || txt(x.currency, 5);
  const unp = txt(x.uniqueProcurementNumber, 30), cno = txt(x.contractNumber, 60), lot = txt(x.lotIdentifier, 30);
  const c = {
    id: 'c:' + unp + ':' + cno + ':' + lot + ':' + supKey.slice(0, 120), day, unp, tender_id: x.tenderId || null, notice_id: x.noticeId || null,
    pub: txt(x.publicationDate, 19), cdate: bgDate(x.contractDate), cno, lot,
    subject: txt(x.contractSubject || x.tenderName, 1500), tender: txt(x.tenderName, 1500), cpv: txt(x.tenderMainCpv, 12), cpv_desc: txt(x.tenderMainCpvDescription, 300),
    kind: txt(x.typeOfContract, 40), proc: txt(x.procedureType, 200), basis: txt(x.legalBasis, 200), award: txt(x.awardMethod, 120),
    buyer_eik: eik(x.buyerRegistryNumber), buyer: txt(x.buyerName, 400), buyer_type: txt(x.buyerType, 200), buyer_act: txt(x.buyerMainActivity, 200),
    sup_key: supKey.slice(0, 300), sup_eik: supEik, sup: name, sup_size: txt(x.supplierCompanySizeCode, 300), sup_nuts: txt(x.supplierNutsCode, 60), grp: grp ? 1 : 0,
    value, cur, eur: eurOf(value, cur), est: num(x.estimatedValue), est_cur: txt(x.currency, 5),
    offers: x.offersCount === null || x.offersCount === undefined ? null : Number(x.offersCount) || 0, sme: Number(x.smeOffersCount) || 0, disq: Number(x.disqualifiedOffersCount) || 0,
    eu: yes(x.isEuFunded), eu_prog: txt(x.europeanProgram, 300), fw: yes(x.isFrameworkAgreement), period: num(x.contractPeriod),
    subc: x.hasSubcontractors === 'Да' ? txt([x.subcontractorName, x.subcontractorRegistryNumber, x.subcontractingPercent ? x.subcontractingPercent + '%' : ''].filter(Boolean).join(' · '), 400) : txt(x.hasSubcontractors, 10),
    ted: txt(x.linkToOjEu, 300)
  };
  c.members = grp ? names.map((n, i) => ({ eik: eiks[i] || '', name: n })).filter(m => m.eik) : [];
  return c;
}

export function mapAnnex(x, day) {
  const before = num(x.lastContractValue), after = num(x.currentContractValue), cur = txt(x.contractCurrency, 5);
  const unp = txt(x.uniqueProcurementNumber, 30), cno = txt(x.contractNumber, 60);
  if (!unp) return null;
  return {
    id: 'a:' + (x.noticeId || '') + ':' + cno + ':' + txt(x.lotIdentifier, 30), day, notice_id: x.noticeId || null, pub: txt(x.publicationDate, 19), unp, cno, lot: txt(x.lotIdentifier, 30),
    cdate: bgDate(x.contractDate), subject: txt(x.contractSubject || x.tenderName, 1000), buyer_eik: eik(x.buyerRegistryNumber), buyer: txt(x.buyerName, 400),
    sup_eik: eik(String(x.supplierRegisterNumber || '').split(';')[0]), sup: txt(x.supplierName, 600), before, after, diff: num(x.contractValueDifference), cur,
    after_eur: eurOf(after, cur), pct: before && after !== null ? Math.round((after - before) / before * 1000) / 10 : null,
    reason: txt(x.changeReason, 300), reason_desc: txt(x.changeReasonDescription, 3000), descr: txt(x.changeDescription, 3000)
  };
}

export function mapTender(x, day) {
  if (x.isLot === 'Да' || !x.submissionDeadline) return null; // само основните обявления, с краен срок за оферти
  const est = num(x.estimatedValue), cur = txt(x.currency, 5);
  return {
    id: 't:' + (x.noticeId || '') + ':' + txt(x.uniqueProcurementNumber, 30), day, pub: txt(x.publicationDate, 19), unp: txt(x.uniqueProcurementNumber, 30), tender_id: x.tenderId || null,
    subject: txt(x.subject, 1500), cpv: txt(x.mainCpvCode, 12), cpv_desc: txt(x.mainCpvDescription, 300), kind: txt(x.typeOfContract, 40), proc: txt(x.procedureType, 200),
    buyer_eik: eik(x.buyerRegistryNumber), buyer: txt(x.buyerName, 400), est, cur, eur: eurOf(est, cur), deadline: txt(x.submissionDeadline, 19),
    lots: Number(x.lotsCount) || 0, eu: yes(x.isEuFunded), fw: yes(x.isFrameworkAgreement), nuts: txt(x.executionPlaceNuts, 60),
    url: txt(x.procurementDocumentsUrl, 300), green: yes(x.isGreenProcurement), social: yes(x.isSocialProcurement), cancelled: yes(x.isCancelled)
  };
}

const C_COLS = ['id', 'day', 'unp', 'tender_id', 'notice_id', 'pub', 'cdate', 'cno', 'lot', 'subject', 'tender', 'cpv', 'cpv_desc', 'kind', 'proc', 'basis', 'award', 'buyer_eik', 'buyer',
  'buyer_type', 'buyer_act', 'sup_key', 'sup_eik', 'sup', 'sup_size', 'sup_nuts', 'grp', 'value', 'cur', 'eur', 'est', 'est_cur', 'offers', 'sme', 'disq', 'eu', 'eu_prog', 'fw', 'period', 'subc', 'ted'];
const A_COLS = ['id', 'day', 'notice_id', 'pub', 'unp', 'cno', 'lot', 'cdate', 'subject', 'buyer_eik', 'buyer', 'sup_eik', 'sup', 'before', 'after', 'diff', 'cur', 'after_eur', 'pct', 'reason', 'reason_desc', 'descr'];
const T_COLS = ['id', 'day', 'pub', 'unp', 'tender_id', 'subject', 'cpv', 'cpv_desc', 'kind', 'proc', 'buyer_eik', 'buyer', 'est', 'cur', 'eur', 'deadline', 'lots', 'eu', 'fw', 'nuts', 'url', 'green', 'social', 'cancelled'];
const ins = (table, cols, tail) => `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ${tail}`;
const vals = (o, cols) => cols.map(k => (o[k] === undefined ? null : o[k]));

/*
 * Зареждане на един ден в една транзакция (db.batch): договорите, членовете на обединенията, анексите, поръчките и класациите.
 * Класациите се добавят само от новите редове (rowid след запомнения в days), затова повторното зареждане не ги удвоява.
 */
export async function loadDay(app, day, data) {
  const db = dbOf(app);
  const contracts = (data.contracts || []).map(x => mapContract(x, day)).filter(Boolean);
  const annexes = (data.annexes || []).map(x => mapAnnex(x, day)).filter(Boolean);
  const tenders = (data.tenders || []).map(x => mapTender(x, day)).filter(Boolean);
  const after = '(SELECT c0 FROM days WHERE day = ?)', afterA = '(SELECT a0 FROM days WHERE day = ?)';
  const st = [
    db.prepare(`INSERT INTO days (day, status, at, c0, a0) VALUES (?, 'loading', ?, (SELECT coalesce(max(rowid), 0) FROM contracts), (SELECT coalesce(max(rowid), 0) FROM annexes))
      ON CONFLICT(day) DO UPDATE SET status = 'loading', at = excluded.at, c0 = excluded.c0, a0 = excluded.a0`).bind(day, stamp())
  ];
  const cIns = ins('contracts', C_COLS, 'ON CONFLICT(id) DO NOTHING');
  contracts.forEach(c => {
    st.push(db.prepare(cIns).bind(...vals(c, C_COLS)));
    c.members.forEach(m => st.push(db.prepare('INSERT OR IGNORE INTO members (eik, cid, name) VALUES (?, ?, ?)').bind(m.eik, c.id, m.name)));
  });
  const aIns = ins('annexes', A_COLS, 'ON CONFLICT(id) DO NOTHING');
  annexes.forEach(a => st.push(db.prepare(aIns).bind(...vals(a, A_COLS))));
  const tIns = ins('tenders', T_COLS, 'ON CONFLICT(id) DO UPDATE SET deadline = excluded.deadline, cancelled = excluded.cancelled');
  tenders.forEach(t => st.push(db.prepare(tIns).bind(...vals(t, T_COLS))));
  // класациите – само от новите договори
  st.push(db.prepare(`INSERT INTO agg_buyer (eik, name, n, eur, one, last)
    SELECT buyer_eik, max(buyer), count(*), coalesce(sum(eur), 0), sum(offers = 1), max(cdate) FROM contracts WHERE rowid > ${after} AND buyer_eik <> '' GROUP BY buyer_eik
    ON CONFLICT(eik) DO UPDATE SET name = excluded.name, n = n + excluded.n, eur = eur + excluded.eur, one = one + excluded.one, last = max(coalesce(last, ''), coalesce(excluded.last, ''))`).bind(day));
  st.push(db.prepare(`INSERT INTO agg_sup (key, eik, name, n, eur, one, last)
    SELECT sup_key, max(sup_eik), max(sup), count(*), coalesce(sum(eur), 0), sum(offers = 1), max(cdate) FROM contracts WHERE rowid > ${after} GROUP BY sup_key
    ON CONFLICT(key) DO UPDATE SET name = excluded.name, n = n + excluded.n, eur = eur + excluded.eur, one = one + excluded.one, last = max(coalesce(last, ''), coalesce(excluded.last, ''))`).bind(day));
  st.push(db.prepare(`INSERT INTO agg_year (y, n, eur, one, known, direct, eu)
    SELECT substr(coalesce(cdate, pub), 1, 4), count(*), coalesce(sum(eur), 0), sum(offers = 1), sum(offers > 0), sum(${DIRECT_SQL}), sum(eu) FROM contracts WHERE rowid > ${after} GROUP BY 1
    ON CONFLICT(y) DO UPDATE SET n = n + excluded.n, eur = eur + excluded.eur, one = one + excluded.one, known = known + excluded.known, direct = direct + excluded.direct, eu = eu + excluded.eu`).bind(day));
  // анексите към договорите: брой и обща промяна спрямо първоначалната стойност (чл. 116 ЗОП) – и за договори, заредени след анекса
  st.push(db.prepare(`UPDATE contracts SET
      ann = (SELECT count(*) FROM annexes a WHERE a.unp = contracts.unp AND a.cno = contracts.cno),
      ann_pct = CASE WHEN eur > 0 THEN round(100.0 * ((SELECT a.after_eur FROM annexes a WHERE a.unp = contracts.unp AND a.cno = contracts.cno AND a.after_eur IS NOT NULL ORDER BY a.pub DESC LIMIT 1) - eur) / eur, 1) END
    WHERE (rowid > ${after} AND EXISTS (SELECT 1 FROM annexes a WHERE a.unp = contracts.unp AND a.cno = contracts.cno))
       OR (unp, cno) IN (SELECT unp, cno FROM annexes WHERE rowid > ${afterA})`).bind(day, day));
  st.push(db.prepare(`UPDATE days SET status = 'ok', contracts = ?, annexes = ?, tenders = ? WHERE day = ?`).bind(contracts.length, annexes.length, tenders.length, day));
  const res = await db.batch(st);
  const writes = res.reduce((a, r) => a + ((r && r.meta && r.meta.rows_written) || 0), 0);
  await db.prepare('UPDATE days SET writes = ? WHERE day = ?').bind(writes, day).run();
  return { day, contracts: contracts.length, annexes: annexes.length, tenders: tenders.length, writes };
}

/* ---------- изтегляне от ЦАИС ЕОП ---------- */

const KINDS = [['contracts', /за договори/], ['annexes', /за анекси/], ['tenders', /за поръчки/]];

export async function fetchDay(app, day, withTenders) {
  const f = app.env.__eop || fetch, quick = app.env.__eop ? [] : undefined;
  const r = await f(BUCKET + day + '/', { headers: { 'User-Agent': UA } });
  if (r.status === 404 || r.status === 403) return null; // денят не е публикуван
  if (!r.ok) fail('external', 'ЦАИС ЕОП не отговаря в момента (код ' + r.status + ').');
  const xml = await r.text();
  const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1].replace(/&amp;/g, '&'));
  const out = {};
  for (const [k, re] of KINDS) {
    if (k === 'tenders' && !withTenders) continue;
    const key = keys.find(x => re.test(x) && /\.json$/i.test(x) && !/OCDS/i.test(x));
    if (!key) { out[k] = []; continue; }
    const res = await fetchRetry(f, BUCKET + day + '/' + encodeURIComponent(key), { headers: { 'User-Agent': UA } }, 'ЦАИС ЕОП', quick);
    const j = await res.json();
    out[k] = Array.isArray(j) ? j : [];
  }
  return out;
}

/* ---------- автоматично зареждане ---------- */

const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const sofiaDay = now => new Date(now).toLocaleDateString('en-CA', { timeZone: 'Europe/Sofia' });
const budgetKey = now => 'eop:w:' + new Date(now).toISOString().slice(0, 10);
const dailyLimit = app => Number(app.env.EOP_DAILY_WRITES) || 60000;

async function state(app) { try { return JSON.parse((await app.kv.get('eop:state')) || '{}'); } catch (_) { return {}; } }

/*
 * На всяко пускане: новият ден (щом е публикуван), иначе един ден от историята назад – ако дневният лимит на записите позволява.
 * Денят се публикува на следващата сутрин; липсващ стар ден се отбелязва и се прескача.
 */
export async function procTick(app, now = Date.now(), opts = {}) {
  if (!procOn(app)) return { off: true };
  await ensureSchema(app);
  const st = await state(app), today = sofiaDay(now), yest = addDays(today, -1);
  const used = Number(await app.kv.get(budgetKey(now))) || 0;
  const out = { used };
  const save = async () => app.kv.put('eop:state', JSON.stringify(st));
  const spend = async w => { out.used += w; await app.kv.put(budgetKey(now), String(out.used), { expirationTtl: 3 * 86400 }); };
  // напред: от последния зареден до вчера
  const fwd = st.hi ? addDays(st.hi, 1) : yest;
  if (fwd <= yest) {
    const data = await fetchDay(app, fwd, true);
    if (data) {
      const r = await loadDay(app, fwd, data);
      await spend(r.writes);
      st.hi = fwd; if (!st.lo) st.lo = fwd;
      await save();
      out.forward = r;
      if (!opts.noNotify) out.notified = await notifyWatches(app, fwd).catch(e => ({ error: e.message }));
      await dbOf(app).prepare("DELETE FROM tenders WHERE deadline < ?").bind(addDays(today, -30)).run();
      return out;
    }
    if (fwd < addDays(today, -3)) { st.hi = fwd; if (!st.lo) st.lo = fwd; await save(); out.skipped = fwd; return out; }
  }
  // назад: историята, в рамките на дневния лимит
  if (!st.lo || st.lo <= START_DAY) return Object.assign(out, { done: !!st.lo });
  if (out.used >= dailyLimit(app)) return Object.assign(out, { budget: true });
  const back = addDays(st.lo, -1);
  const data = await fetchDay(app, back, false);
  if (data) { const r = await loadDay(app, back, data); await spend(r.writes); out.back = r; } else out.backMissing = back;
  st.lo = back;
  await save();
  return out;
}

/* ---------- следене ---------- */

async function notifyWatches(app, day) {
  const db = dbOf(app);
  const rows = await all(db, `
    SELECT w.id, w.user, w.label, 'Договор' AS what, c.id AS ref, c.subject, c.buyer, c.sup, c.eur, c.cdate AS date FROM contracts c
      JOIN watches w ON (w.kind = 'eik' AND (w.key = c.buyer_eik OR w.key = c.sup_eik)) OR (w.kind = 'unp' AND w.key = c.unp)
      WHERE c.rowid > (SELECT c0 FROM days WHERE day = ?1)
    UNION ALL
    SELECT w.id, w.user, w.label, 'Анекс', a.id, a.subject, a.buyer, a.sup, a.after_eur, a.pub FROM annexes a
      JOIN watches w ON (w.kind = 'eik' AND (w.key = a.buyer_eik OR w.key = a.sup_eik)) OR (w.kind = 'unp' AND w.key = a.unp)
      WHERE a.rowid > (SELECT a0 FROM days WHERE day = ?1)
    UNION ALL
    SELECT w.id, w.user, w.label, 'Обявена поръчка', t.id, t.subject, t.buyer, '', t.eur, t.deadline FROM tenders t
      JOIN watches w ON w.kind = 'eik' AND w.key = t.buyer_eik WHERE t.day = ?1
    LIMIT 300`, day);
  if (!rows.length) return { sent: 0 };
  const byUser = new Map();
  rows.forEach(r => { if (!byUser.has(r.user)) byUser.set(r.user, []); byUser.get(r.user).push(r); });
  const users = await app.store.list('users');
  let sent = 0;
  for (const [user, list] of [...byUser].slice(0, 8)) {
    const u = users.find(x => x.username === user && x.active === 'Да');
    if (!u || !u.email) continue;
    const lines = list.slice(0, 40).map(r => '- ' + r.what + ' (' + r.label + '): ' + String(r.subject || '').slice(0, 140) + (r.eur ? ' – ' + money(r.eur) : '') + (r.what === 'Обявена поръчка' ? ', оферти до ' + String(r.date || '').slice(0, 10) : ''));
    await mail(app, u.email, app.cfg.appName + ' – обществени поръчки: нови записи за ' + day.split('-').reverse().join('.'),
      'Нови записи в ЦАИС ЕОП по това, което следите:\n\n' + lines.join('\n') + (list.length > 40 ? '\n- … и още ' + (list.length - 40) : '') + '\n\n' + app.cfg.appUrl + '#/procurement?tab=watch');
    sent++;
  }
  await db.prepare('UPDATE watches SET last = ? WHERE id IN (' + [...new Set(rows.map(r => r.id))].slice(0, 90).map(() => '?').join(',') + ')').bind(day, ...[...new Set(rows.map(r => r.id))].slice(0, 90)).run();
  return { sent, rows: rows.length };
}

const money = n => (Math.round(n * 100) / 100).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

/* ---------- справки ---------- */

const LIST_COLS = 'id, unp, cno, cdate, subject, cpv, kind, proc, buyer_eik, buyer, sup_key, sup_eik, sup, grp, eur, value, cur, offers, eu, ann, ann_pct';
const PROC_GROUPS = {
  open: "(proc IN ('Открита процедура', 'Публично състезание'))",
  collect: "(instr(proc, 'Събиране на оферти') = 1 OR instr(proc, 'Покана до определени лица') = 1)",
  direct: DIRECT_SQL,
  other: `(NOT ${DIRECT_SQL} AND proc NOT IN ('Открита процедура', 'Публично състезание') AND NOT instr(proc, 'Събиране на оферти') = 1 AND NOT instr(proc, 'Покана до определени лица') = 1)`
};
/* думите от търсенето → заявка за пълнотекстовото търсене: всяка дума с „*“ (начало на дума) */
export const ftsQuery = q => (String(q || '').match(/[\p{L}\p{N}]{2,}/gu) || []).slice(0, 8).map(w => '"' + w + '"*').join(' ');

async function ensure(app) { await ensureSchema(app); return dbOf(app); }
const yearOk = y => /^20\d{2}$/.test(String(y || ''));

export async function procOverview(d, ctx, app) {
  const db = await ensure(app), today = sofiaDay(Date.now());
  const [years, buyers, sups, big, open, days, watches] = await db.batch([
    db.prepare('SELECT y, n, eur, one, known, direct, eu FROM agg_year ORDER BY y'),
    db.prepare('SELECT eik, name, n, eur, one FROM agg_buyer ORDER BY eur DESC LIMIT 10'),
    db.prepare('SELECT key, eik, name, n, eur, one FROM agg_sup ORDER BY eur DESC LIMIT 10'),
    db.prepare('SELECT count(*) AS n FROM contracts WHERE ann_pct > 50'),
    db.prepare('SELECT count(*) AS n FROM tenders WHERE deadline >= ? AND cancelled = 0').bind(today),
    db.prepare("SELECT count(*) AS n, min(day) AS lo, max(day) AS hi, sum(contracts) AS c FROM days WHERE status = 'ok'"),
    db.prepare('SELECT count(*) AS n FROM watches WHERE user = ?').bind(ctx.username)
  ]).then(r => r.map(x => x.results || []));
  return { years, buyers, suppliers: sups, annexBig: big[0].n, openTenders: open[0].n, data: days[0], watches: watches[0].n, start: START_DAY };
}

export async function procContracts(d, ctx, app) {
  const db = await ensure(app);
  const where = [], args = [];
  const q = line(d.q, 200), digits = q.replace(/\D/g, '');
  if (/^\d{5}-\d{4}-\d{4}$/.test(q)) { where.push('unp = ?'); args.push(q); }
  else if (q && /^\d{9}(\d{4})?$/.test(digits) && digits.length === q.replace(/\s/g, '').length) { where.push('(buyer_eik = ? OR sup_eik = ? OR id IN (SELECT cid FROM members WHERE eik = ?))'); args.push(digits, digits, digits); }
  else if (q) { const m = ftsQuery(q); if (!m) fail('value', 'Въведете поне 2 букви или цифри.'); where.push('rowid IN (SELECT rowid FROM c_fts WHERE c_fts MATCH ?)'); args.push(m); }
  const e = str(d.eik, 20).replace(/\D/g, '');
  if (e) {
    if (d.role === 'buyer') { where.push('buyer_eik = ?'); args.push(e); }
    else if (d.role === 'supplier') { where.push('(sup_eik = ? OR id IN (SELECT cid FROM members WHERE eik = ?))'); args.push(e, e); }
    else { where.push('(buyer_eik = ? OR sup_eik = ? OR id IN (SELECT cid FROM members WHERE eik = ?))'); args.push(e, e, e); }
  }
  if (d.key) { where.push('sup_key = ?'); args.push(line(d.key, 300)); }
  if (yearOk(d.year)) { where.push('cdate >= ? AND cdate < ?'); args.push(d.year + '-01-01', (Number(d.year) + 1) + '-01-01'); }
  if (PROC_GROUPS[d.proc]) where.push(PROC_GROUPS[d.proc]);
  if (/^\d{2}$/.test(String(d.cpv || ''))) { where.push('cpv LIKE ?'); args.push(d.cpv + '%'); }
  if (['Доставки', 'Услуги', 'Строителство'].includes(d.kind)) { where.push('kind = ?'); args.push(d.kind); }
  if (d.eu) where.push('eu = 1');
  if (d.one) where.push('offers = 1');
  if (d.annex) where.push('ann_pct > 50');
  if (d.signals) where.push(`(offers = 1 OR ann_pct > 50 OR ${DIRECT_SQL})`);
  const narrow = !!(q || e || d.key);
  const order = d.sort === 'value' && narrow ? 'eur DESC' : 'cdate DESC';
  const csv = !!d.csv, limit = csv ? 2000 : PAGE + 1, page = Math.max(0, Math.min(200, Number(d.page) || 0));
  const sql = `SELECT ${LIST_COLS} FROM contracts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ${limit} OFFSET ${csv ? 0 : page * PAGE}`;
  const rows = await all(db, sql, ...args);
  let total = null;
  if (narrow && !csv) {
    const t = await db.prepare(`SELECT count(*) AS n, sum(eur) AS eur FROM contracts ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).bind(...args).first();
    total = { n: t.n, eur: t.eur || 0 };
  }
  return { rows: rows.slice(0, csv ? limit : PAGE), more: !csv && rows.length > PAGE, page, total };
}

export async function procContract(d, ctx, app) {
  const db = await ensure(app), id = line(d.id, 600);
  const c = await db.prepare('SELECT * FROM contracts WHERE id = ?').bind(id).first();
  if (!c) fail('notfound', 'Договорът не е намерен.');
  const [annexes, members, siblings] = await db.batch([
    db.prepare('SELECT * FROM annexes WHERE unp = ? AND cno = ? ORDER BY pub').bind(c.unp, c.cno),
    db.prepare('SELECT eik, name FROM members WHERE cid = ?').bind(id),
    db.prepare(`SELECT ${LIST_COLS} FROM contracts WHERE unp = ? AND id <> ? ORDER BY lot LIMIT 30`).bind(c.unp, id)
  ]).then(r => r.map(x => x.results || []));
  return { contract: c, annexes, members, siblings, links: await zdoiLinks(app, ctx, c.buyer_eik) };
}

/* връзка с ЗДОИ4You: възложителят в адресатите и преписките до него, които потребителят вижда */
async function zdoiLinks(app, ctx, buyerEik) {
  if (!buyerEik) return { addressee: null, requests: [] };
  const { reqScope } = await import('./requests.js');
  const [addrs, reqs, see] = await Promise.all([app.store.list('addressees'), app.store.list('requests'), reqScope(app, ctx)]);
  const a = addrs.find(x => String(x.eik || '').replace(/\D/g, '') === buyerEik);
  const requests = reqs.filter(r => see(r) && String(r.entity || '').includes('"' + buyerEik + '"')).map(r => ({ regNo: r.regNo, title: r.title, status: r.status })).reverse().slice(0, 20);
  return { addressee: a ? { id: a._id, name: a.name, email: a.email || '', address: a.address || '', regBasis: a.regBasis || '', oblast: a.oblast || '' } : null, requests };
}

export async function procBuyer(d, ctx, app) {
  const db = await ensure(app), e = str(d.eik, 20).replace(/\D/g, ''), today = sofiaDay(Date.now());
  if (!e) fail('value', 'Липсва ЕИК.');
  const [agg, sups, years, list, tenders] = await db.batch([
    db.prepare('SELECT * FROM agg_buyer WHERE eik = ?').bind(e),
    db.prepare('SELECT sup_key AS key, max(sup_eik) AS eik, max(sup) AS name, count(*) AS n, coalesce(sum(eur), 0) AS eur FROM contracts WHERE buyer_eik = ? GROUP BY sup_key ORDER BY eur DESC LIMIT 12').bind(e),
    db.prepare("SELECT substr(cdate, 1, 4) AS y, count(*) AS n, coalesce(sum(eur), 0) AS eur, sum(offers = 1) AS one FROM contracts WHERE buyer_eik = ? AND cdate IS NOT NULL GROUP BY y ORDER BY y").bind(e),
    db.prepare(`SELECT ${LIST_COLS} FROM contracts WHERE buyer_eik = ? ORDER BY cdate DESC LIMIT 100`).bind(e),
    db.prepare('SELECT * FROM tenders WHERE buyer_eik = ? AND deadline >= ? ORDER BY deadline LIMIT 30').bind(e, today)
  ]).then(r => r.map(x => x.results || []));
  const name = (agg[0] && agg[0].name) || (list[0] && list[0].buyer) || '';
  if (!name) fail('notfound', 'Няма договори на този възложител в заредените данни.');
  return { eik: e, name, agg: agg[0] || null, suppliers: sups, years, contracts: list, tenders, links: await zdoiLinks(app, ctx, e) };
}

export async function procSupplier(d, ctx, app) {
  const db = await ensure(app), e = str(d.eik, 20).replace(/\D/g, ''), key = line(d.key, 300);
  if (!e && !key) fail('value', 'Липсва ЕИК.');
  const cond = e ? '(sup_eik = ?1 OR id IN (SELECT cid FROM members WHERE eik = ?1))' : 'sup_key = ?1', arg = e || key;
  const [tot, buyers, years, list] = await db.batch([
    db.prepare(`SELECT count(*) AS n, coalesce(sum(eur), 0) AS eur, sum(offers = 1) AS one, sum(grp) AS grp, count(DISTINCT buyer_eik) AS buyers, max(sup) AS name FROM contracts WHERE ${cond}`).bind(arg),
    db.prepare(`SELECT buyer_eik AS eik, max(buyer) AS name, count(*) AS n, coalesce(sum(eur), 0) AS eur FROM contracts WHERE ${cond} GROUP BY buyer_eik ORDER BY eur DESC LIMIT 12`).bind(arg),
    db.prepare(`SELECT substr(cdate, 1, 4) AS y, count(*) AS n, coalesce(sum(eur), 0) AS eur FROM contracts WHERE ${cond} AND cdate IS NOT NULL GROUP BY y ORDER BY y`).bind(arg),
    db.prepare(`SELECT ${LIST_COLS} FROM contracts WHERE ${cond} ORDER BY cdate DESC LIMIT 100`).bind(arg)
  ]).then(r => r.map(x => x.results || []));
  if (!tot[0] || !tot[0].n) fail('notfound', 'Няма договори на този изпълнител в заредените данни.');
  const single = list.find(c => !c.grp);
  return { eik: e, key, name: single ? single.sup : tot[0].name, totals: tot[0], buyers, years, contracts: list };
}

export async function procTenders(d, ctx, app) {
  const db = await ensure(app), today = sofiaDay(Date.now());
  const where = ['deadline >= ?', 'cancelled = 0'], args = [today];
  const q = line(d.q, 100);
  if (q) { where.push('(instr(subject, ?) > 0 OR instr(buyer, ?) > 0)'); args.push(q.slice(0, 80), q.slice(0, 80)); }
  if (/^\d{2}$/.test(String(d.cpv || ''))) { where.push('cpv LIKE ?'); args.push(d.cpv + '%'); }
  if (['Доставки', 'Услуги', 'Строителство'].includes(d.kind)) { where.push('kind = ?'); args.push(d.kind); }
  if (d.eu) where.push('eu = 1');
  if (d.green) where.push('(green = 1 OR social = 1)');
  const page = Math.max(0, Math.min(100, Number(d.page) || 0));
  const rows = await all(db, `SELECT * FROM tenders WHERE ${where.join(' AND ')} ORDER BY deadline LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`, ...args);
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE, page };
}

/* ---------- следени ---------- */

export async function procWatches(d, ctx, app) {
  const db = await ensure(app);
  return { watches: await all(db, 'SELECT id, kind, key, label, at, last FROM watches WHERE user = ? ORDER BY at DESC', ctx.username) };
}

export async function procWatch(d, ctx, app) {
  const db = await ensure(app);
  const kind = d.kind === 'unp' ? 'unp' : 'eik';
  const key = kind === 'unp' ? line(d.key, 30) : str(d.key, 20).replace(/\D/g, '');
  if (kind === 'unp' ? !/^\d{5}-\d{4}-\d{4}$/.test(key) : !/^\d{9}(\d{4})?$/.test(key)) fail('value', kind === 'unp' ? 'Невалиден УНП.' : 'Невалиден ЕИК.');
  if (d.on === false) { await db.prepare('DELETE FROM watches WHERE user = ? AND kind = ? AND key = ?').bind(ctx.username, kind, key).run(); return { on: false }; }
  const n = await db.prepare('SELECT count(*) AS n FROM watches WHERE user = ?').bind(ctx.username).first();
  if (n.n >= 100) fail('value', 'Следите вече 100 записа – спрете някой от тях.');
  await db.prepare('INSERT INTO watches (user, kind, key, label, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user, kind, key) DO UPDATE SET label = excluded.label')
    .bind(ctx.username, kind, key, line(d.label, 200) || key, stamp()).run();
  return { on: true };
}

/* ---------- данни (администратор) ---------- */

export async function procStatus(d, ctx, app) {
  if (!procOn(app)) return { off: true };
  const db = await ensure(app), now = Date.now();
  const [days, recent, tables] = await db.batch([
    db.prepare("SELECT count(*) AS n, min(day) AS lo, max(day) AS hi, sum(contracts) AS c, sum(annexes) AS a, sum(writes) AS w FROM days WHERE status = 'ok'"),
    db.prepare('SELECT day, status, at, contracts, annexes, tenders, writes FROM days ORDER BY at DESC LIMIT 12'),
    db.prepare('SELECT (SELECT count(*) FROM tenders) AS tenders, (SELECT count(*) FROM watches) AS watches')
  ]).then(r => r.map(x => x.results || []));
  return { state: await state(app), used: Number(await app.kv.get(budgetKey(now))) || 0, limit: dailyLimit(app), days: days[0], recent, tables: tables[0], start: START_DAY };
}

/* ръчно: зарежда следващия ден (или посочения), без да чака автоматичната задача */
export async function procLoad(d, ctx, app) {
  if (!procOn(app)) fail('external', 'Базата за обществените поръчки не е свързана.');
  const day = str(d.day, 10);
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < START_DAY) fail('value', 'Невалидна дата.');
    await ensureSchema(app);
    const data = await fetchDay(app, day, day >= addDays(sofiaDay(Date.now()), -90));
    if (!data) fail('notfound', 'ЦАИС ЕОП няма публикувани данни за ' + day.split('-').reverse().join('.') + '.');
    return loadDay(app, day, data);
  }
  return procTick(app, Date.now(), { noNotify: true });
}

/* ---------- за „Проверки в регистрите“ ---------- */

/* обществените поръчки на организация: като възложител, като изпълнител и в обединения */
export async function procForEik(app, e) {
  if (!procOn(app) || !e) return null;
  try {
    const db = await ensure(app);
    const [buyer, sup, grp, recent] = await db.batch([
      db.prepare('SELECT n, eur, one, last FROM agg_buyer WHERE eik = ?').bind(e),
      db.prepare('SELECT count(*) AS n, coalesce(sum(eur), 0) AS eur, sum(offers = 1) AS one, max(cdate) AS last FROM contracts WHERE sup_eik = ?').bind(e),
      db.prepare('SELECT count(*) AS n, coalesce(sum(c.eur), 0) AS eur FROM members m JOIN contracts c ON c.id = m.cid WHERE m.eik = ?').bind(e),
      db.prepare(`SELECT ${LIST_COLS}, CASE WHEN buyer_eik = ?1 THEN 'buyer' ELSE 'supplier' END AS role FROM contracts
        WHERE buyer_eik = ?1 OR sup_eik = ?1 OR id IN (SELECT cid FROM members WHERE eik = ?1) ORDER BY cdate DESC LIMIT 8`).bind(e)
    ]).then(r => r.map(x => x.results || []));
    const b = buyer[0] || { n: 0, eur: 0, one: 0 };
    return { buyer: b, supplier: sup[0], group: grp[0], recent, any: !!(b.n || sup[0].n || grp[0].n) };
  } catch (err) { return { error: err.message }; }
}

/* за много организации наведнъж (участията на физическо лице): спечелени договори по ЕИК */
export async function procForEiks(app, eiks) {
  const list = [...new Set(eiks.map(x => String(x || '').replace(/\D/g, '')).filter(x => /^\d{9}(\d{4})?$/.test(x)))].slice(0, 90);
  if (!procOn(app) || !list.length) return {};
  try {
    const db = await ensure(app), q = list.map(() => '?').join(',');
    const [sup, grp, buy] = await db.batch([
      db.prepare(`SELECT sup_eik AS eik, count(*) AS n, coalesce(sum(eur), 0) AS eur FROM contracts WHERE sup_eik IN (${q}) GROUP BY sup_eik`).bind(...list),
      db.prepare(`SELECT m.eik, count(*) AS n, coalesce(sum(c.eur), 0) AS eur FROM members m JOIN contracts c ON c.id = m.cid WHERE m.eik IN (${q}) GROUP BY m.eik`).bind(...list),
      db.prepare(`SELECT eik, n, eur FROM agg_buyer WHERE eik IN (${q})`).bind(...list)
    ]).then(r => r.map(x => x.results || []));
    const out = {};
    const add = (rows, k) => rows.forEach(r => { out[r.eik] = out[r.eik] || { won: 0, wonEur: 0, group: 0, groupEur: 0, bought: 0, boughtEur: 0 }; out[r.eik][k] += r.n; out[r.eik][k + 'Eur'] += r.eur; });
    add(sup, 'won'); add(grp, 'group'); add(buy, 'bought');
    return out;
  } catch (err) { return { error: err.message }; }
}
