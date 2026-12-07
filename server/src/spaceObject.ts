import * as Automerge from '@automerge/automerge'
import { DurableObject } from 'cloudflare:workers'
import { decode, encode, fromBase64, MAX_DOC_BYTES, SCHEMA, secretHash, toBase64, type Frame } from '../../src/sync/protocol'
import type { Env } from './index'

/** Close code for sockets dropped because the space's secret was rotated (they reconnect and say hello again). */
export const CLOSE_ROTATED = 4001
/** Close code for a denied hello or a non-hello first frame. */
export const CLOSE_POLICY = 1008
/** SQLite rows are capped at 2 MB on Cloudflare, so a document is stored in parts of this size. */
const PART_BYTES = 1024 * 1024

type Attachment = { authed: true }
type Doc = Automerge.Doc<unknown>

const sameHeads = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((h) => b.includes(h))

/**
 * One sync space. Storage (SQLite): `meta(k, v)` holds `secret_hash` (SHA-256 hex of the space
 * secret; the secret itself is never stored or logged) and `docs(key, part, bytes)` holds each
 * document's `Automerge.save` bytes in parts.
 *
 * Every authenticated socket is one Automerge peer per document (plain sync protocol, no Flow
 * logic): a change received from one socket is persisted, then announced to every other socket.
 * Sockets use the hibernation API; in-memory sync states are lost on wake and start over (a full
 * resync of what the peer asks for), documents are loaded lazily from SQLite.
 */
export class SpaceObject extends DurableObject<Env> {
  /** Loaded documents (a cache of SQLite, plus empty ones a peer has asked about). */
  private readonly docs = new Map<string, Doc>()
  private readonly states = new Map<WebSocket, Map<string, Automerge.SyncState>>()
  /** Socket messages are handled one at a time (hello awaits hashing). */
  private queue: Promise<void> = Promise.resolve()

  // --- RPC from the Worker ---------------------------------------------------------------------------

  /** Register a new space's secret hash; false if this space already exists. */
  async create(hash: string): Promise<boolean> {
    if (this.storedHash() !== null) return false
    this.ensureTables()
    this.ctx.storage.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?)', 'secret_hash', hash)
    return true
  }

  /** Replace the secret (authenticated with the current one) and drop every connected socket. */
  async rotate(secret: string, newHash: string): Promise<boolean> {
    const hash = await secretHash(secret)
    // No await from here on: the check and the update see the same stored hash.
    if (!this.matches(hash, this.storedHash())) return false
    this.ctx.storage.sql.exec('UPDATE meta SET v = ? WHERE k = ?', newHash, 'secret_hash')
    for (const ws of this.ctx.getWebSockets()) {
      this.states.delete(ws)
      try { ws.close(CLOSE_ROTATED, 'secret rotated') } catch { /* already closing */ }
    }
    return true
  }

  // --- WebSocket (hibernation API) -----------------------------------------------------------------

  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const run = this.queue.then(() => this.handle(ws, message))
    this.queue = run.catch(() => {})
    return run
  }

  webSocketClose(ws: WebSocket): void {
    this.states.delete(ws)
  }

  webSocketError(ws: WebSocket): void {
    this.states.delete(ws)
  }

  // --- internals ---------------------------------------------------------------------------------

  private async handle(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (ws.readyState !== WebSocket.READY_STATE_OPEN) return
    const frame = decode(message)
    if (!this.authed(ws)) {
      if (frame?.t !== 'hello') {
        ws.close(CLOSE_POLICY, 'hello first')
        return
      }
      if (this.storedHash() === null) return this.deny(ws, 'unknown-space')
      const hash = await secretHash(frame.secret)
      // Read the stored hash after the await, so a rotation meanwhile is always seen.
      if (!this.matches(hash, this.storedHash())) return this.deny(ws, 'secret')
      if (frame.schema > SCHEMA) return this.deny(ws, 'schema')
      ws.serializeAttachment({ authed: true } satisfies Attachment)
      this.send(ws, { t: 'ok' })
      // The peer may not know these docs yet. The index goes last on purpose: a client counts as
      // synced only once the index is answered, so every other stored doc has been announced by then.
      const keys = this.storedKeys()
      for (const key of keys) if (key !== 'index') this.sendFor(ws, key)
      if (keys.includes('index')) this.sendFor(ws, 'index')
      return
    }
    if (frame?.t !== 'sync') return // malformed or unexpected frames are ignored
    const bytes = fromBase64(frame.msg)
    if (bytes) this.receive(ws, frame.doc, bytes)
  }

  private receive(ws: WebSocket, key: string, msg: Uint8Array): void {
    const old = this.load(key)
    if (!old) return
    const oldHeads = Automerge.getHeads(old)
    let doc: Doc
    let state: Automerge.SyncState
    try {
      ;[doc, state] = Automerge.receiveSyncMessage(old, this.stateOf(ws, key), msg)
    } catch {
      this.docs.delete(key) // not a sync message; reload from storage, in case `old` was touched
      return
    }
    if (!sameHeads(oldHeads, Automerge.getHeads(doc))) {
      const saved = Automerge.save(doc)
      if (saved.length > MAX_DOC_BYTES) {
        this.docs.delete(key) // back to the stored version; nothing relayed
        this.statesOf(ws).delete(key)
        this.send(ws, { t: 'refused', doc: key, reason: 'too-large' })
        return
      }
      this.store(key, saved)
      this.docs.set(key, doc)
      this.statesOf(ws).set(key, state)
      this.sendFor(ws, key)
      for (const other of this.ctx.getWebSockets()) if (other !== ws && this.authed(other)) this.sendFor(other, key)
      return
    }
    this.docs.set(key, doc)
    this.statesOf(ws).set(key, state)
    this.sendFor(ws, key)
  }

  private sendFor(ws: WebSocket, key: string): void {
    const doc = this.load(key)
    if (!doc) return
    const [state, msg] = Automerge.generateSyncMessage(doc, this.stateOf(ws, key))
    this.statesOf(ws).set(key, state)
    if (msg) this.send(ws, { t: 'sync', doc: key, msg: toBase64(msg) })
  }

  private send(ws: WebSocket, frame: Frame): void {
    try { ws.send(encode(frame)) } catch { /* the socket closed meanwhile */ }
  }

  private deny(ws: WebSocket, reason: 'secret' | 'schema' | 'unknown-space'): void {
    this.send(ws, { t: 'denied', reason })
    ws.close(CLOSE_POLICY, 'denied')
  }

  private authed(ws: WebSocket): boolean {
    return (ws.deserializeAttachment() as Attachment | null)?.authed === true
  }

  private statesOf(ws: WebSocket): Map<string, Automerge.SyncState> {
    let m = this.states.get(ws)
    if (!m) this.states.set(ws, (m = new Map()))
    return m
  }

  private stateOf(ws: WebSocket, key: string): Automerge.SyncState {
    return this.statesOf(ws).get(key) ?? Automerge.initSyncState()
  }

  /** `hash` equals the stored hash (constant time; false when there is none). */
  private matches(hash: string, stored: string | null): boolean {
    if (stored === null) return false
    const a = new TextEncoder().encode(hash)
    const b = new TextEncoder().encode(stored)
    return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b)
  }

  // --- SQLite --------------------------------------------------------------------------------------

  private hasTables(): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length > 0
  }

  private ensureTables(): void {
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS docs (key TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (key, part))')
  }

  /** The secret hash, or null for a space that was never created (nothing is written then). */
  private storedHash(): string | null {
    if (!this.hasTables()) return null
    const row = this.ctx.storage.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', 'secret_hash').toArray()[0]
    return row?.v ?? null
  }

  private storedKeys(): string[] {
    return this.ctx.storage.sql.exec<{ key: string }>('SELECT DISTINCT key FROM docs ORDER BY key').toArray().map((r) => r.key)
  }

  /**
   * The document for `key`: cached, else loaded from storage, else a new empty one (not stored
   * until it changes). Null when the stored bytes do not load: that key is left alone (never
   * overwritten, nothing sent or accepted for it) and the other documents carry on.
   */
  private load(key: string): Doc | null {
    let doc = this.docs.get(key)
    if (doc) return doc
    const parts = this.ctx.storage.sql.exec<{ bytes: ArrayBuffer }>('SELECT bytes FROM docs WHERE key = ? ORDER BY part', key).toArray()
    if (parts.length > 0) {
      const total = parts.reduce((n, p) => n + p.bytes.byteLength, 0)
      const bytes = new Uint8Array(total)
      let at = 0
      for (const p of parts) {
        bytes.set(new Uint8Array(p.bytes), at)
        at += p.bytes.byteLength
      }
      try {
        doc = Automerge.load(bytes)
      } catch {
        return null
      }
    } else {
      doc = Automerge.init()
    }
    this.docs.set(key, doc)
    return doc
  }

  private store(key: string, bytes: Uint8Array): void {
    const sql = this.ctx.storage.sql
    this.ctx.storage.transactionSync(() => {
      sql.exec('DELETE FROM docs WHERE key = ?', key)
      for (let at = 0, part = 0; at < bytes.length; at += PART_BYTES, part++) {
        sql.exec('INSERT INTO docs (key, part, bytes) VALUES (?, ?, ?)', key, part, bytes.slice(at, at + PART_BYTES))
      }
    })
  }
}
