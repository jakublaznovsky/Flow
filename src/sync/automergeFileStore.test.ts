import * as Automerge from '@automerge/automerge'
import { describe, expect, it } from 'vitest'
import { addInboxItem } from '../model/inbox'
import { emptyFlow } from '../model/types'
import { MemoryFileStore } from '../storage/fileStore'
import { runFileStoreContract } from '../storage/fileStoreContract'
import { ensureFolder, loadFlow, saveFlow } from '../storage/flowRepo'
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

  it('flow-issues.log and deleted/ never reach the space', async () => {
    const { store, space, local } = await phone()
    await store.append(LOG, 'line\n')
    await store.write('deleted/a-2026-12-07.md', project('A'))
    await store.write('README.md', 'read me')
    expect(space.paths()).toEqual([])
    expect(Object.keys(local.files).sort()).toEqual(['README.md', 'deleted/a-2026-12-07.md', LOG].sort())
    await expect(store.append('inbox.md', 'x')).rejects.toThrow('inbox.md')
  })

  it('a newer index schema: writes and removals change nothing (logged once), reads still work', async () => {
    const docs = new MemoryDocStorage()
    const first = await phone(docs)
    await first.store.write(P, project('A'))
    await first.space.close()
    const index = Automerge.load<{ schema: number }>((await docs.load('index')) ?? indexGenesis('s1'))
    await docs.save('index', Automerge.save(Automerge.change(index, (d) => { d.schema = 2 })))

    const { store, space, local } = await phone(docs)
    await store.write(P, project('B'))
    await store.write('inbox.md', inbox('One'))
    await store.remove(P)
    expect(space.paths()).toEqual([P])
    expect(await store.read(P)).toBe(project('A'))
    expect(lines(local)).toHaveLength(1)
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
})
