// Static event posters: saved when first viewed, and rechecked afterwards. The
// recheck is a free static request, so a replaced file shows up on a later visit.
export default [{
  urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/posters\/[a-z0-9-]+-\d{1,2}\.webp$/.test(url.pathname),
  handler: 'StaleWhileRevalidate',
  options: {
    cacheName: 'campus-event-posters-v1',
    plugins: [{
      cacheWillUpdate: async ({ response }) => response?.status === 200 && /^image\/webp\b/i.test(response.headers.get('content-type') || '') ? response : null,
    }],
    expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
  },
}]
