/* SANY Inventory PWA service worker v2.0.7 — QC form reset and timezone diagnostics */
'use strict';

const CACHE_PREFIX = 'sany-inventory-shell-';
const CACHE_NAME = CACHE_PREFIX + '2.0.7';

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
  'sany-logo-white.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
].map(appUrl);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Do not fail installation solely because an optional local asset is absent.
    await Promise.all(APP_SHELL.map(async url => {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response && response.ok) await cache.put(url, response);
      } catch (error) {
        // Offline/optional asset: keep installing; runtime fallback handles it.
      }
    }));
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

  // Navigation: network-first, then cached app shell as offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response && response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(appUrl('index.html'), response.clone());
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

  // Same-origin app assets: network-first to prevent old JS/CSS being served
  // after a deployment; cached copy is used only when offline.
  event.respondWith((async () => {
    try {
      const response = await fetch(request, { cache: 'no-store' });
      if (response && response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request);
      return cached || new Response('', {status: 504});
    }
  })());
});
