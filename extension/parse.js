/*
 * Разчитане на страниците на ЕПЕП. Порталът няма публично API: списъците му са „GridView“ с адрес, данни и
 * шаблон, описани в самата страница. Адресите и полетата се вземат оттам, затова промяна в списъците на портала
 * обикновено не изисква промяна тук. Само чисти функции върху текст – проверяват се в tests/epep.test.js.
 */
(root => {
  const GUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—', bdquo: '„', ldquo: '“' };
  const decode = s => String(s).replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : NAMED[name.toLowerCase()] || m);
  const escape = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const text = html => decode(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* текстът от отварящата скоба до съответната затваряща, без да се броят скоби в низове */
  function block(s, from) {
    let depth = 0, q = '';
    for (let i = from; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'" || c === '`') q = c;
      else if (c === '{' || c === '(' || c === '[') depth++;
      else if ((c === '}' || c === ')' || c === ']') && --depth === 0) return s.slice(from, i + 1);
    }
    return '';
  }

  const attr = (tag, name) => { const m = new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', 'i').exec(tag); return m ? decode(m[1]) : null; };

  /* стойността на поле от формата за търсене, каквато би я върнал $('#id').val() */
  function formValue(html, id, checked) {
    const m = new RegExp('<(input|select|textarea)\\b[^>]*\\bid="' + esc(id) + '"[^>]*>', 'i').exec(html);
    if (!m) return checked ? false : undefined;
    if (checked) return /\schecked\b/i.test(m[0]);
    if (m[1].toLowerCase() !== 'select') return attr(m[0], 'value') || '';
    if (/\smultiple\b/i.test(m[0])) return [];
    const opts = html.slice(m.index, html.indexOf('</select>', m.index)).match(/<option\b[^>]*>/gi) || [];
    const o = opts.find(x => /\sselected\b/i.test(x)) || opts[0];
    return o ? attr(o, 'value') || '' : null;
  }

  /* обект от страницата: { Ключ: $('#Поле').val(), друг: 'текст' } – изразите, които не се разпознават, се пропускат */
  function readObject(src, html) {
    const out = {};
    const re = /([A-Za-z_]\w*)\s*:\s*(?:\$\(\s*['"]#([\w-]+)['"]\s*\)\s*\.\s*(val\(\)|is\(\s*['"]:checked['"]\s*\)|prop\(\s*['"]checked['"]\s*\))|'([^']*)'|"([^"]*)"|(true|false|null)\b|(-?\d+(?:\.\d+)?)\b)/g;
    for (let m; (m = re.exec(src));) {
      const [, key, id, how, s1, s2, word, num] = m;
      const v = id ? formValue(html, id, !how.startsWith('val')) : s1 !== undefined ? s1 : s2 !== undefined ? s2 : word ? JSON.parse(word) : Number(num);
      if (v !== undefined) out[key] = v;
    }
    return out;
  }

  function template(html, sel) {
    if (!sel) return '';
    const m = new RegExp('<script\\b[^>]*\\bid="' + esc(sel.replace(/^#/, '')) + '"[^>]*>([\\s\\S]*?)</script>', 'i').exec(html);
    return m ? m[1] : '';
  }

  /* списъците в страницата: { container, url, data, template } */
  function grids(html) {
    const out = [];
    const re = /new\s+GridView\s*\(/g;
    for (let m; (m = re.exec(html));) {
      const src = block(html, m.index + m[0].length - 1);
      const prop = k => { const x = new RegExp('\\b' + k + '\\s*:\\s*([\'"`])(.*?)\\1').exec(src); return x ? x[2] : ''; };
      const url = prop('url');
      if (!/^\/[A-Za-z]/.test(url)) continue;
      let data = {};
      const r = /\breturn\s*(\{|[A-Za-z_]\w*)/.exec(src);
      if (r && r[1] === '{') data = readObject(block(src, r.index + r[0].length - 1), html);
      else if (r) {
        const v = new RegExp('\\b(?:let|var|const)\\s+' + r[1] + '\\s*=\\s*\\{').exec(html);
        if (v) data = readObject(block(html, v.index + v[0].length - 1), html);
      }
      out.push({ container: prop('container'), url, data, template: template(html, prop('template')) });
    }
    return out;
  }

  /* името на раздела, в който е списъкът: „Документи“, „Актове“… */
  function sectionName(html, container) {
    const at = html.indexOf('id="' + container.replace(/^#/, '') + '"');
    if (at < 0) return '';
    const ids = html.slice(0, at).match(/id="(case\w+)"/g);
    if (!ids) return '';
    const id = /"(\w+)"/.exec(ids[ids.length - 1])[1];
    const b = new RegExp('<button\\b[^>]*data-bs-target="#' + id + '"[^>]*>([\\s\\S]*?)</button>', 'i').exec(html);
    return b ? text(b[1]) || attr(b[0], 'aria-label') || '' : '';
  }

  const fmtDate = (v, fmt) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v || '');
    if (!m) return '';
    const day = m[3] + '.' + m[2] + '.' + m[1];
    return /H/i.test(fmt || '') && m[4] && m[4] + m[5] !== '0000' ? day + ' ' + m[4] + ':' + m[5] : day;
  };

  /* опростен Handlebars: полета, dateFormat, if/unless; вложените списъци (each) се пропускат */
  function render(tpl, row) {
    const get = p => p.trim().replace(/^this\./, '').split('.').reduce((o, k) => (o === null || o === undefined ? o : o[k]), row);
    let s = tpl.replace(/\{\{!(?:--[\s\S]*?--|[^}]*)\}\}/g, ''), before, date = '';
    do { before = s; s = s.replace(/\{\{#each\b[^}]*\}\}(?:(?!\{\{#each\b)[\s\S])*?\{\{\/each\}\}/g, ''); } while (s !== before);
    do {
      before = s;
      s = s.replace(/\{\{#(if|unless)\s+([^}]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/\1\}\}/g, (m, kind, cond, body) => {
        const [yes, no = ''] = body.split(/\{\{\s*else\s*\}\}/);
        const v = /^[\w.]+$/.test(cond.trim()) ? !!get(cond) : true;
        return v === (kind === 'if') ? yes : no;
      });
    } while (s !== before);
    s = s.replace(/\{\{dateFormat\s+([\w.]+)\s*(?:"([^"]*)"|'([^']*)')?[^}]*\}\}/g, (m, p, f1, f2) => {
      const v = get(p), out = fmtDate(v, f1 || f2);
      if (out && !date) date = String(v).slice(0, 10);
      return out;
    });
    s = s.replace(/\{\{\{?\s*([\w.]+)\s*\}?\}\}/g, (m, p) => { const v = get(p); return v === null || v === undefined || typeof v === 'object' ? '' : escape(v); });
    return { html: s.replace(/\{\{[^}]*\}\}/g, ''), date };
  }

  /* двойките етикет – стойност, с които порталът показва всичко */
  function pairs(html) {
    const out = [];
    const re = /class="[^"]*\blist__label\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div)>([\s\S]*?)(?=class="[^"]*\blist__label\b|$)/g;
    for (let m; (m = re.exec(html));) {
      const v = /class="[^"]*\blist__output\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/.exec(m[2]);
      const label = text(m[1]), value = v ? text(v[1]) : '';
      if (label && value) out.push([label, value]);
    }
    return out;
  }
  const pick = (list, re) => { const p = list.find(([k]) => re.test(k)); return p ? p[1] : ''; };

  /*
   * Отварянето на призовка или съобщение в ЕПЕП се смята за връчване и от него текат срокове. Такива записи
   * никога не се отварят оттук: четат се само в самия портал, по решение на потребителя.
   */
  const SERVES = /призовк|съобщени|уведомлени|обявлени|връчван|summon|notif|message/i;
  const SOURCES = /(?:Act|Doc|Hearing|Scan|File)\w*$/i;

  const sourceOf = url => url.split('?')[0].replace(/LoadData$/i, '').split('/').pop();
  const gridAllowed = g => SOURCES.test(sourceOf(g.url)) && !SERVES.test(g.url + ' ' + g.container);
  const typesIn = tpl => [...String(tpl).matchAll(/showDetails\(\s*(\d+)/g)].map(m => Number(m[1]));
  /* видовете записи, чието отваряне е връчване (по списъците с призовки в същата страница) */
  const servedTypes = list => new Set(list.filter(g => SERVES.test(g.url + ' ' + g.container)).flatMap(g => typesIn(g.template)));

  function item(g, row, section, blocked) {
    const r = render(g.template, row), fields = pairs(r.html);
    const open = new RegExp("showDetails\\(\\s*(\\d+)\\s*,\\s*['\"](" + GUID + ")['\"]").exec(r.html);
    const direct = files(r.html);
    const kind = pick(fields, /^(вид|тип|документ)/i), no = pick(fields, /номер|^№/i);
    const hearing = /hearing/i.test(g.url);
    const title = (hearing ? ['Заседание', kind && '– ' + kind.toLowerCase()] : [kind || (fields[0] || [])[1] || section, no && '№ ' + no]).filter(Boolean).join(' ');
    const type = open ? Number(open[1]) : 0;
    const serves = SERVES.test([section, title].concat(fields.filter(([k]) => /вид|тип|документ|описание|наименование/i.test(k)).map(f => f[1])).join(' ')) || blocked.has(type);
    return {
      key: open ? type + ':' + open[2].toLowerCase() : direct.length ? 'f:' + direct[0].id : '', type, gid: open ? open[2] : '', direct,
      section, title, date: r.date || '', hearing, canceled: !!row.isCanceled, serves,
      fields: fields.filter(([k, v]) => v !== kind && v !== no && !/^дата$/i.test(k)).slice(0, 5)
    };
  }

  /* файловете в прегледа на запис: /api/file/download/<guid> */
  function files(html) {
    const out = new Map(), path = new RegExp('/api/file/[\\w-]+/(' + GUID + ')', 'i');
    for (const m of String(html).matchAll(/<(a|button|li)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      const p = path.exec(m[2]) || path.exec(m[3]);
      if (!p) continue;
      const id = p[1].toLowerCase();
      const name = text((/class="[^"]*\blist__output\b[^"]*"[^>]*>([\s\S]*?)<\//.exec(m[3]) || [])[1] || m[3].replace(/<button[\s\S]*?<\/button>/gi, '')) || attr(m[2], 'title') || '';
      if (!out.get(id)) out.set(id, name);
    }
    for (const m of String(html).matchAll(new RegExp(path.source, 'gi'))) if (!out.has(m[1].toLowerCase())) out.set(m[1].toLowerCase(), '');
    return [...out].map(([id, name]) => ({ id, name: name || 'документ' }));
  }

  /* ред от списъка с дела */
  function caseRow(row, tpl) {
    if (!new RegExp('^' + GUID + '$').test(String(row.gid || ''))) return null;
    const href = /href="(\/[A-Za-z]+\/[A-Za-z]+\/)\{\{\s*gid\s*\}\}"/.exec(tpl || '');
    const t = v => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());
    return {
      gid: row.gid.toLowerCase(), path: (href ? href[1] : '/Case/CaseDetail/') + row.gid, court: t(row.courtName), kind: t(row.caseKindName), caseNo: t(row.regNumber), year: t(row.regYear),
      incoming: t(row.incommingNumber), formed: /^\d{4}-/.test(row.formationDate || '') ? row.formationDate.slice(0, 10) : '',
      left: t(row.sideLeft), right: t(row.sideRight), judge: t(row.judgeReporter), panel: t([row.departmentName, row.panelName].filter(Boolean).join(' '))
    };
  }

  root.EpepParse = { decode, text, block, formValue, readObject, grids, sectionName, render, pairs, pick, SERVES, gridAllowed, servedTypes, item, files, caseRow };
})(globalThis);
