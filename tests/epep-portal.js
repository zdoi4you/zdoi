/*
 * Имитация на ЕПЕП за тестовете: страниците са със структурата на портала (GridView, шаблони, преглед, файлове),
 * а данните са измислени. Отбелязва всяка отворена призовка – разширението не бива да го прави.
 */

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const IDS = { case1: id(1), case2: id(2), act: id(11), actFile: id(12), doc: id(21), docFile: id(22), docFile2: id(23), notice: id(31), summon: id(41), hearing: id(51) };
export const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(7 * 1048576, 7), Buffer.from('\n%%EOF')]);

const cell = (label, value) => `<div class="col-md"><span class="list__label">${label}</span><div class="list__output">${value}</div></div>`;
const grid = (name, url, tpl) => `let ${name} = new GridView({ container: '#${name}', url: '${url}', data: function () { return loader; }, autoload: false, template: '#${tpl}' });`;
const tab = (key, label) => `<li><button class="btn tabs-nav__btn" type="button" data-bs-target="#caseTab${key}" aria-controls="caseTab${key}">${label}</button></li>`;
const pane = key => `<div class="case-tabs__info" id="caseTab${key}"><div id="gv${key}"></div></div>`;
const tpl = (key, body) => `<script type="text/x-handlebars-template" id="gvItem${key}">${body}</script>`;

export const myCasesPage = `<html><body>
<select class="select2 form-control" id="CourtId" name="CourtId"><option value="-1">Всички</option><option value="49">АССГ</option></select>
<select id="RegYear" name="RegYear"><option value="-1">Всички</option><option selected="selected" value="2026">2026</option></select>
<input class="form-control" id="RegNumber" name="RegNumber" type="text" value="" />
<div id="gvFocusCases"></div><div id="gvMain"></div>
<script>$(function () {
  let gvMain = new GridView({ container: '#gvMain', url: '/Case/LoadData', data: function () { return {
    CourtId: $('#CourtId').val(), RegNumber: $('#RegNumber').val(), RegYear: $('#RegYear').val(), CheckMeInSides : $('#CheckMeInSides').is(':checked'), MyCasesOnly: true }; },
    grid_title: 'Моите дела (всички)', template: '#gridViewItems', loader_text:'Моля, изчакайте...' });
});</script>
<script type="text/x-handlebars-template" id="gridViewItems"><li><a href="/Case/CaseDetail/{{gid}}" class="case-card"><h3>№ <span>{{regNumber}}</span> от <span>{{regYear}}</span></h3>${cell('Съд', '{{courtName}}')}</a></li></script>
</body></html>`;

export const casePage = gid => `<html><body><h1>Дело</h1><ul>${tab('Documents', 'Документи')}${tab('Summons', 'Призовки')}${tab('Hearings', 'Заседания')}${tab('Acts', 'Актове')}</ul>
${pane('Documents')}${pane('Summons')}${pane('Hearings')}${pane('Acts')}
<script>let loader = { gid: '${gid}', public: 'False' };
$(function () { ${grid('gvDocuments', '/Case/DocumentsLoadData', 'gvItemDocument')} ${grid('gvSummons', '/Case/SummonsLoadData', 'gvItemSummon')} ${grid('gvHearings', '/Case/HearingsLoadData', 'gvItemHearing')} ${grid('gvActs', '/Case/ActsLoadData', 'gvItemAct')} });</script>
${tpl('Document', `<li><a href="#" onclick="showDetails({{typeId}},'{{gid}}');return false;">${cell('Номер', '{{number}}')}${cell('Дата', '{{dateFormat regDate "DD.MM.YYYY HH:mm"}}')}${cell('Вид', '{{kindName}}')}{{#if sender}}${cell('Кореспондент', '{{sender}}')}{{else}}${cell('Кореспондент', 'няма')}{{/if}}</a></li>`)}
${tpl('Summon', `<li><a href="#" onclick="showDetails(6,'{{gid}}');return false;">${cell('Вид', '{{kindName}}')}</a></li>`)}
${tpl('Hearing', `<li><a href="#" onclick="showDetails(5,'{{gid}}');return false;">${cell('Начало', '{{dateFormat date "DD.MM.YYYY HH:mm"}}')}${cell('Вид', '{{hearingType}}')}</a></li>`)}
${tpl('Act', `<li><h3 class="list__title">{{dateFormat dateSigned "DD MMMM"}}</h3><a href="#" onclick="showDetails(7,'{{gid}}');return false;">${cell('Вид', '{{actKindName}}')}${cell('Номер', '{{number}}')}${cell('Съдебен състав', '{{#each this.preparators}}<div>{{judgeName}}</div>{{/each}}')}</a></li>`)}
</body></html>`;

export const ROWS = {
  '/Case/LoadData': [
    { gid: IDS.case1, courtName: 'Административен съд - София-град', caseKindName: 'Административно дело', incommingNumber: 101, regNumber: 4521, regYear: 2026, formationDate: '2026-03-02T00:00:00', sideLeft: 'Сдружение „Пример“', sideRight: 'Община Пример', judgeReporter: 'Съдия Пример', departmentName: 'II Отделение', panelName: '58 състав' },
    { gid: IDS.case2, courtName: 'Районен съд - Пример', caseKindName: 'Гражданско дело', incommingNumber: 7, regNumber: 77, regYear: 2025, formationDate: null, sideLeft: 'А. А.', sideRight: null, judgeReporter: null }
  ],
  '/Case/DocumentsLoadData': [
    { gid: IDS.doc, typeId: 1, number: 2001, regDate: '2026-03-01T10:15:00', kindName: 'Жалба', sender: 'Сдружение „Пример“ <офис>' },
    { gid: IDS.notice, typeId: 1, number: 2002, regDate: '2026-03-05T09:00:00', kindName: 'Съобщение', sender: null },
    { gid: IDS.summon, typeId: 6, number: 2003, regDate: '2026-03-06T09:00:00', kindName: 'Изходящ документ', sender: null }
  ],
  '/Case/SummonsLoadData': [{ gid: IDS.summon, kindName: 'Призовка' }],
  '/Case/HearingsLoadData': [{ gid: IDS.hearing, date: '2099-05-04T10:30:00', hearingType: 'Открито', isCanceled: false }],
  '/Case/ActsLoadData': [{ gid: IDS.act, actKindName: 'Определение', number: 3262, dateSigned: '2026-04-01T12:00:00', preparators: [{ judgeName: 'Съдия Пример' }] }]
};

const link = (file, name) => `<li><a href="/api/file/download/${file}" class="info-bubble"><div class="row"><span class="list__output">${name}</span></div></a></li>`;
export const previews = {
  [IDS.act]: `<div class="list__label">Вид</div><ul class="relative-doc__list">${link(IDS.actFile, 'Определение &#x2013; пълен текст')}</ul>`,
  [IDS.doc]: `<ul class="relative-doc__list">${link(IDS.docFile, 'Жалба')}${link(IDS.docFile2, 'Приложение 1')}</ul>`,
  [IDS.hearing]: '<p>Няма протокол</p>'
};

/* отговаря на заявка към портала; state: { logged, opened: [], downloads: [] } */
export function portal(state, method, url, body) {
  const u = new URL(url, 'https://ecase.justice.bg'), html = (s, status = 200) => ({ status, type: 'text/html; charset=utf-8', body: s });
  if (/^\/user\/login$/i.test(u.pathname)) {
    if (method === 'POST') { state.logged = true; return { status: 302, location: '/Case/MyCases' }; }
    return html('<html><body><form method="post" action="/User/Login"><button id="kep">Вход с КЕП</button></form></body></html>');
  }
  if (!state.logged) return { status: 302, location: '/user/login?ReturnUrl=' + encodeURIComponent(u.pathname) };
  if (u.pathname === '/Case/MyCases') return html(myCasesPage);
  if (u.pathname.startsWith('/Case/CaseDetail/')) return html(casePage(u.pathname.split('/').pop()));
  if (ROWS[u.pathname] && method === 'POST') {
    const q = JSON.parse(body), data = JSON.parse(q.data);
    state.queries = (state.queries || []).concat({ path: u.pathname, data });
    const rows = u.pathname === '/Case/LoadData' || data.gid === IDS.case1 ? ROWS[u.pathname] : [], size = 1; // по един ред, за да има страници
    return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify({ page: q.page, size, total_rows: rows.length, total_pages: rows.length, data: rows.slice(q.page - 1, q.page) }) };
  }
  if (u.pathname.toLowerCase() === '/case/preview') { const g = u.searchParams.get('gid'); state.opened.push(g); return html(previews[g] || 'връчено'); }
  if (u.pathname.startsWith('/api/file/download/')) { state.downloads.push(u.pathname.split('/').pop()); return { status: 200, type: 'application/pdf', body: PDF, name: 'act.pdf' }; }
  return html('няма', 404);
}
