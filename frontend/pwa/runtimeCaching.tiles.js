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
      expiration: { maxEntries: 260, maxAgeSeconds: 60 * 60 * 24 * 30, purgeOnQuotaError: true },
    },
  },
]
