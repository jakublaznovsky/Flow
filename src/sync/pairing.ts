import { MAX_SECRET, secretHash } from './protocol'

/** What a device needs to sync with a space. Kept in local app settings, never in the Flow folder. */
export type Pairing = { spaceId: string; secret: string }

const PREFIX = 'flow1'
const SPACE_ID = /^[A-Za-z0-9_-]{22}$/
/** At least 22 base64url characters (128 bits). */
const SECRET = /^[A-Za-z0-9_-]{22,}$/

/** A new space secret: 16 random bytes (128 bits) as base64url, 22 characters. */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Lowercase hex SHA-256 of the secret (what the server stores). */
export function hashSecret(secret: string): Promise<string> {
  return secretHash(secret)
}

/** The pairing code shown to the owner: `flow1.<spaceId>.<secret>`. */
export function encodeCode(p: Pairing): string {
  return `${PREFIX}.${p.spaceId}.${p.secret}`
}

/** The pairing in a pasted code (surrounding whitespace ignored), or null when it is not one. */
export function decodeCode(code: string): Pairing | null {
  const parts = code.trim().split('.')
  if (parts.length !== 3 || parts[0] !== PREFIX) return null
  const [, spaceId, secret] = parts
  if (!SPACE_ID.test(spaceId) || !SECRET.test(secret) || secret.length > MAX_SECRET) return null
  return { spaceId, secret }
}
