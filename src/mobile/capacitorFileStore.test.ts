import { describe, expect, it } from 'vitest'
import type { FileStore } from '../storage/fileStore'
import { runFileStoreContract } from '../storage/fileStoreContract'
import { CapacitorFileStore } from './capacitorFileStore'
import { FakeFs, pluginError } from './fakes'

runFileStoreContract('CapacitorFileStore', async () => new CapacitorFileStore('local', new FakeFs()))

describe('CapacitorFileStore', () => {
  it('keeps UTF-8 files under its root', async () => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await s.write('deleted/x.md', 'Žluťoučký 🐎')
    expect([...fs.files.keys()]).toEqual(['local/deleted/x.md'])
    expect(await s.read('deleted/x.md')).toBe('Žluťoučký 🐎')
  })

  it.each(['../x', 'a/../x', './x', 'a//x', '/x', '', 'a\\x', 'c:x', 'x.tmp', 'x.new'])('refuses the path %j', async (path) => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await expect(s.write(path, 'text')).rejects.toThrow('refused')
    await expect(s.append(path, 'text')).rejects.toThrow('refused')
    await expect(s.read(path)).rejects.toThrow('refused')
    await expect(s.remove(path)).rejects.toThrow('refused')
    expect(fs.files.size).toBe(0)
  })

  it('refuses to list outside its root', async () => {
    await expect(new CapacitorFileStore('local', new FakeFs()).list('..')).rejects.toThrow('refused')
  })

  it('overlapping appends all arrive, in order', async () => {
    const s = new CapacitorFileStore('local', new FakeFs())
    await Promise.all(['a\n', 'b\n', 'c\n'].map((t) => s.append('flow-issues.log', t)))
    expect(await s.read('flow-issues.log')).toBe('a\nb\nc\n')
  })

  it('an appended file keeps its newest 500 lines', async () => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await s.write('flow-issues.log', Array.from({ length: 499 }, (_, i) => `line ${i}\n`).join(''))
    await s.append('flow-issues.log', 'line 499\n')
    expect((await s.read('flow-issues.log'))!.startsWith('line 0\n')).toBe(true)
    await s.append('flow-issues.log', 'line 500\nline 501\n')
    const text = (await s.read('flow-issues.log'))!
    expect(text.startsWith('line 2\nline 3\n')).toBe(true)
    expect(text.endsWith('line 500\nline 501\n')).toBe(true)
    expect(text.split('\n')).toHaveLength(501)
  })

  it('an append that cannot read the file rejects and keeps it', async () => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await s.append('flow-issues.log', 'a\n')
    const readFile = fs.readFile
    fs.readFile = async () => { throw pluginError('0013', 'read failed') }
    await expect(s.append('flow-issues.log', 'b\n')).rejects.toThrow('read failed')
    fs.readFile = readFile
    expect(await s.read('flow-issues.log')).toBe('a\n')
  })

  it('a removed file does not come back from an unfinished write', async () => {
    const fs = new FakeFs()
    await new CapacitorFileStore('local', fs).write('a.md', 'old')
    fs.onStep = (step) => { if (step === 'delete local/a.md') throw new Error('killed') }
    await expect(new CapacitorFileStore('local', fs).write('a.md', 'new')).rejects.toThrow('killed')
    const s = new CapacitorFileStore('local', fs.restarted())
    expect(await s.list('')).toEqual(['a.md'])
    await s.remove('a.md')
    expect(await s.read('a.md')).toBeNull()
    expect(await s.list('')).toEqual([])
  })

  it('remove also deletes what an incomplete write left', async () => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await s.write('a.md', 'old')
    fs.onStep = (step) => { if (step.startsWith('fill')) throw pluginError('0013', 'disk full') }
    await expect(s.write('a.md', 'new')).rejects.toThrow('disk full')
    fs.onStep = () => {}
    await s.remove('a.md')
    expect(fs.files.size).toBe(0)
  })

  it('a remove that fails rejects', async () => {
    const fs = new FakeFs()
    const s = new CapacitorFileStore('local', fs)
    await s.write('a.md', 'x')
    fs.deleteFile = async () => { throw pluginError('0013', 'delete failed') }
    await expect(s.remove('a.md')).rejects.toThrow('delete failed')
  })

  it('watch never reports anything', async () => {
    const s: FileStore = new CapacitorFileStore('local', new FakeFs())
    const seen: string[][] = []
    const stop = await s.watch((paths) => seen.push(paths))
    await s.write('a.md', 'x')
    stop()
    expect(seen).toEqual([])
  })
})
