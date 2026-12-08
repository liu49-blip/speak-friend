// Speak Friend — service worker (PWA, added 2026-12-08).
// Caches ONLY the app shell so the app opens fast and shows its icon
// when installed. NEVER caches /api/* — chat, summary, speech-to-text
// and text-to-speech must always reach the live server. The app still
// needs internet to chat: the shell loads offline, but talking to the
// AI, the summary and the voice all call the server.
'use strict';

var CACHE_NAME = 'speak-friend-v1';
var SHELL = [
  '/',
 '/index.html', '/style.css', '/app.js', '/manifest.json',
  '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  // API calls always go to the network, never the cache.
  if (url.pathname.indexOf('/api/') === 0) return;
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(function (cached) {
      var network = fetch(event.request).then(function (response) {
        // Refresh the shell copy in the background (same-origin only).
        if (response && response.ok && url.origin === self.location.origin) {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
        }
        return response;
      }).catch(function () { return cached; });
      // Shell files: serve the cache at once, refresh behind it.
      // Anything else: try the network first, fall back to the cache.
      if (SHELL.indexOf(url.pathname) !== -1 || url.pathname === '/') return cached || network;
      return network.catch(function () { return cached; });
    })
  );
});
