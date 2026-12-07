import * as Automerge from '@automerge/automerge'
import { isSyncedPath } from './paths'
import type { DocStorage } from './storage'
import { applyText, docIdFor, genesis, indexGenesis, twinToText, type Twin } from './twin'

/** One remote side of a sync session (the server, or another space in tests). */
export interface Peer {
  send(docKey: string, msg: Uint8Array): void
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
const sameHeads = (a: string[], b: string[]) => a.length === b.length && a.every((h) => b.includes(h))

/**
 * A synced Flow folder as Automerge documents: one twin per file (`'f:' + path`) and the index
 * (`'index'`: `{ schema, files: { [path]: { live } } }`). Talks the Automerge sync protocol per
 * document with one peer at a time and keeps every document in `DocStorage`.
 *
 * Edit beats delete (spec §13.3): `remove` marks the entry `live: false` and records the file
 * document's heads H. Whenever that document or the index changes, an entry that is not live is
 * made live again when the document holds all of H and more: a change outside H's history was
 * made without seeing the delete (concurrently or after it), so the edit wins. A device that only
 * holds changes the deleting device had already seen (all inside H) never revives the file. While
 * the document still lacks part of H, nothing is decided (sync brings the rest).
 */
export class Space {
  private readonly docs = new Map<string, Automerge.Doc<Twin>>()
  private index: Automerge.Doc<Index>
  private peer: Peer | null = null
  private states = new Map<string, Automerge.SyncState>()
  private readonly listeners = new Set<(paths: string[]) => void>()
  private readonly dirty = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null

  private readonly spaceId: string
  private readonly storage: DocStorage

  private constructor(spaceId: string, storage: DocStorage, index: Automerge.Doc<Index>) {
    this.spaceId = spaceId
    this.storage = storage
    this.index = index
  }

  /**
   * The space as stored on this device (a new one starts from the index genesis). A stored
   * document that does not load is left out and reported through `onIssue`; sync brings it back.
   */
  static async open(spaceId: string, storage: DocStorage, onIssue?: (message: string) => void): Promise<Space> {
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
        onIssue?.(`stored document ${key} could not be loaded: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const space = new Space(spaceId, storage, index ?? Automerge.load<Index>(indexGenesis(spaceId)))
    if (!index) space.markDirty(INDEX)
    for (const [key, doc] of docs) space.docs.set(key, doc)
    return space
  }

  /** Live paths (not removed), sorted. */
  paths(): string[] {
    const files = this.index.files ?? {}
    return Object.keys(files).filter((p) => files[p]?.live === true && isSyncedPath(p)).sort()
  }

  /** The rendered text of a live path, or null. */
  text(path: string): string | null {
    if (!this.isLive(path)) return null
    return twinToText(this.docs.get(docIdFor(path)) ?? this.fresh(docIdFor(path)))
  }

  /** The index schema; a value above what this Flow knows means the caller must stop syncing. */
  schema(): number {
    const s = this.index.schema
    return typeof s === 'number' ? s : 0
  }

  /**
   * A local save: diff `before → after` into the path's twin (created from genesis if new) and
   * mark the path live. Throws (changing nothing) for a path sync does not cover or a text
   * `applyText` refuses.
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
    if (!this.isLive(path)) {
      this.changeIndex((d) => {
        const e = d.files[path]
        if (e) {
          e.live = true
          if (e.heads) delete e.heads
        } else d.files[path] = { live: true }
      })
    }
    this.sendFor(key)
    this.sendFor(INDEX)
  }

  /** A local removal: the path is no longer live (its document is kept, see edit beats delete). */
  remove(path: string): void {
    if (!this.isLive(path)) return
    const heads = Automerge.getHeads(this.docs.get(docIdFor(path)) ?? this.fresh(docIdFor(path)))
    this.changeIndex((d) => {
      d.files[path].live = false
      d.files[path].heads = heads
    })
    this.sendFor(INDEX)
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

  /** A sync message from the peer about `docKey` (unknown keys and messages without a session are ignored). */
  receive(docKey: string, msg: Uint8Array): void {
    if (!this.peer) return
    const path = pathOf(docKey)
    if (docKey !== INDEX && !path) return
    const liveBefore = docKey === INDEX ? new Set(this.paths()) : null
    const wasLive = path ? this.isLive(path) : false
    const old: Automerge.Doc<unknown> = docKey === INDEX ? this.index : this.docs.get(docKey) ?? this.fresh(docKey)
    const oldHeads = Automerge.getHeads(old)
    const [doc, state] = Automerge.receiveSyncMessage(old, this.state(docKey), msg)
    this.states.set(docKey, state)
    const changed = !sameHeads(oldHeads, Automerge.getHeads(doc))
    const report = new Set<string>()
    let revived = false

    if (docKey === INDEX) {
      this.index = doc as Automerge.Doc<Index>
      if (changed) {
        this.markDirty(INDEX)
        this.reviveAll()
        const liveAfter = new Set(this.paths())
        for (const p of liveBefore!) if (!liveAfter.has(p)) report.add(p)
        for (const p of liveAfter) if (!liveBefore!.has(p)) report.add(p)
      }
    } else {
      this.docs.set(docKey, doc as Automerge.Doc<Twin>)
      if (changed) {
        this.markDirty(docKey)
        revived = this.revive(path!)
        if (this.isLive(path!) || wasLive) report.add(path!)
      }
    }
    this.sendFor(docKey)
    if (revived) this.sendFor(INDEX)
    if (report.size > 0) {
      const paths = [...report].sort()
      for (const cb of [...this.listeners]) cb(paths)
    }
  }

  /** Write every unsaved document to storage now. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const keys = [...this.dirty]
    this.dirty.clear()
    await Promise.all(keys.map((key) => {
      const doc: Automerge.Doc<unknown> | undefined = key === INDEX ? this.index : this.docs.get(key)
      return doc ? this.storage.save(key, Automerge.save(doc)) : Promise.resolve()
    }))
  }

  // --- internals ---------------------------------------------------------------------------------

  private fresh(docKey: string): Automerge.Doc<Twin> {
    return Automerge.load<Twin>(genesis(this.spaceId, docKey))
  }

  private isLive(path: string): boolean {
    return this.index.files?.[path]?.live === true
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
    if (!this.timer) this.timer = setTimeout(() => { void this.flush() }, PERSIST_MS)
  }

  /** Send the next sync message about `docKey`, if the peer is missing anything. */
  private sendFor(docKey: string): void {
    if (!this.peer) return
    const doc: Automerge.Doc<unknown> | undefined = docKey === INDEX ? this.index : this.docs.get(docKey)
    if (!doc) return
    const [state, msg] = Automerge.generateSyncMessage(doc, this.state(docKey))
    this.states.set(docKey, state)
    if (msg) this.peer.send(docKey, msg)
  }

  /** Edit beats delete for every removed path (see the class comment). */
  private reviveAll(): void {
    const files = this.index.files ?? {}
    for (const p of Object.keys(files)) if (files[p]?.live === false) this.revive(p)
  }

  /** Make `path` live again when its document has changes the removal had not seen; true if it did. */
  private revive(path: string): boolean {
    const e = this.index.files?.[path]
    if (!e || e.live !== false || !Array.isArray(e.heads)) return false
    const doc = this.docs.get(docIdFor(path))
    if (!doc) return false
    const removedAt = [...e.heads]
    if (!Automerge.hasHeads(doc, removedAt) || sameHeads(Automerge.getHeads(doc), removedAt)) return false
    this.changeIndex((d) => {
      d.files[path].live = true
      delete d.files[path].heads
    })
    return true
  }
}
