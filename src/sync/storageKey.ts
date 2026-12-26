const SAFE = /[a-z0-9.-]/
const PREFIX = 'k-'
const EXT = '.bin'

/**
 * A storage key (`index`, `f:projects/x.md`, `disk:days/2026-12-07.md`) as a file name that is safe
 * everywhere, Windows included (case-insensitive, no `:` `/` `\`, no reserved names such as `CON`,
 * no trailing dot): lowercase letters, digits, `.` and `-` stay; every other UTF-8 byte is `_XX`
 * (uppercase hex). Reversible with `decodeKey`.
 */
export function encodeKey(key: string): string {
  let out = PREFIX
  for (const ch of key) {
    if (SAFE.test(ch)) out += ch
    else for (const b of new TextEncoder().encode(ch)) out += '_' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out + EXT
}

/** The key of a file name made by `encodeKey`, or null for any other name. */
export function decodeKey(name: string): string | null {
  if (!name.startsWith(PREFIX) || !name.endsWith(EXT)) return null
  const body = name.slice(PREFIX.length, -EXT.length)
  const bytes: number[] = []
  for (let i = 0; i < body.length;) {
    if (body[i] === '_') {
      const hex = body.slice(i + 1, i + 3)
      if (!/^[0-9A-F]{2}$/.test(hex)) return null
      bytes.push(parseInt(hex, 16))
      i += 3
    } else {
      if (!SAFE.test(body[i])) return null
      bytes.push(body.charCodeAt(i))
      i += 1
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
  } catch {
    return null
  }
}
