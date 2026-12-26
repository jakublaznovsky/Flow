import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureIdSuffix, nextTaskId } from '../model/ids'
import { MemoryFileStore } from '../storage/fileStore'
import { drain, FakeSocket, serve } from '../sync/fakeSocket'
import type { Frame } from '../sync/protocol'
import { Space } from '../sync/space'
import { MemoryDocStorage } from '../sync/storage'
import { MemorySettings, SYNC_CODE } from '../ui/settings'
import { joinMobile, openMobile, startNewMobile, stopMobile, type MobileDeps, type MobileSession } from './session'

const today = () => '2026-12-07'
const LOG = 'flow-issues.log'
const SPACE = 'A'.repeat(21) + 'a'
const OTHER = 'B'.repeat(21) + 'b'
const SECRET = 's'.repeat(22)
const codeOf = (space: string, secret = SECRET) => `flow1.${space}.${secret}`
const inbox = (text: string) => `---\nitems:\n  - id: i1\n    text: ${text}\n    created: 2026-12-07\n---\n`
const suffixed = () => nextTaskId([{ id: 't1' }]) !== 't2'

/** A `DocStorage` root per space, as on the phone. */
class Roots {
  readonly all = new Map<string, MemoryDocStorage>()
  for = (spaceId: string): MemoryDocStorage => {
    if (!this.all.has(spaceId)) this.all.set(spaceId, new MemoryDocStorage())
    return this.all.get(spaceId)!
  }
}

/** A phone and the sync server's side of each space; `online: false` = the server never answers. */
function phone() {
  const docs = new Roots()
  const local = new MemoryFileStore()
  const servers = new Map<string, Space>()
  const net = { online: true, onFrame: undefined as ((socket: FakeSocket, f: Frame) => boolean) | undefined }
  const deps: MobileDeps = {
    storageFor: docs.for,
    cacheFor: new Roots().for,
    local,
    baseUrl: 'http://sync.test',
    socket: (url) => {
      const s = new FakeSocket(url)
      const server = servers.get(url.split('/').at(-1)!)
      if (net.online && server) queueMicrotask(() => serve(s, server, net.onFrame && ((f) => net.onFrame!(s, f))))
      return s as unknown as WebSocket
    },
  }
  const serverFor = async (spaceId: string) => {
    const space = await Space.open(spaceId, new MemoryDocStorage())
    servers.set(spaceId, space)
    cleanup.push(() => space.close())
    return space
  }
  return { docs, local, deps, net, settings: new MemorySettings(), serverFor, log: () => local.files[LOG] ?? '' }
}

let cleanup: (() => Promise<void>)[] = []
const live = <T extends MobileSession | null>(s: T): NonNullable<T> => {
  if (!s) throw new Error('no session')
  cleanup.push(() => s.stop())
  return s
}
const settled = async (p: Promise<void>) => {
  let done = false
  void p.then(() => { done = true })
  await drain()
  return done
}

beforeEach(() => { FakeSocket.all = [] })
afterEach(async () => {
  for (const f of cleanup.reverse()) await f()
  cleanup = []
  expect(suffixed()).toBe(false) // every session gave the id suffix back
  configureIdSuffix(null)
})

describe('joinMobile', () => {
  it('something that is not a code: null, settings unchanged, a running session untouched', async () => {
    const p = phone()
    expect(await joinMobile('garbage', p.settings, p.deps, today)).toBeNull()
    expect(await p.settings.get(SYNC_CODE)).toBeUndefined()

    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    expect(await joinMobile('garbage', p.settings, p.deps, today)).toBeNull()
    expect(await p.settings.get(SYNC_CODE)).toBe(codeOf(SPACE))
    expect(FakeSocket.all[0].closedWith).toBeNull()
    expect(s.status()).toBe('syncing')
  })

  it('stores the code; `ready` resolves once the space has arrived, with its files readable', async () => {
    const p = phone()
    const server = await p.serverFor(SPACE)
    server.setText('inbox.md', null, inbox('From the computer'))
    await server.flush()
    const s = live(await joinMobile(` ${codeOf(SPACE)}\n`, p.settings, p.deps, today))
    expect(await p.settings.get(SYNC_CODE)).toBe(codeOf(SPACE))
    expect(s.code).toBe(codeOf(SPACE))
    await s.ready
    expect(s.status()).toBe('synced')
    const seen: string[] = []
    const off = s.onStatus((st) => seen.push(st))
    await s.store.write('notes.md', 'Note\n')
    await s.flush()
    await vi.waitFor(() => expect(seen).toEqual(['syncing', 'synced']))
    off()
    expect(await s.store.read('inbox.md')).toBe(inbox('From the computer'))
  })

  it('a space without files is ready once synced; `ready` waits while there is no answer', async () => {
    const p = phone()
    await p.serverFor(SPACE)
    p.net.online = false
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    expect(await settled(s.ready)).toBe(false)
    p.net.online = true
    FakeSocket.all[0].drop()
    expect(s.status()).toBe('offline')
    window.dispatchEvent(new Event('online'))
    await s.ready
    expect(s.status()).toBe('synced')
  })

  describe('a document that never syncs', () => {
    /** The computer has an inbox and notes; the server never sends the notes, so the status stays `syncing`. */
    async function stuck() {
      const p = phone()
      const server = await p.serverFor(SPACE)
      server.setText('inbox.md', null, inbox('Here'))
      server.setText('notes.md', null, 'Too large\n')
      await server.flush()
      p.net.onFrame = (_, f) => !(f.t === 'sync' && f.doc === 'f:notes.md')
      vi.useFakeTimers()
      cleanup.push(async () => { vi.useRealTimers() })
      const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
      await vi.waitFor(async () => expect(await s.store.read('inbox.md')).toBe(inbox('Here')))
      expect(s.status()).toBe('syncing')
      return s
    }

    it('`ready` resolves 10 s after the first files arrived', async () => {
      const s = await stuck()
      await vi.advanceTimersByTimeAsync(9_500)
      expect(await settled(s.ready)).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(s.status()).toBe('syncing')
      expect(await settled(s.ready)).toBe(true)
    })

    it('a stop ends the wait', async () => {
      const s = await stuck()
      await s.stop()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await settled(s.ready)).toBe(false)
    })
  })

  it('a refused code is a status: the session opens, `ready` waits, one log line without the secret', async () => {
    const p = phone()
    await p.serverFor(SPACE)
    p.net.onFrame = (socket, f) => {
      if (f.t === 'hello') queueMicrotask(() => socket.deliver({ t: 'denied', reason: 'secret' }))
      return false
    }
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await vi.waitFor(() => expect(s.status()).toBe('denied'))
    vi.useFakeTimers()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    expect(await settled(s.ready)).toBe(false)
    await vi.waitFor(() => expect(p.log()).toMatch(/ {2}sync {2}the server did not accept this device's code/))
    expect(p.log()).not.toContain(SECRET)
  })

  it('a space that does not open: rejects, the code is not kept, one log line', async () => {
    const p = phone()
    p.docs.for(SPACE).keys = async () => { throw new Error('disk error') }
    await expect(joinMobile(codeOf(SPACE), p.settings, p.deps, today)).rejects.toThrow('disk error')
    expect(await p.settings.get(SYNC_CODE)).toBeUndefined()
    expect(suffixed()).toBe(false)
    expect(p.log().split('\n').filter(Boolean)).toHaveLength(1)
    expect(p.log()).toContain('disk error')
  })

  it('a code that cannot be stored: rejects, with the session closed', async () => {
    const p = phone()
    p.settings.set = async () => { throw new Error('keychain locked') }
    await expect(joinMobile(codeOf(SPACE), p.settings, p.deps, today)).rejects.toThrow('keychain locked')
    expect(FakeSocket.all[0].closedWith).toBe(1000)
    expect(suffixed()).toBe(false)
  })

  it('the same space with a new code while a session runs: the old one is saved and closed before the space opens again', async () => {
    const p = phone()
    const first = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await first.store.write('inbox.md', inbox('Not saved yet'))
    const next = codeOf(SPACE, 'n'.repeat(22))
    const second = live(await joinMobile(next, p.settings, p.deps, today))
    expect(FakeSocket.all[0].closedWith).toBe(1000)
    expect(await second.store.read('inbox.md')).toBe(inbox('Not saved yet'))
    expect(await p.settings.get(SYNC_CODE)).toBe(next)
    expect(suffixed()).toBe(true)
    // Stopping the replaced session does not forget the new one's code.
    await stopMobile(first, p.settings)
    expect(await p.settings.get(SYNC_CODE)).toBe(next)
    expect(FakeSocket.all[1].closedWith).toBeNull()
  })

  it('a save or a removal through the replaced session rejects and never reaches the new one\'s documents', async () => {
    const p = phone()
    const a = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await a.store.write('inbox.md', inbox('One'))
    const b = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await b.store.write('inbox.md', inbox('Two'))
    await b.flush()
    await expect(a.store.write('inbox.md', inbox('Late'))).rejects.toThrow('the sync session was closed')
    await expect(a.store.remove('inbox.md')).rejects.toThrow('the sync session was closed')
    await new Promise((r) => setTimeout(r, 1300)) // past the space's save timer
    const stored = await Space.open(SPACE, p.docs.for(SPACE))
    cleanup.push(() => stored.close())
    expect(stored.text('inbox.md')).toBe(inbox('Two'))
  })

  it('another space: the first one\'s documents stay as they are', async () => {
    const p = phone()
    const first = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await first.store.write('inbox.md', inbox('First'))
    await stopMobile(first, p.settings)
    const before = new Map(p.docs.for(SPACE).docs)
    const second = live(await joinMobile(codeOf(OTHER), p.settings, p.deps, today))
    expect(await second.store.read('inbox.md')).toBeNull()
    await second.store.write('inbox.md', inbox('Second'))
    await second.flush()
    expect(p.docs.for(SPACE).docs).toEqual(before)
  })
})

describe('openMobile', () => {
  it('no code: null', async () => {
    const p = phone()
    expect(await openMobile(p.settings, p.deps, today)).toBeNull()
    expect(FakeSocket.all).toHaveLength(0)
  })

  it('a stored code that is not one: null, logged once per app run, left as it is', async () => {
    const p = phone()
    await p.settings.set(SYNC_CODE, 'garbage')
    expect(await openMobile(p.settings, p.deps, today)).toBeNull()
    expect(await p.settings.get(SYNC_CODE)).toBe('garbage')
    expect(await openMobile(p.settings, p.deps, today)).toBeNull() // the app comes back to the front
    expect(p.log().match(/not valid/g)).toHaveLength(1)
  })

  it('a code that cannot be read: rejects (not null), nothing is stored or opened; the next try works', async () => {
    const p = phone()
    await p.settings.set(SYNC_CODE, codeOf(SPACE))
    const get = vi.spyOn(p.settings, 'get').mockRejectedValueOnce(new Error('keychain locked'))
    const set = vi.spyOn(p.settings, 'set')
    await expect(openMobile(p.settings, p.deps, today)).rejects.toThrow('keychain locked')
    expect(p.docs.all.size).toBe(0)
    expect(live(await openMobile(p.settings, p.deps, today)).code).toBe(codeOf(SPACE))
    expect(get).toHaveBeenCalledTimes(2)
    expect(set).not.toHaveBeenCalled()
  })

  it('without a network: opens, and is ready at once when it holds files', async () => {
    const p = phone()
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await s.store.write('inbox.md', inbox('Offline'))
    await s.stop() // the app is closed: the code stays
    const again = live(await openMobile(p.settings, p.deps, today))
    expect(await settled(again.ready)).toBe(true)
    expect(again.status()).toBe('syncing')
    expect(await again.store.read('inbox.md')).toBe(inbox('Offline'))
  })

  it('called twice at once: one session at a time, the last one stays open', async () => {
    const p = phone()
    await p.settings.set(SYNC_CODE, codeOf(SPACE))
    const [a, b] = await Promise.all([openMobile(p.settings, p.deps, today), openMobile(p.settings, p.deps, today)])
    live(a)
    live(b)
    expect(FakeSocket.all.map((s) => s.closedWith)).toEqual([1000, null])
  })
})

describe('startNewMobile', () => {
  it('makes a space and stores its code; no file is written', async () => {
    const p = phone()
    const server = await p.serverFor(SPACE)
    const s = live(await startNewMobile(p.settings, { ...p.deps, createSpace: async () => ({ spaceId: SPACE, secret: SECRET }) }, today))
    expect(await p.settings.get(SYNC_CODE)).toBe(codeOf(SPACE))
    expect(s.code).toBe(codeOf(SPACE))
    await s.ready
    expect(server.paths()).toEqual([])
    expect(await s.store.list('')).toEqual([])
    expect(p.local.files).toEqual({})
  })

  it('server not reached: rejects, nothing is stored, a running session stays', async () => {
    const p = phone()
    live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await expect(startNewMobile(p.settings, { ...p.deps, createSpace: async () => { throw new Error('fetch failed') } }, today)).rejects.toThrow('fetch failed')
    expect(await p.settings.get(SYNC_CODE)).toBe(codeOf(SPACE))
    expect(FakeSocket.all[0].closedWith).toBeNull()
    expect(p.log()).toContain('fetch failed')
  })
})

describe('startNewMobile while the server has not answered', () => {
  it('holds nothing up; an answer that comes after another session was opened does not replace it', async () => {
    const p = phone()
    await p.settings.set(SYNC_CODE, codeOf(SPACE))
    let answer = (_: { spaceId: string; secret: string }) => {}
    const late = startNewMobile(p.settings, { ...p.deps, createSpace: () => new Promise((r) => { answer = r }) }, today)
    const s = live(await openMobile(p.settings, p.deps, today))
    expect(s.code).toBe(codeOf(SPACE))
    answer({ spaceId: OTHER, secret: SECRET })
    await expect(late).rejects.toThrow('another session was opened')
    expect(await p.settings.get(SYNC_CODE)).toBe(codeOf(SPACE))
    expect(FakeSocket.all.map((f) => f.closedWith)).toEqual([null])
    expect(p.log()).toContain('another session was opened')
  })
})

describe('flush and stop', () => {
  it('`flush` resolves after the documents are saved; it rejects and logs when one was not', async () => {
    const p = phone()
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    const storage = p.docs.for(SPACE)
    const save = storage.save.bind(storage)
    storage.save = async (key, bytes) => {
      await new Promise((r) => setTimeout(r, 5))
      await save(key, bytes)
    }
    await s.store.write('inbox.md', inbox('Just typed'))
    expect(storage.docs.has('f:inbox.md')).toBe(false)
    await s.flush()
    expect(storage.docs.has('f:inbox.md')).toBe(true)

    storage.save = async () => { throw new Error('disk full') }
    await s.store.write('inbox.md', inbox('Again'))
    await expect(s.flush()).rejects.toThrow('disk full')
    expect(p.log()).toContain('disk full')
    storage.save = save
  })

  it('`stopMobile` sends and saves the last edit, clears the code and keeps the documents; joining again shows them', async () => {
    const p = phone()
    const server = await p.serverFor(SPACE)
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await s.ready
    await s.store.write('inbox.md', inbox('Last edit'))
    await stopMobile(s, p.settings)
    await drain()
    expect(server.text('inbox.md')).toBe(inbox('Last edit'))
    expect(await p.settings.get(SYNC_CODE)).toBeNull()
    expect(await p.docs.for(SPACE).keys()).toContain('f:inbox.md')
    expect(FakeSocket.all[0].closedWith).toBe(1000)
    expect(suffixed()).toBe(false)

    const again = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    expect(await settled(again.ready)).toBe(true)
    expect(await again.store.read('inbox.md')).toBe(inbox('Last edit'))
  })

  it('a code that cannot be cleared: rejects with the session closed; trying again works', async () => {
    const p = phone()
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    vi.spyOn(p.settings, 'set').mockRejectedValueOnce(new Error('keychain locked'))
    await expect(stopMobile(s, p.settings)).rejects.toThrow('keychain locked')
    expect(FakeSocket.all[0].closedWith).toBe(1000)
    expect(suffixed()).toBe(false)
    await stopMobile(s, p.settings)
    expect(await p.settings.get(SYNC_CODE)).toBeNull()
  })

  it('documents that cannot be saved do not keep a session open: logged, closed, code cleared; a later flush writes nothing', async () => {
    const p = phone()
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await s.store.write('inbox.md', inbox('Lost'))
    const storage = p.docs.for(SPACE)
    const save = vi.spyOn(storage, 'save').mockRejectedValue(new Error('disk full'))
    await stopMobile(s, p.settings)
    expect(await p.settings.get(SYNC_CODE)).toBeNull()
    expect(FakeSocket.all[0].closedWith).toBe(1000)
    expect(p.log()).toContain('disk full')
    save.mockClear()
    await s.flush()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('wake', () => {
  it('after a long time away, changes of the computer arrive although the old socket never closed', async () => {
    const p = phone()
    const server = await p.serverFor(SPACE)
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    await vi.waitFor(() => expect(s.status()).toBe('synced'))
    server.detach() // half-dead: neither side is told
    server.setText('inbox.md', null, inbox('Meanwhile'))
    await server.flush()
    await drain()
    expect(await s.store.read('inbox.md')).toBeNull()
    expect(s.status()).toBe('synced') // which is not true
    s.wake(5 * 60_000)
    await vi.waitFor(async () => expect(await s.store.read('inbox.md')).toBe(inbox('Meanwhile')))
    await vi.waitFor(() => expect(s.status()).toBe('synced'))
  })

  it('a stopped session opens no socket', async () => {
    const p = phone()
    await p.serverFor(SPACE)
    const s = live(await joinMobile(codeOf(SPACE), p.settings, p.deps, today))
    const stopping = s.stop()
    s.wake(5 * 60_000)
    await stopping
    expect(FakeSocket.all).toHaveLength(1)
  })
})
