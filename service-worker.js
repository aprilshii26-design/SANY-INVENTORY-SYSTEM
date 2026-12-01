/* SANY Inventory PWA service worker v1.0.0 */
'use strict';

const CACHE_PREFIX = 'sany-inventory-shell-';
const CACHE_NAME = CACHE_PREFIX + '1.0.0';

function appUrl(path) {
  return new URL(path, self.registration.scope).toString();
}

const APP_SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'pwa.js',
  'service-worker.js',
  'firebase-config.js',
  'manifest.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
].map(appUrl);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // All listed files must exist in the GitHub Pages repository.
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never intercept Firebase, Google Apps Script, Drive, or other cross-origin traffic.
  if (url.origin !== self.location.origin) return;

  // Navigations are network-first; cached app shell is the offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(appUrl('index.html'), response.clone());
        }
        return response;
      } catch (error) {
        const cached = await caches.match(appUrl('index.html')) || await caches.match(appUrl('./'));
        if (cached) return cached;
        return new Response('SANY Inventory sedang offline. Hubungkan perangkat ke internet lalu coba lagi.', {
          status: 503,
          headers: {'Content-Type': 'text/plain; charset=utf-8'}
        });
      }
    })());
    return;
  }

  // Same-origin app assets: stale-while-revalidate.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const networkPromise = fetch(request).then(response => {
      if (response && response.ok) cache.put(request, response.clone());
      return response;
    }).catch(() => null);

    if (cached) {
      event.waitUntil(networkPromise);
      return cached;
    }
    return await networkPromise || new Response('', {status: 504});
  })());
});
