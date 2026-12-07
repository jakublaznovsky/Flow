/// <reference types="vite/client" />

/** The app version from package.json, injected by Vite `define` (also in Vitest). */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** The sync server's base URL, baked in at build time (CI); dev defaults to http://localhost:8787. */
  readonly VITE_SYNC_URL?: string
}
