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
      // Without index.html `cap sync` has nothing to copy: fail here, where the cause is clear.
      if (!html) this.error('mobile.html is not in the build, so dist-mobile would have no index.html')
      html.fileName = 'index.html'
    },
  },
}

/** The phone app: the desktop's build (Automerge alias, version, sync URL check) with its own page, folder and port. */
const config = mergeConfig(desktop, {
  plugins: [page],
  server: { port: 1421 },
  build: { outDir: 'dist-mobile', rolldownOptions: { input: 'mobile.html' } },
})
// `mergeConfig` would add to the desktop's list, and the dev server would scan both apps.
config.optimizeDeps.entries = ['mobile.html']

export default config
