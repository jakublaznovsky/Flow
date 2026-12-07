import { describe, expect, it } from 'vitest'
import { nextTaskId, configureIdSuffix } from '../model/ids'
import { editTask } from '../model/tasks'
import { MemoryFileStore } from '../storage/fileStore'
import { loadFlow, saveFlow } from '../storage/flowRepo'
import { connect } from './memoryTransport'
import { isSyncedPath } from './paths'
import { Space } from './space'
import { MemoryDocStorage } from './storage'
import { SyncedFileStore } from './syncedFileStore'

const today = '2026-12-07'
const PROJECT = `---
title: X
status: active
created: 2026-11-03
tasks:
  - id: t1
    title: Design the twin
    status: todo
    created: 2026-11-03
  - id: t2
    title: Write tests
    status: todo
    created: 2026-11-03
---
Notes.
`
const P = 'projects/x.md'
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

async function device(spaces: Space[], files: Record<string, string> = {}) {
  const fs = new MemoryFileStore(files)
  const docs = new MemoryDocStorage()
  const space = await Space.open('s1', docs)
  spaces.push(space)
  const store = await SyncedFileStore.open(fs, space, () => today, docs)
  return { fs, space, store }
}
const settle = async (spaces: Space[]) => {
  for (let i = 0; i < 5; i++) {
    await Promise.all(spaces.map((s) => s.flush().catch(() => {})))
    await tick()
  }
}

describe('saves pass base (the text the data was read from)', () => {
  it('a save from a stale copy merges with a remote change instead of reverting it', async () => {
    const spaces: Space[] = []
    const a = await device(spaces, { [P]: PROJECT })
    const b = await device(spaces)
    connect(a.space, b.space)
    await settle(spaces)
    expect(b.fs.files[P]).toBe(PROJECT)

    // A loads the folder (and remembers each file's text) before B's change lands.
    const texts = new Map<string, string>()
    const d = await loadFlow(a.store, today, texts)
    expect(texts.get(P)).toBe(PROJECT)

    // B renames t2; it reaches A's folder, but A's data is still the old copy.
    await b.store.write(P, PROJECT.replace('Write tests', 'Write the tests'))
    await settle(spaces)
    expect(a.fs.files[P]).toContain('Write the tests')

    // A renames t1 from its stale copy and saves.
    const c = editTask(d, 'x/t1', { title: 'Design it' }, today)
    expect(await saveFlow(a.store, c.data, c.changed, texts)).toEqual([])
    await settle(spaces)
    for (const fs of [a.fs, b.fs]) {
      expect(fs.files[P]).toContain('Design it')
      expect(fs.files[P]).toContain('Write the tests')
    }
    // The base for the next save is the text just written.
    expect(texts.get(P)).toContain('Design it')
  })

  it('without texts the stale save reverts the remote change (what base prevents)', async () => {
    const spaces: Space[] = []
    const a = await device(spaces, { [P]: PROJECT })
    const b = await device(spaces)
    connect(a.space, b.space)
    await settle(spaces)
    const d = await loadFlow(a.store, today)
    await b.store.write(P, PROJECT.replace('Write tests', 'Write the tests'))
    await settle(spaces)
    const c = editTask(d, 'x/t1', { title: 'Design it' }, today)
    await saveFlow(a.store, c.data, c.changed)
    await settle(spaces)
    expect(b.fs.files[P]).not.toContain('Write the tests')
  })
})

describe('before-sync folders', () => {
  it('are never synced paths and never loaded', async () => {
    for (const p of ['before-sync-2026-12-07/projects/x.md', 'before-sync-2026-12-07/inbox.md', 'before-sync-2026-12-07-2/days/2026-12-07.md']) {
      expect(isSyncedPath(p)).toBe(false)
    }
    const fs = new MemoryFileStore({ 'before-sync-2026-12-07/projects/x.md': PROJECT, 'before-sync-2026-12-07/inbox.md': '---\nitems:\n  - id: i1\n    text: Old\n    created: 2026-12-01\n---\n' })
    const d = await loadFlow(fs, today)
    expect(d.projects).toEqual({})
    expect(d.inbox.items).toEqual([])
  })
})

describe('id suffix while sync is on', () => {
  it('configureIdSuffix makes new ids t<n>-<4 base36>', () => {
    configureIdSuffix(() => 'k3f9')
    try {
      expect(nextTaskId([{ id: 't1' }, { id: 't2-ab12' }])).toBe('t3-k3f9')
    } finally {
      configureIdSuffix(null)
    }
    expect(nextTaskId([{ id: 't1' }])).toBe('t2')
  })
})
