import * as Automerge from '@automerge/automerge'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseProject } from '../storage/files'
import { connect } from './memoryTransport'
import { Space, type Peer } from './space'
import { MemoryDocStorage } from './storage'
import { indexGenesis } from './twin'

const today = '2026-12-07'

const INBOX = `---
items:
  - id: i1
    text: Look into Spanish podcasts
    created: 2026-11-03
---
`

const PROJECT = `---
title: X
status: active
created: 2026-11-03
tasks:
  - id: t1
    title: Design the twin
    status: today
    created: 2026-11-03
    steps:
      - text: Read the spec
        done: false
      - text: Write the tests
        done: false
---
Notes.
`

const day = (date: string, ref: string) => `---
date: ${date}
planned:
  - ${ref}
done: []
---
A note for ${date}.
`

/** Every delivery is a microtask, so one macrotask later all exchanges have finished. */
/** Spaces opened by this file's tests (`settle` saves their local changes, which sends them). */
const opened: Space[] = []
async function openSpace(...args: Parameters<typeof Space.open>) {
  const s = await Space.open(...args)
  opened.push(s)
  return s
}
/**
 * Local changes go out once saved (~1 s batched, or `flush`): save them now, then let every
 * delivery (each a microtask) finish one macrotask later. Twice, for changes made while handling.
 */
const settle = async () => {
  for (let i = 0; i < 2; i++) {
    await Promise.all(opened.map((s) => s.flush().catch(() => {})))
    await new Promise<void>((r) => setTimeout(r, 0))
  }
}

/** Sync two spaces once, then disconnect. */
async function sync(x: Space, y: Space) {
  const link = connect(x, y)
  await settle()
  link.disconnect()
}

/** A link that delivers only messages whose key passes `allow`; `release` sends the held ones. */
function filtered(a: Space, b: Space, allow: (docKey: string) => boolean) {
  const held: [Space, string, Uint8Array][] = []
  let all = false
  const link = (to: Space): Peer => ({
    send(k, m) {
      if (all || allow(k)) queueMicrotask(() => to.receive(k, m))
      else held.push([to, k, m])
    },
  })
  a.attach(link(b))
  b.attach(link(a))
  return {
    release() {
      all = true
      for (const [to, k, m] of held.splice(0)) queueMicrotask(() => to.receive(k, m))
    },
    stop() { a.detach(); b.detach() },
  }
}

async function pair(spaceId = 's1') {
  const sa = new MemoryDocStorage()
  const sb = new MemoryDocStorage()
  const a = await openSpace(spaceId, sa)
  const b = await openSpace(spaceId, sb)
  return { a, b, sa, sb }
}

afterEach(() => vi.useRealTimers())

describe('Space', () => {
  it('a local text reaches a connected space and is reported there', async () => {
    const { a, b } = await pair()
    const seen: string[][] = []
    b.onRemote((paths) => seen.push(paths))
    const link = connect(a, b)
    a.setText('inbox.md', null, INBOX)
    await settle()
    expect(b.text('inbox.md')).toBe(INBOX)
    expect(b.paths()).toEqual(['inbox.md'])
    expect(seen.flat()).toContain('inbox.md')
    expect(seen.every((p) => p.length > 0)).toBe(true)
    link.disconnect()
  })

  describe('local changes go out only once saved', () => {
    const tick = () => new Promise<void>((r) => setTimeout(r, 0))

    it('a local edit is not sent before it is saved; the save (flush or the ~1 s timer) sends it', async () => {
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
      const link = connect(a, b)
      await tick()
      a.setText('inbox.md', null, INBOX)
      await tick()
      expect(b.text('inbox.md')).toBeNull()
      await a.flush()
      await tick()
      expect(b.text('inbox.md')).toBe(INBOX)
      a.remove('inbox.md')
      await tick()
      expect(b.paths()).toEqual(['inbox.md'])
      await a.flush()
      await tick()
      expect(b.paths()).toEqual([])
      link.disconnect()
    })

    it('the save timer sends local changes about a second later, batched', async () => {
      vi.useFakeTimers()
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
      const keys: string[] = []
      const link = connect(a, b, (k) => keys.push(k))
      await vi.advanceTimersByTimeAsync(1500)
      keys.length = 0
      a.setText('inbox.md', null, INBOX)
      a.setText('notes.md', null, 'one\n')
      a.setText('notes.md', 'one\n', 'one\ntwo\n')
      await vi.advanceTimersByTimeAsync(500)
      expect(keys).toEqual([])
      await vi.advanceTimersByTimeAsync(600)
      expect(b.text('notes.md')).toBe('one\ntwo\n')
      expect(b.text('inbox.md')).toBe(INBOX)
      link.disconnect()
    })

    it('nothing about an unsaved local change leaks in a reply to the peer', async () => {
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
      const link = connect(a, b)
      a.setText('notes.md', null, 'one\n')
      await a.flush()
      await tick()
      a.setText('notes.md', 'one\n', 'one\nA\n')
      b.setText('notes.md', 'one\n', 'one\nB\n')
      await b.flush() // B's change reaches A; A answers about notes.md
      await tick()
      expect(b.text('notes.md')).toBe('one\nB\n')
      await a.flush()
      await tick()
      expect(b.text('notes.md')).toBe(a.text('notes.md'))
      expect(b.text('notes.md')).toContain('A\n')
      link.disconnect()
    })

    it('a save that fails keeps the change unsent; the next good save sends it', async () => {
      const storage = new MemoryDocStorage()
      let fail = true
      const flaky = { load: (k: string) => storage.load(k), keys: () => storage.keys(),
        save: async (k: string, v: Uint8Array) => { if (fail) throw new Error('disk full'); return storage.save(k, v) } }
      const a = await Space.open('s1', flaky)
      const b = await Space.open('s1', new MemoryDocStorage())
      const link = connect(a, b)
      await tick()
      a.setText('notes.md', null, 'one\n')
      await expect(a.flush()).rejects.toThrow()
      await tick()
      expect(b.text('notes.md')).toBeNull()
      fail = false
      await a.flush()
      await tick()
      expect(b.text('notes.md')).toBe('one\n')
      link.disconnect()
    })

    it('a crash after a local edit but before its save: the peer never has it, so nothing is applied twice', async () => {
      const storage = new MemoryDocStorage()
      const a = await Space.open('s1', storage)
      const b = await Space.open('s1', new MemoryDocStorage())
      let link = connect(a, b)
      a.setText('notes.md', null, 'one\n')
      await a.flush()
      await tick()
      a.setText('notes.md', 'one\n', 'one\ntwo\n')
      await tick()
      link.disconnect() // crash: the edit was never saved, so never sent
      expect(b.text('notes.md')).toBe('one\n')
      const a2 = await Space.open('s1', storage)
      a2.setText('notes.md', 'one\n', 'one\ntwo\n') // made again from the file on disk
      await a2.flush()
      link = connect(a2, b)
      await tick()
      expect(b.text('notes.md')).toBe('one\ntwo\n')
      expect(a2.text('notes.md')).toBe('one\ntwo\n')
      link.disconnect()
    })

    it('a peer is told about a local change at once (changed), before it is sent', async () => {
      const a = await Space.open('s1', new MemoryDocStorage())
      let changed = 0
      const sent: string[] = []
      a.attach({ send: (k) => sent.push(k), changed: () => { changed++ } })
      sent.length = 0
      a.setText('notes.md', null, 'x\n')
      a.remove('notes.md')
      expect(changed).toBe(2)
      expect(sent).toEqual([])
      a.detach()
    })
  })

  it('delivers asynchronously, never inside the call', async () => {
    const { a, b } = await pair()
    const link = connect(a, b)
    await settle()
    a.setText('inbox.md', null, INBOX)
    expect(b.text('inbox.md')).toBeNull()
    await settle()
    expect(b.text('inbox.md')).toBe(INBOX)
    link.disconnect()
  })

  it('edits made on both sides while disconnected merge on reconnect', async () => {
    const { a, b } = await pair()
    let link = connect(a, b)
    a.setText('projects/x.md', null, PROJECT)
    await settle()
    link.disconnect()
    const renamed = PROJECT.replace('title: Design the twin', 'title: Design the file twin')
    const ticked = PROJECT.replace('Write the tests\n        done: false', 'Write the tests\n        done: true')
    a.setText('projects/x.md', PROJECT, renamed)
    b.setText('projects/x.md', PROJECT, ticked)
    await settle()
    expect(b.text('projects/x.md')).toBe(ticked) // nothing crosses while disconnected
    link = connect(a, b)
    await settle()
    expect(a.text('projects/x.md')).toBe(b.text('projects/x.md'))
    const p = parseProject('x', a.text('projects/x.md')!, today)
    expect(p.tasks[0].title).toBe('Design the file twin')
    expect(p.tasks[0].steps?.[1].done).toBe(true)
    link.disconnect()
  })

  it('the same path created on two devices offline (and other paths) all end up on both', async () => {
    const { a, b } = await pair()
    const inboxWith = (id: string, text: string) => `---\nitems:\n  - id: ${id}\n    text: ${text}\n    created: 2026-12-07\n---\n`
    a.setText('inbox.md', null, inboxWith('i1-aaaa', 'From A'))
    a.setText('notes.md', null, 'A notes\n')
    b.setText('inbox.md', null, inboxWith('i1-bbbb', 'From B'))
    b.setText('days/2026-12-07.md', null, day('2026-12-07', 'x/t1'))
    const link = connect(a, b)
    await settle()
    const all = ['days/2026-12-07.md', 'inbox.md', 'notes.md']
    expect(a.paths()).toEqual(all)
    expect(b.paths()).toEqual(all)
    expect(a.text('inbox.md')).toBe(b.text('inbox.md'))
    expect(a.text('inbox.md')).toContain('From A')
    expect(a.text('inbox.md')).toContain('From B')
    link.disconnect()
  })

  it('a removal reaches the other side, which reports the path and no longer lists it', async () => {
    const { a, b } = await pair()
    const link = connect(a, b)
    a.setText('projects/x.md', null, PROJECT)
    await settle()
    const seen: string[][] = []
    b.onRemote((paths) => seen.push(paths))
    a.remove('projects/x.md')
    expect(a.paths()).toEqual([])
    expect(a.text('projects/x.md')).toBeNull()
    await settle()
    expect(b.paths()).toEqual([])
    expect(b.text('projects/x.md')).toBeNull()
    expect(seen.flat()).toContain('projects/x.md')
    link.disconnect()
  })

  it('removedText: the last text of a removed path (null while live or never known)', async () => {
    const { a, b } = await pair()
    const link = connect(a, b)
    expect(a.removedText('projects/x.md')).toBeNull()
    a.setText('projects/x.md', null, PROJECT)
    expect(a.removedText('projects/x.md')).toBeNull()
    await settle()
    a.remove('projects/x.md')
    expect(a.removedText('projects/x.md')).toBe(PROJECT)
    await settle()
    expect(b.removedText('projects/x.md')).toBe(PROJECT)
    link.disconnect()
  })

  it('a local save of a removed path makes it live again', async () => {
    const { a, b } = await pair()
    const link = connect(a, b)
    a.setText('notes.md', null, 'one\n')
    await settle()
    a.remove('notes.md')
    await settle()
    b.setText('notes.md', null, 'two\n')
    await settle()
    expect(a.paths()).toEqual(['notes.md'])
    expect(a.text('notes.md')).toBe('two\n')
    link.disconnect()
  })

  describe('edit beats delete (§13.3)', () => {
    const edited = PROJECT.replace('Notes.', 'Notes edited on B.')

    it('A removes a project while B edits it offline → after reconnect it is live on both with B\'s edit', async () => {
      const { a, b } = await pair()
      let link = connect(a, b)
      a.setText('projects/x.md', null, PROJECT)
      await settle()
      link.disconnect()
      a.remove('projects/x.md')
      b.setText('projects/x.md', PROJECT, edited)
      const seenA: string[][] = []
      a.onRemote((paths) => seenA.push(paths))
      link = connect(a, b)
      await settle()
      expect(a.paths()).toEqual(['projects/x.md'])
      expect(b.paths()).toEqual(['projects/x.md'])
      expect(a.text('projects/x.md')).toBe(edited)
      expect(b.text('projects/x.md')).toBe(edited)
      expect(seenA.flat()).toContain('projects/x.md')
      link.disconnect()
    })

    it('the editing side revives it when the delete reaches it through another device', async () => {
      const a = await openSpace('s1', new MemoryDocStorage())
      const b = await openSpace('s1', new MemoryDocStorage())
      const c = await openSpace('s1', new MemoryDocStorage())
      let link = connect(a, b)
      a.setText('projects/x.md', null, PROJECT)
      await settle()
      link.disconnect()
      b.setText('projects/x.md', PROJECT, edited) // B edits offline
      link = connect(a, c)
      a.remove('projects/x.md')
      await settle()
      link.disconnect()
      expect(c.paths()).toEqual([]) // C has the delete, not B's edit
      const seenB: string[][] = []
      b.onRemote((paths) => seenB.push(paths))
      link = connect(b, c)
      await settle()
      link.disconnect()
      expect(b.paths()).toEqual(['projects/x.md'])
      expect(c.paths()).toEqual(['projects/x.md'])
      expect(c.text('projects/x.md')).toBe(edited)
      expect(seenB.flat()).not.toContain('projects/x.md') // B never saw it go away
      link = connect(c, a)
      await settle()
      link.disconnect()
      expect(a.paths()).toEqual(['projects/x.md'])
      expect(a.text('projects/x.md')).toBe(edited)
    })

    it('a stale device that only holds changes made before the delete does not bring the file back', async () => {
      const a = await openSpace('s1', new MemoryDocStorage())
      const b = await openSpace('s1', new MemoryDocStorage())
      const c = await openSpace('s1', new MemoryDocStorage())
      const sync = async (x: Space, y: Space) => {
        const link = connect(x, y)
        await settle()
        link.disconnect()
      }
      const d = await openSpace('s1', new MemoryDocStorage())
      a.setText('projects/x.md', null, PROJECT)
      await sync(a, b)
      await sync(a, d) // D has only the first version, then stays away
      b.setText('projects/x.md', PROJECT, edited)
      await sync(b, a) // A sees B's edit before deleting
      await sync(b, c) // C holds every pre-delete change, then stays away
      expect(c.text('projects/x.md')).toBe(edited)
      a.remove('projects/x.md')
      await sync(a, b)
      expect(b.paths()).toEqual([])
      await sync(c, b) // the stale device syncs its old changes
      await sync(c, a)
      await sync(d, a) // D receives pre-delete changes it never had, with the delete
      for (const s of [a, b, c, d]) {
        expect(s.paths()).toEqual([])
        expect(s.text('projects/x.md')).toBeNull()
      }
    })

    it('a pre-delete change the deleting side never saw still counts as concurrent (edit wins)', async () => {
      const a = await openSpace('s1', new MemoryDocStorage())
      const b = await openSpace('s1', new MemoryDocStorage())
      let link = connect(a, b)
      a.setText('projects/x.md', null, PROJECT)
      await settle()
      link.disconnect()
      b.setText('projects/x.md', PROJECT, edited) // made before A's delete in wall-clock time
      a.remove('projects/x.md')
      link = connect(b, a)
      await settle()
      expect(a.paths()).toEqual(['projects/x.md'])
      expect(a.text('projects/x.md')).toBe(edited)
      link.disconnect()
    })
    it('a delete made after seeing a revival is not swallowed by another device\'s concurrent revival', async () => {
      const [a, b, c] = await Promise.all([1, 2, 3].map(() => openSpace('s1', new MemoryDocStorage())))
      const p = 'projects/x.md'
      a.setText(p, null, PROJECT)
      await sync(a, b)
      await sync(a, c)
      a.remove(p)
      await sync(a, c) // C has the delete
      for (let i = 1; i <= 28; i++) c.setText(`days/2026-11-${String(i).padStart(2, '0')}.md`, null, day(`2026-11-${String(i).padStart(2, '0')}`, 'x/t1'))
      b.setText(p, PROJECT, edited)
      await sync(b, c) // C sees B's edit: live there
      expect(c.paths()).toContain(p)
      const f = filtered(a, b, (k) => k !== 'index') // A gets B's edit, not B's index
      await settle()
      f.stop()
      expect(a.paths()).toEqual([p])
      a.remove(p) // A deletes again, having seen the edit
      await sync(a, c)
      await sync(a, b)
      await sync(b, c)
      for (const s of [a, b, c]) expect(s.paths()).not.toContain(p)
    })

    it('the editing device never reports a removal while it lacks part of the delete\'s history', async () => {
      const { a, b } = await pair()
      const p = 'projects/x.md'
      a.setText(p, null, PROJECT)
      await sync(a, b)
      a.setText(p, PROJECT, PROJECT.replace('title: X', 'title: Y')) // B lacks this
      a.remove(p)
      b.setText(p, PROJECT, edited) // B edits offline
      const seen: [string[], boolean][] = []
      b.onRemote((paths) => seen.push([paths, b.paths().includes(p)]))
      const f = filtered(a, b, (k) => k === 'index') // the index arrives first
      await settle()
      expect(b.paths()).toEqual([p]) // undecided: still live, nothing reported
      expect(seen).toEqual([])
      f.release()
      await settle()
      f.stop()
      await sync(a, b)
      expect(seen.every(([, live]) => live)).toBe(true)
      expect(a.paths()).toEqual([p])
      expect(b.paths()).toEqual([p])
      expect(a.text(p)).toBe(b.text(p))
      expect(a.text(p)).toContain('Notes edited on B.')
    })

    it('KNOWN LIMIT: concurrent removals holding different content keep one set of heads; both sides agree', async () => {
      const { a, b } = await pair()
      const p = 'projects/x.md'
      a.setText(p, null, PROJECT)
      await sync(a, b)
      b.setText(p, PROJECT, edited)
      b.remove(p)
      a.remove(p)
      await sync(a, b)
      expect(a.paths()).toEqual(b.paths()) // either deleted or revived (B's content), the same on both
      if (a.paths().length) expect(a.text(p)).toBe(edited)
    })
  })

  it('a live entry without content here is not listed, reported or rendered until its content arrives', async () => {
    const { a, b } = await pair()
    a.setText('projects/x.md', null, PROJECT)
    const seen: [string[], (string | null)[]][] = []
    b.onRemote((paths) => seen.push([paths, paths.map((q) => b.text(q))]))
    const f = filtered(a, b, (k) => k === 'index')
    await settle()
    expect(b.paths()).toEqual([])
    expect(b.text('projects/x.md')).toBeNull()
    expect(seen).toEqual([])
    f.release()
    await settle()
    f.stop()
    expect(b.paths()).toEqual(['projects/x.md'])
    expect(seen).toEqual([[['projects/x.md'], [PROJECT]]])
  })

  it('a failed save stays unsaved and is retried by the next flush; the timer reports it', async () => {
    vi.useFakeTimers()
    const storage = new MemoryDocStorage()
    let fail = true
    const save = storage.save.bind(storage)
    storage.save = async (k, bytes) => { if (fail) throw new Error('disk full'); return save(k, bytes) }
    const issues: string[] = []
    const s = await openSpace('s1', storage, (m) => issues.push(m))
    s.setText('inbox.md', null, INBOX)
    await vi.advanceTimersByTimeAsync(1100)
    expect(issues.join()).toContain('disk full')
    await expect(s.flush()).rejects.toThrow('disk full')
    fail = false
    await s.flush()
    expect((await storage.keys()).sort()).toEqual(['f:inbox.md', 'index'])
    expect((await openSpace('s1', storage)).text('inbox.md')).toBe(INBOX)
  })

  it('flushes run one after another (a later save of a key never lands before an earlier one)', async () => {
    const storage = new MemoryDocStorage()
    const order: string[] = []
    const save = storage.save.bind(storage)
    let n = 0
    storage.save = async (k, bytes) => {
      const id = ++n
      if (id <= 2) await new Promise((r) => setTimeout(r, 20)) // the first flush is slow
      order.push(`${id}`)
      return save(k, bytes)
    }
    const s = await openSpace('s1', storage)
    s.setText('notes.md', null, 'one\n')
    const first = s.flush()
    await new Promise((r) => setTimeout(r, 5)) // the first save is under way
    s.setText('notes.md', 'one\n', 'two\n')
    await Promise.all([first, s.flush()])
    expect(order).toEqual(['1', '2', '3'])
    expect((await openSpace('s1', storage)).text('notes.md')).toBe('two\n')
  })

  it('close detaches, stops the timer and saves everything', async () => {
    const { a, b, sa } = await pair()
    const link = connect(a, b)
    a.setText('inbox.md', null, INBOX)
    await a.close()
    expect((await openSpace('s1', sa)).text('inbox.md')).toBe(INBOX)
    b.setText('notes.md', null, 'later\n')
    await settle()
    expect(a.text('notes.md')).toBeNull() // nothing arrives after close
    link.disconnect()
  })

  it('re-opening a space from the same storage restores texts and paths', async () => {
    const storage = new MemoryDocStorage()
    const a = await openSpace('s1', storage)
    a.setText('inbox.md', null, INBOX)
    a.setText('notes.md', null, 'kept\n')
    a.remove('notes.md')
    await a.flush()
    const again = await openSpace('s1', storage)
    expect(again.paths()).toEqual(['inbox.md'])
    expect(again.text('inbox.md')).toBe(INBOX)
    expect(again.text('notes.md')).toBeNull()
  })

  it('persists changes about a second later without flush', async () => {
    vi.useFakeTimers()
    const storage = new MemoryDocStorage()
    const a = await openSpace('s1', storage)
    await vi.advanceTimersByTimeAsync(1500)
    a.setText('inbox.md', null, INBOX)
    expect(await storage.load('f:inbox.md')).toBeNull()
    await vi.advanceTimersByTimeAsync(1100)
    expect(await storage.load('f:inbox.md')).not.toBeNull()
    expect((await storage.keys()).sort()).toEqual(['f:inbox.md', 'index'])
  })

  it('received changes are persisted too', async () => {
    const { a, b, sb } = await pair()
    const link = connect(a, b)
    a.setText('inbox.md', null, INBOX)
    await settle()
    await b.flush()
    const reopened = await openSpace('s1', sb)
    expect(reopened.text('inbox.md')).toBe(INBOX)
    link.disconnect()
  })

  it('an integer beyond the safe range throws and changes nothing (no doc, no index, nothing sent)', async () => {
    const { a, b } = await pair()
    const link = connect(a, b)
    await settle()
    const bad = `---\nitems:\n  - id: i1\n    text: x\n    created: 2026-12-07\n    n: 12345678901234567890\n---\n`
    expect(() => a.setText('inbox.md', null, bad)).toThrow()
    expect(a.paths()).toEqual([])
    expect(a.text('inbox.md')).toBeNull()
    await settle()
    expect(b.paths()).toEqual([])
    a.setText('inbox.md', null, INBOX)
    await settle()
    expect(b.text('inbox.md')).toBe(INBOX)
    link.disconnect()
  })

  it('refuses a path sync does not cover', async () => {
    const { a } = await pair()
    expect(() => a.setText('flow-issues.log', null, 'x')).toThrow()
    expect(() => a.setText('deleted/x.md', null, 'x')).toThrow()
    expect(a.paths()).toEqual([])
  })

  it('reports the index schema; a peer on schema 2 makes it 2 (the caller stops)', async () => {
    const { a } = await pair()
    expect(a.schema()).toBe(1)
    // A newer peer: the same index genesis, then schema raised.
    let remote = Automerge.change(Automerge.load<{ schema: number }>(indexGenesis('s1')), (d) => { d.schema = 2 })
    let state = Automerge.initSyncState()
    const toRemote: Uint8Array[] = []
    a.attach({ send: (key, msg) => { if (key === 'index') toRemote.push(msg) } })
    for (let round = 0; round < 10; round++) {
      let out: Uint8Array | null
      ;[state, out] = Automerge.generateSyncMessage(remote, state)
      if (out) a.receive('index', out)
      for (const msg of toRemote.splice(0)) [remote, state] = Automerge.receiveSyncMessage(remote, state, msg)
    }
    expect(a.schema()).toBe(2)
    a.detach()
  })

  it('index genesis is deterministic and holds schema 1 and an empty files map', () => {
    expect(indexGenesis('s1')).toEqual(indexGenesis('s1'))
    expect(indexGenesis('s1')).not.toEqual(indexGenesis('s2'))
    expect(Automerge.toJS(Automerge.load(indexGenesis('s1')))).toEqual({ schema: 1, files: {} })
  })

  it('800 day files created on A reach B in one connected session', async () => {
    const started = Date.now()
    const { a, b } = await pair()
    const paths: string[] = []
    const d0 = new Date(2025, 0, 1)
    for (let i = 0; i < 800; i++) {
      const d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i)
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const path = `days/${iso}.md`
      paths.push(path)
      a.setText(path, null, day(iso, `x/t${i}`))
    }
    let sent = 0
    const link = connect(a, b, () => sent++)
    await settle()
    expect(b.paths()).toEqual([...paths].sort())
    for (const p of paths) expect(b.text(p)).toBe(a.text(p))
    link.disconnect()
    const ms = Date.now() - started
    console.log(`800 day files: ${ms} ms, ${sent} messages`)
    expect(ms).toBeLessThan(10_000)
  }, 20_000)
  it('settled: only while attached and the peer has reported exactly our heads for every document', async () => {
    const { a, b } = await pair()
    a.setText('inbox.md', null, INBOX)
    expect(a.settled()).toBe(false) // no session
    const held = filtered(a, b, () => false)
    expect(a.settled()).toBe(false) // nothing heard back yet
    held.release()
    await settle()
    expect(a.settled()).toBe(true)
    expect(b.settled()).toBe(true)
    a.setText('notes.md', null, 'A note.\n')
    expect(a.settled()).toBe(false)
    expect(a.settled(new Set(['f:notes.md', 'index']))).toBe(true) // left out on request
    await settle()
    expect(a.settled()).toBe(true)
    held.stop()
    expect(a.settled()).toBe(false)
  })
  it('freezes once a received index has a newer schema: no reports, nothing sent', async () => {
    // A remote holding notes.md, its index at schema `schema` (raw Automerge docs, like the server).
    async function remoteWith(schema: number) {
      const src = new MemoryDocStorage()
      const a = await openSpace('s1', src)
      a.setText('notes.md', null, 'A note.\n')
      await a.close()
      const docs = new Map<string, Automerge.Doc<unknown>>()
      docs.set('f:notes.md', Automerge.load(src.docs.get('f:notes.md')!))
      docs.set('index', Automerge.change(Automerge.load<{ schema: number }>(src.docs.get('index')!), (d) => { d.schema = schema }))
      return docs
    }
    async function run(schema: number) {
      const docs = await remoteWith(schema)
      const states = new Map<string, Automerge.SyncState>()
      const b = await openSpace('s1', new MemoryDocStorage())
      const seen: string[][] = []
      b.onRemote((p) => seen.push(p))
      let sent = 0
      const reply = (k: string) => {
        const [st, msg] = Automerge.generateSyncMessage(docs.get(k)!, states.get(k) ?? Automerge.initSyncState())
        states.set(k, st)
        if (msg) queueMicrotask(() => b.receive(k, msg))
      }
      b.attach({
        send(k, m) {
          sent++
          queueMicrotask(() => {
            const [d, st] = Automerge.receiveSyncMessage(docs.get(k) ?? Automerge.init(), states.get(k) ?? Automerge.initSyncState(), m)
            docs.set(k, d)
            states.set(k, st)
            reply(k)
          })
        },
      })
      await settle() // the index exchange
      const sentAfterIndex = sent
      reply('f:notes.md')
      await settle()
      return { b, seen, sentAfterIndex, get sent() { return sent } }
    }

    const ok = await run(1) // control: the same flow at schema 1 reports and answers
    expect(ok.seen.flat()).toContain('notes.md')
    expect(ok.sent).toBeGreaterThan(ok.sentAfterIndex)

    const frozen = await run(2)
    expect(frozen.b.schema()).toBe(2)
    expect(frozen.seen).toEqual([])
    expect(frozen.sent).toBe(frozen.sentAfterIndex)
    frozen.b.setText('inbox.md', null, INBOX)
    expect(frozen.sent).toBe(frozen.sentAfterIndex)
  })
})
