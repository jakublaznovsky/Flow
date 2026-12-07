import * as Automerge from '@automerge/automerge'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseProject } from '../storage/files'
import { connect } from './memoryTransport'
import { Space } from './space'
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
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

async function pair(spaceId = 's1') {
  const sa = new MemoryDocStorage()
  const sb = new MemoryDocStorage()
  const a = await Space.open(spaceId, sa)
  const b = await Space.open(spaceId, sb)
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
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
      const c = await Space.open('s1', new MemoryDocStorage())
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
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
      const c = await Space.open('s1', new MemoryDocStorage())
      const sync = async (x: Space, y: Space) => {
        const link = connect(x, y)
        await settle()
        link.disconnect()
      }
      const d = await Space.open('s1', new MemoryDocStorage())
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
      const a = await Space.open('s1', new MemoryDocStorage())
      const b = await Space.open('s1', new MemoryDocStorage())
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
  })

  it('re-opening a space from the same storage restores texts and paths', async () => {
    const storage = new MemoryDocStorage()
    const a = await Space.open('s1', storage)
    a.setText('inbox.md', null, INBOX)
    a.setText('notes.md', null, 'kept\n')
    a.remove('notes.md')
    await a.flush()
    const again = await Space.open('s1', storage)
    expect(again.paths()).toEqual(['inbox.md'])
    expect(again.text('inbox.md')).toBe(INBOX)
    expect(again.text('notes.md')).toBeNull()
  })

  it('persists changes about a second later without flush', async () => {
    vi.useFakeTimers()
    const storage = new MemoryDocStorage()
    const a = await Space.open('s1', storage)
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
    const reopened = await Space.open('s1', sb)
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
})
