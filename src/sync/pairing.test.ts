import { describe, expect, it } from 'vitest'
import { decodeCode, encodeCode, hashSecret, newSecret } from './pairing'

const fromBase64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

describe('pairing codes', () => {
  const p = { spaceId: 'AbCdEfGhIjKlMnOpQrSt_-', secret: newSecret() }

  it('round-trips a pairing through its code', () => {
    const code = encodeCode(p)
    expect(code).toBe(`flow1.${p.spaceId}.${p.secret}`)
    expect(decodeCode(code)).toEqual(p)
  })

  it('trims whitespace around a pasted code', () => {
    expect(decodeCode(`  ${encodeCode(p)}\n`)).toEqual(p)
  })

  it('returns null for malformed codes', () => {
    for (const bad of ['', '   ', 'flow1.a', 'flow2.x.y', 'flow1.x.y', `flow2.${p.spaceId}.${p.secret}`,
      `flow1.${p.spaceId}`, `flow1.${p.spaceId}.${p.secret}.extra`, `flow1.${p.spaceId}.short`,
      `flow1.${p.spaceId}x.${p.secret}`, `flow1.${p.spaceId}.${p.secret.slice(0, 21)}+`]) {
      expect(decodeCode(bad), bad).toBeNull()
    }
  })

  it('makes a fresh 16-byte base64url secret each time', () => {
    const a = newSecret()
    const b = newSecret()
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(fromBase64url(a)).toHaveLength(16)
    expect(a).not.toBe(b)
  })

  it('hashes a secret to SHA-256 hex', async () => {
    expect(await hashSecret('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})
