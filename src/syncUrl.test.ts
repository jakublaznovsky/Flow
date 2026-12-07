import { describe, expect, it } from 'vitest'
import { refusedSyncUrl, syncUrl } from './syncUrl'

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

describe('syncUrl in a production build', () => {
  it('a URL that is not https means no sync (the secret never travels unencrypted)', () => {
    expect(syncUrl({ VITE_SYNC_URL: 'http://flow-sync.example.workers.dev', DEV: false })).toBe('')
    expect(syncUrl({ VITE_SYNC_URL: 'ws://flow-sync.example.workers.dev', DEV: false })).toBe('')
    expect(syncUrl({ VITE_SYNC_URL: 'flow-sync.example.workers.dev', DEV: false })).toBe('')
    expect(syncUrl({ VITE_SYNC_URL: ' HTTPS://flow-sync.example.workers.dev ', DEV: false })).toBe('HTTPS://flow-sync.example.workers.dev')
  })

  it('dev keeps an http URL (a local server)', () => {
    expect(syncUrl({ VITE_SYNC_URL: 'http://192.168.1.5:8787', DEV: true })).toBe('http://192.168.1.5:8787')
  })

  it('refusedSyncUrl names a set URL a production build ignores (the build warns), else null', () => {
    expect(refusedSyncUrl({ VITE_SYNC_URL: 'http://x.test' })).toBe('http://x.test')
    expect(refusedSyncUrl({ VITE_SYNC_URL: 'https://x.test' })).toBeNull()
    expect(refusedSyncUrl({})).toBeNull()
    expect(refusedSyncUrl({ VITE_SYNC_URL: ' ' })).toBeNull()
  })
})
