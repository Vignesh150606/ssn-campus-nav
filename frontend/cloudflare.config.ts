import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'campus-nav',
    entrypoint: './worker/index.js',
    compatibilityDate: '2026-11-28',
    workersDev: true,
    previewUrls: false,
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ name: 'campus-nav', id: 'e08697f3-5210-418f-9f20-a67af9e1c000' }),
    },
    observability: { enabled: true, headSamplingRate: 0.05, redactQueryString: true },
    assets: {
      htmlHandling: 'none',
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api', '/api/*', '/snapshots/*', '/media/*'],
    },
  },
})
