import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // The app version, shown in Settings (Vitest applies `define` too).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 1420, strictPort: true },
  // Automerge ships WASM; pre-bundling would break its loading (sync only, loaded lazily).
  optimizeDeps: { exclude: ['@automerge/automerge'] },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
    // The sync server (server/) is its own package with its own Vitest (Workers runtime).
    exclude: [...configDefaults.exclude, 'server/**'],
  },
})
