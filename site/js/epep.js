/*
 * Връзка с ЕПЕП (ecase.justice.bg) през разширението за браузър (extension/).
 * Страницата говори с разширението чрез window.postMessage; то работи в раздела на ЕПЕП, в който
 * потребителят е влязъл с КЕП. Файлът идва на части и се записва направо в системата.
 */

const pending = new Map();
let seq = 0;

function onMessage(e) {
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.admEpep !== 'res') return;
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  clearTimeout(p.timer);
  if (e.data.ok) p.resolve(e.data.result || {});
  else p.reject(Object.assign(new Error(e.data.message || 'Грешка при връзката с ЕПЕП.'), { code: e.data.code }));
}

function ask(op, args, wait = 120000) {
  if (!seq) window.addEventListener('message', onMessage);
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error('ЕПЕП не отговори навреме. Опитайте отново.'), { code: 'timeout' })); }, wait);
    pending.set(id, { resolve, reject, timer });
    window.postMessage({ admEpep: 'req', id, op, args }, location.origin);
  });
}

/* версията на разширението или null, ако не е инсталирано */
export const version = () => ask('ping', null, 800).then(r => r.version, e => { if (e.code === 'ext') throw e; return null; });
export const connect = () => ask('connect');
export const connected = () => ask('status', null, 30000).then(r => !!r.connected);
export const focus = () => ask('focus');
export const cases = () => ask('cases').then(r => r.cases);
export const items = gid => ask('items', { gid });
export const files = key => ask('files', { key }).then(r => r.files);

/* сваля файл от ЕПЕП и го записва към делото; meta: courtId, itemId, section, title, date */
export async function transfer(file, meta) {
  const f = await ask('open', { id: file.id });
  const parts = [];
  for (let index = 0; index < f.chunks; index++) {
    const raw = atob((await ask('chunk', { handle: f.handle, index })).data), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    parts.push(bytes);
  }
  const body = new Blob(parts);
  if (body.size !== f.size) throw new Error('Файлът не е прехвърлен изцяло. Опитайте отново.');
  const head = encodeURIComponent(JSON.stringify(Object.assign({ fileId: file.id, name: file.name.slice(0, 200), fileName: f.name.slice(0, 200), type: f.type }, meta)));
  let r, res;
  try { r = await fetch('/api/epep/file', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-Meta': head }, body }); } catch (_) { throw new Error('Няма връзка със сървъра.'); }
  try { res = await r.json(); } catch (_) { throw new Error('Сървърът не прие файла (код ' + r.status + ').'); }
  if (!res.ok) throw Object.assign(new Error(res.message || 'Файлът не е записан.'), { code: res.error });
  return res;
}
