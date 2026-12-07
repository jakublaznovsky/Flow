import * as Automerge from '@automerge/automerge'
import { isSyncedPath } from './paths'
import { SCHEMA } from './protocol'
import type { DocStorage } from './storage'
import { applyText, docIdFor, genesis, indexGenesis, twinToText, type Twin } from './twin'

/** One remote side of a sync session (the server, or another space in tests). */
export interface Peer {
  send(docKey: string, msg: Uint8Array): void
  /** A local change was made; it is sent once saved (a connection re-checks its status here). */
  changed?(): void
}

/**
 * An index entry. A removal records the file document's heads at that moment (`heads`), so a
 * later edit can be told apart from history the removing device had already seen.
 */
type Entry = { live: boolean; heads?: string[] }
type Index = { schema: number; files: Record<string, Entry> }

const INDEX = 'index'
/** Changes are written to storage this long after the first unsaved one (batched). */
const PERSIST_MS = 1000

const pathOf = (docKey: string): string | null => (docKey.startsWith('f:') && isSyncedPath(docKey.slice(2)) ? docKey.slice(2) : null)
const sameHeads = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((h) => b.includes(h))
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * A synced Flow folder as Automerge documents: one twin per file (`'f:' + path`) and the index
 * (`'index'`: `{ schema, files: { [path]: { live, heads? } } }`). Talks the Automerge sync
 * protocol per document with one peer at a time and keeps every document in `DocStorage`.
 *
 * Liveness is derived, never written by sync itself (only `setText` / `remove` write entries):
 * - `live: true`: live once this device holds content for the path (a document beyond genesis);
 *   before that the path is not listed (its file would be empty).
 * - `live: false` with heads H (set by `remove`), edit beats delete (spec §13.3): live when the
 *   document holds all of H and more. A change outside H's history was made without seeing the
 *   delete (concurrently or later), so the edit wins; changes the remover had seen (all inside H)
 *   never bring the file back. While the document still lacks part of H the outcome is undecided
 *   and the path keeps its previous liveness on this device (nothing reported) until sync brings
 *   the rest. A later `remove`, after seeing the edit, records new heads and deletes it again.
 * - Known v1 limit: two devices that remove the same path concurrently, holding different
 *   content, keep one H (last writer wins); the other side's extra content then revives the path.
 */
export class Space {
  private readonly docs = new Map<string, Automerge.Doc<Twin>>()
  private index: Automerge.Doc<Index>
  /** Paths live on this device (derived from the index and the documents, see the class comment). */
  private readonly live = new Set<string>()
  private peer: Peer | null = null
  private states = new Map<string, Automerge.SyncState>()
  private readonly listeners = new Set<(paths: string[]) => void>()
  private readonly dirty = new Set<string>()
  /**
   * Documents with local changes (`setText` / `remove`) not yet sent. A local change goes to the
   * peer only after it has been saved (the next `flush`, ~1 s batched or explicit): a device that
   * crashes before saving never has a change the peer already holds and that it would make again.
   * Nothing about these documents is sent meanwhile (not even a reply).
   */
  private readonly outgoing = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()
  private readonly genesisCache = new Map<string, { bytes: Uint8Array; head: string }>()
  private readonly spaceId: string
  private readonly storage: DocStorage
  private readonly onIssue: (message: string) => void

  private constructor(spaceId: string, storage: DocStorage, index: Automerge.Doc<Index>, onIssue: (message: string) => void) {
    this.spaceId = spaceId
    this.storage = storage
    this.index = index
    this.onIssue = onIssue
  }

  /**
   * The space as stored on this device (a new one starts from the index genesis). Problems (a
   * stored document that does not load, a failed background save) are reported through `onIssue`;
   * a document left out comes back through sync.
   */
  static async open(spaceId: string, storage: DocStorage, onIssue: (message: string) => void = () => {}): Promise<Space> {
    const keys = await storage.keys()
    const loaded = await Promise.all(keys.map(async (key) => [key, await storage.load(key)] as const))
    let index: Automerge.Doc<Index> | null = null
    const docs: [string, Automerge.Doc<Twin>][] = []
    for (const [key, bytes] of loaded) {
      if (!bytes || (key !== INDEX && !pathOf(key))) continue
      try {
        if (key === INDEX) index = Automerge.load<Index>(bytes)
        else docs.push([key, Automerge.load<Twin>(bytes)])
      } catch (e) {
        onIssue(`stored document ${key} could not be loaded: ${message(e)}`)
      }
    }
    const space = new Space(spaceId, storage, index ?? Automerge.load<Index>(indexGenesis(spaceId)), onIssue)
    if (!index) space.markDirty(INDEX)
    for (const [key, doc] of docs) space.docs.set(key, doc)
    space.refreshAll(true)
    return space
  }

  /** Live paths, sorted. */
  paths(): string[] {
    return [...this.live].sort()
  }

  /** The rendered text of a live path, or null. */
  text(path: string): string | null {
    const doc = this.docs.get(docIdFor(path))
    return this.live.has(path) && doc ? twinToText(doc) : null
  }

  /**
   * The rendered text of a path the index records as removed and that is not live here, or null
   * (live, never known, or no document). The file store uses it on start to tell a file removed
   * elsewhere and unchanged here (stale) from one edited here since (edit beats delete).
   */
  removedText(path: string): string | null {
    if (this.live.has(path) || this.index.files?.[path]?.live !== false) return null
    const doc = this.docs.get(docIdFor(path))
    return doc ? twinToText(doc) : null
  }

  /** The index schema; a value above what this Flow knows means the caller must stop syncing. */
  schema(): number {
    const s = this.index.schema
    return typeof s === 'number' ? s : 0
  }

  /**
   * A local save: diff `before → after` into the path's twin (created from genesis if new) and
   * make the path live. Sent once saved (see `outgoing`). Throws (changing nothing) for a path sync
   * does not cover or a text `applyText` refuses.
   */
  setText(path: string, before: string | null, after: string): void {
    if (!isSyncedPath(path)) throw new Error(`${path} is not a synced path`)
    const key = docIdFor(path)
    const old = this.docs.get(key) ?? this.fresh(key)
    const doc = applyText(old, before, after) // throws before anything is stored
    if (doc !== old || !this.docs.has(key)) {
      this.docs.set(key, doc)
      this.markDirty(key)
    }
    this.refresh(path)
    if (!this.live.has(path) && this.index.files?.[path]?.live !== true) {
      this.changeIndex((d) => {
        const e = d.files[path]
        if (e) {
          e.live = true
          if (e.heads) delete e.heads
        } else d.files[path] = { live: true }
      })
      this.refresh(path)
    }
    if (this.dirty.has(key)) this.outgoing.add(key)
    if (this.dirty.has(INDEX)) this.outgoing.add(INDEX)
    this.peer?.changed?.()
  }

  /** A local removal: the path is no longer live (its document is kept, see edit beats delete). Sent once saved. */
  remove(path: string): void {
    if (!this.live.has(path)) return
    const doc = this.docs.get(docIdFor(path))!
    const heads = Automerge.getHeads(doc)
    this.changeIndex((d) => {
      const e = d.files[path]
      if (e) {
        e.live = false
        e.heads = heads
      } else d.files[path] = { live: false, heads }
    })
    this.refresh(path)
    this.outgoing.add(INDEX)
    this.peer?.changed?.()
  }

  /** `cb` gets the paths whose text or liveness changed through the peer (never for local calls). */
  onRemote(cb: (paths: string[]) => void): () => void {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  /** Start a sync session with `peer`: every document announces its state. */
  attach(peer: Peer): void {
    this.peer = peer
    this.states = new Map()
    for (const key of this.docs.keys()) this.sendFor(key) // files first, so their content tends to precede the index
    this.sendFor(INDEX)
  }

  /** End the session; messages that still arrive are ignored. */
  detach(): void {
    this.peer = null
    this.states = new Map()
  }

  /**
   * True while a session is attached and, for every document this space holds (index and files,
   * except the keys in `except`), the heads the peer last reported equal this space's heads: the
   * peer has exactly this version and this space has everything the peer told it about. False for a
   * document the peer has not answered for yet, and after any local change until the peer reports
   * having it. (A document the peer holds but has not mentioned yet cannot be seen here; the server
   * announces those right after `ok`, index last, before it answers anything this space sent, so
   * the index settles only after they have arrived; see server/src/spaceObject.ts.)
   */
  settled(except?: ReadonlySet<string>): boolean {
    if (!this.peer) return false
    const all: [string, Automerge.Doc<unknown>][] = [[INDEX, this.index], ...this.docs]
    for (const [key, doc] of all) {
      if (except?.has(key)) continue
      const theirs = this.states.get(key)?.theirHeads
      if (!theirs || !sameHeads(theirs, Automerge.getHeads(doc))) return false
    }
    return true
  }

  /**
   * A sync message from the peer about `docKey` (unknown keys and messages without a session are
   * ignored). Once the index has a schema newer than `SCHEMA` the space is frozen: later messages are
   * ignored and nothing is sent or reported (see `frozen`).
   */
  receive(docKey: string, msg: Uint8Array): void {
    if (!this.peer || this.frozen()) return
    const path = pathOf(docKey)
    if (docKey !== INDEX && !path) return
    const old: Automerge.Doc<unknown> = docKey === INDEX ? this.index : this.docs.get(docKey) ?? this.fresh(docKey)
    const oldHeads = Automerge.getHeads(old)
    const [doc, state] = Automerge.receiveSyncMessage(old, this.state(docKey), msg)
    this.states.set(docKey, state)
    const changed = !sameHeads(oldHeads, Automerge.getHeads(doc))
    const report = new Set<string>()

    if (docKey === INDEX) {
      this.index = doc as Automerge.Doc<Index>
      if (changed) {
        this.markDirty(INDEX)
        const before = new Set(this.live)
        this.refreshAll()
        for (const p of before) if (!this.live.has(p)) report.add(p)
        for (const p of this.live) if (!before.has(p)) report.add(p)
      }
    } else {
      this.docs.set(docKey, doc as Automerge.Doc<Twin>)
      if (changed) {
        this.markDirty(docKey)
        const wasLive = this.live.has(path!)
        this.refresh(path!)
        if (wasLive || this.live.has(path!)) report.add(path!)
      }
    }
    // A newer schema (from this message or before): frozen for this Flow version, so nothing is
    // reported or answered. Known gap (for the file store): the server announces file documents
    // before the index, so files can be reported before the newer index arrives; whoever writes
    // files must check `schema()` at write time too.
    if (this.frozen()) return
    this.sendFor(docKey)
    if (report.size > 0) {
      const paths = [...report].sort()
      for (const cb of [...this.listeners]) cb(paths)
    }
  }

  /**
   * Write every unsaved document to storage now (after any save already running), then send the
   * local changes that are saved. A document whose save fails stays unsaved and unsent (the next
   * flush retries it) and the returned promise rejects.
   */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const run = this.saving.then(() => this.saveDirty()).finally(() => this.sendSaved())
    this.saving = run.catch(() => {})
    return run
  }

  /** Detach, stop the save timer and save everything. */
  async close(): Promise<void> {
    this.detach()
    await this.flush()
  }

  // --- internals ---------------------------------------------------------------------------------

  /** Send the local changes that are saved now (files first, the index last); without a peer `attach` sends them later. */
  private sendSaved(): void {
    const keys = [...this.outgoing].filter((k) => !this.dirty.has(k)).sort((a, b) => Number(a === INDEX) - Number(b === INDEX))
    for (const key of keys) {
      this.outgoing.delete(key)
      this.sendFor(key)
    }
  }

  private async saveDirty(): Promise<void> {
    const keys = [...this.dirty]
    const failures: string[] = []
    await Promise.all(keys.map(async (key) => {
      const doc: Automerge.Doc<unknown> | undefined = key === INDEX ? this.index : this.docs.get(key)
      this.dirty.delete(key) // a change made while saving marks it dirty again
      if (!doc) return
      try {
        await this.storage.save(key, Automerge.save(doc))
      } catch (e) {
        this.dirty.add(key)
        failures.push(`${key}: ${message(e)}`)
      }
    }))
    if (failures.length > 0) throw new Error(`could not save sync documents (${failures.join('; ')})`)
  }

  private genesisOf(docKey: string): { bytes: Uint8Array; head: string } {
    let g = this.genesisCache.get(docKey)
    if (!g) {
      const bytes = genesis(this.spaceId, docKey)
      g = { bytes, head: Automerge.getHeads(Automerge.load(bytes))[0] }
      this.genesisCache.set(docKey, g)
    }
    return g
  }

  private fresh(docKey: string): Automerge.Doc<Twin> {
    return Automerge.load<Twin>(this.genesisOf(docKey).bytes)
  }

  /** True / false, or null while undecided (the document lacks part of a removal's heads). */
  private decide(path: string): boolean | null {
    const e = this.index.files?.[path]
    const doc = this.docs.get(docIdFor(path))
    if (!e || !doc || !isSyncedPath(path)) return false
    if (e.live === true) return this.hasContent(path)
    const heads = Automerge.getHeads(doc)
    if (e.live !== false || !Array.isArray(e.heads)) return false
    const removedAt = [...e.heads]
    if (!Automerge.hasHeads(doc, removedAt)) return null
    return !sameHeads(heads, removedAt)
  }

  /** The document of `path` holds more than genesis. */
  private hasContent(path: string): boolean {
    const key = docIdFor(path)
    const doc = this.docs.get(key)
    if (!doc) return false
    const heads = Automerge.getHeads(doc)
    return !(heads.length === 1 && heads[0] === this.genesisOf(key).head)
  }

  /** Re-derive whether `path` is live; undecided keeps the previous value (on open: whether it has content). */
  private refresh(path: string, opening = false): void {
    const live = this.decide(path) ?? (opening ? this.hasContent(path) : this.live.has(path))
    if (live) this.live.add(path)
    else this.live.delete(path)
  }

  private refreshAll(opening = false): void {
    const files = this.index.files ?? {}
    for (const p of Object.keys(files)) this.refresh(p, opening)
    for (const p of [...this.live]) if (!(p in files)) this.live.delete(p)
  }

  /** The index says a schema newer than this Flow knows: no more sync messages in or out, no reports. */
  private frozen(): boolean {
    return this.schema() > SCHEMA
  }

  private state(docKey: string): Automerge.SyncState {
    return this.states.get(docKey) ?? Automerge.initSyncState()
  }

  private changeIndex(fn: (d: Index) => void): void {
    this.index = Automerge.change(this.index, fn)
    this.markDirty(INDEX)
  }

  private markDirty(key: string): void {
    this.dirty.add(key)
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.flush().catch((e) => this.onIssue(message(e)))
      }, PERSIST_MS)
    }
  }

  /** Send the next sync message about `docKey`, if the peer is missing anything (never while it has unsaved local changes). */
  private sendFor(docKey: string): void {
    if (!this.peer || this.frozen() || this.outgoing.has(docKey)) return
    const doc: Automerge.Doc<unknown> | undefined = docKey === INDEX ? this.index : this.docs.get(docKey)
    if (!doc) return
    const [state, msg] = Automerge.generateSyncMessage(doc, this.state(docKey))
    this.states.set(docKey, state)
    if (msg) this.peer.send(docKey, msg)
  }
}
