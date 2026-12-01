'use strict';
// При изменении файлов приложения увеличьте номер версии
const APP = 'app-v1';
const TILES = 'tiles-v1';
const MAX_TILES = 4000;      // потолок кэша карты (~60–80 МБ)
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'lib/leaflet.js', 'lib/leaflet.css', 'lib/leaflet.markercluster.js',
  'lib/MarkerCluster.css', 'lib/MarkerCluster.Default.css',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== APP && k !== TILES).map(k => caches.delete(k))))
      .then(() => self.clients.claim()));
});

let puts = 0;
async function trimTiles(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map(k => cache.delete(k)));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Тайлы карты: сначала кэш, потом сеть (офлайн-режим карты)
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith((async () => {
      const cache = await caches.open(TILES);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) {
          cache.put(req, res.clone());
          if (++puts % 50 === 0) trimTiles(cache);
        }
        return res;
      } catch { return Response.error(); }
    })());
    return;
  }

  // Файлы приложения: сначала сеть (так обновления доходят сами), при отсутствии сети — кэш
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(APP);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match(req, { ignoreSearch: true })) ||
               (req.mode === 'navigate' ? await cache.match('index.html') : Response.error());
      }
    })());
  }
});
