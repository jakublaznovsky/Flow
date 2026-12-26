import * as Automerge from '@automerge/automerge'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryFileStore, type FileStore } from '../storage/fileStore'
import { parseProject } from '../storage/files'
import { connect } from './memoryTransport'
import { Space } from './space'
import { MemoryDocStorage } from './storage'
import { SyncedFileStore } from './syncedFileStore'
import { applyText, genesis, indexGenesis, type Twin } from './twin'

const today = '2026-12-07'
const SPACE = 's1'
const LOG = 'flow-issues.log'

const inbox = (...items: [string, string][]) => items.length === 0
  ? '---\nitems: []\n---\n'
  : `---\nitems:\n${items.map(([id, text]) => `  - id: ${id}\n    text: ${text}\n    created: 2026-12-07\n`).join('')}---\n`

const PROJECT = `---
title: X
status: active
created: 2026-11-03
tasks:
  - id: t1
    title: Design the twin
    status: today
    created: 2026-11-03
    time: "09:00-10:00"
---
Notes.
`
const P = 'projects/x.md'

/** Every space a test opened through `device` (`settle` saves their local changes, which sends them). */
let spaces: Space[] = []
beforeEach(() => { spaces = [] })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
/**
 * Local changes go out once the space has saved them (~1 s batched, or `flush`): save every space
 * now, then let deliveries (microtasks) and file writes finish. Repeated for follow-up changes.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.all(spaces.map((s) => s.flush().catch(() => {})))
    await tick()
  }
}
/** A copy of a storage as it is now (what a crash would leave). */
const snapshot = (d: MemoryDocStorage) => {
  const s = new MemoryDocStorage()
  for (const [k, v] of d.docs) s.docs.set(k, v.slice())
  return s
}

const logLines = (fs: MemoryFileStore) => (fs.files[LOG] ?? '').split('\n').filter(Boolean)

/** One device: a Flow folder (`fs`), its space (`space`, over `docs`) and the store over both. */
async function device(files: Record<string, string> = {}, docs = new MemoryDocStorage(), inner?: FileStore) {
  const fs = new MemoryFileStore(files)
  const space = await Space.open(SPACE, docs)
  spaces.push(space)
  const store = await SyncedFileStore.open(inner ?? fs, space, () => today, docs)
  const seen: string[][] = []
  await store.watch((paths) => seen.push(paths))
  return { fs, space, store, docs, seen }
}

/** Close a device's store and space (as the app does on exit), keeping its folder and storage. */
async function shut(d: { store: SyncedFileStore; space: Space }) {
  await d.store.close()
  await d.space.close()
}

describe('SyncedFileStore', () => {
  it('a write on A appears in B\'s folder and B\'s watch fires with that path; A\'s own writes never fire A\'s watch', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('inbox.md', inbox(['i1', 'From A']))
    await settle()
    expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'From A']))
    expect(b.seen.flat()).toContain('inbox.md')
    expect(a.seen).toEqual([])
    link.disconnect()
  })

  it('an external write on A (the quick-capture window) reaches B and is forwarded to A\'s watchers', async () => {
    const a = await device({ 'inbox.md': inbox() })
    const b = await device()
    const link = connect(a.space, b.space)
    a.fs.externalWrite('inbox.md', inbox(['i1', 'Captured']))
    await settle()
    expect(a.seen).toEqual([['inbox.md']])
    expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'Captured']))
    link.disconnect()
  })

  it('an external edit merged with a remote change that arrived meanwhile: the merged write is reported (the app reloads it), once', async () => {
    const a = await device({ 'inbox.md': inbox(['i1', 'Base']) })
    // B's folder: reads of inbox.md can be held (the external edit's read waits while A's change lands).
    const bfs = new MemoryFileStore()
    let gate: Promise<void> | null = null
    const slow = Object.assign(Object.create(bfs), {
      read: async (path: string) => { if (path === 'inbox.md' && gate) await gate; return bfs.read(path) },
    }) as MemoryFileStore
    const bdocs = new MemoryDocStorage()
    const bspace = await Space.open(SPACE, bdocs)
    spaces.push(bspace)
    const bstore = await SyncedFileStore.open(slow, bspace, () => today, bdocs)
    const atReport: string[] = []
    await bstore.watch((paths) => { if (paths.includes('inbox.md')) atReport.push(bfs.files['inbox.md']) })
    const link = connect(a.space, bspace)
    await settle()
    expect(bfs.files['inbox.md']).toBe(inbox(['i1', 'Base']))
    atReport.length = 0

    let release: () => void = () => {}
    gate = new Promise((r) => { release = r })
    bfs.externalWrite('inbox.md', inbox(['i1', 'Base'], ['i2', 'Captured on B']))
    await a.store.write('inbox.md', inbox(['i1', 'Base'], ['i3', 'From A']))
    await settle()
    expect(bspace.text('inbox.md')).toContain('From A')
    gate = null
    release()
    await settle()
    await bstore.idle()
    const merged = bfs.files['inbox.md']
    expect(merged).toContain('Captured on B')
    expect(merged).toContain('From A')
    // The last report came after the merged text was on disk: a reload then reads both.
    expect(atReport.at(-1)).toBe(merged)
    // No loop: a reload only reads; nothing more is reported.
    const n = atReport.length
    expect(n).toBeLessThanOrEqual(3)
    await settle()
    expect(atReport).toHaveLength(n)
    link.disconnect()
  })

  it('adopt: a save made straight to the folder while starting is diffed from its own base, so a twin written meanwhile keeps its entries', async () => {
    const a = await device({ 'inbox.md': inbox(['i1', 'Base']) })
    // The store wrote a newer twin (another device's i2) to the file while it was starting...
    await a.store.write('inbox.md', inbox(['i1', 'Base'], ['i2', 'From the other device']))
    // ...but the app had read the file before that, and saved its own change straight to the folder.
    a.fs.files['inbox.md'] = inbox(['i1', 'Base'], ['i3', 'Saved unsynced'])
    await a.store.adopt(new Map([['inbox.md', inbox(['i1', 'Base'])]]))
    for (const text of [a.space.text('inbox.md')!, a.fs.files['inbox.md']]) {
      expect(text).toContain('From the other device')
      expect(text).toContain('Saved unsynced')
    }
  })

  it('adopt: a file the app removed meanwhile is removed from the space; other paths are reconciled as on open', async () => {
    const a = await device({ 'inbox.md': inbox(['i1', 'Base']), [P]: PROJECT })
    expect(a.space.paths()).toContain(P)
    delete a.fs.files[P]
    a.fs.files['notes.md'] = 'Edited outside Flow meanwhile\n'
    await a.store.adopt(new Map([[P, null]]))
    expect(a.space.paths()).not.toContain(P)
    expect(a.fs.files[P]).toBeUndefined()
    expect(a.space.text('notes.md')).toBe('Edited outside Flow meanwhile\n')
  })

  it('a project deleted and created again under the same name holds only the new content, on both devices', async () => {
    const a = await device({ [P]: PROJECT })
    const b = await device()
    const link = connect(a.space, b.space)
    await settle()
    expect(b.fs.files[P]).toBe(PROJECT)
    const NEW = '---\ntitle: X\nstatus: active\ncreated: 2026-12-07\ntasks: []\n---\n'
    await a.store.remove(P)
    await a.store.write(P, NEW, '') // as `saveFlow` for a path its data does not have
    await settle()
    for (const d of [a, b]) {
      expect(d.space.text(P)).toBe(NEW)
      expect(d.fs.files[P]).toBe(NEW)
    }
    link.disconnect()
  })

  it('adopt: a project created while starting, under the name of one the space has removed, holds only the new content', async () => {
    const a = await device({ [P]: PROJECT })
    await a.store.remove(P)
    const NEW = '---\ntitle: X\nstatus: active\ncreated: 2026-12-07\ntasks: []\n---\n'
    a.fs.files[P] = NEW
    await a.store.adopt(new Map([[P, '']]))
    expect(a.space.text(P)).toBe(NEW)
    expect(a.fs.files[P]).toBe(NEW)
  })

  it('an external write that does not parse is logged once, not uploaded, and the file is left alone', async () => {
    const a = await device({ 'inbox.md': inbox(['i1', 'Old']) })
    const b = await device()
    const link = connect(a.space, b.space)
    await settle()
    a.fs.externalWrite('inbox.md', '---\nitems: [\n---\n')
    a.fs.externalWrite('inbox.md', '---\nitems: [\n---\n')
    await settle()
    expect(a.fs.files['inbox.md']).toBe('---\nitems: [\n---\n')
    expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'Old']))
    expect(logLines(a.fs).filter((l) => l.includes('inbox.md'))).toHaveLength(1)
    link.disconnect()
  })

  describe('on open (edits made while the app was closed)', () => {
    it('(a) a file edited on A\'s disk while closed reaches B, merged with B\'s concurrent edit', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'One']))
      await settle()
      link.disconnect()
      await shut(a)
      a.fs.files['inbox.md'] = inbox(['i1', 'One'], ['i2', 'Edited while closed'])
      await b.store.write('inbox.md', inbox(['i1', 'One'], ['i3', 'From B']))
      const a2 = await device(a.fs.files, a.docs)
      link = connect(a2.space, b.space)
      await settle()
      expect(a2.fs.files['inbox.md']).toBe(b.fs.files['inbox.md'])
      expect(b.fs.files['inbox.md']).toContain('Edited while closed')
      expect(b.fs.files['inbox.md']).toContain('From B')
      link.disconnect()
    })

    it('(b) a live twin missing on disk is written', async () => {
      const docs = new MemoryDocStorage()
      const s = await Space.open(SPACE, docs)
      s.setText(P, null, PROJECT)
      await s.close()
      const a = await device({}, docs)
      expect(a.fs.files[P]).toBe(PROJECT)
    })

    it('(c) a file removed elsewhere (learned while the store was closed) is stale: moved to deleted/', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write(P, PROJECT)
      await settle()
      a.store.close() // A's app is closed; its space still learns the removal
      await b.store.remove(P)
      await settle()
      link.disconnect()
      expect(a.space.paths()).toEqual([])
      expect(a.fs.files[P]).toBe(PROJECT)
      await a.space.close()
      const a2 = await device(a.fs.files, a.docs)
      expect(a2.fs.files[P]).toBeUndefined()
      expect(a2.fs.files[`deleted/x-${today}.md`]).toBe(PROJECT)
      expect(a2.space.paths()).toEqual([])
    })

    it('(c) a removed path edited locally beats the delete: revived and sent', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write(P, PROJECT)
      await settle()
      a.store.close()
      await b.store.remove(P)
      await settle()
      link.disconnect()
      await a.space.close()
      const edited = PROJECT.replace('Notes.', 'Edited here.')
      a.fs.files[P] = edited
      const a2 = await device(a.fs.files, a.docs)
      expect(a2.fs.files[P]).toBe(edited)
      expect(a2.space.paths()).toEqual([P])
      link = connect(a2.space, b.space)
      await settle()
      expect(b.fs.files[P]).toBe(edited)
      link.disconnect()
    })

    it('(d) a disk file with invalid YAML is skipped, logged once, never uploaded, never overwritten', async () => {
      const b = await device()
      await b.store.write('inbox.md', inbox(['i1', 'From B']))
      const broken = '---\nitems: [\n---\n'
      const docs = new MemoryDocStorage()
      const a = await device({ 'inbox.md': broken }, docs)
      const link = connect(a.space, b.space)
      await settle()
      expect(a.fs.files['inbox.md']).toBe(broken)
      expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'From B']))
      expect(logLines(a.fs)).toHaveLength(1)
      await b.store.write('inbox.md', inbox(['i1', 'From B'], ['i2', 'More']))
      await settle()
      expect(a.fs.files['inbox.md']).toBe(broken)
      link.disconnect()
    })

    it('a disk file the space refuses (integer beyond the safe range) is kept as it is, not overwritten', async () => {
      const docs = new MemoryDocStorage()
      const s = await Space.open(SPACE, docs)
      s.setText(P, null, PROJECT)
      await s.close()
      const big = PROJECT.replace('status: active', 'status: active\nbig: 123456789012345678901')
      const a = await device({ [P]: big }, docs)
      expect(a.fs.files[P]).toBe(big)
      expect(a.space.text(P)).toBe(PROJECT)
      expect(logLines(a.fs)).toHaveLength(1)
    })

    it('a local file equal to its genesis text (empty notes) stays unlisted, untouched, without retries or logs', async () => {
      const a = await device({ 'notes.md': '' })
      const b = await device()
      const link = connect(a.space, b.space)
      await a.store.write('notes.md', '')
      await settle()
      expect(a.space.paths()).toEqual([])
      expect(a.fs.files['notes.md']).toBe('')
      expect(b.fs.files['notes.md']).toBeUndefined()
      expect(a.fs.files[LOG]).toBeUndefined()
      await b.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      expect(a.fs.files['notes.md']).toBe('')
      link.disconnect()
    })

    it('a space on a newer schema writes nothing to disk at open', async () => {
      const docs = new MemoryDocStorage()
      const index = Automerge.change(Automerge.load<{ schema: number; files: Record<string, unknown> }>(indexGenesis(SPACE)), (d) => {
        d.schema = 2
        d.files['inbox.md'] = { live: true }
      })
      await docs.save('index', Automerge.save(index))
      await docs.save('f:inbox.md', Automerge.save(applyText(Automerge.load<Twin>(genesis(SPACE, 'f:inbox.md')), null, inbox(['i1', 'New']))))
      const a = await device({}, docs)
      expect(a.space.paths()).toEqual(['inbox.md'])
      expect(a.fs.files['inbox.md']).toBeUndefined()
    })
  })

  it('a remote file reported before the newer-schema index arrives is never written', async () => {
    const folder = new MemoryFileStore()
    let reported = false
    // The newer index lands while the reported file is being handled (during its disk read).
    const inner: FileStore = {
      list: (d) => folder.list(d), write: (p, t) => folder.write(p, t), append: (p, t) => folder.append(p, t),
      remove: (p) => folder.remove(p), watch: (cb) => folder.watch(cb),
      read: async (p) => {
        if (reported) vi.spyOn(a.space, 'schema').mockReturnValue(2)
        return folder.read(p)
      },
    }
    const a = await device({}, new MemoryDocStorage(), inner)
    const b = await device()
    a.space.onRemote(() => { reported = true })
    const link = connect(a.space, b.space)
    await b.store.write('inbox.md', inbox(['i1', 'From B']))
    await settle()
    expect(folder.files['inbox.md']).toBeUndefined()
    expect(a.seen).toEqual([])
    link.disconnect()
  })

  it('a remote merge that fails strict parsing is not written, logged once, and the next valid local save fixes it', async () => {
    const a = await device()
    const b = await device()
    let link = connect(a.space, b.space)
    await a.store.write(P, PROJECT)
    await settle()
    const invalid = PROJECT.replace('"09:00-10:00"', '"25:00-26:00"')
    a.space.setText(P, PROJECT, invalid) // crafted: Flow itself never sends this
    await settle()
    expect(b.fs.files[P]).toBe(PROJECT)
    link.disconnect()
    link = connect(a.space, b.space) // the same invalid text again: no second line
    await settle()
    expect(logLines(b.fs)).toHaveLength(1)
    expect(logLines(b.fs)[0]).toContain(P)
    const renamed = PROJECT.replace('title: Design the twin', 'title: Design it')
    await b.store.write(P, renamed)
    await settle()
    for (const fs of [a.fs, b.fs]) {
      const t = parseProject('x', fs.files[P] ?? '', today).tasks[0]
      expect(t.title).toBe('Design it')
      expect(t.time).toBe('09:00-10:00')
    }
    expect(a.space.text(P)).toBe(renamed)
    link.disconnect()
  })

  it('the crafting side\'s own next valid save fixes the invalid field too', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write(P, PROJECT)
    await settle()
    a.space.setText(P, PROJECT, PROJECT.replace('"09:00-10:00"', '"25:00-26:00"'))
    await settle()
    const renamed = PROJECT.replace('Notes.', 'More notes.')
    await a.store.write(P, renamed)
    await settle()
    expect(a.space.text(P)).toBe(renamed)
    expect(b.fs.files[P]).toBe(renamed)
    link.disconnect()
  })

  it('remote removal deletes B\'s file and fires B\'s watch; a project goes to deleted/ first', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write(P, PROJECT)
    await a.store.write('days/2026-12-07.md', '---\ndate: 2026-12-07\nplanned: []\ndone: []\n---\n')
    await settle()
    expect(b.fs.files[P]).toBe(PROJECT)
    b.seen.length = 0
    await a.store.remove(P)
    await a.store.remove('days/2026-12-07.md')
    await settle()
    expect(b.fs.files[P]).toBeUndefined()
    expect(b.fs.files[`deleted/x-${today}.md`]).toBe(PROJECT)
    expect(b.fs.files['days/2026-12-07.md']).toBeUndefined()
    expect(b.seen.flat().sort()).toEqual(['days/2026-12-07.md', P])
    expect(Object.keys(a.fs.files).filter((p) => p.startsWith('deleted/'))).toEqual([])
    link.disconnect()
  })

  it('a deleted project (useFlow: moveToDeleted through the store) is removed on the other side', async () => {
    const { moveToDeleted } = await import('../storage/flowRepo')
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write(P, PROJECT)
    await settle()
    await moveToDeleted(a.store, P, today)
    await settle()
    expect(a.fs.files[`deleted/x-${today}.md`]).toBe(PROJECT)
    expect(b.fs.files[P]).toBeUndefined()
    expect(b.fs.files[`deleted/x-${today}.md`]).toBe(PROJECT)
    expect(a.space.paths()).toEqual([])
    link.disconnect()
  })

  it('a project whose move to deleted/ fails stays, is logged, and is not revived by later messages', async () => {
    const folder = new MemoryFileStore()
    let failCopy = false
    const inner: FileStore = {
      list: (d) => folder.list(d), read: (p) => folder.read(p), append: (p, t) => folder.append(p, t),
      remove: (p) => folder.remove(p), watch: (cb) => folder.watch(cb),
      write: async (p, t) => { if (failCopy && p.startsWith('deleted/')) throw new Error('disk full'); return folder.write(p, t) },
    }
    const a = await device()
    const b = await device({}, new MemoryDocStorage(), inner)
    const link = connect(a.space, b.space)
    await a.store.write(P, PROJECT)
    await settle()
    failCopy = true
    await a.store.remove(P)
    await settle()
    expect(folder.files[P]).toBe(PROJECT)
    expect(logLines(folder).filter((l) => l.includes('not deleted'))).toHaveLength(1)
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    link.disconnect()
    const again = connect(a.space, b.space)
    await settle()
    expect(a.space.paths()).toEqual(['inbox.md'])
    expect(a.fs.files[P]).toBeUndefined()
    again.disconnect()
  })

  it('a remote removal of a file that fails to parse on B leaves it and logs', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    await settle()
    b.fs.files['inbox.md'] = '---\nitems: [\n---\n' // broken on B's disk (no watch event yet)
    await a.store.remove('inbox.md')
    await settle()
    expect(b.fs.files['inbox.md']).toBe('---\nitems: [\n---\n')
    expect(logLines(b.fs)).toHaveLength(1)
    link.disconnect()
  })

  it('a remote removal while B holds an unsynced edit: the edit beats the delete and is sent back', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    await settle()
    b.fs.files['inbox.md'] = inbox(['i1', 'x'], ['i2', 'B edit']) // on disk, watch event not yet seen
    await a.store.remove('inbox.md')
    await settle()
    expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'B edit']))
    expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'B edit']))
    expect(a.space.paths()).toEqual(['inbox.md'])
    link.disconnect()
  })

  it('a remote change while B holds an unsynced edit of that file merges both, never losing the edit', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    await settle()
    b.fs.files['inbox.md'] = inbox(['i1', 'x'], ['i3', 'B edit'])
    await a.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'A edit']))
    await settle()
    for (const fs of [a.fs, b.fs]) expect(fs.files['inbox.md']).toContain('B edit')
    for (const fs of [a.fs, b.fs]) expect(fs.files['inbox.md']).toContain('A edit')
    link.disconnect()
  })

  it('a remote write waits for a pending local save of the same path; neither is lost', async () => {
    const slow = new MemoryFileStore()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let hold = false
    const inner: FileStore = {
      list: (d) => slow.list(d), read: (p) => slow.read(p), append: (p, t) => slow.append(p, t),
      remove: (p) => slow.remove(p), watch: (cb) => slow.watch(cb),
      write: async (p, t) => { if (hold) await gate; return slow.write(p, t) },
    }
    const a = await device({}, new MemoryDocStorage(), inner)
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    await settle()
    hold = true
    const saving = a.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'A local']))
    await b.store.write('inbox.md', inbox(['i1', 'x'], ['i3', 'B remote']))
    await settle()
    hold = false
    release()
    await saving
    await settle()
    for (const text of [slow.files['inbox.md'], b.fs.files['inbox.md']]) {
      expect(text).toContain('A local')
      expect(text).toContain('B remote')
    }
    link.disconnect()
  })

  it('an integer beyond the safe range: the local save still lands, logged once per text, nothing sent', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    const big = PROJECT.replace('status: active', 'status: active\nbig: 123456789012345678901')
    await a.store.write(P, big)
    await a.store.write(P, big)
    await settle()
    expect(a.fs.files[P]).toBe(big)
    expect(logLines(a.fs)).toHaveLength(1)
    expect(b.fs.files[P]).toBeUndefined()
    await a.store.write(P, PROJECT) // a syncable save goes through again
    await settle()
    expect(b.fs.files[P]).toBe(PROJECT)
    link.disconnect()
  })

  it('non-synced paths pass straight through and never reach the space', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    await a.store.write('deleted/x.md', PROJECT)
    await a.store.append(LOG, 'line\n')
    await a.store.write('README.md', '# Flow\n')
    await a.store.remove('deleted/x.md')
    await settle()
    expect(a.space.paths()).toEqual([])
    expect(a.fs.files[LOG]).toBe('line\n')
    expect(a.fs.files['README.md']).toBe('# Flow\n')
    expect(Object.keys(b.fs.files)).toEqual([])
    expect(await a.store.read('README.md')).toBe('# Flow\n')
    expect(await a.store.list('deleted')).toEqual([])
    link.disconnect()
  })

  it('close stops listening to the space and the folder', async () => {
    const a = await device()
    const b = await device()
    const link = connect(a.space, b.space)
    b.store.close()
    await a.store.write('inbox.md', inbox(['i1', 'x']))
    b.fs.externalWrite('notes.md', 'hello\n')
    await settle()
    expect(b.fs.files['inbox.md']).toBeUndefined()
    expect(b.seen).toEqual([])
    expect(b.space.paths()).toEqual(['inbox.md'])
    link.disconnect()
  })

  describe('review regressions', () => {
    /** A folder whose writes of `path` fail while `fail.on` is set. */
    function lockable(path: string) {
      const folder = new MemoryFileStore()
      const fail = { on: false }
      const inner: FileStore = {
        list: (d) => folder.list(d), read: (p) => folder.read(p), append: (p, t) => folder.append(p, t),
        remove: (p) => folder.remove(p), watch: (cb) => folder.watch(cb),
        write: async (p, t) => { if (fail.on && p === path) throw new Error('locked'); return folder.write(p, t) },
      }
      return { folder, fail, inner }
    }

    it('R1 a remote change stored in the space but never written (crash) is written at start, not reverted', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      await a.store.close() // the app stops listening; its space still receives
      await b.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'From B']))
      await settle()
      link.disconnect()
      await a.space.close()
      expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x']))
      const a2 = await device(a.fs.files, a.docs)
      expect(a2.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'From B']))
      link = connect(a2.space, b.space)
      await settle()
      expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'From B']))
      link.disconnect()
    })

    it('R1b an unparseable merge, then a restart: the twin keeps the other side\'s edits (nothing reverted)', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write(P, PROJECT)
      await settle()
      const both = PROJECT.replace('Notes.', 'A notes.').replace('"09:00-10:00"', '"25:00-26:00"')
      a.space.setText(P, PROJECT, both)
      await settle()
      expect(b.fs.files[P]).toBe(PROJECT)
      link.disconnect()
      await shut(b)
      const b2 = await device(b.fs.files, b.docs)
      expect(b2.space.text(P)).toBe(both)
      expect(b2.fs.files[P]).toBe(PROJECT)
      link = connect(a.space, b2.space)
      await settle()
      expect(a.space.text(P)).toBe(both)
      link.disconnect()
    })

    it('R1c a remote write that failed (file locked) is written at the next start, not reverted', async () => {
      const { folder, fail, inner } = lockable('inbox.md')
      const docs = new MemoryDocStorage()
      const a = await device()
      const b = await device({}, docs, inner)
      let link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      fail.on = true
      await a.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'From A']))
      await settle()
      expect(folder.files['inbox.md']).toBe(inbox(['i1', 'x']))
      expect(logLines(folder)).toHaveLength(1)
      link.disconnect()
      await shut(b)
      fail.on = false
      const b2 = await device({}, docs, inner)
      expect(folder.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'From A']))
      link = connect(a.space, b2.space)
      await settle()
      expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'From A']))
      link.disconnect()
    })

    it('R1d a space on a newer schema is not changed at open (twins untouched, disk as is)', async () => {
      const docs = new MemoryDocStorage()
      const index = Automerge.change(Automerge.load<{ schema: number; files: Record<string, unknown> }>(indexGenesis(SPACE)), (d) => {
        d.schema = 2
        d.files['inbox.md'] = { live: true }
      })
      await docs.save('index', Automerge.save(index))
      const newer = inbox(['i1', 'x'], ['i9', 'newer'])
      await docs.save('f:inbox.md', Automerge.save(applyText(Automerge.load<Twin>(genesis(SPACE, 'f:inbox.md')), null, newer)))
      const a = await device({ 'inbox.md': inbox(['i1', 'x']) }, docs)
      expect(a.space.text('inbox.md')).toBe(newer)
      expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x']))
      await a.store.write('inbox.md', inbox(['i1', 'y']))
      expect(a.space.text('inbox.md')).toBe(newer)
    })

    it('R3 a whole-file save from a stale base keeps the remote change; the merge is written and reported', async () => {
      const a = await device()
      const b = await device()
      const link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      await a.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'From A']))
      await settle()
      expect(b.fs.files['inbox.md']).toContain('From A')
      b.seen.length = 0
      // B's app had not reloaded yet: its change starts from [i1].
      await b.store.write('inbox.md', inbox(['i1', 'x'], ['i3', 'From B']), inbox(['i1', 'x']))
      await settle()
      for (const fs of [a.fs, b.fs]) {
        expect(fs.files['inbox.md']).toContain('From A')
        expect(fs.files['inbox.md']).toContain('From B')
      }
      expect(b.fs.files['inbox.md']).toBe(a.fs.files['inbox.md'])
      expect(b.seen).toEqual([['inbox.md']])
      link.disconnect()
    })

    it('R3 without a base the save diffs from the last reconciled text (whole-file replace, as before)', async () => {
      const a = await device()
      const b = await device()
      const link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      await a.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'From A']))
      await settle()
      b.seen.length = 0
      await b.store.write('inbox.md', inbox(['i1', 'x'], ['i3', 'From B']))
      await settle()
      expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i3', 'From B']))
      expect(b.seen).toEqual([])
      link.disconnect()
    })

    it('R5 a remote removal is reported once and does not loop', async () => {
      const a = await device()
      const b = await device()
      const link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await settle()
      b.seen.length = 0
      await a.store.remove('inbox.md')
      await settle()
      expect(b.seen).toEqual([['inbox.md']])
      expect(b.fs.files['inbox.md']).toBeUndefined()
      link.disconnect()
    })

    it('§13.5 repair keeps the other side\'s valid body edit; one log line for several invalid versions', async () => {
      const a = await device()
      const b = await device()
      const link = connect(a.space, b.space)
      await a.store.write(P, PROJECT)
      await settle()
      a.space.setText(P, PROJECT, PROJECT.replace('Notes.', 'A body edit.').replace('"09:00-10:00"', '"25:00-26:00"'))
      await settle()
      const t2 = a.space.text(P)!
      a.space.setText(P, t2, t2.replace('title: X', 'title: X2'))
      await settle()
      const t3 = a.space.text(P)!
      a.space.setText(P, t3, t3.replace('title: X2', 'title: X3'))
      await settle()
      expect(logLines(b.fs)).toHaveLength(1)
      await b.store.write(P, PROJECT.replace('title: Design the twin', 'title: Design it'))
      await settle()
      for (const fs of [a.fs, b.fs]) {
        const text = fs.files[P] ?? ''
        const t = parseProject('x', text, today).tasks[0]
        expect(t.title).toBe('Design it')
        expect(t.time).toBe('09:00-10:00')
        expect(text).toContain('A body edit.')
      }
      link.disconnect()
    })

    it('X1 an empty folder at start (unmounted drive, moved folder) deletes nothing: files are rewritten', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await a.store.write(P, PROJECT)
      await settle()
      link.disconnect()
      await shut(a)
      const a2 = await device({}, a.docs) // the folder reads empty
      expect(a2.space.paths()).toEqual(['inbox.md', P])
      expect(a2.fs.files['inbox.md']).toBe(inbox(['i1', 'x']))
      expect(a2.fs.files[P]).toBe(PROJECT)
      link = connect(a2.space, b.space)
      await settle()
      expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'x']))
      expect(b.fs.files[P]).toBe(PROJECT)
      expect(b.space.paths()).toEqual(['inbox.md', P])
      link.disconnect()
    })

    it('X2 every file missing in one watch batch (folder moved away while running) removes nothing anywhere', async () => {
      const a = await device()
      const b = await device()
      const link = connect(a.space, b.space)
      const day = '---\ndate: 2026-12-07\nplanned: []\ndone: []\n---\n'
      await a.store.write('inbox.md', inbox(['i1', 'x']))
      await a.store.write('days/2026-12-07.md', day)
      await settle()
      for (const p of Object.keys(a.fs.files)) delete a.fs.files[p]
      const watchers = (a.fs as unknown as { watchers: Set<(p: string[]) => void> }).watchers
      for (const w of [...watchers]) w(['inbox.md', 'days/2026-12-07.md'])
      await settle()
      expect(a.seen.at(-1)).toEqual(['inbox.md', 'days/2026-12-07.md']) // still forwarded
      expect(a.space.paths()).toEqual(['days/2026-12-07.md', 'inbox.md'])
      expect(b.fs.files['inbox.md']).toBe(inbox(['i1', 'x']))
      expect(b.fs.files['days/2026-12-07.md']).toBe(day)
      await b.store.write('inbox.md', inbox(['i1', 'x'], ['i2', 'B'])) // the next remote change brings it back
      await settle()
      expect(a.fs.files['inbox.md']).toBe(inbox(['i1', 'x'], ['i2', 'B']))
      link.disconnect()
    })

    it('X3b a remote change is written to disk only after its twin is stored: a crash right after never duplicates', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write('notes.md', 'one\n')
      await settle()
      await a.store.idle()
      let atWrite: MemoryDocStorage | null = null
      const write = a.fs.write.bind(a.fs)
      a.fs.write = async (p, t) => { if (p === 'notes.md') atWrite = snapshot(a.docs); return write(p, t) }
      await b.store.write('notes.md', 'one\ntwo from B\n')
      await settle()
      expect(a.fs.files['notes.md']).toBe('one\ntwo from B\n')
      link.disconnect()
      // crash at the moment of the disk write: storage as it was then, the record not yet saved
      const crashed = atWrite! as MemoryDocStorage
      const a2 = await device(a.fs.files, crashed)
      link = connect(a2.space, b.space)
      await settle()
      expect(a2.fs.files['notes.md']).toBe('one\ntwo from B\n')
      expect(b.fs.files['notes.md']).toBe('one\ntwo from B\n')
      link.disconnect()
    })

    it('X4 a crash after a local save, before the twin is stored: never sent, applied once after restart', async () => {
      const a = await device()
      const b = await device()
      let link = connect(a.space, b.space)
      await a.store.write('notes.md', 'one\n')
      await settle()
      await a.store.idle()
      const before = snapshot(a.docs)
      await a.store.write('notes.md', 'one\ntwo from A\n')
      await tick()
      await tick()
      expect(b.fs.files['notes.md']).toBe('one\n') // not sent before it is stored
      link.disconnect()
      const a2 = await device(a.fs.files, before) // crash: storage as before the save
      link = connect(a2.space, b.space)
      await settle()
      expect(a2.fs.files['notes.md']).toBe('one\ntwo from A\n')
      expect(b.fs.files['notes.md']).toBe('one\ntwo from A\n')
      link.disconnect()
    })

    it('a lost disk record with a live twin: the disk text wins where they differ (documented)', async () => {
      const a = await device()
      await a.store.write('notes.md', 'one\n')
      await shut(a)
      a.docs.docs.delete('disk:notes.md')
      a.fs.files['notes.md'] = 'one\nedited\n'
      const a2 = await device(a.fs.files, a.docs)
      expect(a2.space.text('notes.md')).toBe('one\nedited\n')
    })

    it('close waits for queued work, then saves the disk record (nothing written after close)', async () => {
      const { folder, inner } = lockable('none')
      const docs = new MemoryDocStorage()
      const a = await device({}, docs, inner)
      const pending = a.store.write('inbox.md', inbox(['i1', 'x']))
      await a.store.close()
      await pending
      expect(folder.files['inbox.md']).toBe(inbox(['i1', 'x']))
      expect(new TextDecoder().decode((await docs.load('disk:inbox.md'))!)).toBe(JSON.stringify(inbox(['i1', 'x'])))
      const reopened = await Space.open(SPACE, docs)
      expect(reopened.text('inbox.md')).toBe(inbox(['i1', 'x']))
    })
  })
})
