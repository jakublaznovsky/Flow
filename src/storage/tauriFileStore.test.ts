import { describe, expect, it } from 'vitest'
import { join, toRelativePath } from './tauriFileStore'

describe('toRelativePath', () => {
  it('maps absolute to relative and drops ignorable paths', () => {
    expect(toRelativePath('/h/Flow', '/h/Flow/projects/a.md')).toBe('projects/a.md')
    expect(toRelativePath('/h/Flow/', '/h/Flow/inbox.md')).toBe('inbox.md')
    expect(toRelativePath('C:\\h\\Flow', 'C:\\h\\Flow\\days\\x.md')).toBe('days/x.md')
    expect(toRelativePath('/h/Flow', '/h/Flow/inbox.md.tmp')).toBeNull()
    expect(toRelativePath('/h/Flow', '/h/Flow/flow-issues.log')).toBeNull()
    expect(toRelativePath('/h/Flow', '/other/inbox.md')).toBeNull()
  })
})

describe('join', () => {
  it('joins a Flow-relative path to the root', () => {
    expect(join('/h/Flow/', 'projects/a.md')).toBe('/h/Flow/projects/a.md')
    expect(join('D:\\Flow', 'before-sync-2026-12-07/inbox.md')).toBe('D:\\Flow/before-sync-2026-12-07/inbox.md')
  })

  it('refuses paths that could leave the folder (backslash, dot segments, absolute, colon, control characters)', () => {
    for (const rel of ['projects/..\\..\\evil.md', '../x.md', 'projects/../../x.md', './inbox.md', '/etc/passwd', 'projects//a.md', 'C:/x.md', 'projects/a:b.md', 'a\u0000b.md', '']) {
      expect(() => join('/h/Flow', rel), rel).toThrow(/unsafe path/)
    }
  })
})
