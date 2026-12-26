import { describe, expect, it } from 'vitest'
import type { FileStore } from './fileStore'

const PROJECT = `---
title: A
status: active
created: 2026-12-07
tasks: []
---
Notes.
`
const DAY = '---\ndate: 2026-12-07\nplanned: []\ndone: []\n---\n'

/**
 * What every `FileStore` does (tests only). Uses real Flow paths and texts, because a store on sync
 * documents takes only those; `deleted/x.md` is a path no store syncs.
 */
export function runFileStoreContract(name: string, make: () => Promise<FileStore>): void {
  describe(`${name}: FileStore contract`, () => {
    it('reads a missing file as null', async () => {
      const s = await make()
      expect(await s.read('projects/a.md')).toBeNull()
      expect(await s.read('deleted/x.md')).toBeNull()
    })

    it('reads back what was written, and the latest write wins', async () => {
      const s = await make()
      await s.write('projects/a.md', PROJECT)
      await s.write('days/2026-12-07.md', DAY)
      await s.write('deleted/x.md', 'anything')
      expect(await s.read('projects/a.md')).toBe(PROJECT)
      expect(await s.read('days/2026-12-07.md')).toBe(DAY)
      expect(await s.read('deleted/x.md')).toBe('anything')
      await s.write('projects/a.md', PROJECT.replace('Notes', 'Changed'))
      expect(await s.read('projects/a.md')).toBe(PROJECT.replace('Notes', 'Changed'))
    })

    it('lists a missing dir as []', async () => {
      const s = await make()
      expect(await s.list('projects')).toEqual([])
      expect(await s.list('deleted')).toEqual([])
    })

    it('lists file names only, not nested ones', async () => {
      const s = await make()
      await s.write('inbox.md', '---\nitems:\n  - id: i1\n    text: One\n    created: 2026-12-07\n---\n')
      await s.write('README.md', 'read me')
      await s.write('projects/a.md', PROJECT)
      await s.write('projects/b.md', PROJECT)
      await s.write('deleted/x.md', 'x')
      expect((await s.list('')).sort()).toEqual(['README.md', 'inbox.md'])
      expect((await s.list('projects')).sort()).toEqual(['a.md', 'b.md'])
      expect(await s.list('deleted')).toEqual(['x.md'])
    })

    it('removes a file; removing a missing one is fine', async () => {
      const s = await make()
      await s.remove('projects/a.md')
      await s.remove('deleted/x.md')
      await s.write('projects/a.md', PROJECT)
      await s.remove('projects/a.md')
      expect(await s.read('projects/a.md')).toBeNull()
      expect(await s.list('projects')).toEqual([])
    })

    it('append creates the file, then adds to it', async () => {
      const s = await make()
      await s.append('deleted/x.md', 'one\n')
      await s.append('deleted/x.md', 'two\n')
      expect(await s.read('deleted/x.md')).toBe('one\ntwo\n')
    })
  })
}
