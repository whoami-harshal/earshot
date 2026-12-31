// Lets the site open without a connection. Network first, so a new deployment shows up right away.
// Speech models are not handled here: the tinyasr module keeps those itself.
const CACHE = "site";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (ev) => ev.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (ev) => {
  const { request } = ev;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(request);
      if (res.status === 200) ev.waitUntil(cache.put(request, res.clone()));
      return res;
    } catch (err) {
      const saved = await cache.match(request, { ignoreSearch: true });
      if (saved) return saved;
      throw err;
    }
  })());
});
