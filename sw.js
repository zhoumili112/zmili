"use strict";

const prefix = "zmili-app-shell-";
const cacheName = prefix + "15";
const home = new URL("./index.html?v=15", self.registration.scope).href;
const assetUrls = ["./styles.css?v=15", "./ledger-data.js?v=15", "./app.js?v=15", "./manifest.json",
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
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request, { cache: "no-cache" }).catch(() => caches.match(home, { cacheName })));
  } else if (assetUrls.includes(request.url)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
  }
});
