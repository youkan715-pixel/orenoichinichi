// オフライン対応。まず保存済みを返し、裏で新しい版を取りに行く。
const CACHE = 'daily-v21';
const FILES = ['./', 'index.html', 'app.js', 'store.js', 'haikei.js', 'theme.js', 'manifest.json', 'icon.svg', 'icon.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('daily-') && k !== CACHE)   /* 保存場所はほかのアプリと共通なので、自分の古い版だけ消す */
    .map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 通知欄の時間割を押したら、アプリのスケジュールのページを開く（開いていれば前に出す）。
self.addEventListener('notificationclick', e => {
  // 通知欄に残しておきたいので、ここでは閉じない（消えていたら、アプリが開いた時に出し直す）。
  const page = (e.notification.data && e.notification.data.page) || '';
  const url = self.registration.scope + (page ? '#' + page : '');
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    if (open) return open.navigate(url).then(c => (c || open).focus()).catch(() => open.focus());
    return self.clients.openWindow(url);
  }));
});

self.addEventListener('fetch', e => {
  // 自分のファイルだけ保存する。朝刊のやりとり（POST・外への通信）には手を出さない。
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, {ignoreSearch: true});
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
