/* global clients */
// Model the old broad /data/*.json StaleWhileRevalidate route. This fixture
// installs only in local QA. The replacement is the production build's SW.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(clients.claim()))
self.addEventListener('fetch', event => {
  const { origin, pathname } = new URL(event.request.url)
  if (origin !== self.location.origin || !pathname.startsWith('/data/') || !pathname.endsWith('.json')) return
  const cache = caches.open('baked-data-v1')
  const fetchAndSave = fetch(event.request).then(async response => {
    if (response.ok) await (await cache).put(event.request, response.clone())
    return response
  })
  event.waitUntil(fetchAndSave.catch(() => {}))
  event.respondWith(cache.then(async store => await store.match(event.request) ?? fetchAndSave))
})
