import { describe, expect, it } from 'vitest'
import { join } from './safePath'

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
