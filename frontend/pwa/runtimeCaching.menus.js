export default [{
  urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/menus\/[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.webp$/.test(url.pathname),
  handler: 'CacheFirst',
  options: {
    cacheName: 'campus-menu-photos-v1',
    plugins: [{
      cacheWillUpdate: async ({ response }) => response?.status === 200 && /^image\/webp\b/i.test(response.headers.get('content-type') || '') ? response : null,
    }],
    expiration: { maxEntries: 12, maxAgeSeconds: 60 * 60 * 24 * 30 },
  },
}]
