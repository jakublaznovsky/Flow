import { describe, expect, it } from 'vitest'
import { syncUrl } from './syncUrl'

describe('syncUrl', () => {
  it('uses the URL baked in at build time, in dev and in production', () => {
    expect(syncUrl({ VITE_SYNC_URL: 'https://flow-sync.example.workers.dev', DEV: false })).toBe('https://flow-sync.example.workers.dev')
    expect(syncUrl({ VITE_SYNC_URL: 'https://flow-sync.example.workers.dev', DEV: true })).toBe('https://flow-sync.example.workers.dev')
  })

  it('dev without a URL talks to wrangler dev', () => {
    expect(syncUrl({ DEV: true })).toBe('http://localhost:8787')
  })

  it('a production build without a URL (variable not set: empty or blank) has no sync', () => {
    expect(syncUrl({ DEV: false })).toBe('')
    expect(syncUrl({ VITE_SYNC_URL: '', DEV: false })).toBe('')
    expect(syncUrl({ VITE_SYNC_URL: '  ', DEV: false })).toBe('')
  })
})
