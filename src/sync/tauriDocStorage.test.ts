import { describe, expect, it } from 'vitest'
import { decodeKey, encodeKey } from './tauriDocStorage'

describe('storage key ↔ file name', () => {
  const keys = ['index', 'f:projects/flow-app.md', 'disk:days/2026-12-07.md', 'f:calendar/2026-W49.md', 'f:projects/Ünïcode Name_x.md', 'f:CON', 'a.']

  it('round-trips', () => {
    for (const k of keys) expect(decodeKey(encodeKey(k))).toBe(k)
  })

  it('makes Windows-safe names: no : / \\, lowercase only (case-insensitive file systems), no reserved names', () => {
    for (const k of keys) {
      const name = encodeKey(k)
      expect(name).toMatch(/^k-[a-z0-9._A-F-]*\.bin$/)
      expect(name).not.toMatch(/[:/\\]/)
      // Letters outside the hex escapes are lowercase, so two keys never differ only by case.
      expect(name.replace(/_[0-9A-F]{2}/g, '')).toBe(name.replace(/_[0-9A-F]{2}/g, '').toLowerCase())
    }
    expect(encodeKey('f:projects/x.md')).toBe('k-f_3Aprojects_2Fx.md.bin')
    expect(encodeKey('A')).not.toBe(encodeKey('a'))
  })

  it('ignores other names (temporary files, foreign files)', () => {
    expect(decodeKey('k-index.bin.tmp')).toBeNull()
    expect(decodeKey('notes.txt')).toBeNull()
    expect(decodeKey('k-_ZZ.bin')).toBeNull()
    expect(decodeKey('k-ABC.bin')).toBeNull()
  })
})
