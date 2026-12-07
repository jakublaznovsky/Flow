import { privacyResponse } from './privacy'
import type { SpaceObject } from './spaceObject'

export { SpaceObject } from './spaceObject'

export interface Env {
  SPACES: DurableObjectNamespace<SpaceObject>
  /** POST /spaces and /spaces/:id/rotate: 5 requests per IP per 60 s (wrangler.toml). */
  CREATE_LIMITER: RateLimit
}

const SPACE_ID = /^[A-Za-z0-9_-]{22}$/
const HASH = /^[0-9a-f]{64}$/

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } })
const empty = (status: number) => new Response(null, { status, headers: CORS })

/** A new space id: 16 random bytes (128 bits) as base64url, 22 characters. */
function newSpaceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Largest accepted JSON body (a hash and a secret fit many times over). */
export const MAX_BODY_BYTES = 1024
const TOO_LARGE = Symbol('too large')

/** The request body as text, or TOO_LARGE past `MAX_BODY_BYTES` (declared or actually read). */
async function readLimited(request: Request): Promise<string | typeof TOO_LARGE> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) return TOO_LARGE
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      return TOO_LARGE
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

/** The JSON object in the body, null when malformed, TOO_LARGE when over the cap. */
async function body(request: Request): Promise<Record<string, unknown> | null | typeof TOO_LARGE> {
  const text = await readLimited(request)
  if (text === TOO_LARGE) return TOO_LARGE
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** False when this IP has used up its allowance (the key is never logged). */
async function allowed(env: Env, request: Request, what: string): Promise<boolean> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const { success } = await env.CREATE_LIMITER.limit({ key: `${what}:${ip}` })
  return success
}

const stub = (env: Env, spaceId: string) => env.SPACES.get(env.SPACES.idFromName(spaceId))

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean)

    if (parts[0] === 'privacy' && parts.length === 1 && request.method === 'GET') return privacyResponse()

    if (parts[0] === 'spaces' && request.method === 'OPTIONS') return empty(204)

    if (parts[0] === 'spaces' && parts.length === 1 && request.method === 'POST') {
      if (!(await allowed(env, request, 'create'))) return json({ error: 'rate-limited' }, 429)
      const b = await body(request)
      if (b === TOO_LARGE) return json({ error: 'too-large' }, 413)
      if (!b || typeof b.secretHash !== 'string' || !HASH.test(b.secretHash)) return json({ error: 'bad-request' }, 400)
      for (let attempt = 0; attempt < 3; attempt++) {
        const spaceId = newSpaceId()
        if (await stub(env, spaceId).create(b.secretHash)) return json({ spaceId }, 201)
      }
      return json({ error: 'try-again' }, 503)
    }

    if (parts[0] === 'spaces' && parts.length === 3 && parts[2] === 'rotate' && request.method === 'POST') {
      if (!(await allowed(env, request, 'rotate'))) return json({ error: 'rate-limited' }, 429)
      const b = await body(request)
      if (b === TOO_LARGE) return json({ error: 'too-large' }, 413)
      if (!b || typeof b.secret !== 'string' || b.secret.length === 0 || typeof b.newSecretHash !== 'string' || !HASH.test(b.newSecretHash)) {
        return json({ error: 'bad-request' }, 400)
      }
      if (!SPACE_ID.test(parts[1])) return empty(403)
      return empty((await stub(env, parts[1]).rotate(b.secret, b.newSecretHash)) ? 204 : 403)
    }

    if (parts[0] === 'sync' && parts.length === 2 && request.method === 'GET') {
      if (!SPACE_ID.test(parts[1])) return new Response('Not found', { status: 404 })
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
      return stub(env, parts[1]).fetch(request)
    }

    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
