/**
 * The sync server's base URL for this build: `VITE_SYNC_URL` (baked in by CI from the repository
 * variable `SYNC_URL`), else `http://localhost:8787` in dev (`wrangler dev`), else '' — a release
 * built without a server has no Sync section at all. A production build only takes an `https://`
 * URL (the pairing secret travels over it); any other is treated as no server (`vite build` warns).
 */
export function syncUrl(env: { VITE_SYNC_URL?: string; DEV: boolean }): string {
  const url = (env.VITE_SYNC_URL ?? '').trim()
  if (url) return env.DEV || /^https:\/\//i.test(url) ? url : ''
  return env.DEV ? 'http://localhost:8787' : ''
}

/** A set `VITE_SYNC_URL` that a production build ignores (not https), else null (vite.config.ts warns). */
export function refusedSyncUrl(env: { VITE_SYNC_URL?: string }): string | null {
  const url = (env.VITE_SYNC_URL ?? '').trim()
  return url && !syncUrl({ VITE_SYNC_URL: url, DEV: false }) ? url : null
}
