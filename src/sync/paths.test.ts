import { describe, expect, it } from 'vitest'
import { MemoryFileStore } from '../storage/fileStore'
import { loadFlow } from '../storage/flowRepo'
import { isSyncedPath } from './paths'
import { Space } from './space'
import { MemoryDocStorage } from './storage'
import * as Automerge from '@automerge/automerge'

const PROJECT = '---\ntitle: X\nstatus: active\ncreated: 2026-11-03\ntasks: []\n---\n'

describe('synced paths never leave the Flow folder', () => {
  it('rejects backslashes, dot segments, leading dots, drive/stream colons and control characters in a project name', () => {
    for (const p of [
      'projects/..\\..\\evil.md', 'projects/a\\b.md', 'projects/...md', 'projects/..md', 'projects/.hidden.md',
      'projects/C:evil.md', 'projects/a:b.md', 'projects/a\u0000b.md', 'projects/a\nb.md', 'projects/../x.md', 'projects/.md',
    ]) expect(isSyncedPath(p), p).toBe(false)
  })

  it('keeps every name a project file could have had: slugs, -2 suffixes, spaces, capitals, unicode, inner dots', () => {
    for (const p of ['projects/flow-app.md', 'projects/work-2.md', 'projects/My Project.md', 'projects/Café.md', 'projects/v1.2.md']) {
      expect(isSyncedPath(p), p).toBe(true)
    }
  })

  it('loadFlow does not load a project file whose name is unsafe', async () => {
    const fs = new MemoryFileStore({ 'projects/.hidden.md': PROJECT, 'projects/ok.md': PROJECT })
    const d = await loadFlow(fs, '2026-12-07')
    expect(Object.keys(d.projects)).toEqual(['ok'])
  })

  it('a space ignores a remote document whose path is unsafe', async () => {
    const a = await Space.open('s1', new MemoryDocStorage())
    const sent: [string, Uint8Array][] = []
    a.attach({ send: (doc, msg) => { sent.push([doc, msg]) }, changed: () => {} })
    const evil = Automerge.from({ text: 'x' })
    const [, msg] = Automerge.generateSyncMessage(evil, Automerge.initSyncState())
    a.receive('f:projects/..\\..\\evil.md', msg!)
    expect(a.paths()).toEqual([])
    expect(sent.some(([doc]) => doc.includes('evil'))).toBe(false)
  })
})
