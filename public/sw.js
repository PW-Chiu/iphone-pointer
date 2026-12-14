// Service Worker：把遙控器畫面存在手機上。
// 就算這個 Wi‑Fi 擋住了 iphone-pointer.local，App 仍能打開，再改用電腦的 IP 連線。
const CACHE = 'pointer-v16';
const SHELL = ['/', '/phone.css', '/phone.js', '/manifest.webmanifest', '/icons/icon-180.png', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 先試網路（拿到最新版並更新快取），3 秒內沒回應或失敗就用手機上的版本
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname === '/ws') return;
  const key = url.pathname === '/' || url.pathname === '/phone.html' ? '/' : url.pathname;

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const network = fetch(e.request).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
    try {
      const res = await Promise.race([network, timeout]);
      if (res) return res;
    } catch {}
    const cached = await cache.match(key);
    return cached || network;
  })());
});
