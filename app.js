import { LIGHTHOUSES, SOURCE_URL, MODEL_IDS } from './data.js';
import * as store from './store.js';
import { settings } from './store.js';
import { TaiwanScene } from './scene.js';
import { NEARBY_METERS } from './config.js';

const $ = s => document.querySelector(s);
const byId = Object.fromEntries(LIGHTHOUSES.map(l => [l.id, l]));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sheet = $('#sheet'), panel = $('#panel');
let scene, current = null, mode = 'view';
const MOODS = ['🥰 好幸福', '😆 超好玩', '😌 好放鬆', '🌬️ 風好大', '🌅 夕陽好美', '🥵 好熱', '🌧️ 下雨也甘願', '😴 累但值得'];

// ───────── 啟動 ─────────
async function boot() {
  $('#totalCount').textContent = LIGHTHOUSES.length;
  scene = new TaiwanScene($('#stage'), { onPick, onHover });
  scene.afterRender = positionPeek;
  await scene.load('assets/terrain.png');
  scene.addLighthouses(LIGHTHOUSES, id => isLit(id));
  scene.loadModels(MODEL_IDS, id => `assets/lighthouses/${id}.glb`);
  $('#loader').classList.add('done');
  setTimeout(() => $('#hud').classList.add('show'), 900);
  updateCounter(false);
  scene.intro().then(() => { if (!settings.coupleKey) showLogin(); });
  if (settings.coupleKey) sync();
  setInterval(() => { if (document.visibilityState === 'visible' && settings.coupleKey) sync(); }, 45000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && settings.coupleKey) sync(); });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

const isLit = id => !!store.getState().checkins[id];

async function sync() {
  const before = new Set(Object.keys(store.getState().checkins));
  try { await store.refresh(); } catch (e) { console.warn(e); return; }
  const st = store.getState();
  for (const l of LIGHTHOUSES) scene.setLit(l.id, !!st.checkins[l.id], !before.has(l.id));
  updateCounter(true);
  if (current && mode === 'view') renderCard(current);
}

function updateCounter(animate) {
  const n = LIGHTHOUSES.filter(l => isLit(l.id)).length, b = $('#litCount');
  if (animate && b.textContent !== String(n)) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
  b.textContent = n;
  $('#litBar').style.width = (n / LIGHTHOUSES.length * 100) + '%';
}

// ───────── 飛到燈塔 / 返回 ─────────
async function openLighthouse(id, fromHistory = false) {
  closePanel(); hidePeek();
  if (!fromHistory) {
    if (current) history.replaceState({ lh: id }, ''); else history.pushState({ lh: id }, '');
  }
  current = id; mode = 'view'; scene.focusId = id;
  document.body.classList.add('focus');
  $('#btnBack').hidden = false;
  sheet.classList.remove('open', 'mini');
  const fly = scene.flyTo(scene.focusPose(id), 1.7, { offset: 0.22 });
  setTimeout(() => { if (current === id) { renderCard(id); sheet.classList.add('open'); } }, 900);
  await fly;
}

function goOverview() {
  hidePeek(); current = null; scene.focusId = null; mode = 'view';
  sheet.classList.remove('open', 'mini');
  document.body.classList.remove('focus');
  $('#btnBack').hidden = true;
  scene.flyTo(scene.overviewPose(), 1.6, { offset: 0 });
}
$('#btnBack').onclick = () => history.state?.lh ? history.back() : goOverview();
addEventListener('popstate', e => {
  if (panel.classList.contains('open')) { closePanel(); return; }
  if (e.state?.lh) openLighthouse(e.state.lh, true);
  else if (current) goOverview();
  else closePanel();
});

// ───────── 小卡片：滑鼠移過或點第一下先看重點，第二下（或按按鈕）才飛過去 ─────────
const peekEl = $('#peek');
let peekId = null, peekByHover = false, peekHideTimer = 0;

function onPick(id, pointerType) {
  if (!id) { hidePeek(); return; }
  if (id === current) { hidePeek(); return; }               // 已經在看這座
  if (id === peekId && (!peekByHover || pointerType === 'mouse')) { openLighthouse(id); return; }
  showPeek(id, false);
}
function onHover(id) {
  clearTimeout(peekHideTimer);
  if (id) { if (id !== peekId || !peekByHover) showPeek(id, true); }
  else if (peekByHover) peekHideTimer = setTimeout(() => { if (!peekEl.matches(':hover')) hidePeek(); }, 250);
}
peekEl.addEventListener('mouseleave', () => { if (peekByHover) peekHideTimer = setTimeout(hidePeek, 250); });
peekEl.addEventListener('mouseenter', () => clearTimeout(peekHideTimer));

function showPeek(id, byHover) {
  const lh = byId[id], c = store.getState().checkins[id];
  const rows = store.getState().photos[id] || [];
  const boat = lh.boat === 'yes' ? '<span class="tag boat">要搭船</span>' : '';
  const meta = c
    ? `<span class="tag" style="background:#fff1c2;color:#b86a00">已亮燈</span>${c.visited_on ? c.visited_on.replaceAll('-', '/') : esc(lh.region)}<br>${c.mood ? esc(c.mood.slice(0, 16)) : (rows.length ? `${rows.length} 張照片` : '還沒寫心情')}`
    : `<span class="tag ${lh.open ? 'yes' : 'no'}">${lh.open ? '開放' : '不開放'}</span>${boat}<br>${esc(lh.region)}・還沒去過`;
  peekEl.innerHTML = `<div class="pk-in">
      <div class="pk-thumb ${c ? 'lit' : ''}">${c && rows.length ? '' : lighthouseSvg(!!c)}</div>
      <div class="pk-body"><div class="pk-name">${esc(lh.name)}</div><div class="pk-meta">${meta}</div>
        <button class="pk-go" type="button">${c ? '看我們的回憶 ›' : '看詳細・打卡 ›'}</button></div></div>`;
  peekEl.querySelector('.pk-go').onclick = e => { e.stopPropagation(); openLighthouse(id); };
  if (c && rows.length) store.photoUrls([rows[0]]).then(([u]) => {
    const t = peekEl.querySelector('.pk-thumb'); if (u && peekId === id && t) t.style.backgroundImage = `url("${u}")`;
  }).catch(() => {});
  peekId = id; peekByHover = byHover; scene.peekId = id;
  peekEl.classList.remove('on'); void peekEl.offsetWidth; peekEl.classList.add('on');
  positionPeek();
}
function lighthouseSvg(lit) {
  return `<svg viewBox="0 0 40 40" style="width:40px;height:40px;stroke:none">
    ${lit ? '<circle cx="20" cy="11" r="10" fill="#ffc21a" opacity=".35"/>' : ''}
    <path d="M14 36 L16.5 15 H23.5 L26 36 Z" fill="#fff" stroke="#c9d3de" stroke-width="1"/>
    <path d="M15.6 22 H24.4 L24.9 26 H15.1 Z" fill="#e0443a"/>
    <rect x="16" y="9" width="8" height="6" rx="1" fill="${lit ? '#ffd23f' : '#aeb8c6'}"/>
    <path d="M14.5 9.5 L20 4.5 L25.5 9.5 Z" fill="#e0443a"/>
    <rect x="11" y="35" width="18" height="3" rx="1.5" fill="#8b7a66"/></svg>`;
}
function hidePeek() { peekId = null; scene && (scene.peekId = null); peekEl.classList.remove('on'); }
function positionPeek() {
  if (!peekId) return;
  const p = scene.screenOf(peekId);
  if (!p || !p.visible) { peekEl.style.visibility = 'hidden'; return; }
  peekEl.style.visibility = '';
  const w = peekEl.offsetWidth, h = peekEl.offsetHeight, m = 10;
  const x = Math.max(m, Math.min(innerWidth - w - m, p.x - w / 2));
  let y = p.y - h - 14;
  const below = y < 70;                         // 太靠上就改放在燈塔下方
  if (below) y = p.y + 60;
  peekEl.style.transform = `translate(${x}px, ${y}px)`;
  peekEl.style.setProperty('--arrow', `${Math.max(18, Math.min(w - 18, p.x - x))}px`);
  peekEl.classList.toggle('below', below);
}

// ───────── 卡片 ─────────
function renderCard(id) {
  const lh = byId[id], c = store.getState().checkins[id];
  sheet.scrollTop = 0;
  sheet.innerHTML = c ? litCard(lh, c) : unlitCard(lh);
  sheet.querySelector('[data-checkin]')?.addEventListener('click', () => doCheckIn(id));
  sheet.querySelector('[data-edit]')?.addEventListener('click', () => renderForm(id));
  sheet.querySelector('.nophoto')?.addEventListener('click', () => renderForm(id));
  if (c) loadPhotos(id);
}

function header(lh, lit) {
  return `<div class="grip"></div>
    <span class="badge ${lit ? 'lit' : 'off'}"><span class="dot"></span>${lit ? '已亮燈' : '還沒去過'}</span>
    <h2>${esc(lh.name)}</h2><p class="sub">${esc(lh.region)}${lit ? '・' + esc(lh.place) : ''}</p>`;
}
function infoRows(lh) {
  const boat = { yes: '<span class="tag boat">要搭船</span>', optional: '<span class="tag boat">可搭船</span><span class="tag land">也可走陸路</span>', no: '<span class="tag land">不用搭船</span>' }[lh.boat];
  return `<div class="info">
    <div class="row"><span class="ic">📍</span><div><span class="k">位置</span>${esc(lh.place)}<br><small style="color:var(--muted)">${lh.lat.toFixed(4)}°N, ${lh.lon.toFixed(4)}°E</small></div></div>
    <div class="row"><span class="ic">🕘</span><div><span class="k">開放時間</span><span class="tag ${lh.open ? 'yes' : 'no'}">${lh.open ? '開放參觀' : '不開放'}</span>${esc(lh.hours)}</div></div>
    <div class="row"><span class="ic">⛴️</span><div><span class="k">交通方式</span>${boat}<br>${esc(lh.transport)}</div></div>
  </div>${lh.note ? `<div class="note">${esc(lh.note)}</div>` : ''}`;
}
const srcLink = `<span class="src">資料來源：<a href="${SOURCE_URL}" target="_blank" rel="noopener">交通部航港局燈塔資訊</a>，出發前請再確認</span>`;

function unlitCard(lh) {
  return header(lh, false) + infoRows(lh) +
    `<button class="primary" data-checkin>我們來過了，打卡 ✨</button>${srcLink}`;
}
function litCard(lh, c) {
  const date = c.visited_on ? c.visited_on.replaceAll('-', '/') : '';
  const who = c.checked_by ? `・${esc(c.checked_by)} 打卡` : '';
  const has = c.mood || c.activity;
  return header(lh, true) +
    `<div class="photos" id="photos"></div>
    <div class="memo">
      <div class="when">${date || '那一天'}${who}</div>
      ${has ? `${c.mood ? `<div class="mood">${esc(c.mood)}</div>` : ''}
               ${c.activity ? `<div class="act"><span class="k">那天做了什麼</span>${esc(c.activity)}</div>` : ''}`
            : `<div class="empty">還沒寫下這天的心情，點下面補上吧。</div>`}
    </div>
    <button class="primary" data-edit>寫心情・加照片</button>
    <details class="more"><summary>燈塔資訊</summary>${infoRows(lh)}</details>${srcLink}`;
}

async function loadPhotos(id) {
  const box = sheet.querySelector('#photos'); if (!box) return;
  const rows = store.getState().photos[id] || [];
  if (!rows.length) { box.outerHTML = `<button class="nophoto">📷 還沒有照片，點這裡加一張</button>`; sheet.querySelector('.nophoto').onclick = () => renderForm(id); return; }
  box.classList.toggle('single', rows.length === 1);
  box.innerHTML = rows.map(() => `<img alt="">`).join('');
  try {
    const urls = await store.photoUrls(rows);
    if (current !== id) return;
    box.querySelectorAll('img').forEach((img, i) => { img.src = urls[i] || ''; img.onclick = () => openLightbox(urls[i]); });
  } catch (e) { toast('照片載入失敗，等等再試'); }
}

// ───────── 打卡 ─────────
async function doCheckIn(id) {
  if (!settings.coupleKey) return showLogin();
  const btn = sheet.querySelector('[data-checkin]'); btn.disabled = true; btn.textContent = '打卡中…';
  try {
    if (settings.requireNearby) {
      btn.textContent = '確認位置中…';
      const d = await distanceTo(byId[id]);
      if (d > NEARBY_METERS) {
        toast(`你們離${byId[id].name}還有 ${(d / 1000).toFixed(1)} 公里，到附近再打卡吧`);
        btn.disabled = false; btn.textContent = '我們來過了，打卡 ✨'; return;
      }
    }
    await store.checkIn(id);
    scene.setLit(id, true, true);
    updateCounter(true);
    if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
    toast(`✨ ${byId[id].name} 亮燈了！`);
    setTimeout(() => renderForm(id, true), 700);
  } catch (e) {
    console.error(e); toast('打卡失敗：' + (navigator.onLine ? '連線有問題，再試一次' : '目前沒有網路'));
    btn.disabled = false; btn.textContent = '我們來過了，打卡 ✨';
  }
}

function distanceTo(lh) {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error('no geo'));
    navigator.geolocation.getCurrentPosition(p => {
      const R = 6371e3, r = Math.PI / 180, a = p.coords.latitude * r, b = lh.lat * r;
      const h = Math.sin((b - a) / 2) ** 2 + Math.cos(a) * Math.cos(b) * Math.sin((lh.lon - p.coords.longitude) * r / 2) ** 2;
      ok(2 * R * Math.asin(Math.sqrt(h)));
    }, () => { toast('拿不到定位，請允許定位權限'); no(new Error('geo denied')); }, { enableHighAccuracy: true, timeout: 15000 });
  });
}

// ───────── 寫心情 / 上傳照片 ─────────
function renderForm(id, justLit = false) {
  mode = 'edit';
  const lh = byId[id], c = store.getState().checkins[id] || {};
  const existing = store.getState().photos[id] || [];
  const pending = [];
  sheet.scrollTop = 0;
  sheet.innerHTML = `<div class="grip"></div>
    <span class="badge lit"><span class="dot"></span>${justLit ? '剛剛亮燈' : '已亮燈'}</span>
    <h2>${esc(lh.name)}，那一天</h2>
    <div class="form">
      <label>日期</label><input type="date" id="fDate" value="${esc(c.visited_on || store.today())}">
      <label>照片</label><div class="thumbs" id="fThumbs"></div>
      <input type="file" id="fFile" accept="image/*" multiple hidden>
      <label>心情</label><div class="chips" id="fChips">${MOODS.map(m => `<button type="button">${m}</button>`).join('')}</div>
      <input type="text" id="fMood" placeholder="一句話記下心情" value="${esc(c.mood)}" style="margin-top:10px">
      <label>那天做了什麼</label><textarea id="fAct" placeholder="例如：搭渡輪到旗津，爬上旗後山看夕陽，吃了海產粥">${esc(c.activity)}</textarea>
      <div class="progress" id="fProg"><i></i></div>
      <div class="btns" style="margin-top:18px"><button class="ghost" id="fCancel" type="button">${justLit ? '之後再寫' : '取消'}</button><button class="primary" id="fSave" type="button" style="flex:2">收進回憶</button></div>
      <button class="danger" id="fUncheck" type="button">取消打卡（熄燈）</button>
    </div>`;
  const thumbs = sheet.querySelector('#fThumbs'), file = sheet.querySelector('#fFile'), moodIn = sheet.querySelector('#fMood');
  const drawThumbs = async () => {
    thumbs.innerHTML = existing.map((_, i) => `<div class="thumb"><img alt=""><button class="x" data-del="${i}" type="button">✕</button></div>`).join('')
      + pending.map((p, i) => `<div class="thumb new"><img alt="" src="${p.url}"><button class="x" data-rm="${i}" type="button">✕</button></div>`).join('')
      + `<button class="addphoto" type="button" id="fAdd"><span><b>＋</b>加照片</span></button>`;
    thumbs.querySelector('#fAdd').onclick = () => file.click();
    thumbs.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { pending.splice(+b.dataset.rm, 1); drawThumbs(); });
    thumbs.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('要刪掉這張照片嗎？')) return;
      try { await store.deletePhoto(existing[+b.dataset.del]); existing.splice(+b.dataset.del, 1); drawThumbs(); } catch { toast('刪除失敗'); }
    });
    if (existing.length) {
      try { const urls = await store.photoUrls(existing); thumbs.querySelectorAll('.thumb:not(.new) img').forEach((im, i) => im.src = urls[i] || ''); } catch {}
    }
  };
  drawThumbs();
  file.onchange = () => { for (const f of file.files) pending.push({ file: f, url: URL.createObjectURL(f) }); file.value = ''; drawThumbs(); };
  sheet.querySelectorAll('#fChips button').forEach(b => {
    if (moodIn.value.includes(b.textContent)) b.classList.add('on');
    b.onclick = () => {
      const t = b.textContent, on = !b.classList.contains('on'); b.classList.toggle('on', on);
      moodIn.value = on ? (moodIn.value ? `${t}　${moodIn.value}` : t) : moodIn.value.replace(t, '').replace(/^[\s　]+|[\s　]+$/g, '');
    };
  });
  sheet.querySelector('#fCancel').onclick = () => { mode = 'view'; renderCard(id); };
  sheet.querySelector('#fUncheck').onclick = async () => {
    if (!confirm(`確定要讓「${lh.name}」熄燈嗎？照片和心情也會一起刪掉。`)) return;
    try { await store.uncheck(id); scene.setLit(id, false); updateCounter(true); mode = 'view'; renderCard(id); toast('已熄燈'); }
    catch { toast('操作失敗，請再試一次'); }
  };
  sheet.querySelector('#fSave').onclick = async () => {
    const save = sheet.querySelector('#fSave'), prog = sheet.querySelector('#fProg'), bar = prog.querySelector('i');
    save.disabled = true; save.textContent = '儲存中…';
    try {
      await store.saveStory(id, { visited_on: sheet.querySelector('#fDate').value || store.today(), mood: moodIn.value.trim(), activity: sheet.querySelector('#fAct').value.trim() });
      if (pending.length) {
        prog.classList.add('on'); let done = 0;
        for (const p of pending) { await store.uploadPhoto(id, p.file); done++; bar.style.width = (done / pending.length * 100) + '%'; save.textContent = `上傳照片 ${done}/${pending.length}`; }
      }
      mode = 'view'; renderCard(id); toast('💛 收進回憶了');
    } catch (e) {
      console.error(e); toast('儲存失敗：' + (navigator.onLine ? '再試一次' : '目前沒有網路'));
      save.disabled = false; save.textContent = '收進回憶';
    }
  };
}

// ───────── 下滑收起 ─────────
// 燈塔卡片：下滑縮成底部一條（看得到地圖），再下滑回全台灣；上滑或點一下展開
// 清單／設定：下滑關閉
function setMini(on) {
  sheet.classList.toggle('mini', on);
  if (on) sheet.scrollTop = 0;
  scene.viewOffsetTarget = on ? 0 : 0.22;
}
function enableSwipe(el, onSwipe) {
  let y0 = 0, t0 = 0, dy = 0, tracking = false, dragging = false;
  const miniShift = () => el.offsetHeight - 116 - (parseFloat(getComputedStyle(el).paddingBottom) - 22); // 和 CSS 的 .mini 一致
  el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return;
    tracking = el.scrollTop <= 0 || el.classList.contains('mini');
    y0 = e.touches[0].clientY; t0 = performance.now(); dy = 0; dragging = false;
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!tracking) return;
    const d = e.touches[0].clientY - y0;
    if (!dragging) {
      if (Math.abs(d) < 8) return;
      if (d < 0 && !el.classList.contains('mini')) { tracking = false; return; } // 往上是捲動內容
      dragging = true; el.classList.add('dragging');
    }
    dy = d; e.preventDefault();
    const base = el.classList.contains('mini') ? miniShift() : 0;
    el.style.transform = `translateY(${Math.max(0, base + dy)}px)`;
  }, { passive: false });
  const end = () => {
    if (!dragging) return;
    dragging = false; el.classList.remove('dragging'); el.style.transform = '';
    const v = dy / Math.max(1, performance.now() - t0);
    const far = el.classList.contains('mini') ? 35 : 70;
    onSwipe(dy > far || v > 0.6 ? 'down' : dy < -50 || v < -0.6 ? 'up' : null);
  };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
  // 電腦：點上面的把手也能收合
  el.addEventListener('click', e => { if (e.target.closest('.grip')) onSwipe(el.classList.contains('mini') ? 'up' : 'down'); });
}
enableSwipe(sheet, dir => {
  if (!current) return;
  const mini = sheet.classList.contains('mini');
  if (dir === 'down') { if (mini) $('#btnBack').click(); else setMini(true); }
  else if (dir === 'up' && mini) setMini(false);
});
sheet.addEventListener('click', e => { if (sheet.classList.contains('mini') && !e.target.closest('.grip')) { e.preventDefault(); e.stopPropagation(); setMini(false); } }, true);
enableSwipe(panel, dir => { if (dir === 'down') history.back(); });

// ───────── 清單 / 設定 ─────────
function openPanel(html) {
  panel.innerHTML = html; panel.scrollTop = 0; panel.classList.add('open');
  if (!history.state?.panel) history.pushState({ panel: true }, '');
  panel.querySelector('[data-close]')?.addEventListener('click', () => history.back());
}
function closePanel() { panel.classList.remove('open'); }

$('#btnList').onclick = () => {
  const regions = [...new Set(LIGHTHOUSES.map(l => l.region))];
  openPanel(`<div class="grip"></div><div class="panel-head"><h2>全台灣燈塔</h2><button class="ghost" data-close>關閉</button></div>
    <div class="list">${regions.map(r => `<h3>${r}</h3>` + LIGHTHOUSES.filter(l => l.region === r).map(l => `
      <button class="item" data-id="${l.id}"><span class="lamp ${isLit(l.id) ? 'lit' : ''}"></span>
        <span class="nm">${esc(l.name)}<small>${esc(l.place)}</small></span>
        ${l.boat === 'yes' ? '<span class="tag boat">船</span>' : ''}<span class="tag ${l.open ? 'yes' : 'no'}">${l.open ? '開放' : '不開放'}</span></button>`).join('')).join('')}
    </div>`);
  panel.querySelectorAll('.item').forEach(b => b.onclick = () => { closePanel(); history.replaceState(null, ''); openLighthouse(b.dataset.id); });
};

$('#btnSettings').onclick = () => {
  openPanel(`<div class="grip"></div><div class="panel-head"><h2>設定</h2><button class="ghost" data-close>關閉</button></div>
    <div class="setting"><div>你的名字<small>打卡時會記下是誰打的</small></div><button class="ghost" id="sName">${esc(settings.nickname || '設定')}</button></div>
    <div class="setting"><div>要在燈塔附近才能打卡<small>開啟後，需距離燈塔 ${NEARBY_METERS / 1000} 公里內（會用到定位）</small></div><button class="switch ${settings.requireNearby ? 'on' : ''}" id="sNear" aria-label="附近才能打卡"></button></div>
    <div class="setting"><div>重新同步<small>拉下另一支手機最新的打卡</small></div><button class="ghost" id="sSync">同步</button></div>
    <div class="setting"><div>換暗號 / 登出<small>這支手機會忘記暗號</small></div><button class="ghost" id="sOut">登出</button></div>
    ${srcLink}`);
  panel.querySelector('#sName').onclick = () => { const n = prompt('你的名字', settings.nickname); if (n?.trim()) { settings.nickname = n.trim().slice(0, 12); panel.querySelector('#sName').textContent = settings.nickname; } };
  panel.querySelector('#sNear').onclick = e => { settings.requireNearby = !settings.requireNearby; e.currentTarget.classList.toggle('on', settings.requireNearby); };
  panel.querySelector('#sSync').onclick = async () => { await sync(); toast('同步好了'); };
  panel.querySelector('#sOut').onclick = () => { localStorage.removeItem('lh.coupleKey'); history.back(); showLogin(); };
};

// ───────── 登入 ─────────
function showLogin() {
  $('#login').hidden = false; $('#loginName').value = settings.nickname;
  setTimeout(() => $('#loginKey').focus(), 300);
}
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const key = $('#loginKey').value.trim(), name = $('#loginName').value.trim(), err = $('#loginErr');
  err.textContent = '確認中…';
  try {
    if (!(await store.verifyKey(key))) { err.textContent = '暗號不對喔，再試一次'; return; }
    settings.coupleKey = key; settings.nickname = name;
    $('#login').hidden = true; err.textContent = '';
    await sync(); toast(`歡迎，${name}！`);
  } catch { err.textContent = '連不上伺服器，檢查一下網路'; }
};

// ───────── 小工具 ─────────
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600); }
function openLightbox(url) { const lb = $('#lightbox'); lb.querySelector('img').src = url; lb.hidden = false; }
$('#lightbox').onclick = () => $('#lightbox').hidden = true;

boot().catch(e => { console.error(e); $('#loader p').textContent = '載入失敗，請重新整理'; });
