// 離線快取：app 本體快取起來，Supabase 的資料一律走網路
const VERSION = 'lh-v5';
const MODELS = (`fuguijiao tamsui yehliu keelung qiuzishan keelungisland pengjia bitoujiao sandiaojiao baishajia taichungport gaomei
  fangyuan wengangdui guosheng anping kaohsiung liuqiu eluanbi suao qilaibi hualienport lyudao lanyu
  yuweng mudou chamu huayu dongji qimei beiding dongding wuqiu dongyin dongju taiping`).split(/\s+/).map(id => `assets/lighthouses/${id}.glb`);
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'scene.js', 'store.js', 'data.js', 'config.js',
  'vendor/three.module.js', 'vendor/OrbitControls.js', 'vendor/GLTFLoader.js', 'vendor/BufferGeometryUtils.js', 'assets/terrain.png',
  ...MODELS, 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 先用網路拿最新版，失敗再用快取
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
