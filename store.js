// 資料層：Supabase REST + Storage（直接用 fetch，不需要 SDK），並在本機快取一份，離線也看得到。
import { SUPABASE_URL, SUPABASE_KEY, PHOTO_BUCKET } from './config.js';
import { DEFAULT_LIT } from './data.js';

const LS = { key: 'lh.coupleKey', name: 'lh.nickname', cache: 'lh.cache.v1', near: 'lh.requireNearby' };

export const settings = {
  get coupleKey() { return localStorage.getItem(LS.key) || ''; },
  set coupleKey(v) { localStorage.setItem(LS.key, v); },
  get nickname() { return localStorage.getItem(LS.name) || ''; },
  set nickname(v) { localStorage.setItem(LS.name, v); },
  get requireNearby() { return localStorage.getItem(LS.near) === '1'; },
  set requireNearby(v) { localStorage.setItem(LS.near, v ? '1' : '0'); },
};

function headers(extra = {}) {
  return { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'x-couple-key': settings.coupleKey, ...extra };
}
async function api(path, opts = {}) {
  const res = await fetch(SUPABASE_URL + path, { ...opts, headers: headers(opts.headers) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}

export async function verifyKey(key) {
  const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/couple_ok', {
    method: 'POST', body: '{}',
    headers: { ...headers({ 'Content-Type': 'application/json' }), 'x-couple-key': key },
  });
  if (!res.ok) throw new Error('連線失敗 ' + res.status);
  return (await res.json()) === true;
}

// state: { checkins: {id: row}, photos: {id: [row]} }
let state = loadCache();
function loadCache() {
  try { const c = JSON.parse(localStorage.getItem(LS.cache)); if (c && c.checkins) return c; } catch {}
  const checkins = {};
  for (const id of DEFAULT_LIT) checkins[id] = { lighthouse_id: id, visited_on: null, mood: '', activity: '' };
  return { checkins, photos: {} };
}
function saveCache() { localStorage.setItem(LS.cache, JSON.stringify(state)); }
export const getState = () => state;

export async function refresh() {
  const [checkins, photos] = await Promise.all([
    api('/rest/v1/checkins?select=*'),
    api('/rest/v1/photos?select=*&order=created_at.asc'),
  ]);
  const next = { checkins: {}, photos: {} };
  for (const c of checkins) next.checkins[c.lighthouse_id] = c;
  for (const p of photos) (next.photos[p.lighthouse_id] ||= []).push(p);
  state = next; saveCache();
  return state;
}

export async function checkIn(id) {
  const row = { lighthouse_id: id, visited_on: today(), checked_by: settings.nickname };
  const [saved] = await api('/rest/v1/checkins?on_conflict=lighthouse_id', {
    method: 'POST', body: JSON.stringify(row),
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' },
  });
  state.checkins[id] = saved; saveCache();
  return saved;
}

export async function saveStory(id, { visited_on, mood, activity }) {
  const [saved] = await api(`/rest/v1/checkins?lighthouse_id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ visited_on, mood, activity, updated_at: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
  });
  state.checkins[id] = saved; saveCache();
  return saved;
}

export async function uncheck(id) {
  const paths = (state.photos[id] || []).map(p => p.storage_path);
  if (paths.length) await api(`/storage/v1/object/${PHOTO_BUCKET}`, {
    method: 'DELETE', body: JSON.stringify({ prefixes: paths }), headers: { 'Content-Type': 'application/json' } });
  await api(`/rest/v1/checkins?lighthouse_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  delete state.checkins[id]; delete state.photos[id]; saveCache();
}

export async function uploadPhoto(id, file, onProgress) {
  const blob = await compressImage(file);
  const path = `${id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  await api(`/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
    method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' } });
  const [row] = await api('/rest/v1/photos', {
    method: 'POST', body: JSON.stringify({ lighthouse_id: id, storage_path: path, uploaded_by: settings.nickname }),
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' } });
  (state.photos[id] ||= []).push(row); saveCache();
  onProgress?.();
  return row;
}

export async function deletePhoto(row) {
  await api(`/storage/v1/object/${PHOTO_BUCKET}`, {
    method: 'DELETE', body: JSON.stringify({ prefixes: [row.storage_path] }), headers: { 'Content-Type': 'application/json' } });
  await api(`/rest/v1/photos?id=eq.${row.id}`, { method: 'DELETE' });
  const list = state.photos[row.lighthouse_id] || [];
  state.photos[row.lighthouse_id] = list.filter(p => p.id !== row.id); saveCache();
}

// 私人相簿：用 1 小時有效的簽名網址顯示照片
const urlCache = new Map();
export async function photoUrls(rows) {
  const now = Date.now();
  const need = rows.filter(r => !(urlCache.get(r.storage_path)?.exp > now + 60e3)).map(r => r.storage_path);
  if (need.length) {
    const res = await api(`/storage/v1/object/sign/${PHOTO_BUCKET}`, {
      method: 'POST', body: JSON.stringify({ expiresIn: 3600, paths: need }), headers: { 'Content-Type': 'application/json' } });
    for (const r of res) if (r.signedURL) urlCache.set(r.path, { url: SUPABASE_URL + '/storage/v1' + r.signedURL, exp: now + 3600e3 });
  }
  return rows.map(r => urlCache.get(r.storage_path)?.url).filter(Boolean);
}

async function compressImage(file, max = 1600) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { bmp = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(file); }); }
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.84));
}

export function today() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
