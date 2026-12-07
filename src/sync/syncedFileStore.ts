import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { logIssue, moveToDeleted } from '../storage/flowRepo'
import { isSyncedPath, parseForPath } from './paths'
import { SCHEMA } from './protocol'
import type { Space } from './space'

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')
const ROOT_FILES = ['inbox.md', 'notes.md']
const DIRS = ['projects', 'days', 'reviews', 'calendar']

/**
 * The Flow folder with sync on (spec §6, §13): a `FileStore` over the real folder (`inner`) that
 * keeps the space's twins and the files in step.
 *
 * - Local saves (`write`, `remove`) go to disk first, then into the space. An external edit (the
 *   inner store's watch: another program, the quick-capture window) is parsed and, if it parses,
 *   diffed into the space too; it is forwarded to this store's watchers as before.
 * - A remote change is rendered, run through Flow's strict parser and only then written to disk
 *   and reported through `watch` (so `useFlow` reloads it). Own local writes are never reported.
 * - Nothing that fails to parse is ever uploaded, written, overwritten or removed by sync: it is
 *   logged once (per path and text) in `flow-issues.log`. Nothing is written while the space has a
 *   schema newer than this Flow knows (the caller stops syncing).
 * - Local saves are diffed from `lastGood`: per path, the text this store last reconciled with the
 *   space (written, saved or read at open). A save whose diff leaves the twin unparseable (a merged
 *   invalid field, §13.5) replaces the twin's content with the saved text, ending the conflict.
 * - Work on one path runs one step at a time (a remote write never interleaves with a local save
 *   of the same path); a remote change finding the file edited on disk since `lastGood` (an edit
 *   whose watch event has not been handled yet) pushes that edit first, so it is merged, not lost.
 * - Paths sync does not cover (`flow-issues.log`, `deleted/…`, `README.md`) pass straight through.
 *
 * Known v1 limit: a synced file deleted by another program while Flow runs is not removed from the
 * space (on start it cannot be told apart from a file not yet written here); it comes back with
 * the next remote change or start. Deleting a project in Flow goes through `remove`.
 */
export class SyncedFileStore implements FileStore {
  private readonly lastGood = new Map<string, string>()
  private readonly watchers = new Set<(paths: string[]) => void>()
  private readonly queues = new Map<string, Promise<void>>()
  /** `path\0kind` → the text last logged for it (one line per path and distinct failure). */
  private readonly logged = new Map<string, string>()
  /** Paths a remote change wrote or removed since they were last reported. */
  private readonly wrote = new Set<string>()
  private readonly unsubscribe: (() => void)[] = []
  private readonly inner: FileStore
  private readonly space: Space
  private readonly today: () => ISODate

  private constructor(inner: FileStore, space: Space, today: () => ISODate) {
    this.inner = inner
    this.space = space
    this.today = today
  }

  /**
   * Reconcile the folder with the space, then start listening. Must run before a connection
   * attaches `space`: at that point `space.text(path)` (or `removedText` for a removed path) is
   * exactly what this device last synced, so it is the `before` of each disk file's diff, and an
   * edit made while the app was closed is applied as an edit on top of it.
   * - A disk file that parses: diffed in (`setText(path, twin text, disk)`). A path the index
   *   records as removed whose file still equals the removed text is stale: removed (a project is
   *   moved to `deleted/`); if it differs it was edited here and the edit beats the delete.
   * - A disk file that fails to parse: logged once, never uploaded, never overwritten.
   * - Then every live path whose text parses and differs from disk (or is missing) is written.
   */
  static async open(inner: FileStore, space: Space, today: () => ISODate): Promise<SyncedFileStore> {
    const store = new SyncedFileStore(inner, space, today)
    await store.reconcile()
    store.unsubscribe.push(space.onRemote((paths) => { void store.remoteChanged(paths) }))
    store.unsubscribe.push(await inner.watch((paths) => store.externalChanged(paths)))
    return store
  }

  /** Stop listening to the space and the folder (the caller closes the space). */
  close(): void {
    for (const un of this.unsubscribe.splice(0)) un()
    this.watchers.clear()
  }

  list(dir: string): Promise<string[]> {
    return this.inner.list(dir)
  }

  read(path: string): Promise<string | null> {
    return this.inner.read(path)
  }

  append(path: string, text: string): Promise<void> {
    return this.inner.append(path, text)
  }

  write(path: string, text: string): Promise<void> {
    if (!isSyncedPath(path)) return this.inner.write(path, text)
    return this.serial(path, async () => {
      await this.inner.write(path, text)
      await this.pushLocal(path, text)
    })
  }

  remove(path: string): Promise<void> {
    if (!isSyncedPath(path)) return this.inner.remove(path)
    return this.serial(path, async () => {
      await this.inner.remove(path)
      this.lastGood.delete(path)
      this.space.remove(path)
    })
  }

  async watch(onChange: (paths: string[]) => void): Promise<() => void> {
    this.watchers.add(onChange)
    return () => { this.watchers.delete(onChange) }
  }

  // --- internals ---------------------------------------------------------------------------------

  private async reconcile(): Promise<void> {
    const onDisk = [...ROOT_FILES]
    for (const dir of DIRS) for (const name of await this.inner.list(dir)) onDisk.push(`${dir}/${name}`)
    /** Files kept as they are: they fail to parse, or the space refused them (never overwritten). */
    const keep = new Set<string>()
    for (const path of onDisk.filter(isSyncedPath)) {
      const text = await this.inner.read(path)
      if (text === null) continue
      if (!(await this.parses(path, text, 'disk'))) {
        keep.add(path)
        continue
      }
      const removed = this.space.removedText(path)
      if (removed !== null && removed === text) {
        await this.removeStale(path)
        continue
      }
      if (await this.applyLocal(path, removed ?? this.space.text(path), text)) this.lastGood.set(path, text)
      else keep.add(path)
    }
    if (this.frozen()) return
    for (const path of this.space.paths()) {
      if (keep.has(path)) continue
      const text = this.space.text(path)
      if (text === null || !(await this.parses(path, text, 'remote'))) continue
      if ((await this.inner.read(path)) !== text) await this.inner.write(path, text)
      this.lastGood.set(path, text)
    }
  }

  /** Run `fn` after everything already queued for `path`; a failure does not block later work. */
  private serial(path: string, fn: () => Promise<void>): Promise<void> {
    const run = (this.queues.get(path) ?? Promise.resolve()).then(fn)
    const done = run.catch(() => {})
    this.queues.set(path, done)
    void done.then(() => { if (this.queues.get(path) === done) this.queues.delete(path) })
    return run
  }

  /** A local text (saved by Flow or edited outside it) into the space; never throws. */
  private async pushLocal(path: string, text: string): Promise<void> {
    if (!(await this.parses(path, text, 'disk'))) return
    if (await this.applyLocal(path, this.lastGood.get(path) ?? null, text)) this.lastGood.set(path, text)
  }

  /**
   * `setText(path, before, text)`; if the merged twin then fails to parse (an invalid remote field
   * the diff did not touch), diff against the twin's own content instead so `text` replaces it.
   * False (logged once) when the space refuses the text, e.g. an integer beyond the safe range.
   */
  private async applyLocal(path: string, before: string | null, text: string): Promise<boolean> {
    try {
      this.space.setText(path, before, text)
      const merged = this.space.text(path)
      if (merged !== null && !this.parsesQuietly(path, merged)) this.space.setText(path, null, text)
      this.logged.delete(`${path}\0apply`)
      return true
    } catch (e) {
      await this.logOnce(path, 'apply', text, `not synced: ${reasonOf(e)}`)
      return false
    }
  }

  private externalChanged(paths: string[]): void {
    for (const cb of [...this.watchers]) cb(paths)
    for (const path of paths.filter(isSyncedPath)) {
      void this.serial(path, async () => {
        const text = await this.inner.read(path)
        if (text !== null && text !== this.lastGood.get(path)) await this.pushLocal(path, text)
      })
    }
  }

  private async remoteChanged(paths: string[]): Promise<void> {
    const results = await Promise.all(paths.map((path) => this.serial(path, () => this.applyRemote(path)).then(
      () => path,
      async (e: unknown) => {
        await this.logOnce(path, 'write', reasonOf(e), `sync could not update the file: ${reasonOf(e)}`)
        return null
      },
    )))
    const touched = results.filter((p): p is string => p !== null && this.wrote.delete(p))
    if (touched.length > 0) for (const cb of [...this.watchers]) cb(touched)
  }

  private async applyRemote(path: string): Promise<void> {
    if (this.frozen()) return
    const disk = await this.inner.read(path)
    const last = this.lastGood.get(path)
    if (disk !== null && disk !== last) {
      // Edited here since this store last synced it: never overwritten or removed unless it is
      // pushed first (edit beats delete; the merge keeps both sides).
      if (!(await this.parses(path, disk, 'disk'))) return
      if (!(await this.applyLocal(path, last ?? null, disk))) return
      this.lastGood.set(path, disk)
    }
    const text = this.space.text(path)
    if (text === null) {
      if (disk === null) {
        this.lastGood.delete(path)
        return
      }
      await this.removeStale(path)
      this.wrote.add(path)
      return
    }
    if (!(await this.parses(path, text, 'remote'))) return
    const current = await this.inner.read(path)
    if (this.frozen()) return // checked at write time: the newer index may arrive after the file
    if (text !== current) {
      await this.inner.write(path, text)
      this.wrote.add(path)
    }
    this.lastGood.set(path, text)
  }

  /**
   * Remove a file the space no longer lists (it parses and holds nothing unsynced): a project goes
   * to `deleted/`. A failed move is logged by `moveToDeleted` and the file keeps its `lastGood`, so
   * it is not mistaken for a local edit (which would bring it back everywhere).
   */
  private async removeStale(path: string): Promise<void> {
    if (path.startsWith('projects/')) {
      if ((await moveToDeleted(this.inner, path, this.today())) === null) return // logged; kept, still last good
    } else await this.inner.remove(path)
    this.lastGood.delete(path)
  }

  private frozen(): boolean {
    return this.space.schema() > SCHEMA
  }

  private parsesQuietly(path: string, text: string): boolean {
    try {
      parseForPath(path, text, this.today())
      return true
    } catch {
      return false
    }
  }

  /** Flow's strict parser accepts `text`; otherwise one log line per path, kind and text. */
  private async parses(path: string, text: string, kind: 'disk' | 'remote'): Promise<boolean> {
    try {
      parseForPath(path, text, this.today())
      this.logged.delete(`${path}\0${kind}`)
      return true
    } catch (e) {
      const what = kind === 'disk' ? 'not synced: the file does not parse' : 'not written: the synced version does not parse'
      await this.logOnce(path, kind, text, `${what} (${reasonOf(e)})`)
      return false
    }
  }

  private async logOnce(path: string, kind: string, text: string, reason: string): Promise<void> {
    const key = `${path}\0${kind}`
    if (this.logged.get(key) === text) return
    this.logged.set(key, text)
    await logIssue(this.inner, 'sync', `${path}: ${reason}`)
  }
}
