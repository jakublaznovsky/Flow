import { describe, expect, it } from 'vitest'
import { decode, encode, fromBase64, MAX_DOC_BYTES, SCHEMA, secretHash, toBase64, type Frame } from './protocol'

describe('wire protocol', () => {
  it('round-trips every frame kind', () => {
    const frames: Frame[] = [
      { t: 'hello', secret: 'abc', schema: 1 },
      { t: 'ok' },
      { t: 'denied', reason: 'secret' },
      { t: 'denied', reason: 'schema' },
      { t: 'denied', reason: 'unknown-space' },
      { t: 'sync', doc: 'f:inbox.md', msg: toBase64(new Uint8Array([0, 1, 2, 250, 255])) },
      { t: 'refused', doc: 'index', reason: 'too-large' },
    ]
    for (const f of frames) expect(decode(encode(f))).toEqual(f)
  })

  it('accepts a secret of up to 256 characters', () => {
    expect(decode(JSON.stringify({ t: 'hello', secret: 'x'.repeat(256), schema: 1 }))).toEqual({ t: 'hello', secret: 'x'.repeat(256), schema: 1 })
  })

  it('drops unknown fields on decode', () => {
    expect(decode('{"t":"ok","extra":1}')).toEqual({ t: 'ok' })
  })

  it('returns null for malformed frames', () => {
    const bad: unknown[] = [
      'not json', '', '[]', 'null', '42', '"ok"', '{}', '{"t":"nope"}',
      '{"t":"hello","secret":"","schema":1}',
      '{"t":"hello","secret":"s"}',
      '{"t":"hello","secret":"s","schema":1.5}',
      '{"t":"hello","secret":"s","schema":-1}',
      '{"t":"hello","secret":7,"schema":1}',
      JSON.stringify({ t: 'hello', secret: 'x'.repeat(257), schema: 1 }),
      '{"t":"denied","reason":"other"}',
      '{"t":"sync","doc":"","msg":"AA=="}',
      '{"t":"sync","doc":"index"}',
      '{"t":"sync","doc":"index","msg":"not base64!"}',
      '{"t":"refused","doc":"index","reason":"other"}',
      new Uint8Array([1, 2]),
      undefined,
    ]
    for (const b of bad) expect(decode(b)).toBeNull()
  })

  it('base64 round-trips bytes, including large ones', () => {
    const big = new Uint8Array(300_000).map((_, i) => (i * 7) % 256)
    expect(fromBase64(toBase64(big))).toEqual(big)
    expect(fromBase64(toBase64(new Uint8Array()))).toEqual(new Uint8Array())
    expect(fromBase64('***')).toBeNull()
  })

  it('hashes a secret as lowercase hex SHA-256', async () => {
    expect(await secretHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('exposes the schema and the document cap', () => {
    expect(SCHEMA).toBe(1)
    expect(MAX_DOC_BYTES).toBe(5 * 1024 * 1024)
  })
})
