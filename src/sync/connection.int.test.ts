// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { Connection, createSpace, rotate, type SyncStatus } from './connection'
import { Space } from './space'
import { MemoryDocStorage } from './storage'

/**
 * Two spaces syncing through a real server. Skipped unless SYNC_URL is set, e.g.:
 *   (cd server && npx wrangler dev --local)   # then
 *   SYNC_URL=http://localhost:8787 npm test -- src/sync/connection.int.test.ts
 */
const SYNC_URL = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.SYNC_URL

const INBOX = `---
items:
  - id: i1
    text: Look into Spanish podcasts
    created: 2026-11-03
---
`

async function until(what: string, ok: () => boolean, ms = 10_000) {
  const started = Date.now()
  while (!ok()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

async function device(spaceId: string) {
  const space = await Space.open(spaceId, new MemoryDocStorage())
  cleanup.push(() => space.close())
  return space
}

function connectTo(space: Space, p: { spaceId: string; secret: string }, issues: string[] = []) {
  const c = new Connection(SYNC_URL!, p, space, undefined, { onIssue: (m) => issues.push(m) })
  const seen: SyncStatus[] = []
  c.onStatus((s) => seen.push(s))
  cleanup.push(() => c.stop())
  c.start()
  return { c, seen, issues }
}

describe.skipIf(!SYNC_URL)('Connection against a real server', () => {
  it('two devices converge both ways; a new code stops the other device', async () => {
    const p = await createSpace(SYNC_URL!)
    const a = await device(p.spaceId)
    const b = await device(p.spaceId)
    a.setText('inbox.md', null, INBOX)
    const ca = connectTo(a, p)
    const cb = connectTo(b, p)

    await until('b has the inbox', () => b.text('inbox.md') === INBOX)
    b.setText('notes.md', null, 'From B.\n')
    await until('a has the note', () => a.text('notes.md') === 'From B.\n')
    await until('both synced', () => ca.c.status() === 'synced' && cb.c.status() === 'synced')
    expect(a.paths()).toEqual(b.paths())

    // A third device starting late catches up from the server alone.
    const late = await device(p.spaceId)
    const cl = connectTo(late, p)
    await until('late device synced', () => cl.c.status() === 'synced')
    expect(late.text('inbox.md')).toBe(INBOX)
    expect(late.text('notes.md')).toBe('From B.\n')
    cl.c.stop()

    // A rotates: the server drops every socket (4001); both reconnect with the old code and are denied.
    const next = await rotate(SYNC_URL!, p)
    await until('b denied', () => cb.c.status() === 'denied')
    await until('a denied (old code)', () => ca.c.status() === 'denied')
    expect(cb.seen).toContain('offline')
    expect(cb.issues.some((m) => m.includes('code'))).toBe(true)

    // A carries on with the new code; its edit reaches the server.
    ca.c.stop()
    const ca2 = connectTo(a, next)
    a.setText('notes.md', 'From B.\n', 'From B.\nAnd A.\n')
    await until('a synced with the new code', () => ca2.c.status() === 'synced')
    const check = await device(p.spaceId)
    const cc = connectTo(check, next)
    await until('new device sees the edit', () => cc.c.status() === 'synced' && check.text('notes.md') === 'From B.\nAnd A.\n')
  }, 30_000)
})
