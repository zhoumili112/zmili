"use strict";

const prefix = "zmili-app-shell-";
const cacheName = prefix + "16";
const home = new URL("./index.html?v=16", self.registration.scope).href;
const assetUrls = ["./styles.css?v=16", "./ledger-data.js?v=16", "./app.js?v=16", "./cloud.js?v=16", "./cloud-config.js?v=16", "./manifest.json",
  "./icon-192.png", "./icon-512.png"].map(path => new URL(path, self.registration.scope).href);

self.addEventListener("install", event => {
  const requests = [home, ...assetUrls].map(url => new Request(url, { cache: "reload" }));
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  // Supabase and the CDN are cross-origin and go directly to the network.
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin
    || !request.url.startsWith(self.registration.scope)) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request, { cache: "no-cache" }).catch(() => caches.match(home, { cacheName })));
  } else if (assetUrls.includes(request.url)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
  }
});
