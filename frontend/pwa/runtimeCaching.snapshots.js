/**
 * Workbox rules for the same-origin public bundle, event QR responses, and
 * baked campus JSON. Workbox uses the first matching rule. Keep matchers and
 * plugins self-contained because vite-plugin-pwa serializes them.
 *
 * The public bundle uses NetworkFirst with a three-second timeout. A cached
 * response is tagged so the data client can distinguish it from a fresh read.
 * The cache key ignores query strings. Baked data uses StaleWhileRevalidate.
 */
export default [
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/snapshots/campus.json',
    handler: 'NetworkFirst',
    options: {
      cacheName: 'snapshots-live-v1',
      networkTimeoutSeconds: 3,
      cacheableResponse: { statuses: [200] },
      expiration: { maxEntries: 12, maxAgeSeconds: 60 },
      plugins: [
        {
          cachedResponseWillBeUsed: async ({ cachedResponse }) => {
            if (!cachedResponse) return null
            const headers = new Headers(cachedResponse.headers)
            headers.set('X-SSN-Snapshot-Source', 'sw-cache')
            return new Response(cachedResponse.body, {
              status: cachedResponse.status, statusText: cachedResponse.statusText, headers,
            })
          },
        },
        {
          cacheKeyWillBeUsed: async ({ request }) => {
            const u = new URL(request.url)
            u.search = ''
            return u.href
          },
        },
      ],
    },
  },
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/api\/events\/[^/]+\/qr$/.test(url.pathname),
    handler: 'CacheFirst',
    options: {
      cacheName: 'snapshots-qr-v1',
      cacheableResponse: { statuses: [200] },
      expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
    },
  },
  {
    // /data/graph.json, /data/locations.json (baked at build time)
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/data/') && url.pathname.endsWith('.json'),
    handler: 'StaleWhileRevalidate',
    options: {
      cacheName: 'baked-data-v1',
      cacheableResponse: { statuses: [200] },
      expiration: { maxEntries: 6, maxAgeSeconds: 60 * 60 * 24 * 30 },
    },
  },
]
