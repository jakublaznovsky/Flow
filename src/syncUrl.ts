/**
 * The sync server's base URL for this build: `VITE_SYNC_URL` (baked in by CI from the repository
 * variable `SYNC_URL`), else `http://localhost:8787` in dev (`wrangler dev`), else '' — a release
 * built without a server has no Sync section at all.
 */
export function syncUrl(env: { VITE_SYNC_URL?: string; DEV: boolean }): string {
  const url = (env.VITE_SYNC_URL ?? '').trim()
  if (url) return url
  return env.DEV ? 'http://localhost:8787' : ''
}
