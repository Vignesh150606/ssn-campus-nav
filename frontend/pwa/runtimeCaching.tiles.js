// Workbox serializes this matcher. Keep the origin and URL checks self-contained.
export function isCampusTile({ url, sameOrigin }) {
  return sameOrigin && /^\/tiles\/(?:15|16|17|18)\/\d+\/\d+\.png$/.test(url.pathname)
}

export default [
  {
    urlPattern: isCampusTile,
    handler: 'CacheFirst',
    options: {
      cacheName: 'map-tiles-static-v1',
      cacheableResponse: { statuses: [200] },
      // A missing tile is answered with index.html and status 200 (SPA fallback), so
      // status alone is not enough. Keep this self-contained: Workbox serializes it.
      plugins: [{
        cacheWillUpdate: async ({ response }) => /^image\/png\b/i.test(response?.headers.get('content-type') || '') ? response : null,
      }],
      expiration: { maxEntries: 260, maxAgeSeconds: 60 * 60 * 24 * 30, purgeOnQuotaError: true },
    },
  },
]
