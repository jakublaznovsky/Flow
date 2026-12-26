import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'
import { refusedSyncUrl } from './src/syncUrl.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      // A release built with a sync URL that is not https has no Sync section (src/syncUrl.ts): say so.
      name: 'flow-sync-url',
      configResolved(c) {
        const url = c.command === 'build' ? refusedSyncUrl(c.env) : null
        if (url) c.logger.warn(`VITE_SYNC_URL is not https (${url}): this build has no sync.`)
      },
    },
  ],
  // App build/dev: Automerge's `/slim` entry (no WASM ESM import, which Vite cannot bundle); the
  // lazy sync chunk initialises it from the separate .wasm asset (src/sync/load.ts). Vitest keeps
  // the default (Node) entry.
  resolve: process.env.VITEST ? {} : { alias: [{ find: /^@automerge\/automerge$/, replacement: '@automerge/automerge/slim' }] },
  // The app version, shown in Settings (Vitest applies `define` too).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 1420, strictPort: true },
  // Automerge ships WASM; pre-bundling would break its loading (sync only, loaded lazily).
  // Only the desktop page is scanned, not mobile.html or the pages built from it.
  optimizeDeps: { entries: ['index.html'], exclude: ['@automerge/automerge'] },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
    // The sync server (server/) is its own package with its own Vitest (Workers runtime).
    exclude: [...configDefaults.exclude, 'server/**'],
  },
})
