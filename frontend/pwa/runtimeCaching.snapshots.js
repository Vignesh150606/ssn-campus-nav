/**
 * Workbox rules for the static public bundle, event QR responses, and
 * baked campus JSON. Workbox uses the first matching rule. Keep matchers and
 * plugins self-contained because vite-plugin-pwa serializes them.
 *
 * The pointer is revalidated on every poll and cached for offline fallback.
 * Immutable payload files are reused by hash. Baked data uses
 * StaleWhileRevalidate. Keep the legacy bundle rule for one release.
 */
async function markCachedSnapshot({ cachedResponse }) {
  if (!cachedResponse) return null
  const headers = new Headers(cachedResponse.headers)
  headers.set('X-SSN-Snapshot-Source', 'sw-cache')
  return new Response(cachedResponse.body, {
    status: cachedResponse.status, statusText: cachedResponse.statusText, headers,
  })
}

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
        { cachedResponseWillBeUsed: markCachedSnapshot },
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
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/data/version.json',
    handler: 'NetworkFirst',
    options: {
      cacheName: 'snapshot-version-v1',
      fetchOptions: { cache: 'no-cache' },
      cacheableResponse: { statuses: [200] },
      expiration: { maxEntries: 1 },
      plugins: [{ cachedResponseWillBeUsed: markCachedSnapshot }],
    },
  },
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/data\/snapshot\.[a-f0-9]{64}\.json$/.test(url.pathname),
    handler: 'CacheFirst',
    options: {
      cacheName: 'snapshot-payload-v1',
      cacheableResponse: { statuses: [200] },
      // A missing payload is answered with index.html and status 200 (SPA fallback), so
      // status alone is not enough. Keep this self-contained: Workbox serializes it.
      plugins: [{
        cacheWillUpdate: async ({ response }) => /^application\/json\b/i.test(response?.headers.get('content-type') || '') ? response : null,
      }],
      expiration: { maxEntries: 2 },
    },
  },
  {
    // Only the baked graph, locations, and bootstrap closures.
    urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/data\/(?:graph|locations|closures)\.json$/.test(url.pathname),
    handler: 'StaleWhileRevalidate',
    options: {
      cacheName: 'baked-data-v1',
      cacheableResponse: { statuses: [200] },
      expiration: { maxEntries: 6, maxAgeSeconds: 60 * 60 * 24 * 30 },
    },
  },
]
