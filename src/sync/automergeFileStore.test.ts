import * as Automerge from '@automerge/automerge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addInboxItem, editInboxItem } from '../model/inbox'
import { configureIdSuffix, randomIdSuffix } from '../model/ids'
import { emptyFlow } from '../model/types'
import { MemoryFileStore } from '../storage/fileStore'
import { runFileStoreContract } from '../storage/fileStoreContract'
import { ensureFolder, loadFlow, saveFlow } from '../storage/flowRepo'
import { splitFrontmatter } from '../storage/frontmatter'
import { AutomergeFileStore } from './automergeFileStore'
import { connect } from './memoryTransport'
import { Space } from './space'
import { MemoryDocStorage } from './storage'
import { indexGenesis } from './twin'

const today = '2026-12-07'
const LOG = 'flow-issues.log'
const P = 'projects/a.md'

const project = (title: string, body = 'Notes.\n') => `---\ntitle: ${title}\nstatus: active\ncreated: 2026-12-07\ntasks: []\n---\n${body}`
/** Valid YAML that Flow's strict parser refuses (no title). */
const BROKEN = '---\nstatus: active\ncreated: 2026-12-07\ntasks: []\n---\nNotes.\n'
const inbox = (...texts: string[]) => texts.length === 0
  ? '---\nitems: []\n---\n'
  : `---\nitems:\n${texts.map((t) => `  - id: ${t.toLowerCase()}\n    text: ${t}\n    created: 2026-12-07\n`).join('')}---\n`

const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const lines = (fs: MemoryFileStore) => (fs.files[LOG] ?? '').split('\n').filter(Boolean)

async function phone(docs = new MemoryDocStorage(), cache = new MemoryDocStorage(), local = new MemoryFileStore()) {
  const space = await Space.open('s1', docs)
  const store = await AutomergeFileStore.open(space, local, cache, () => today)
  const seen: string[][] = []
  await store.watch((paths) => seen.push(paths))
  return { space, store, docs, cache, local, seen }
}
type Phone = Awaited<ReturnType<typeof phone>>

const settle = async (...phones: Phone[]) => {
  for (let i = 0; i < 5; i++) {
    await Promise.all(phones.map((p) => p.space.flush()))
    await tick()
  }
}
/** Save everything, then open it again as after an app restart. */
const restart = async (p: Phone) => {
  await p.store.flush()
  await p.store.close()
  await p.space.close()
  return phone(p.docs, p.cache, p.local)
}

runFileStoreContract('AutomergeFileStore', async () => (await phone()).store)

describe('AutomergeFileStore', () => {
  // As on the phone: suffixes are on before the store opens.
  beforeEach(() => configureIdSuffix(randomIdSuffix))
  afterEach(() => configureIdSuffix(null))

  it('refuses a text that does not parse: nothing changes, one log line', async () => {
    const { store, space, local } = await phone()
    await store.write('inbox.md', '---\nnot: [valid\n---\n')
    expect(await store.read('inbox.md')).toBeNull()
    expect(space.paths()).not.toContain('inbox.md')
    expect(lines(local)).toHaveLength(1)
    expect(lines(local)[0]).toContain('inbox.md')
  })

  it('last good shown when merged twin fails to parse', async () => {
    const { store, space, local } = await phone()
    await store.write(P, project('A'))
    space.setText(P, project('A'), BROKEN)
    expect(await store.read(P)).toBe(project('A'))
    expect(await store.read(P)).toBe(project('A'))
    expect(await store.list('projects')).toEqual(['a.md'])
    expect(lines(local)).toHaveLength(1)
  })

  it('the last good text survives a restart', async () => {
    let p = await phone()
    await p.store.write(P, project('A'))
    p.space.setText(P, project('A'), BROKEN)
    p = await restart(p)
    expect(p.space.text(P)).toBe(BROKEN)
    expect(await p.store.read(P)).toBe(project('A'))
    expect(await p.store.list('projects')).toEqual(['a.md'])
  })

  it('open seeds the last good text of documents this store never wrote, and prefers them to an older cached one', async () => {
    let p = await phone()
    await p.store.write(P, project('Old'))
    await p.store.flush()
    await p.store.close()
    p.space.setText(P, project('Old'), project('New')) // changed without the store (e.g. a crash before its cache was saved)
    p.space.setText('projects/b.md', null, project('B'))
    p = await restart(p)
    p.space.setText(P, project('New'), BROKEN)
    p.space.setText('projects/b.md', project('B'), BROKEN)
    expect(await p.store.read(P)).toBe(project('New'))
    p = await restart(p)
    expect(await p.store.read(P)).toBe(project('New'))
    expect(await p.store.read('projects/b.md')).toBe(project('B'))
  })

  it('a removed path never comes back through the cache', async () => {
    let p = await phone()
    await p.store.write(P, project('A'))
    p.space.setText(P, project('A'), BROKEN)
    await p.store.remove(P)
    expect(await p.store.read(P)).toBeNull()
    expect(await p.store.list('projects')).toEqual([])
    p = await restart(p)
    expect(await p.store.read(P)).toBeNull()
    p.space.setText(P, null, BROKEN) // live again, but no version since the removal ever parsed
    p = await restart(p)
    expect(await p.store.read(P)).toBeNull()
  })

  /** The cache as it is, but reading an entry fails. */
  const unreadable = (cache: MemoryDocStorage) =>
    Object.assign(Object.create(cache) as MemoryDocStorage, { load: async () => { throw new Error('busy') } })

  it.each(['here', 'on another device'])('a path removed %s never comes back through a cached text that could not be read at the start', async (where) => {
    let p = await phone()
    await p.store.write(P, project('A'))
    p.space.setText(P, project('A'), BROKEN)
    p = await restart(p)
    await p.store.close()
    p = await phone(p.docs, unreadable(p.cache), p.local)
    expect(await p.store.read(P)).toBeNull()
    if (where === 'here') await p.store.remove(P)
    else {
      const b = await phone()
      const link = connect(p.space, b.space)
      await settle(p, b)
      b.space.remove(P)
      await settle(p, b)
      link.disconnect()
    }
    expect(p.space.text(P)).toBeNull()
    await p.store.flush()
    await p.store.close()
    p.space.setText(P, null, BROKEN)
    await p.space.close()
    p = await phone(p.docs, Object.getPrototypeOf(p.cache) as MemoryDocStorage, p.local)
    expect(p.space.text(P)).toBe(BROKEN)
    expect(await p.store.read(P)).toBeNull()
  })

  it('a cached text left behind by a removal (a crash before the cache was saved) is dropped by the next start', async () => {
    let p = await phone()
    await p.store.write(P, project('A'))
    await p.store.flush()
    await p.store.close()
    p.space.remove(P)
    p = await restart(p) // drops it
    p = await restart(p)
    p.space.setText(P, null, BROKEN)
    p = await restart(p)
    expect(p.space.text(P)).toBe(BROKEN)
    expect(await p.store.read(P)).toBeNull()
  })

  it('the removal of a path is saved to the cache once, not at every start', async () => {
    let p = await phone()
    await p.store.write(P, project('A'))
    await p.store.remove(P)
    p = await restart(p)
    const save = vi.spyOn(p.cache, 'save')
    p = await restart(p)
    expect(save).not.toHaveBeenCalled()
    await p.store.close()
  })

  it('a save after the session closed is logged as "not saved" once in the line', async () => {
    const { store, local } = await phone()
    await store.close()
    const { data, changed } = addInboxItem(emptyFlow(), 'Late', today)
    expect(await saveFlow(store, data, changed)).toEqual(['inbox.md'])
    expect(lines(local)).toHaveLength(1)
    expect(lines(local)[0]).toMatch(/  inbox\.md  not saved: the sync session was closed$/)
  })

  it('a document that did not load is not a removal: its last good text stays', async () => {
    let p = await phone()
    await p.store.write(P, project('A'))
    p.space.setText(P, project('A'), BROKEN)
    await p.store.flush()
    await p.store.close()
    await p.space.close()
    const bytes = p.docs.docs.get(`f:${P}`)!
    p.docs.docs.set(`f:${P}`, new Uint8Array([1, 2, 3]))
    p = await phone(p.docs, p.cache, p.local)
    expect(p.space.text(P)).toBeNull()
    await p.store.flush()
    await p.store.close()
    await p.space.close()
    p.docs.docs.set(`f:${P}`, bytes) // it comes back (through sync)
    p = await phone(p.docs, p.cache, p.local)
    expect(await p.store.read(P)).toBe(project('A'))
  })

  it('once closed: saves and removals of synced files reject and change nothing, flush saves nothing, the issue log still works', async () => {
    const { store, space, docs, cache, local } = await phone()
    await store.write(P, project('A'))
    await store.flush()
    const closing = store.close()
    await expect(store.write(P, project('Late'))).rejects.toThrow('the sync session was closed')
    await expect(store.remove(P)).rejects.toThrow('the sync session was closed')
    await closing
    expect(space.text(P)).toBe(project('A'))

    space.setText(P, project('A'), project('B'))
    const before = [new Map(docs.docs), new Map(cache.docs)]
    await store.read(P)
    await store.flush()
    expect([docs.docs, cache.docs]).toEqual(before)
    await store.append(LOG, 'late line\n')
    await store.write('deleted/a.md', 'x')
    expect(local.files).toEqual({ [LOG]: 'late line\n', 'deleted/a.md': 'x' })
  })

  it('a save over a merged twin that does not parse repairs it: saved frontmatter, merged body', async () => {
    const { store, space, seen } = await phone()
    await store.write(P, project('A'))
    space.setText(P, project('A'), BROKEN.replace('Notes.\n', 'Notes.\nRemote line.\n'))
    await store.write(P, project('A').replace('active', 'paused'), project('A'))
    const merged = project('A', 'Notes.\nRemote line.\n').replace('active', 'paused')
    expect(space.text(P)).toBe(merged)
    expect(await store.read(P)).toBe(merged)
    await tick()
    expect(seen).toEqual([[P]])
  })

  it('a save from a stale base merges and is reported after the write has resolved; a plain one is not reported', async () => {
    const { store, space, seen } = await phone()
    await store.write('inbox.md', inbox('One'))
    await tick()
    expect(seen).toEqual([])
    space.setText('inbox.md', inbox('One'), inbox('One', 'Remote'))
    await store.write('inbox.md', inbox('One', 'Local'), inbox('One'))
    expect(seen).toEqual([])
    await tick()
    expect(seen).toEqual([['inbox.md']])
    expect(await store.read('inbox.md')).toContain('Remote')
    expect(await store.read('inbox.md')).toContain('Local')
  })

  it('remote change reported by watch', async () => {
    const a = await phone()
    const b = await phone()
    const link = connect(a.space, b.space)
    await a.store.write(P, project('A'))
    await settle(a, b)
    expect(b.seen).toEqual([[P]])
    expect(await b.store.read(P)).toBe(project('A'))
    expect(a.seen).toEqual([])

    a.space.setText(P, project('A'), BROKEN)
    await settle(a, b)
    expect(b.seen).toHaveLength(1) // what is shown has not changed
    expect(await b.store.read(P)).toBe(project('A'))
    expect(lines(b.local)).toHaveLength(1)

    await a.store.remove(P)
    await settle(a, b)
    expect(b.seen).toEqual([[P], [P]])
    expect(await b.store.read(P)).toBeNull()

    await b.store.close()
    await a.store.write('projects/c.md', project('C'))
    await settle(a, b)
    expect(b.seen).toHaveLength(2)
    link.disconnect()
  })

  it('a project deleted and created again under the same name holds only the new content, on both devices', async () => {
    const a = await phone()
    const b = await phone()
    connect(a.space, b.space)
    const old = project('A', 'Old notes.\n').replace('tasks: []', 'tasks:\n  - id: t1\n    title: Old task\n    status: todo\n    created: 2026-12-07')
    await a.store.write(P, old, '')
    await settle(a, b)
    expect(await b.store.read(P)).toBe(old)
    await a.store.remove(P)
    await a.store.write(P, project('A', 'New notes.\n'), '') // as `saveFlow` for a path its data does not have
    await settle(a, b)
    for (const p of [a, b]) expect(await p.store.read(P)).toBe(project('A', 'New notes.\n'))
    // The delete arrives first, and the other device creates it.
    await b.store.remove(P)
    await settle(a, b)
    expect(await a.store.read(P)).toBeNull()
    await a.store.write(P, project('Again', ''), '')
    await settle(a, b)
    for (const p of [a, b]) expect(await p.store.read(P)).toBe(project('Again', ''))
  })

  it('an edit made before the deletion of another device was seen keeps the whole file', async () => {
    const a = await phone()
    const b = await phone()
    const link = connect(a.space, b.space)
    await a.store.write(P, project('A', 'One.\n'), '')
    await settle(a, b)
    link.disconnect()
    await b.store.write(P, project('A', 'One.\nFrom b.\n'), project('A', 'One.\n'))
    await settle(b)
    await b.store.remove(P)
    connect(a.space, b.space)
    await settle(a, b)
    // The data of `a` still holds the file as it was.
    await a.store.write(P, project('Renamed', 'One.\n'), project('A', 'One.\n'))
    await settle(a, b)
    for (const p of [a, b]) expect(await p.store.read(P)).toBe(project('Renamed', 'One.\nFrom b.\n'))
  })

  it('flow-issues.log and deleted/ never reach the space', async () => {
    const { store, space, local } = await phone()
    await store.append(LOG, 'line\n')
    await store.write('deleted/a-2026-12-07.md', project('A'))
    await store.write('README.md', 'read me')
    expect(space.paths()).toEqual([])
    expect(Object.keys(local.files).sort()).toEqual(['README.md', 'deleted/a-2026-12-07.md', LOG].sort())
    await expect(store.append('inbox.md', 'x')).rejects.toThrow('inbox.md')
  })

  it('a newer index schema: saves and removals reject and change nothing, a save stays pending with one log line, reads still work', async () => {
    const docs = new MemoryDocStorage()
    const first = await phone(docs)
    await first.store.write(P, project('A'))
    await first.space.close()
    const index = Automerge.load<{ schema: number }>((await docs.load('index')) ?? indexGenesis('s1'))
    await docs.save('index', Automerge.save(Automerge.change(index, (d) => { d.schema = 2 })))

    const { store, space, local } = await phone(docs)
    await expect(store.write(P, project('B'))).rejects.toThrow('newer Flow')
    await expect(store.remove(P)).rejects.toThrow('newer Flow')
    expect(space.paths()).toEqual([P])
    expect(await store.read(P)).toBe(project('A'))
    expect(lines(local)).toEqual([])

    const { data, changed } = addInboxItem(await loadFlow(store, today), 'Typed', today)
    expect(await saveFlow(store, data, changed)).toEqual(['inbox.md'])
    expect(lines(local)).toHaveLength(1)
    expect(lines(local)[0]).toMatch(/inbox\.md {2}not saved: the synced data was written by a newer Flow$/)
    await store.write('deleted/x.md', 'local files still work')
  })

  it('a refusal by the space itself is logged and changes nothing', async () => {
    const { store, space, local } = await phone()
    await store.write(P, project('A').replace('tasks', 'big: 9007199254740993\ntasks'))
    expect(space.paths()).toEqual([])
    expect(lines(local)).toHaveLength(1)
    expect(lines(local)[0]).toContain(P)
  })

  it('ensureFolder never empties an inbox it cannot read: one that never parsed here, or one not indexed yet', async () => {
    const broken = await phone()
    const bad = '---\nitems:\n  - id: i1\n    note: Precious\n---\n'
    broken.space.setText('inbox.md', null, bad)
    expect(await broken.store.read('inbox.md')).toBeNull()
    await ensureFolder(broken.store)
    expect(broken.space.text('inbox.md')).toContain('Precious')

    // The inbox document arrived and was saved, the index was not (the app was killed while joining).
    const a = await phone()
    await a.store.write('inbox.md', inbox('Precious'))
    await a.space.flush()
    const docs = new MemoryDocStorage()
    await docs.save('f:inbox.md', (await a.docs.load('f:inbox.md'))!)
    const joining = await phone(docs)
    await ensureFolder(joining.store)
    expect(await joining.store.read('inbox.md')).toBe(inbox('Precious'))
  })

  it('ensureFolder on an empty space reports nothing', async () => {
    const { store, seen, local } = await phone()
    await ensureFolder(store)
    await tick()
    expect(seen).toEqual([])
    expect(Object.keys(local.files)).toEqual(['README.md'])
  })

  it('loadFlow + saveFlow round-trip', async () => {
    const { store } = await phone()
    const texts = new Map<string, string>()
    const empty = await loadFlow(store, today, texts)
    expect(empty).toEqual(emptyFlow())
    const { data, changed } = addInboxItem(empty, 'Buy milk', today)
    expect(await saveFlow(store, data, changed, texts)).toEqual([])
    const again = await loadFlow(store, today)
    expect(again.inbox.items.map((i) => i.text)).toEqual(['Buy milk'])
  })

  it('a cache that cannot be read or saved never stops the store; a later flush saves it', async () => {
    const cache = new MemoryDocStorage()
    let broken = true
    const flaky = {
      load: (k: string) => cache.load(k),
      keys: async () => { if (broken) throw new Error('no disk'); return cache.keys() },
      save: async (k: string, b: Uint8Array) => { if (broken) throw new Error('no disk'); return cache.save(k, b) },
    }
    const local = new MemoryFileStore()
    const space = await Space.open('s1', new MemoryDocStorage())
    const store = await AutomergeFileStore.open(space, local, flaky, () => today)
    await store.write(P, project('A'))
    await store.flush()
    expect(await store.read(P)).toBe(project('A'))
    expect(cache.docs.size).toBe(0)
    expect(lines(local)).toHaveLength(1)
    broken = false
    await store.flush()
    expect([...cache.docs.keys()]).toEqual([`good:${P}`])
    await store.close()
  })

  describe('a synced file the phone could not read (no version of it ever parsed here)', () => {
    /** One readable item and one that lacks its text. */
    const HALF = '---\nitems:\n  - id: i1\n    text: Precious\n    created: 2026-12-01\n  - id: i2\n    note: No text\n---\nOld body.\n'

    it('saves through saveFlow only add to it: nothing is lost, on the first and on later saves', async () => {
      const { store, space, seen, local, cache } = await phone()
      space.setText('inbox.md', null, HALF)
      await ensureFolder(store)
      const texts = new Map<string, string>()
      let data = await loadFlow(store, today, texts)
      expect(data.inbox.items).toEqual([])
      for (const text of ['New', 'Newer']) {
        const change = addInboxItem(data, text, today)
        data = change.data
        expect(await saveFlow(store, data, change.changed, texts)).toEqual([])
      }
      const twin = space.text('inbox.md')!
      const { data: fm, body } = splitFrontmatter(twin)
      const items = fm.items as Record<string, unknown>[]
      expect(items).toHaveLength(4)
      expect(items).toContainEqual({ id: 'i1', text: 'Precious', created: '2026-12-01' })
      expect(items).toContainEqual({ id: 'i2', note: 'No text' })
      expect(items.map((i) => i.text).filter(Boolean).sort()).toEqual(['New', 'Newer', 'Precious'])
      expect(new Set(items.map((i) => i.id)).size).toBe(4)
      expect(body).toBe('Old body.\n')
      expect(lines(local)).toHaveLength(1)

      // Editing an added item changes that item, never another one.
      const edit = editInboxItem(data, data.inbox.items[0].id, 'New, edited')
      await saveFlow(store, edit.data, edit.changed, texts)
      expect(space.text('inbox.md')).toContain('text: Precious')
      expect(space.text('inbox.md')).toContain('text: New, edited')

      // Nothing is taken for a readable version while the twin has none.
      await store.flush()
      expect(await store.read('inbox.md')).toBeNull()
      expect(cache.docs.has('good:inbox.md')).toBe(false)
      expect(seen).toEqual([])
    })

    it('an addition that makes it parse is reported, with everything in it', async () => {
      const { store, space, seen } = await phone()
      space.setText(P, null, BROKEN)
      await store.write(P, project('A', 'Mine.\n'), '')
      expect(await store.read(P)).toBe(space.text(P))
      expect(await store.read(P)).toContain('Notes.\n')
      expect(await store.read(P)).toContain('Mine.\n')
      await tick()
      expect(seen).toEqual([[P]])
    })
  })

  it('a failed look at the cache on start never costs the last good text', async () => {
    const p = await phone()
    await p.store.write(P, project('A'))
    p.space.setText(P, project('A'), BROKEN)
    await p.store.flush()
    await p.store.close()
    for (const fails of ['keys', 'load'] as const) {
      const flaky = Object.assign(Object.create(p.cache) as MemoryDocStorage, { [fails]: async () => { throw new Error('busy') } })
      const store = await AutomergeFileStore.open(p.space, new MemoryFileStore(), flaky, () => today)
      if (fails === 'keys') expect(await store.read(P)).toBe(project('A'))
      await store.read(P)
      await store.flush()
      await store.close()
      const healthy = await restart({ ...p, store })
      expect(await healthy.store.read(P)).toBe(project('A'))
    }
  })

  it('the first good text, a twin that stops parsing and a removal reach the cache without delay', async () => {
    const { store, space, cache } = await phone()
    const cached = () => JSON.parse(new TextDecoder().decode(cache.docs.get(`good:${P}`))) as unknown
    await store.write(P, project('A'))
    await tick()
    expect(cached()).toBe(project('A'))
    await store.write(P, project('B'))
    await tick()
    expect(cached()).toBe(project('A')) // an ordinary change is batched
    space.setText(P, project('B'), BROKEN)
    await store.read(P)
    await tick()
    expect(cached()).toBe(project('B'))
    await store.remove(P)
    await tick()
    expect(cached()).toBeNull()
  })

  it('flush waits for both saves and then rejects when the space could not save', async () => {
    const docs = new MemoryDocStorage()
    const cache = new MemoryDocStorage()
    const slow = Object.assign(Object.create(cache) as MemoryDocStorage, {
      save: async (k: string, b: Uint8Array) => { await tick(); await tick(); return cache.save(k, b) },
    })
    const failing = Object.assign(Object.create(docs) as MemoryDocStorage, { save: async () => { throw new Error('full') } })
    const store = await AutomergeFileStore.open(await Space.open('s1', failing), new MemoryFileStore(), slow, () => today)
    await store.write(P, project('A'))
    await expect(store.flush()).rejects.toThrow('full')
    expect(cache.docs.has(`good:${P}`)).toBe(true)
  })

  it('a cache problem is logged again after a save in between succeeded', async () => {
    const cache = new MemoryDocStorage()
    let broken = true
    const flaky = Object.assign(Object.create(cache) as MemoryDocStorage, {
      save: async (k: string, b: Uint8Array) => { if (broken) throw new Error('full'); return cache.save(k, b) },
    })
    const { store, local } = await phone(undefined, flaky)
    for (const [title, fail, count] of [['A', true, 1], ['B', true, 1], ['C', false, 1], ['D', true, 2]] as const) {
      broken = fail
      await store.write(P, project(title))
      await store.flush()
      expect(lines(local)).toHaveLength(count)
    }
  })
})
