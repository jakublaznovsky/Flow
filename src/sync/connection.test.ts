import * as Automerge from '@automerge/automerge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Connection, createSpace, rotate, type SyncStatus } from './connection'
import { drain, FakeSocket, serve } from './fakeSocket'
import { fromBase64, toBase64, type Frame } from './protocol'
import { Space } from './space'
import { MemoryDocStorage } from './storage'
import { indexGenesis } from './twin'

const BASE = 'http://sync.test'
const SPACE_ID = 'AbCdEfGhIjKlMnOpQrSt_-'
const SECRET = 'QUJDREVGR0hJSktMTU5PUA'
const pairing = { spaceId: SPACE_ID, secret: SECRET }

const INBOX = (text: string) => `---
items:
  - id: i1
    text: ${text}
    created: 2026-11-03
---
`

const factory = (url: string) => new FakeSocket(url) as unknown as WebSocket
const last = () => FakeSocket.all[FakeSocket.all.length - 1]

/** A storage whose index document says `schema`. */
function storageWithSchema(schema: number) {
  const storage = new MemoryDocStorage()
  const index = Automerge.change(Automerge.load<{ schema: number }>(indexGenesis(SPACE_ID)), (d) => { d.schema = schema })
  storage.docs.set('index', Automerge.save(index))
  return storage
}

let spaces: Space[] = []
let connections: Connection[] = []
async function open(storage = new MemoryDocStorage()) {
  const s = await Space.open(SPACE_ID, storage)
  spaces.push(s)
  return s
}

function conn(...args: ConstructorParameters<typeof Connection>) {
  const c = new Connection(...args)
  connections.push(c)
  return c
}

function track(c: Connection) {
  const seen: SyncStatus[] = []
  c.onStatus((s) => seen.push(s))
  return seen
}

beforeEach(() => {
  FakeSocket.all = []
  spaces = []
  connections = []
})

afterEach(async () => {
  for (const c of connections) c.stop()
  vi.useRealTimers()
  for (const s of spaces) await s.close()
})

describe('Connection', () => {
  it('connects to the ws URL and sends hello (secret, schema 1) as the first frame', async () => {
    const client = await open()
    const c = conn('https://sync.example/', pairing, client, factory)
    c.start()
    expect(last().url).toBe(`wss://sync.example/sync/${SPACE_ID}`)
    expect(last().url).not.toContain(SECRET)
    last().open()
    expect(last().sent).toEqual([{ t: 'hello', secret: SECRET, schema: 1 }])
    c.stop()

    const d = conn(BASE, pairing, client, factory)
    d.start()
    expect(last().url).toBe(`ws://sync.test/sync/${SPACE_ID}`)
    d.stop()
  })

  it('is syncing until the initial exchange is done, then synced; data crosses both ways', async () => {
    const server = await open()
    const other = await open()
    other.setText('notes.md', null, 'From the server side.\n')
    await other.flush() // local changes go out once saved
    // put `other`'s document on the server first
    const relay = await import('./memoryTransport')
    const link = relay.connect(other, server)
    await drain()
    link.disconnect()

    const client = await open()
    client.setText('inbox.md', null, INBOX('From the client'))
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    const seen = track(c)
    c.start()
    expect(c.status()).toBe('syncing')
    serve(last(), server)
    expect(last().sent[0].t).toBe('hello')
    await drain()
    expect(c.status()).toBe('synced')
    expect(seen.at(-1)).toBe('synced')
    expect(seen).not.toContain('offline')
    expect(client.text('notes.md')).toBe('From the server side.\n')
    expect(server.text('inbox.md')).toBe(INBOX('From the client'))
    c.stop()
  })

  it('goes back to syncing on a local edit and to synced once the server has it', async () => {
    const server = await open()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    serve(last(), server)
    await drain()
    expect(c.status()).toBe('synced')
    const seen = track(c)
    client.setText('notes.md', null, 'An edit.\n')
    expect(c.status()).toBe('syncing')
    await drain()
    expect(c.status()).toBe('syncing') // not sent before it is saved
    expect(server.text('notes.md')).toBeNull()
    await client.flush()
    await drain()
    expect(c.status()).toBe('synced')
    expect(seen).toEqual(['syncing', 'synced'])
    expect(server.text('notes.md')).toBe('An edit.\n')
    c.stop()
  })

  it('is not synced before the server has answered for every document', async () => {
    const server = await open()
    const client = await open()
    client.setText('notes.md', null, 'x\n')
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    const held: Frame[] = []
    // the server says ok but never answers sync frames
    serve(last(), server, (f) => { if (f.t === 'sync') held.push(f); return f.t === 'hello' })
    await drain()
    expect(held.length).toBeGreaterThan(0)
    expect(c.status()).toBe('syncing')
    c.stop()
  })

  it('is offline when the socket closes and reconnects with back-off 1 s, 2 s, 4 s … 60 s, reset after ok', async () => {
    vi.useFakeTimers()
    const client = await open()
    const server = await open()
    const c = conn(BASE, pairing, client, factory)
    const seen = track(c)
    c.start()
    last().drop()
    expect(c.status()).toBe('offline')
    expect(seen).toEqual(['syncing', 'offline'])
    expect(FakeSocket.all).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(FakeSocket.all).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeSocket.all).toHaveLength(2)

    const gaps = [2000, 4000, 8000, 16000, 32000, 60000, 60000]
    for (const gap of gaps) {
      last().drop()
      await vi.advanceTimersByTimeAsync(gap - 1)
      const n = FakeSocket.all.length
      await vi.advanceTimersByTimeAsync(1)
      expect(FakeSocket.all.length, `after ${gap} ms`).toBe(n + 1)
    }

    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.status()).toBe('synced')
    last().drop()
    expect(c.status()).toBe('offline')
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeSocket.all.length).toBe(gaps.length + 3)
    c.stop()
  })

  it('stays offline (not syncing) while reconnect attempts fail', async () => {
    vi.useFakeTimers()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().drop()
    await vi.advanceTimersByTimeAsync(1000)
    last().open()
    expect(c.status()).toBe('offline')
    c.stop()
  })

  it('logs going offline once per offline streak (not per retry, not for a rotation close)', async () => {
    vi.useFakeTimers()
    const server = await open()
    const client = await open()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    last().drop()
    await vi.advanceTimersByTimeAsync(1000)
    last().drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(issues).toHaveLength(1)
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    last().drop(4001)
    expect(issues).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(300)
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    last().drop()
    expect(issues).toHaveLength(2)
    expect(issues.join()).not.toContain(SECRET)
    c.stop()
  })

  it('closes and retries (offline, back-off) when ok does not come within 15 s', async () => {
    vi.useFakeTimers()
    const server = await open()
    const client = await open()
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().open() // hello sent, never answered
    await vi.advanceTimersByTimeAsync(14_999)
    expect(c.status()).toBe('syncing')
    await vi.advanceTimersByTimeAsync(1)
    expect(c.status()).toBe('offline')
    expect(FakeSocket.all[0].closedWith).not.toBeNull()
    FakeSocket.all[0].onclose?.({ code: 1006 }) // its late close event changes nothing
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeSocket.all).toHaveLength(2)
    // the timer is cleared on ok: no close 15 s later
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(c.status()).toBe('synced')
    expect(last().closedWith).toBeNull()
    c.stop()
    await server.flush()
    await client.flush()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop and a denial clear the hello timer', async () => {
    vi.useFakeTimers()
    const client = await open()
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    expect(vi.getTimerCount()).toBe(1)
    c.stop()
    expect(vi.getTimerCount()).toBe(0)
    const d = conn(BASE, pairing, client, factory)
    d.start()
    last().open()
    last().deliver({ t: 'denied', reason: 'secret' })
    expect(vi.getTimerCount()).toBe(0)
  })

  describe('wake (the phone app is back)', () => {
    const MINUTE = 60_000

    it('while waiting for a retry: connects now, with the back-off started over', async () => {
      vi.useFakeTimers()
      const client = await open()
      const c = conn(BASE, pairing, client, factory)
      c.start()
      for (const wait of [1000, 2000, 4000]) {
        last().drop()
        vi.advanceTimersByTime(wait)
      }
      last().drop() // the next retry would be in 8 s
      const n = FakeSocket.all.length
      c.wake(0)
      expect(FakeSocket.all).toHaveLength(n + 1)
      last().drop()
      vi.advanceTimersByTime(1000)
      expect(FakeSocket.all).toHaveLength(n + 2)
      vi.advanceTimersByTime(8000) // the timer from before is gone
      expect(FakeSocket.all).toHaveLength(n + 2)
    })

    it('open, after a long time away: a new socket, never `offline`, and changes made meanwhile are sent', async () => {
      const client = await open()
      const server = await open()
      const c = conn(BASE, pairing, client, factory)
      c.start()
      serve(last(), server)
      await drain()
      expect(c.status()).toBe('synced')
      const old = last()
      old.server = null // half-dead: takes frames, never answers
      client.setText('inbox.md', null, INBOX('Written on the train'))
      await client.flush() // sent into the void
      client.setText('notes.md', null, 'Not saved yet\n')
      const seen = track(c)
      c.wake(MINUTE)
      expect(old.closedWith).toBe(1000)
      expect(last()).not.toBe(old)
      serve(last(), server)
      old.drop() // its late close changes nothing
      await drain()
      await client.flush()
      await drain()
      expect(server.text('inbox.md')).toBe(INBOX('Written on the train'))
      expect(server.text('notes.md')).toBe('Not saved yet\n')
      expect(c.status()).toBe('synced')
      expect(seen).not.toContain('offline')
      expect(FakeSocket.all).toHaveLength(2)

      seen.length = 0
      c.wake(MINUTE) // nothing to send: "Synced" is not claimed until the server answers
      expect(seen).toEqual(['syncing'])
      serve(last(), server)
      await drain()
      expect(seen.at(-1)).toBe('synced')
      expect(seen).not.toContain('offline')
    })

    it('open, after a short time away: nothing happens', async () => {
      const client = await open()
      const c = conn(BASE, pairing, client, factory)
      c.start()
      serve(last(), await open())
      await drain()
      const seen = track(c)
      c.wake(10_000)
      expect(FakeSocket.all).toHaveLength(1)
      expect(seen).toEqual([])
    })

    it('still connecting: a socket from before a long time away is replaced, a new one is left alone', async () => {
      const client = await open()
      const c = conn(BASE, pairing, client, factory)
      c.start()
      c.wake(0)
      expect(FakeSocket.all).toHaveLength(1)
      c.wake(MINUTE)
      expect(FakeSocket.all).toHaveLength(2)
      expect(FakeSocket.all[0].closedWith).toBe(1000)
    })

    it('never wakes a connection that was refused, is outdated, was stopped or has not started', async () => {
      const refused = conn(BASE, pairing, await open(), factory)
      refused.wake(MINUTE)
      expect(FakeSocket.all).toHaveLength(0)
      refused.start()
      last().open()
      last().deliver({ t: 'denied', reason: 'secret' })
      const outdated = conn(BASE, pairing, await open(storageWithSchema(2)), factory)
      outdated.start()
      const stopped = conn(BASE, pairing, await open(), factory)
      stopped.start()
      stopped.stop()
      const n = FakeSocket.all.length
      for (const c of [refused, outdated, stopped]) c.wake(MINUTE)
      expect(FakeSocket.all).toHaveLength(n)
      expect(refused.status()).toBe('denied')
      expect(outdated.status()).toBe('outdated')
    })
  })

  it('start with a space already at a newer schema → outdated without opening a socket', async () => {
    const client = await open(storageWithSchema(2))
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    const seen = track(c)
    c.start()
    expect(c.status()).toBe('outdated')
    expect(seen).toEqual(['outdated'])
    expect(FakeSocket.all).toHaveLength(0)
    expect(issues).toHaveLength(1)
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all).toHaveLength(0)
  })

  it('reconnects at once on the window online event', async () => {
    vi.useFakeTimers()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().drop()
    await vi.advanceTimersByTimeAsync(500)
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeSocket.all).toHaveLength(2) // the pending retry was replaced, not added to
    window.dispatchEvent(new Event('online')) // already connecting: nothing new
    expect(FakeSocket.all).toHaveLength(2)
    c.stop()
  })

  it('denied:secret → denied, logged, no retry', async () => {
    vi.useFakeTimers()
    const client = await open()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    last().open()
    last().deliver({ t: 'denied', reason: 'secret' })
    expect(c.status()).toBe('denied')
    last().drop(1008)
    expect(c.status()).toBe('denied')
    await vi.advanceTimersByTimeAsync(120_000)
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all).toHaveLength(1)
    expect(issues).toHaveLength(1)
    expect(issues[0]).not.toContain(SECRET)
    c.stop()
  })

  it('denied:unknown-space → denied', async () => {
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().open()
    last().deliver({ t: 'denied', reason: 'unknown-space' })
    expect(c.status()).toBe('denied')
    c.stop()
  })

  it('denied:schema → outdated, no retry; the log says the server is older than this Flow', async () => {
    vi.useFakeTimers()
    const client = await open()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    last().open()
    last().deliver({ t: 'denied', reason: 'schema' })
    expect(c.status()).toBe('outdated')
    expect(issues).toEqual(['sync: the sync server is older than this Flow (it does not know this schema); not syncing until the server is updated'])
    last().drop(1008)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(FakeSocket.all).toHaveLength(1)
    c.stop()
  })

  it('an index with a newer schema arriving from the server → outdated, socket closed, no retry', async () => {
    vi.useFakeTimers()
    // A raw Automerge server (a Space at schema 2 would itself be frozen): ok, then the index.
    const index = Automerge.change(Automerge.load<{ schema: number }>(indexGenesis(SPACE_ID)), (d) => { d.schema = 2 })
    const client = await open()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    const socket = last()
    socket.server = (f) => {
      if (f.t !== 'hello') return
      queueMicrotask(() => {
        socket.deliver({ t: 'ok' })
        const [, msg] = Automerge.generateSyncMessage(index, Automerge.initSyncState())
        socket.deliver({ t: 'sync', doc: 'index', msg: toBase64(msg!) })
      })
    }
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    // the first message carries only heads; answer the client's request with the changes
    const req = socket.sent.filter((f): f is Extract<Frame, { t: 'sync' }> => f.t === 'sync' && f.doc === 'index').at(-1)!
    let st = Automerge.initSyncState()
    ;[st] = Automerge.generateSyncMessage(index, st)
    ;[, st] = Automerge.receiveSyncMessage(index, st, fromBase64(req.msg)!)
    const [, changes] = Automerge.generateSyncMessage(index, st)
    socket.deliver({ t: 'sync', doc: 'index', msg: toBase64(changes!) })
    expect(client.schema()).toBe(2)
    expect(c.status()).toBe('outdated')
    expect(socket.closedWith).toBe(1000)
    expect(issues).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(FakeSocket.all).toHaveLength(1)
    c.stop()
  })

  it('after a rotation close (4001) reconnects promptly with its pairing; the old secret is then denied', async () => {
    vi.useFakeTimers()
    const server = await open()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.status()).toBe('synced')
    last().drop(4001)
    expect(c.status()).toBe('offline')
    await vi.advanceTimersByTimeAsync(300)
    expect(FakeSocket.all).toHaveLength(2)
    last().open()
    expect(last().sent).toEqual([{ t: 'hello', secret: SECRET, schema: 1 }])
    last().deliver({ t: 'denied', reason: 'secret' })
    expect(c.status()).toBe('denied')
    c.stop()
  })

  it('repeated 4001 closes do not grow the back-off', async () => {
    vi.useFakeTimers()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    for (let i = 0; i < 5; i++) {
      last().drop(4001)
      await vi.advanceTimersByTimeAsync(300)
    }
    expect(FakeSocket.all).toHaveLength(6)
    c.stop()
  })

  it('ignores everything from a socket that has been replaced', async () => {
    vi.useFakeTimers()
    const server = await open()
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    const old = last()
    old.open()
    old.drop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeSocket.all).toHaveLength(2)
    const seen = track(c)
    old.deliver({ t: 'ok' })
    old.deliver({ t: 'denied', reason: 'secret' })
    old.onclose?.({ code: 1006 })
    expect(seen).toEqual([])
    expect(c.status()).toBe('offline')
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeSocket.all).toHaveLength(2)
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.status()).toBe('synced')
    c.stop()
  })

  it('ignores sync frames before ok and malformed frames', async () => {
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().open()
    last().deliver({ t: 'sync', doc: 'index', msg: toBase64(new Uint8Array([1, 2, 3])) })
    last().onmessage?.({ data: 'garbage' })
    last().onmessage?.({ data: new ArrayBuffer(4) })
    expect(c.status()).toBe('syncing')
    expect(last().sent.map((f) => f.t)).toEqual(['hello'])
    c.stop()
  })

  it('logs a sync message that does not apply, without crashing', async () => {
    const client = await open()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    last().open()
    last().deliver({ t: 'ok' })
    expect(() => last().deliver({ t: 'sync', doc: 'index', msg: toBase64(new Uint8Array([1, 2, 3])) })).not.toThrow()
    expect(issues).toHaveLength(1)
    c.stop()
  })

  it('a refused (too large) document goes to onIssue once and does not keep the status at syncing', async () => {
    const server = await open()
    const client = await open()
    client.setText('notes.md', null, 'Big.\n')
    await client.flush()
    const issues: string[] = []
    const c = conn(BASE, pairing, client, factory, { onIssue: (m) => issues.push(m) })
    c.start()
    const socket = last()
    // the server refuses notes.md: drops what it gets for it and says so
    serve(socket, server, (f) => {
      if (f.t === 'sync' && f.doc === 'f:notes.md') {
        queueMicrotask(() => socket.deliver({ t: 'refused', doc: 'f:notes.md', reason: 'too-large' }))
        return false
      }
      return true
    })
    await drain()
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('notes.md')
    expect(c.status()).toBe('synced')
    expect(server.text('notes.md')).toBeNull()
    c.stop()
  })

  it('stop closes the socket, detaches the space, removes listeners and leaves no timers', async () => {
    vi.useFakeTimers()
    const server = await open()
    const client = await open()
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    const seen = track(c)
    c.start()
    serve(last(), server)
    await vi.advanceTimersByTimeAsync(0)
    await client.flush()
    const socket = last()
    c.stop()
    await server.flush()
    expect(socket.closedWith).toBe(1000)
    const sentBefore = socket.sent.length
    socket.readyState = 1 // even if it were still open, nothing more is sent
    client.setText('notes.md', null, 'after stop\n')
    expect(socket.sent.length).toBe(sentBefore)
    await client.flush()
    expect(vi.getTimerCount()).toBe(0)
    window.dispatchEvent(new Event('online'))
    socket.onclose?.({ code: 1006 })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(FakeSocket.all).toHaveLength(1)
    const n = seen.length
    c.start() // a stopped connection stays stopped
    expect(FakeSocket.all).toHaveLength(1)
    expect(seen).toHaveLength(n)
  })

  it('stop while waiting to retry cancels the retry', async () => {
    vi.useFakeTimers()
    const client = await open()
    await client.flush()
    const c = conn(BASE, pairing, client, factory)
    c.start()
    last().drop()
    expect(vi.getTimerCount()).toBe(1)
    c.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a socket factory that throws counts as a failed attempt', async () => {
    vi.useFakeTimers()
    const client = await open()
    let calls = 0
    const c = conn(BASE, pairing, client, () => { calls++; throw new Error('no network') })
    c.start()
    expect(c.status()).toBe('offline')
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(2)
    c.stop()
  })

  it('onStatus returns an unsubscribe function', async () => {
    const client = await open()
    const c = conn(BASE, pairing, client, factory)
    const seen: SyncStatus[] = []
    const off = c.onStatus((s) => seen.push(s))
    off()
    c.start()
    last().drop()
    expect(seen).toEqual([])
    c.stop()
  })
})

describe('createSpace / rotate', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('creates a space with a fresh secret, sending only its hash', async () => {
    const calls: [string, RequestInit][] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init])
      return new Response(JSON.stringify({ spaceId: SPACE_ID }), { status: 201 })
    }))
    const p = await createSpace('http://sync.test/')
    expect(p.spaceId).toBe(SPACE_ID)
    expect(p.secret).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(calls[0][0]).toBe('http://sync.test/spaces')
    expect(calls[0][1].method).toBe('POST')
    const body = JSON.parse(calls[0][1].body as string)
    expect(body).toEqual({ secretHash: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(calls[0][1].body).not.toContain(p.secret)
  })

  it('rejects when the server does not create the space', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"rate-limited"}', { status: 429 })))
    await expect(createSpace(BASE)).rejects.toThrow(/429/)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"spaceId":"bad id"}', { status: 201 })))
    await expect(createSpace(BASE)).rejects.toThrow()
  })

  it('rotates to a new secret, authenticated with the old one', async () => {
    const calls: [string, RequestInit][] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init])
      return new Response(null, { status: 204 })
    }))
    const next = await rotate(BASE, pairing)
    expect(next.spaceId).toBe(SPACE_ID)
    expect(next.secret).not.toBe(SECRET)
    expect(calls[0][0]).toBe(`${BASE}/spaces/${SPACE_ID}/rotate`)
    const body = JSON.parse(calls[0][1].body as string)
    expect(body.secret).toBe(SECRET)
    expect(body.newSecretHash).toMatch(/^[0-9a-f]{64}$/)
    expect(calls[0][1].body).not.toContain(next.secret)
  })

  it('rotate rejects on 403', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })))
    await expect(rotate(BASE, pairing)).rejects.toThrow(/403/)
  })
})
