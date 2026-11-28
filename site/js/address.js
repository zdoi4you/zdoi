/*
 * Адрес от списък: област, община и населено място по ЕКАТТЕ на НСИ (архив 2025), пощенски код от GeoNames (CC BY 4.0)
 * и улици от OpenStreetMap (ODbL), където има данни. Резултатът се записва в обикновено текстово поле и може да се допълни ръчно.
 */

const memo = {};
const json = url => memo[url] || (memo[url] = fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(e => { delete memo[url]; throw e; }));
let seq = 0;

/* h – функцията за елементи от app.js; target – поле за адреса; oblastInput – по желание, поле за областта */
export function addressPicker(h, target, oblastInput) {
  const opt = (v, t) => h('option', { value: v }, t || v);
  const sel = label => h('select', { 'aria-label': label, disabled: true }, opt('', label));
  const oblast = sel('Област'), muni = sel('Община'), place = sel('Населено място');
  const sList = h('datalist', { id: 'adr-s-' + (++seq) });
  const street = h('input', { placeholder: 'ул., бул., ж.к. …', list: sList.id, autocomplete: 'off', 'aria-label': 'Улица' });
  const number = h('input', { placeholder: '№, бл., вх., ет., ап.', autocomplete: 'off', 'aria-label': 'Номер' });
  const postcode = h('input', { placeholder: 'п.к.', maxlength: 4, inputmode: 'numeric', pattern: '\\d{4}', autocomplete: 'off', 'aria-label': 'Пощенски код' });
  const note = h('small', { class: 'muted' }, 'Изберете от списъка – пощенският код се попълва сам. Полето с адреса остава редактируемо.');
  let data = null, codes = {}, streets = [];

  const compose = () => {
    const parts = [];
    if (postcode.value) parts.push('п.к. ' + postcode.value);
    if (place.value) parts.push(place.selectedOptions[0].textContent);
    if (oblast.value) parts.push('обл. ' + oblast.value);
    if (muni.value && muni.value !== (place.value ? place.selectedOptions[0].textContent.replace(/^(гр|с)\.\s/, '') : '')) parts.push('общ. ' + muni.value);
    if (street.value.trim()) parts.push(street.value.trim());
    if (number.value.trim()) parts.push(number.value.trim());
    target.value = parts.join(', ');
    target.dispatchEvent(new Event('input', { bubbles: true }));
    if (oblastInput) oblastInput.value = oblast.value;
  };

  const fill = (select, items, label) => {
    select.replaceChildren(opt('', label), ...items.map(([v, t]) => opt(v, t)));
    select.disabled = !items.length;
  };

  json('data/places.json').then(d => {
    data = d;
    fill(oblast, d.oblasts.map(o => [o.n, o.n]), 'Област');
  }).catch(() => { note.textContent = 'Списъкът с адреси не можа да се зареди – попълнете адреса ръчно.'; });
  json('data/postcodes.json').then(d => { codes = d.codes || {}; }).catch(() => {});

  oblast.addEventListener('change', () => {
    const o = data.oblasts.find(x => x.n === oblast.value);
    fill(muni, o ? o.m.map(m => [m.n, m.n]) : [], 'Община');
    fill(place, [], 'Населено място');
    compose();
  });
  muni.addEventListener('change', () => {
    const o = data.oblasts.find(x => x.n === oblast.value), m = o && o.m.find(x => x.n === muni.value);
    fill(place, m ? m.s.map(s => [s.e, s.n]) : [], 'Населено място');
    compose();
  });
  place.addEventListener('change', async () => {
    postcode.value = codes[place.value] || '';
    streets = [];
    sList.replaceChildren();
    try {
      const idx = await json('data/streets/index.json');
      if (idx.includes(place.value)) {
        const st = await json('data/streets/' + place.value + '.json');
        streets = (st.streets || []).concat(st.quarters || []);
        sList.replaceChildren(...streets.slice(0, 3000).map(s => h('option', { value: /^(ул|бул|ж\.к|кв|пл)/.test(s) ? s : 'ул. ' + s })));
      }
    } catch (_) { /* без улици */ }
    compose();
  });
  [street, number, postcode].forEach(x => x.addEventListener('input', compose));

  return h('details', { class: 'addr-pick full' }, h('summary', null, 'Попълни адреса от списък (област, населено място, п.к.)'),
    h('div', { class: 'form-grid mt-8' }, oblast, muni, place, postcode, street, number), sList, note);
}

/* ---------- адрес от регистрите (Търговски регистър, БУЛСТАТ) – по правилата на системата ---------- */

const low = s => String(s || '').replace(/(^|\s)([IІ]+|[IІ]*[VХX][IІ]*)(?=\s|$)/g, (x, a, r) => a + r.replace(/І/g, 'I').replace(/Х/g, 'X')).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const bare = s => low(s).replace(/^(гр|с|град|село)\.?\s*/, '');
const STREET_PREFIX = /^(бул\.\s*\/\s*ул\.|ул\.\s*\/\s*бул\.|бул\.|ул\.|ж\.?\s?к\.?|кв\.|пл\.|м\.|вилна зона)\s*/i;
/* „ГЕНЕРАЛ СКОБЕЛЕВ“ → „Генерал Скобелев“; съкращенията и римските числа остават */
const SMALL = ['за', 'на', 'и', 'от', 'в', 'във', 'до', 'с', 'със', 'по', 'при', 'край'];
const roman = w => w.replace(/І/g, 'I').replace(/Х/g, 'X').replace(/V/g, 'V');
const titleWord = (w, i) => (/^[IVXLCІ]+$/.test(w) ? roman(w) : /\d/.test(w) || (w.length <= 3 && /^[А-ЯA-Z]+$/.test(w) && !/[АЪОУЕИЮЯAEIOU]/.test(w)) ? w
  : i > 0 && SMALL.includes(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0) + w.slice(1).toLowerCase());
export const titleCase = s => { let n = 0; return String(s || '').split(/(\s+|-)/).map(w => (/^\s+$|^-$/.test(w) || !w ? w : titleWord(w, n++))).join(''); };

/* улица/ж.к. + номер, бл., вх., ет., ап.: тип по списъка на улиците (ако има), иначе по регистъра */
function streetText(raw, streets) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const pm = STREET_PREFIX.exec(s);
  let prefix = pm ? pm[1].toLowerCase().replace(/\s/g, '') : '';
  s = pm ? s.slice(pm[0].length) : s;
  const nm = /^(.*?)(?:\s*(№\s*\S+.*|\d+\S*.*|бл\..*))?$/i.exec(s) || [s, s, ''];
  const name = (nm[1] || '').trim(), rest = (nm[2] || '').replace(/№\s*/, '№ ').replace(/\b(бл|вх|ет|ап)\.\s*/gi, (x, k) => k.toLowerCase() + '. ').trim();
  const hit = (streets || []).find(x => bare(String(x).replace(STREET_PREFIX, '')) === low(name));
  let out;
  if (hit) out = /^(ул|бул|ж\.к|кв|пл)/.test(hit) ? hit : 'ул. ' + hit;
  else {
    if (/^ж\.?к/.test(prefix)) prefix = 'ж.к.';
    else if (prefix === 'бул.' || prefix === 'кв.' || prefix === 'пл.' || prefix === 'м.') { /* остава */ } else prefix = 'ул.';
    out = name ? prefix + ' ' + titleCase(name) : '';
  }
  return [out, rest].filter(Boolean).join(' ');
}

/*
 * parts: { oblast, muni, place, postcode, street } от регистъра → { address, oblast, seat, place, matched }
 * Адресът е като от „Попълни адреса от списък“: п.к., населено място, обл., общ. (ако е различна), улица и номер.
 * Седалището е общината – както при адресатите от регистрите на администрациите и училищата.
 */
export async function addressFromRegistry(parts) {
  const p = parts || {};
  let data = null, codes = {};
  try { data = await json('data/places.json'); } catch (_) { /* без списък */ }
  try { codes = (await json('data/postcodes.json')).codes || {}; } catch (_) { /* без п.к. */ }
  let hit = null;
  if (data && p.place) {
    const want = bare(p.place), village = /^с\./.test(low(p.place));
    const oblasts = data.oblasts.filter(o => !p.oblast || low(o.n) === low(p.oblast) || bare(o.n) === bare(p.oblast));
    for (const o of oblasts.length ? oblasts : data.oblasts) for (const m of o.m) for (const s of m.s) {
      if (bare(s.n) !== want || (village !== /^с\./.test(s.n))) continue;
      const score = (p.muni && low(m.n) === low(p.muni) ? 2 : 0) + (p.oblast ? 1 : 0);
      if (!hit || score > hit.score) hit = { o, m, s, score };
    }
  }
  let streets = [];
  if (hit) {
    try { const idx = await json('data/streets/index.json'); if (idx.includes(hit.s.e)) { const st = await json('data/streets/' + hit.s.e + '.json'); streets = (st.streets || []).concat(st.quarters || []); } } catch (_) { /* без улици */ }
  }
  const oblast = hit ? hit.o.n : titleCase(p.oblast || '');
  const muni = hit ? hit.m.n : titleCase(p.muni || '');
  const place = hit ? hit.s.n : (p.place ? low(p.place).replace(/^(гр|с)\.\s*/, (x, k) => k + '. ').replace(/(\. )(.+)$/, (x, a, b) => a + titleCase(b.toUpperCase())) : '');
  const postcode = p.postcode || (hit && codes[hit.s.e]) || '';
  const out = [];
  if (postcode) out.push('п.к. ' + postcode);
  if (place) out.push(place);
  if (oblast) out.push('обл. ' + oblast);
  if (muni && bare(muni) !== bare(place)) out.push('общ. ' + muni);
  const st = streetText(p.street, streets);
  if (st) out.push(st);
  return { address: out.join(', '), oblast, seat: muni || bare(place), place, matched: !!hit };
}
