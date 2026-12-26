import type { Plugin } from 'vite'
import { mergeConfig } from 'vitest/config'
import desktop from './vite.config.ts'

/** The page is mobile.html here and index.html in the build, where Capacitor looks for it. */
const page: Plugin = {
  name: 'flow-mobile-page',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      req.url = req.url?.replace(/^\/(?:index\.html)?(?=\?|$)/, '/mobile.html')
      next()
    })
  },
  generateBundle: {
    order: 'post',
    handler(_options, bundle) {
      const html = bundle['mobile.html']
      if (html) html.fileName = 'index.html'
    },
  },
}

/** The phone app: the desktop's build (Automerge alias, version, sync URL check) with its own page, folder and port. */
export default mergeConfig(desktop, {
  plugins: [page],
  server: { port: 1421 },
  optimizeDeps: { entries: ['mobile.html'] },
  build: { outDir: 'dist-mobile', rolldownOptions: { input: 'mobile.html' } },
})
