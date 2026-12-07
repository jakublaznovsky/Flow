/**
 * The sync wire protocol shared by the app and the server (no DOM / Tauri imports). One JSON text
 * frame per WebSocket message; Automerge sync messages travel as base64.
 *
 * - client → server, first frame: `hello` (the space secret; never in the URL).
 * - server → client: `ok`, or `denied` then close.
 * - both ways: `sync` (one Automerge sync message about one document).
 * - server → client: `refused` (the document would exceed `MAX_DOC_BYTES`; not stored, not relayed).
 */
export type Frame =
  | { t: 'hello'; secret: string; schema: number }
  | { t: 'ok' }
  | { t: 'denied'; reason: 'secret' | 'schema' | 'unknown-space' }
  | { t: 'sync'; doc: string; msg: string }
  | { t: 'refused'; doc: string; reason: 'too-large' }

/** The newest index schema this code knows. */
export const SCHEMA = 1
/** A single document's saved size cap. */
export const MAX_DOC_BYTES = 5 * 1024 * 1024
/** Longest accepted document key. */
export const MAX_DOC_KEY = 512
/** Longest accepted secret in `hello` (a 128-bit secret is far shorter in any text encoding). */
export const MAX_SECRET = 256

const DENIED = new Set(['secret', 'schema', 'unknown-space'])
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const isStr = (v: unknown): v is string => typeof v === 'string'
const isDoc = (v: unknown): v is string => isStr(v) && v.length > 0 && v.length <= MAX_DOC_KEY
const isB64 = (v: unknown): v is string => isStr(v) && v.length % 4 === 0 && BASE64.test(v)

export function encode(frame: Frame): string {
  return JSON.stringify(frame)
}

/** The frame in `text`, or null for anything malformed (not text, not JSON, unknown or bad fields). */
export function decode(text: unknown): Frame | null {
  if (!isStr(text)) return null
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  switch (o.t) {
    case 'hello':
      return isStr(o.secret) && o.secret.length > 0 && o.secret.length <= MAX_SECRET && Number.isSafeInteger(o.schema) && (o.schema as number) >= 0
        ? { t: 'hello', secret: o.secret, schema: o.schema as number }
        : null
    case 'ok':
      return { t: 'ok' }
    case 'denied':
      return isStr(o.reason) && DENIED.has(o.reason) ? { t: 'denied', reason: o.reason as 'secret' | 'schema' | 'unknown-space' } : null
    case 'sync':
      return isDoc(o.doc) && isB64(o.msg) ? { t: 'sync', doc: o.doc, msg: o.msg } : null
    case 'refused':
      return isDoc(o.doc) && o.reason === 'too-large' ? { t: 'refused', doc: o.doc, reason: 'too-large' } : null
    default:
      return null
  }
}

export function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** The bytes of `text`, or null when it is not base64. */
export function fromBase64(text: string): Uint8Array | null {
  if (!isB64(text)) return null
  try {
    const bin = atob(text)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** Lowercase hex SHA-256 of the secret's UTF-8 bytes (what the server stores and `POST /spaces` takes). */
export async function secretHash(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
