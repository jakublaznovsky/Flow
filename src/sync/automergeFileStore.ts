import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { logIssue, reasonOf } from '../storage/flowRepo'
import { mergeLocal } from './mergeLocal'
import { isSyncedPath, parseForPath } from './paths'
import { SCHEMA } from './protocol'
import type { Space } from './space'
import type { DocStorage } from './storage'

/** Cache key prefix of the last good text per path (`'good:' + path` → JSON string, or JSON null for none). */
const GOOD = 'good:'
/**
 * An ordinary change of a cached text is saved this long after the first unsaved one (batched). A
 * path's first text, one now needed (its twin stopped parsing) and a removal are saved at once.
 */
const PERSIST_MS = 500
const encoder = new TextEncoder()
const decoder = new TextDecoder()

type Kind = 'write' | 'remote' | 'schema' | 'cache'

/**
 * The phone's `FileStore`: no folder, the files are the space's documents. Paths sync does not
 * cover (`flow-issues.log`, `deleted/…`, `README.md`) live in `local`, a store on this device only.
 *
 * - A synced path reads as its twin's text. A twin that does not parse (an invalid remote field)
 *   reads as the last text of that path that did (sync spec §13.5), or null when none is known.
 *   Those texts are kept in `cache`, so this still works after a restart; a removed path is dropped
 *   from it.
 * - A file as empty as a new document (an inbox that never had an item) is not live in the space:
 *   it reads as missing, which Flow loads as empty.
 * - A save is diffed into the twin with the rules the desktop uses (`mergeLocal`). When the result
 *   differs from the saved text (it holds changes the caller had not seen), the path is reported
 *   through `watch`, like a remote change.
 * - A twin that does not parse and has no known good text is unread: the app shows the file as
 *   missing. Saves then only merge the app's own changes into it, and never repair or replace it.
 *   Precondition: id suffixes are on (`configureIdSuffix`) while this store is in use, so an item
 *   the app makes never gets an id the unread file already has (the diff would edit that item).
 * - Text that fails Flow's strict parser never enters the space, and nothing does while the space
 *   has a schema newer than this Flow knows. Problems go to the issue log, once per path and kind
 *   until that path succeeds again.
 * - Once closed, saves and removals of synced paths reject: another store may own the documents by
 *   then, and this space would save its older ones over them. Local paths keep working.
 */
export class AutomergeFileStore implements FileStore {
  /** The last text of each live path that parsed. */
  private readonly good = new Map<string, string>()
  /** Cache entries to save: a text, or null for a removed path (never for a live one). */
  private readonly unsaved = new Map<string, string | null>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private persisting: Promise<void> = Promise.resolve()
  private readonly watchers = new Set<(paths: string[]) => void>()
  /** `path\0kind` already logged. */
  private readonly logged = new Set<string>()
  private unsubscribe: () => void = () => {}
  private closed = false
  private readonly space: Space
  private readonly local: FileStore
  private readonly cache: DocStorage
  private readonly today: () => ISODate

  private constructor(space: Space, local: FileStore, cache: DocStorage, today: () => ISODate) {
    this.space = space
    this.local = local
    this.cache = cache
    this.today = today
  }

  /** `cache` needs its own root (not the space's storage). */
  static async open(space: Space, local: FileStore, cache: DocStorage, today: () => ISODate): Promise<AutomergeFileStore> {
    const store = new AutomergeFileStore(space, local, cache, today)
    await store.seed()
    store.unsubscribe = space.onRemote((paths) => store.remoteChanged(paths))
    return store
  }

  async list(dir: string): Promise<string[]> {
    const prefix = dir === '' ? '' : `${dir}/`
    const synced = this.space.paths().filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)).filter((n) => !n.includes('/'))
    const local = (await this.local.list(dir)).filter((n) => !isSyncedPath(prefix + n))
    return [...synced, ...local]
  }

  async read(path: string): Promise<string | null> {
    return isSyncedPath(path) ? this.current(path) : this.local.read(path)
  }

  /**
   * `base`: the text the caller's change started from; else the twin's current text. Up to the
   * diff nothing here waits, so a remote change cannot slip in between.
   */
  async write(path: string, text: string, base?: string): Promise<void> {
    if (!isSyncedPath(path)) return this.local.write(path, text)
    this.assertOpen()
    if (this.frozen()) return this.logFrozen()
    try {
      parseForPath(path, text, this.today())
      const twin = this.space.text(path)
      if (twin !== null && this.current(path) === null) { // unread; `current` has logged it
        // Without a base the caller starts the file afresh because it seems missing (`ensureFolder`).
        if (base === undefined) return
        this.space.setText(path, base, text) // only the app's own changes: no §13.5 repair
      } else {
        // Not live and not removed: the document may have arrived before its index entry, so the
        // text is added to it ('') instead of replacing it (null).
        const before = base ?? twin ?? (this.space.removedText(path) === null ? '' : null)
        mergeLocal(this.space, path, before, text, this.today())
      }
      this.logged.delete(`${path}\0write`)
    } catch (e) {
      await this.logOnce(path, 'write', `not saved: ${reasonOf(e)}`)
      return
    }
    // Reported once the caller knows its write is done (`saveFlow` records the written text then,
    // and the reload this causes must come after it).
    const shown = this.current(path)
    if (shown !== null && shown !== text) setTimeout(() => this.report([path]), 0)
  }

  async append(path: string, text: string): Promise<void> {
    if (isSyncedPath(path)) throw new Error(`${path} is synced: it cannot be appended to`)
    return this.local.append(path, text)
  }

  async remove(path: string): Promise<void> {
    if (!isSyncedPath(path)) return this.local.remove(path)
    this.assertOpen()
    if (this.frozen()) return this.logFrozen()
    this.space.remove(path)
    this.current(path)
    this.dropIfGone(path)
  }

  async watch(onChange: (paths: string[]) => void): Promise<() => void> {
    this.watchers.add(onChange)
    return () => { this.watchers.delete(onChange) }
  }

  /** Save the space's documents and the cached texts now; rejects, after both, when a document could not be saved. Does nothing once closed. */
  async flush(): Promise<void> {
    if (this.closed) return
    const [docs] = await Promise.allSettled([this.space.flush(), this.persist()]) // `persist` never rejects
    if (docs.status === 'rejected') throw docs.reason
  }

  /** Stop listening, refuse later saves (at once) and save the cached texts. The space stays open (its owner closes it). */
  async close(): Promise<void> {
    this.closed = true
    this.unsubscribe()
    this.watchers.clear()
    await this.persist()
  }

  // --- internals ---------------------------------------------------------------------------------

  /**
   * What each live path shows now. A twin that parses is its own last good text (a cached one can
   * only be older) and is only saved if the cache has no entry at all; the cache is read only for
   * the twins that do not parse. An entry left behind by a crash is brought up to date when the
   * twin stops parsing (see `current`). One of a path the index records as removed is dropped; a
   * path missing for another reason (its document did not load) keeps it, as it comes back by sync.
   */
  private async seed(): Promise<void> {
    let keys = new Set<string>()
    try {
      keys = new Set(await this.cache.keys())
    } catch (e) {
      await this.logCache(e)
    }
    for (const key of keys) {
      const path = key.slice(GOOD.length)
      if (!key.startsWith(GOOD) || this.space.removedText(path) === null) continue
      try {
        if (await this.cached(path) === null) continue // its removal is saved already
      } catch {
        // Not readable: saved again, so it can never come back.
      }
      this.touch(path, null, false)
    }
    for (const path of this.space.paths()) {
      if (this.current(path) !== null) {
        if (keys.has(GOOD + path)) this.unsaved.delete(path)
        continue
      }
      try {
        const text = await this.cached(path) // also when `keys` failed or lacks it
        if (text !== null) this.good.set(path, text)
      } catch (e) {
        await this.logCache(e)
      }
    }
  }

  /** The cached last good text of `path`, or null when there is none (or it was removed). */
  private async cached(path: string): Promise<string | null> {
    const bytes = await this.cache.load(GOOD + path)
    const v: unknown = bytes ? JSON.parse(decoder.decode(bytes)) : null
    return typeof v === 'string' ? v : null
  }

  /** The text `path` shows (see the class comment); keeps the last good texts up to date. */
  private current(path: string): string | null {
    const text = this.space.text(path)
    const last = this.good.get(path) ?? null
    if (text === null) {
      if (this.good.delete(path)) this.touch(path, null, true)
      this.logged.delete(`${path}\0remote`)
      return null
    }
    if (text !== last) {
      try {
        parseForPath(path, text, this.today())
      } catch (e) {
        if (!this.logged.has(`${path}\0remote`)) {
          if (last !== null) this.touch(path, last, true) // from here on the cache is needed
          void this.logOnce(path, 'remote', `the synced version does not parse, the last one that did is shown if there is one (${reasonOf(e)})`)
        }
        return last
      }
      this.good.set(path, text)
      this.touch(path, text, last === null)
    }
    this.logged.delete(`${path}\0remote`)
    return text
  }

  /** Reports the paths whose shown text changed: a twin that no longer parses still shows the last good one. */
  private remoteChanged(paths: string[]): void {
    const shown = paths.filter((path) => this.current(path) === this.space.text(path))
    for (const path of paths) this.dropIfGone(path)
    if (shown.length > 0) this.report(shown)
  }

  /** After a removal: also drops a cached text this store does not know of (reading it failed). */
  private dropIfGone(path: string): void {
    if (this.space.text(path) === null) this.touch(path, null, true)
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('the sync session was closed')
  }

  private report(paths: string[]): void {
    for (const cb of [...this.watchers]) cb(paths)
  }

  private touch(path: string, text: string | null, now: boolean): void {
    if (this.closed) return
    this.unsaved.set(path, text)
    if (now) void this.persist()
    else if (!this.timer) this.timer = setTimeout(() => { void this.persist() }, PERSIST_MS)
  }

  /** Save the unsaved texts (after any save already running); a failure is logged and kept for the next one. */
  private persist(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.persisting = this.persisting.then(async () => {
      const entries = [...this.unsaved]
      if (entries.length === 0) return
      this.unsaved.clear()
      let failed = false
      await Promise.all(entries.map(async ([path, text]) => {
        try {
          await this.cache.save(GOOD + path, encoder.encode(JSON.stringify(text)))
        } catch (e) {
          failed = true
          if (!this.unsaved.has(path)) this.unsaved.set(path, text) // unless a newer one came meanwhile
          await this.logCache(e)
        }
      }))
      if (!failed) this.logged.delete('sync\0cache')
    })
    return this.persisting
  }

  private frozen(): boolean {
    return this.space.schema() > SCHEMA
  }

  private logFrozen(): Promise<void> {
    return this.logOnce('sync', 'schema', 'not saved: the synced data was written by a newer Flow')
  }

  private logCache(e: unknown): Promise<void> {
    return this.logOnce('sync', 'cache', `last good versions could not be read or saved: ${reasonOf(e)}`)
  }

  private async logOnce(path: string, kind: Kind, reason: string): Promise<void> {
    const key = `${path}\0${kind}`
    if (this.logged.has(key)) return
    this.logged.add(key)
    await logIssue(this.local, path, reason)
  }
}
