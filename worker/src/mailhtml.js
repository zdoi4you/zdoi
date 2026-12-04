/*
 * Оформление на служебните имейли (известия до потребителите): същият текст, подреден в бланка на ЗДОИ4You.
 *   – абзаците се разделят с празен ред; връзките стават активни;
 *   – връзка към системата на отделен ред (или „Отворете: …“) става бутон;
 *   – „Код: 12345678“ се показва едро.
 * Таблична подредба и вградени стилове – за да изглежда еднакво в Outlook, Gmail и на телефон.
 */

const C = { bg: '#F2F6FB', card: '#FFFFFF', ink: '#0E1C33', muted: '#55657E', line: '#D8E2EF', accent: '#1274C4', link: '#0B5FA0', soft: '#E3F1FC' };
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* надпис на бутона според страницата */
function buttonLabel(url) {
  const h = String(url).split('#')[1] || '';
  if (/^\/(request|case)\//.test(h)) return 'Отвори преписката';
  if (/^\/court\//.test(h)) return 'Отвори делото';
  if (/^\/tickets?\b/.test(h)) return 'Отвори тикета';
  if (/^\/practice\b/.test(h)) return 'Отвори съдебната практика';
  if (/^\/activate\//.test(h)) return 'Задай парола';
  if (/^\/cases\b|^\/requests\b/.test(h)) return 'Отвори преписките';
  if (/^\/profile\b/.test(h)) return 'Отвори профила';
  return 'Отвори в системата';
}

const button = (url, label) =>
  `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 16px"><tr><td style="border-radius:8px;background:${C.accent}">` +
  `<a href="${esc(url)}" style="display:inline-block;padding:11px 22px;font:600 15px ${FONT};color:#FFFFFF;text-decoration:none;border-radius:8px">${esc(label)}</a></td></tr></table>`;

const linkify = s => esc(s).replace(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, u => `<a href="${u}" style="color:${C.link};word-break:break-all">${u}</a>`);

function block(par, appUrl) {
  const lines = par.split('\n');
  const t = par.trim();
  // връзка към системата сама на ред (по желание с „Отворете:“) → бутон
  const m = /^(?:[^\n:]{0,40}:\s*)?(https?:\/\/\S+)$/.exec(t);
  if (m && appUrl && m[1].startsWith(appUrl.replace(/\/$/, ''))) {
    const pre = t.slice(0, t.length - m[1].length).replace(/:\s*$/, '').trim();
    return (pre ? `<p style="margin:0 0 6px">${esc(pre)}:</p>` : '') + button(m[1], buttonLabel(m[1]));
  }
  // код за вход
  const code = /^Код:\s*(\d{6,8})$/.exec(lines[0].trim());
  if (code) {
    return `<div style="margin:4px 0 16px;padding:14px 18px;background:${C.soft};border-radius:10px;text-align:center;font:700 30px/1.2 Consolas,'Courier New',monospace;letter-spacing:6px;color:${C.ink}">${code[1]}</div>` +
      (lines.length > 1 ? `<p style="margin:0 0 14px">${lines.slice(1).map(linkify).join('<br>')}</p>` : '');
  }
  // списък: всички редове започват с „- “, „• “ или „* “
  if (lines.length > 1 && lines.every(l => /^\s*[-•*]\s+/.test(l))) {
    return `<ul style="margin:0 0 14px;padding-left:20px">${lines.map(l => `<li style="margin:0 0 4px">${linkify(l.replace(/^\s*[-•*]\s+/, ''))}</li>`).join('')}</ul>`;
  }
  return `<p style="margin:0 0 14px">${lines.map(linkify).join('<br>')}</p>`;
}

export function mailHtml({ subject, body, appUrl, appName, footer, support }) {
  let title = String(subject || '').replace(new RegExp('^' + String(appName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[–-]\\s*'), '') || appName;
  title = title.charAt(0).toUpperCase() + title.slice(1);
  const pars = String(body || '').replace(/\r\n/g, '\n').split(/\n\s*\n/).map(p => p.replace(/\s+$/, '')).filter(p => p.trim());
  const pre = esc(String(body || '').replace(/\s+/g, ' ').trim().slice(0, 110));
  const base = String(appUrl || '').replace(/\/$/, '');
  const logo = base ? `<img src="${esc(base)}/assets/apple-touch-icon.png" width="40" height="40" alt="ЗДОИ4You" style="display:block;border:0;border-radius:8px">` : '';
  return `<!DOCTYPE html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>` +
    `<body style="margin:0;padding:0;background:${C.bg}">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${pre}</div>` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${C.bg}"><tr><td align="center" style="padding:24px 12px">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px">` +
    // глава
    `<tr><td style="padding:0 4px 12px"><table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>` +
    (logo ? `<td style="padding-right:10px;vertical-align:middle">${base ? `<a href="${esc(base)}/">${logo}</a>` : logo}</td>` : '') +
    `<td style="vertical-align:middle;font:700 16px ${FONT};color:${C.ink}">ADM <span style="color:${C.accent}">ЗДОИ4You</span>` +
    `<div style="font:400 12px ${FONT};color:${C.muted}">Достъп до обществена информация</div></td></tr></table></td></tr>` +
    // съдържание
    `<tr><td style="background:${C.card};border:1px solid ${C.line};border-top:4px solid ${C.accent};border-radius:12px;padding:24px 26px;font:15px/1.55 ${FONT};color:${C.ink}">` +
    `<h1 style="margin:0 0 16px;font:700 19px/1.3 ${FONT};color:${C.ink}">${esc(title)}</h1>` +
    pars.map(p => block(p, base)).join('') +
    `</td></tr>` +
    // долу
    `<tr><td style="padding:14px 6px;font:12px/1.5 ${FONT};color:${C.muted}">` +
    `${esc(footer || '')}${support ? ` Поддръжка: <a href="mailto:${esc(support)}" style="color:${C.link}">${esc(support)}</a>` : ''}` +
    (base ? `<br><a href="${esc(base)}/" style="color:${C.link}">${esc(base.replace(/^https?:\/\//, ''))}</a>` : '') +
    `<br>Получавате това писмо като потребител на системата.</td></tr>` +
    `</table></td></tr></table></body></html>`;
}

