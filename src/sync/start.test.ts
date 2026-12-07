import { afterEach, describe, expect, it } from 'vitest'
import { configureIdSuffix, nextTaskId } from '../model/ids'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from '../ui/settings'
import { startSync, SYNC_CODE } from './start'
import { MemoryDocStorage } from './storage'
import { decode, encode, type Frame } from './protocol'

const TODAY = '2026-12-07'
const SECRET = 's'.repeat(22)
const code = (space: string) => `flow1.${space}.${SECRET}`

/** A socket that never opens (no server in tests). */
class QuietSocket {
  readyState = 0
  onopen: unknown = null
  onmessage: unknown = null
  onclose: unknown = null
  onerror: unknown = null
  send() {}
  close() {}
}

async function start(space: string) {
  const settings = new MemorySettings()
  await settings.set(SYNC_CODE, code(space))
  const docs = new MemoryDocStorage()
  const s = await startSync(new MemoryFileStore(), settings, () => docs, 'http://sync.test', () => TODAY, {
    socket: () => new QuietSocket() as unknown as WebSocket,
  })
  if (!s) throw new Error('not started')
  return s
}

const project = [{ id: 't1' }]
const suffixed = () => /^t2-[0-9a-z]{4}$/.test(nextTaskId(project))

afterEach(() => configureIdSuffix(null))

describe('id suffix while sessions run', () => {
  it('stopping an older (late) session keeps the suffix for a session still running; the last stop clears it', async () => {
    const late = await start('A'.repeat(21) + 'a')
    const live = await start('B'.repeat(21) + 'b')
    expect(suffixed()).toBe(true)
    await late.stop()
    expect(suffixed()).toBe(true)
    // A second stop of the same session does not count twice.
    await late.stop()
    expect(suffixed()).toBe(true)
    await live.stop()
    expect(nextTaskId(project)).toBe('t2')
  })
})

/** A socket that opens at once and answers hello like the server: ok for `secret`, denied for any other. */
class ServerSocket {
  static all: ServerSocket[] = []
  static secret = SECRET
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: unknown = null
  hello: string | null = null
  constructor() {
    ServerSocket.all.push(this)
    setTimeout(() => { this.readyState = 1; this.onopen?.() }, 0)
  }
  send(data: string) {
    const f = decode(data)
    if (f?.t !== 'hello') return
    this.hello = f.secret
    const answer: Frame = f.secret === ServerSocket.secret ? { t: 'ok' } : { t: 'denied', reason: 'secret' }
    setTimeout(() => this.onmessage?.({ data: encode(answer) }), 0)
  }
  close() { this.readyState = 3 }
  /** The server closes it (4001 = the secret was rotated). */
  drop(code: number) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code })
  }
}

describe('New code (rotate)', () => {
  it('the connection is paused before the new secret is made: no reconnect with the old code, no denial logged, no "Not syncing" or "Offline" shown', async () => {
    ServerSocket.all = []
    ServerSocket.secret = SECRET
    const settings = new MemorySettings()
    const space = 'A'.repeat(21) + 'a'
    await settings.set(SYNC_CODE, code(space))
    const docs = new MemoryDocStorage()
    const inner = new MemoryFileStore()
    const next = 'n'.repeat(22)
    const s = await startSync(inner, settings, () => docs, 'http://sync.test', () => TODAY, {
      socket: () => new ServerSocket() as unknown as WebSocket,
      rotate: async (_url, p) => {
        // The server: the new secret replaces the old one, then every socket of the space closes with 4001.
        ServerSocket.secret = next
        for (const ws of ServerSocket.all) ws.drop(4001)
        await new Promise((r) => setTimeout(r, 0))
        return { spaceId: p.spaceId, secret: next }
      },
    })
    if (!s) throw new Error('not started')
    const seen: string[] = []
    s.onStatus((st) => seen.push(st))
    await new Promise((r) => setTimeout(r, 20))
    expect(['synced', 'syncing']).toContain(s.status())
    const before = ServerSocket.all.length
    expect(await s.rotate()).toBe(`flow1.${space}.${next}`)
    await new Promise((r) => setTimeout(r, 400)) // past the 200 ms rotation retry
    expect(ServerSocket.all.slice(before).filter((ws) => ws.hello === SECRET)).toEqual([])
    expect(seen).not.toContain('denied')
    expect(seen).not.toContain('offline')
    expect(inner.files['flow-issues.log'] ?? '').not.toMatch(/did not accept|no connection/)
    expect(await settings.get(SYNC_CODE)).toBe(`flow1.${space}.${next}`)
    await s.stop()
  })

  it('a failed rotate (server unreachable) reconnects with the old code, which still works', async () => {
    ServerSocket.all = []
    ServerSocket.secret = SECRET
    const settings = new MemorySettings()
    const space = 'B'.repeat(21) + 'b'
    await settings.set(SYNC_CODE, code(space))
    const docs = new MemoryDocStorage()
    const s = await startSync(new MemoryFileStore(), settings, () => docs, 'http://sync.test', () => TODAY, {
      socket: () => new ServerSocket() as unknown as WebSocket,
      rotate: async () => { throw new Error('fetch failed') },
    })
    if (!s) throw new Error('not started')
    await new Promise((r) => setTimeout(r, 20))
    await expect(s.rotate()).rejects.toThrow('fetch failed')
    await new Promise((r) => setTimeout(r, 20))
    expect(['synced', 'syncing']).toContain(s.status())
    expect(ServerSocket.all.at(-1)!.hello).toBe(SECRET)
    expect(ServerSocket.all.at(-1)!.readyState).toBe(1)
    await s.stop()
  })
})

describe('the Flow folder recorded with the space', () => {
  const inbox = (text: string) => `---\nitems:\n  - id: i1\n    text: ${text}\n    created: 2026-12-01\n---\n`
  const space = 'C'.repeat(21) + 'c'
  async function startIn(fs: MemoryFileStore, docs: MemoryDocStorage, folder?: string) {
    const settings = new MemorySettings()
    await settings.set(SYNC_CODE, code(space))
    const s = await startSync(fs, settings, () => docs, 'http://sync.test', () => TODAY, {
      socket: () => new QuietSocket() as unknown as WebSocket,
    }, folder)
    if (!s) throw new Error('not started')
    return s
  }
  const log = (fs: MemoryFileStore) => (fs.files['flow-issues.log'] ?? '').split('\n').filter(Boolean)

  it('a first start records the folder and moves nothing; the same folder again reconciles as usual', async () => {
    const docs = new MemoryDocStorage()
    const fs = new MemoryFileStore({ 'inbox.md': inbox('Synced') })
    await (await startIn(fs, docs, '/home/me/Flow')).stop()
    expect(new TextDecoder().decode(docs.docs.get('folder'))).toBe('"/home/me/Flow"')
    // Edited while Flow was closed, same folder: merged in, nothing moved.
    fs.files['inbox.md'] = inbox('Edited while closed')
    const s = await startIn(fs, docs, '/home/me/Flow')
    await s.stop()
    expect(fs.files['inbox.md']).toBe(inbox('Edited while closed'))
    expect(Object.keys(fs.files).some((p) => p.startsWith('before-sync-'))).toBe(false)
    expect(log(fs)).toEqual([])
  })

  it('another folder (an older copy): its synced files are moved aside, the synced files written, one log line; the space keeps its text', async () => {
    const docs = new MemoryDocStorage()
    const first = new MemoryFileStore({ 'inbox.md': inbox('Synced') })
    await (await startIn(first, docs, '/home/me/Flow')).stop()
    const copy = new MemoryFileStore({ 'inbox.md': inbox('Old copy'), 'README.md': '# Flow\n', 'notes.md': '' })
    const s = await startIn(copy, docs, 'D:/Backup/Flow')
    await s.stop()
    expect(copy.files[`before-sync-${TODAY}/inbox.md`]).toBe(inbox('Old copy'))
    expect(copy.files[`before-sync-${TODAY}/notes.md`]).toBe('')
    expect(copy.files['inbox.md']).toBe(inbox('Synced'))
    expect(copy.files['notes.md']).toBeUndefined()
    expect(copy.files['README.md']).toBe('# Flow\n')
    const lines = log(copy)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`  sync  this Flow folder is not the one this device synced before; its files were moved to before-sync-${TODAY}/`))
    expect(new TextDecoder().decode(docs.docs.get('folder'))).toBe('"D:/Backup/Flow"')
    // Started again in that folder: nothing more moves.
    await (await startIn(copy, docs, 'D:/Backup/Flow')).stop()
    expect(Object.keys(copy.files).filter((p) => p.startsWith('before-sync-'))).toHaveLength(2)
    expect(log(copy)).toHaveLength(1)
  })

  it('a move that fails records nothing and does not sync (the folder is left as it was, one log line)', async () => {
    const docs = new MemoryDocStorage()
    await (await startIn(new MemoryFileStore({ 'inbox.md': inbox('Synced') }), docs, '/a')).stop()
    const fs = new MemoryFileStore({ 'inbox.md': inbox('Old copy') })
    const broken = Object.assign(Object.create(fs), {
      write: async (p: string, t: string) => { if (p.startsWith('before-sync-')) throw new Error('disk full'); fs.files[p] = t },
    }) as MemoryFileStore
    const settings = new MemorySettings()
    await settings.set(SYNC_CODE, code(space))
    const s = await startSync(broken, settings, () => docs, 'http://sync.test', () => TODAY, { socket: () => new QuietSocket() as unknown as WebSocket }, '/b')
    expect(s).toBeNull()
    expect(fs.files['inbox.md']).toBe(inbox('Old copy'))
    expect(new TextDecoder().decode(docs.docs.get('folder'))).toBe('"/a"')
    expect(log(fs).some((l) => l.includes('could not start syncing') && l.includes('disk full'))).toBe(true)
  })
})
