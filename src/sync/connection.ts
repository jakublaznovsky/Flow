import { decode, encode, fromBase64, SCHEMA, toBase64, type Frame } from './protocol'
import { hashSecret, newSecret, type Pairing } from './pairing'
import type { Peer, Space } from './space'

/**
 * - `synced`: connected, and the server holds exactly this device's version of every document
 *   (see `Space.settled`).
 * - `syncing`: connected (or making the first attempt) and still exchanging.
 * - `offline`: the socket closed or could not open; a retry is scheduled.
 * - `denied`: the server refused the code (rotated or unknown space); no more retries.
 * - `outdated`: the space uses a newer schema than this Flow knows (or the server is older than
 *   this Flow and refused its schema); no more retries.
 */
export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'denied' | 'outdated'

export type ConnectionOptions = {
  /** Problems for the issue log (denied code, newer schema, refused document, bad message). Never contains the secret. */
  onIssue?: (message: string) => void
}

const FIRST_RETRY_MS = 1000
/** From opening a socket to `ok`; past it the socket is closed and retried like any other close. */
const HELLO_TIMEOUT_MS = 15_000
const MAX_RETRY_MS = 60_000
/** After the server closes every socket for a rotation: come back quickly (the old secret is then denied). */
const ROTATED_RETRY_MS = 200
/** Away longer than this, an open socket may be dead without a close event (`wake`). */
const STALE_MS = 30_000
const CLOSE_ROTATED = 4001
const OPEN = 1

const trimBase = (baseUrl: string) => baseUrl.replace(/\/+$/, '')
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const SPACE_ID = /^[A-Za-z0-9_-]{22}$/

/** The WebSocket URL for a space: `http(s)://…` → `ws(s)://…/sync/<spaceId>` (never the secret). */
export function syncUrl(baseUrl: string, spaceId: string): string {
  return `${trimBase(baseUrl).replace(/^http/i, 'ws')}/sync/${encodeURIComponent(spaceId)}`
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Create a space on the server with a new secret (only its hash is sent). */
export async function createSpace(baseUrl: string): Promise<Pairing> {
  const secret = newSecret()
  const res = await post(`${trimBase(baseUrl)}/spaces`, { secretHash: await hashSecret(secret) })
  if (res.status !== 201) throw new Error(`could not create a sync space (HTTP ${res.status})`)
  const body: unknown = await res.json().catch(() => null)
  const spaceId = (body as { spaceId?: unknown } | null)?.spaceId
  if (typeof spaceId !== 'string' || !SPACE_ID.test(spaceId)) throw new Error('could not create a sync space (unexpected answer)')
  return { spaceId, secret }
}

/**
 * Replace the space's secret (authenticated with the current one). The server then closes every
 * socket for the space, this device's included; reconnect with the returned pairing.
 */
export async function rotate(baseUrl: string, p: Pairing): Promise<Pairing> {
  const secret = newSecret()
  const res = await post(`${trimBase(baseUrl)}/spaces/${encodeURIComponent(p.spaceId)}/rotate`, {
    secret: p.secret,
    newSecretHash: await hashSecret(secret),
  })
  if (res.status !== 204) throw new Error(`could not make a new sync code (HTTP ${res.status})`)
  return { spaceId: p.spaceId, secret }
}

/**
 * Keeps one `Space` in sync with the server over a WebSocket.
 *
 * Each attempt opens a socket and sends `hello` (secret, schema) as its first frame; on `ok` the
 * space is attached and sync frames flow both ways. When the socket closes the space is detached,
 * the status is `offline` and a retry follows after 1 s, doubling up to 60 s (back to 1 s after an
 * `ok`); a close for a rotation (4001) retries after 200 ms without growing the delay; the window
 * `online` event retries at once. `denied` and `outdated` end the connection (no retries).
 * Going offline is logged once per offline streak (again only after an `ok`), never for a rotation.
 * No `ok` within 15 s of opening the socket counts as a close (offline, back-off).
 * A space whose index already has a newer schema goes straight to `outdated` on `start` (no socket);
 * one that receives such an index mid-session ends `outdated` (the Space itself freezes then).
 *
 * Status rule: after `ok` the status is `synced` exactly when `space.settled(refused)` holds,
 * re-checked after every frame received and every frame sent (a local edit sends one, so it shows
 * `syncing` until the server reports having it). Documents the server refused (too large) are left
 * out of that check for the rest of the connection; each is reported once. A document the server
 * cannot load (it never answers for it) or whose message fails to apply here keeps the status at
 * `syncing`: safe and honest, as that document really is not in sync.
 *
 * Soundness relies on the server announcing every stored document right after `ok` with the index
 * last (server/src/spaceObject.ts): the index cannot settle before that announcement ends, so
 * documents this device has never heard of have arrived by then.
 *
 * `wake` is for the phone, whose app is suspended in the background (the desktop never calls it).
 *
 * Frames and closes from a socket that has been replaced or stopped are ignored. `start` after
 * `stop` does nothing (make a new Connection).
 */
export class Connection {
  private readonly url: string
  private readonly pairing: Pairing
  private readonly space: Space
  private readonly socket: (url: string) => WebSocket
  private readonly onIssue: (message: string) => void
  private ws: WebSocket | null = null
  private authed = false
  private current: SyncStatus = 'offline'
  private retryMs = FIRST_RETRY_MS
  private timer: ReturnType<typeof setTimeout> | null = null
  private helloTimer: ReturnType<typeof setTimeout> | null = null
  private started = false
  private stopped = false
  /** True while handling a frame (sends then are checked once, at the end). */
  private busy = false
  /** Whether the next close (other than a rotation) is logged: once per offline streak. */
  private logOffline = true
  private readonly refused = new Set<string>()
  private readonly reported = new Set<string>()
  private readonly listeners = new Set<(s: SyncStatus) => void>()
  private readonly online = () => {
    if (this.ws || !this.started || this.stopped || this.ended()) return
    this.connect()
  }

  constructor(baseUrl: string, p: Pairing, space: Space, socket: (url: string) => WebSocket = (url) => new WebSocket(url), options: ConnectionOptions = {}) {
    this.url = syncUrl(baseUrl, p.spaceId)
    this.pairing = p
    this.space = space
    this.socket = socket
    this.onIssue = options.onIssue ?? (() => {})
  }

  start(): void {
    if (this.started || this.stopped) return
    this.started = true
    if (this.space.schema() > SCHEMA) return this.end('outdated', `sync: the space uses schema ${this.space.schema()}; update Flow to keep syncing`)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('online', this.online)
    this.set('syncing')
    this.connect()
  }

  /** Close the socket, detach the space, cancel retries and listeners. No status is reported after this. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('online', this.online)
    this.clearTimer()
    this.drop()
    this.listeners.clear()
  }

  /**
   * The app is back after `awayMs` in the background: without a socket, connect now with the
   * back-off started over; after a long time, replace the socket, open or not (the server or the
   * network may have dropped it unnoticed). Every document is announced again on the new one, so
   * nothing unsent or unanswered is lost.
   */
  wake(awayMs: number): void {
    if (!this.started || this.stopped || this.ended()) return
    this.retryMs = FIRST_RETRY_MS
    if (this.ws && awayMs <= STALE_MS) return
    if (this.authed) this.set('syncing')
    this.drop()
    this.connect()
  }

  status(): SyncStatus {
    return this.current
  }

  onStatus(cb: (s: SyncStatus) => void): () => void {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  // --- internals ---------------------------------------------------------------------------------

  private ended(): boolean {
    return this.current === 'denied' || this.current === 'outdated'
  }

  private connect(): void {
    this.clearTimer()
    let ws: WebSocket
    try {
      ws = this.socket(this.url)
    } catch (e) {
      this.onClosed(1006, message(e))
      return
    }
    this.ws = ws
    this.authed = false
    this.helloTimer = setTimeout(() => {
      this.helloTimer = null
      if (ws !== this.ws) return
      this.ws = null
      try { ws.close(1000) } catch { /* already closed */ }
      this.onClosed(1006, 'no answer to hello within 15 s')
    }, HELLO_TIMEOUT_MS)
    ws.onopen = () => {
      if (ws === this.ws) this.sendFrame(ws, { t: 'hello', secret: this.pairing.secret, schema: SCHEMA })
    }
    ws.onmessage = (e: MessageEvent) => {
      if (ws === this.ws) this.onFrame(decode(e.data))
    }
    ws.onclose = (e: CloseEvent) => {
      if (ws !== this.ws) return
      this.ws = null
      this.onClosed(e.code)
    }
    ws.onerror = () => {} // a close follows
  }

  private onFrame(frame: Frame | null): void {
    if (!frame) return
    if (!this.authed) {
      if (frame.t === 'ok') this.onOk()
      else if (frame.t === 'denied') {
        // The server refuses a client whose schema is newer than its own: the server is the old one.
        // The status stays `outdated` (no other status text exists); the log line says what to update.
        if (frame.reason === 'schema') this.end('outdated', 'sync: the sync server is older than this Flow (it does not know this schema); not syncing until the server is updated')
        else this.end('denied', frame.reason === 'secret'
          ? 'sync: the server did not accept this device\'s code (a new code was made on another device?)'
          : 'sync: the server does not know this space')
      }
      return
    }
    if (frame.t === 'sync') {
      const bytes = fromBase64(frame.msg)
      if (!bytes) return
      this.busy = true
      try {
        this.space.receive(frame.doc, bytes)
      } catch (e) {
        this.onIssue(`sync: a message about ${frame.doc} could not be applied: ${message(e)}`)
      } finally {
        this.busy = false
      }
      if (this.space.schema() > SCHEMA) return this.end('outdated', `sync: the space uses schema ${this.space.schema()}; update Flow to keep syncing`)
      this.check()
    } else if (frame.t === 'refused') {
      this.refused.add(frame.doc)
      if (!this.reported.has(frame.doc)) {
        this.reported.add(frame.doc)
        this.onIssue(`sync: the server refused ${frame.doc.startsWith('f:') ? frame.doc.slice(2) : frame.doc} (over 5 MB); it is kept on this device only`)
      }
      this.check()
    }
  }

  private onOk(): void {
    this.clearHelloTimer()
    this.authed = true
    this.retryMs = FIRST_RETRY_MS
    this.logOffline = true
    this.refused.clear()
    const ws = this.ws!
    const peer: Peer = {
      send: (doc, msg) => {
        if (ws !== this.ws || !this.authed) return
        this.sendFrame(ws, { t: 'sync', doc, msg: toBase64(msg) })
        if (!this.busy) this.check()
      },
      changed: () => { if (ws === this.ws && !this.busy) this.check() },
    }
    this.busy = true
    try {
      this.space.attach(peer)
    } finally {
      this.busy = false
    }
    this.set('syncing')
    this.check()
  }

  private onClosed(code: number, reason = `closed with code ${code}`): void {
    this.clearHelloTimer()
    this.authed = false
    this.space.detach()
    if (this.stopped || this.ended()) return
    this.set('offline')
    if (code !== CLOSE_ROTATED && this.logOffline) {
      this.logOffline = false
      this.onIssue(`sync: no connection to the server (${reason}); retrying`)
    }
    let delay: number
    if (code === CLOSE_ROTATED) delay = ROTATED_RETRY_MS
    else {
      delay = this.retryMs
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS)
    }
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.stopped && !this.ended()) this.connect()
    }, delay)
  }

  /** A final status: log, close the socket, no retries. */
  private end(status: 'denied' | 'outdated', issue: string): void {
    this.onIssue(issue)
    this.drop()
    this.clearTimer()
    this.set(status)
  }

  /** Forget the current socket (its later events are ignored), close it and detach the space. */
  private drop(): void {
    const ws = this.ws
    this.ws = null
    this.authed = false
    this.clearHelloTimer()
    this.space.detach()
    if (ws) {
      try { ws.close(1000) } catch { /* already closed */ }
    }
  }

  private check(): void {
    if (!this.authed) return
    this.set(this.space.settled(this.refused) ? 'synced' : 'syncing')
  }

  private sendFrame(ws: WebSocket, frame: Frame): void {
    if (ws.readyState !== OPEN) return
    try { ws.send(encode(frame)) } catch { /* closing; the close event follows */ }
  }

  private set(s: SyncStatus): void {
    if (this.stopped || s === this.current) return
    this.current = s
    for (const cb of [...this.listeners]) cb(s)
  }

  private clearHelloTimer(): void {
    if (this.helloTimer) clearTimeout(this.helloTimer)
    this.helloTimer = null
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
