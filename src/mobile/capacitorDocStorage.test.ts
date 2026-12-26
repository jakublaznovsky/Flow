import { describe, expect, it } from 'vitest'
import { CapacitorDocStorage } from './capacitorDocStorage'
import { FakeFs, pluginError } from './fakes'

const OLD = new Uint8Array([1, 2, 3])
const NEW = new Uint8Array([9, 8, 7, 6])

describe('CapacitorDocStorage', () => {
  it('saves and loads bytes', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    await s.save('index', new Uint8Array([0, 255, 7]))
    expect(await s.load('index')).toEqual(new Uint8Array([0, 255, 7]))
  })

  it('round-trips a large document', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    const big = Uint8Array.from({ length: 5_000_001 }, (_, i) => (i * 31) % 256)
    await s.save('index', big)
    const back = await s.load('index')
    expect(back?.length).toBe(big.length)
    expect(back?.every((b, i) => b === big[i])).toBe(true)
  })

  it('lists the saved keys; a space without documents has none', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    expect(await s.keys()).toEqual([])
    await s.save('index', OLD)
    await s.save('f:projects/a.md', OLD)
    expect((await s.keys()).sort()).toEqual(['f:projects/a.md', 'index'])
  })

  it('loads a missing key as null', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    expect(await s.load('index')).toBeNull() // no folder either
    await s.save('index', OLD)
    expect(await s.load('f:days/2026-12-07.md')).toBeNull()
  })

  it('knows a missing file in the browser wording too', async () => {
    const fs = new FakeFs()
    fs.readFile = async () => { throw new Error('File does not exist.') }
    fs.readdir = async () => { throw new Error('Folder does not exist.') }
    const s = new CapacitorDocStorage('s1', fs)
    expect(await s.load('index')).toBeNull()
    expect(await s.keys()).toEqual([])
  })

  it('rejects when a document or the folder cannot be read', async () => {
    const fs = new FakeFs()
    const s = new CapacitorDocStorage('s1', fs)
    await s.save('index', OLD)
    fs.readFile = async () => { throw pluginError('0013', 'read failed') }
    fs.readdir = async () => { throw pluginError('0013', 'list failed') }
    await expect(s.load('index')).rejects.toThrow('read failed')
    await expect(s.keys()).rejects.toThrow('list failed')
  })

  it('keeps documents in sync/<spaceId>, or in another root', async () => {
    const fs = new FakeFs()
    await new CapacitorDocStorage('s1', fs).save('index', OLD)
    const cache = new CapacitorDocStorage('s1', fs, 'cache')
    expect(await cache.keys()).toEqual([])
    await cache.save('good:inbox.md', NEW)
    expect([...fs.files.keys()].sort()).toEqual(['cache/s1/k-good_3Ainbox.md.bin', 'sync/s1/k-index.bin'])
    expect(await new CapacitorDocStorage('s1', fs).keys()).toEqual(['index'])
    expect(await new CapacitorDocStorage('s2', fs).keys()).toEqual([])
  })

  it('saves many documents at once, also into a new folder, while listing', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    const keys = Array.from({ length: 10 }, (_, i) => `f:projects/p${i}.md`)
    const saves = Promise.all(keys.map((k) => s.save(k, OLD)))
    await s.keys()
    await saves
    const again = Promise.all(keys.map((k) => s.save(k, NEW)))
    expect((await s.keys()).sort()).toEqual(keys)
    await again
    for (const k of keys) expect(await s.load(k)).toEqual(NEW)
  })

  it('overlapping saves of one key: the last one wins', async () => {
    const s = new CapacitorDocStorage('s1', new FakeFs())
    await Promise.all([s.save('index', OLD), s.save('index', new Uint8Array([5])), s.save('index', NEW)])
    expect(await s.load('index')).toEqual(NEW)
  })

  it('a failed save rejects, keeps the old document, and does not block the next save', async () => {
    const fs = new FakeFs()
    const s = new CapacitorDocStorage('s1', fs)
    await s.save('index', OLD)
    fs.onStep = (step) => { if (step.startsWith('fill')) throw pluginError('0013', 'disk full') }
    await expect(s.save('index', NEW)).rejects.toThrow('disk full')
    expect(await s.load('index')).toEqual(OLD)
    expect(await s.keys()).toEqual(['index'])
    fs.onStep = () => {}
    await s.save('index', NEW)
    expect(await s.load('index')).toEqual(NEW)
  })

  it('tries again to make the folder after a failure', async () => {
    const fs = new FakeFs()
    const mkdir = fs.mkdir
    fs.mkdir = async () => { throw pluginError('0013', 'no folder') }
    const s = new CapacitorDocStorage('s1', fs)
    await expect(s.save('index', NEW)).rejects.toThrow('no folder')
    fs.mkdir = mkdir
    await s.save('index', NEW)
    expect(await s.load('index')).toEqual(NEW)
  })

  // The app is killed before the n-th disk change of a save, then restarted.
  async function killedSave(disk: FakeFs, n: number, bytes: Uint8Array): Promise<{ disk: FakeFs; killed: boolean }> {
    let steps = 0
    disk.onStep = () => { if (++steps >= n) throw new Error('killed') }
    const killed = await new CapacitorDocStorage('s1', disk).save('index', bytes).then(() => false, () => true)
    return { disk: disk.restarted(), killed }
  }

  it('killed at any point of a save: the old or the new document, never a partial or missing one', async () => {
    const start = new FakeFs()
    await new CapacitorDocStorage('s1', start).save('index', OLD)
    const NEWER = new Uint8Array([4, 4])
    let n = 1
    for (let killed = true; killed; n++) {
      const first = await killedSave(start.restarted(), n, NEW)
      killed = first.killed
      const s = new CapacitorDocStorage('s1', first.disk)
      expect(await s.keys()).toEqual(['index'])
      const seen = await s.load('index')
      expect([OLD, NEW]).toContainEqual(seen)
      // Killed again in a later save: never older than what was seen in between.
      let m = 1
      for (let again = true; again; m++) {
        const second = await killedSave(first.disk.restarted(), m, NEWER)
        again = second.killed
        const after = await new CapacitorDocStorage('s1', second.disk).load('index')
        expect([seen, NEWER]).toContainEqual(after)
        if (!again) expect(after).toEqual(NEWER)
      }
      expect(m).toBeGreaterThan(3)
    }
    expect(n).toBeGreaterThan(5)
  })

  it('killed again in the next save, with no load in between: still a complete document', async () => {
    const NEWEST = new Uint8Array([6])
    const fs = new FakeFs()
    await new CapacitorDocStorage('s1', fs).save('index', OLD)
    fs.onStep = (step) => { if (step === 'move sync/s1/k-index.bin.new') throw new Error('killed') }
    await expect(new CapacitorDocStorage('s1', fs).save('index', NEW)).rejects.toThrow('killed')
    let n = 1
    for (let killed = true; killed; n++) {
      const second = await killedSave(fs.restarted(), n, NEWEST)
      killed = second.killed
      const doc = await new CapacitorDocStorage('s1', second.disk).load('index')
      expect([NEW, NEWEST]).toContainEqual(doc)
      if (!killed) expect(doc).toEqual(NEWEST)
    }
    expect(n).toBeGreaterThan(5)
  })

  it('the final move fails once, then the retry in the same session is killed: still a complete document', async () => {
    const NEWEST = new Uint8Array([6])
    let n = 1
    for (let killed = true; killed; n++) {
      const fs = new FakeFs()
      const s = new CapacitorDocStorage('s1', fs)
      await s.save('index', OLD)
      fs.onStep = (step) => { if (step === 'move sync/s1/k-index.bin.new') throw pluginError('0013', 'I/O error') }
      await expect(s.save('index', NEW)).rejects.toThrow('I/O error')
      let steps = 0
      fs.onStep = () => { if (++steps >= n) throw new Error('killed') }
      killed = await s.save('index', NEWEST).then(() => false, () => true)
      const doc = await new CapacitorDocStorage('s1', fs.restarted()).load('index')
      expect([NEW, NEWEST]).toContainEqual(doc)
      if (!killed) expect(doc).toEqual(NEWEST)
    }
    expect(n).toBeGreaterThan(5)
  })

  it('a save rejects, and keeps the unfinished one, when that one cannot be put in place', async () => {
    const fs = new FakeFs()
    const s = new CapacitorDocStorage('s1', fs)
    await s.save('index', OLD)
    fs.onStep = (step) => { if (step === 'move sync/s1/k-index.bin.new') throw pluginError('0013', 'I/O error') }
    await expect(s.save('index', NEW)).rejects.toThrow('I/O error')
    await expect(s.save('index', new Uint8Array([6]))).rejects.toThrow('I/O error')
    expect(await new CapacitorDocStorage('s1', fs.restarted()).load('index')).toEqual(NEW)
  })

  it('killed during the first save of a document: missing or complete', async () => {
    for (let n = 1, killed = true; killed; n++) {
      const r = await killedSave(new FakeFs(), n, NEW)
      killed = r.killed
      const s = new CapacitorDocStorage('s1', r.disk)
      const keys = await s.keys()
      const doc = await s.load('index')
      expect([null, NEW]).toContainEqual(doc)
      expect(keys).toEqual(doc ? ['index'] : [])
    }
  })
})
