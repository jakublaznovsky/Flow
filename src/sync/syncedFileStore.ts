import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { logIssue, moveToDeleted } from '../storage/flowRepo'
import { splitFrontmatter } from '../storage/frontmatter'
import { isSyncedPath, parseForPath } from './paths'
import { SCHEMA } from './protocol'
import type { Space } from './space'
import type { DocStorage } from './storage'

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')
const ROOT_FILES = ['inbox.md', 'notes.md']
const DIRS = ['projects', 'days', 'reviews', 'calendar']
/**
 * Storage key prefix of the per-path disk record (`'disk:' + path` → JSON string, or JSON null for
 * none). Local only: `Space.open` skips keys that are neither `index` nor `f:…`, and the space only
 * syncs documents it holds, so these never leave the device.
 */
const DISK = 'disk:'
/** The disk record is saved this long after its first unsaved change (after the space's own flush). */
const PERSIST_MS = 1000
const encoder = new TextEncoder()
const decoder = new TextDecoder()

type Kind = 'disk' | 'remote' | 'apply' | 'write' | 'state'

/**
 * The Flow folder with sync on (spec §6, §13): a `FileStore` over the real folder (`inner`) that
 * keeps the space's twins and the files in step.
 *
 * `lastDisk` (per path, persisted in the space's `DocStorage` under `disk:<path>`): the last text
 * on which the file and its twin were reconciled — written to disk from the twin, or saved to disk
 * and diffed into the twin. It is the `before` of a local diff when the caller gives no `base`, it
 * tells an unsynced disk edit (disk ≠ lastDisk) from a file that is merely behind its twin
 * (disk = lastDisk), and on start it tells a file edited while the app was closed from one that
 * lags the twin for another reason (a crash before the disk write, a merge that did not parse, a
 * failed write). It is saved only after the space has flushed, so it never runs ahead of the twins.
 *
 * - Local saves (`write`, `remove`) go to disk first, then into the space. When the merged twin
 *   then differs from the saved text (it holds remote changes the caller had not seen), the merged
 *   text is written and reported through `watch`. An external edit (the inner store's watch: another
 *   program, the quick-capture window) is forwarded to watchers and, if it parses, diffed in.
 * - A missing file never removes anything from the space (an unmounted drive, a moved or new empty
 *   folder reads as empty: that must not delete the files on every device). Only `remove` (an
 *   in-app delete) does. A file deleted outside Flow comes back from its twin on the next start or
 *   remote change (v1 limit, no data loss).
 * - Twin content is written to disk only after the space has saved it (`space.flush()` first), so
 *   after a crash the disk never holds a change the stored twin lacks (which a restart would take
 *   for a local edit and apply twice).
 * - A remote change is rendered, run through Flow's strict parser and only then written to disk and
 *   reported through `watch` (so `useFlow` reloads it). Own local writes are never reported.
 * - Nothing that fails to parse is ever uploaded, written, overwritten or removed by sync: it is
 *   logged once per path and kind of failure (again only after that path has succeeded since).
 *   While the space has a schema newer than this Flow knows, nothing is written to disk or to the
 *   twins (the caller stops syncing).
 * - Work on one path runs one step at a time; a remote change finding the file edited on disk
 *   since `lastDisk` (an edit whose watch event has not been handled yet) pushes that edit first.
 * - Paths sync does not cover (`flow-issues.log`, `deleted/…`, `README.md`) pass straight through.
 */
export class SyncedFileStore implements FileStore {
  private readonly lastDisk = new Map<string, string>()
  private readonly unsaved = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private persisting: Promise<void> = Promise.resolve()
  private readonly watchers = new Set<(paths: string[]) => void>()
  private readonly queues = new Map<string, Promise<void>>()
  /** `path\0kind` already logged (cleared when that path next succeeds at that step). */
  private readonly logged = new Set<string>()
  /** Paths a remote change wrote or removed since they were last reported. */
  private readonly wrote = new Set<string>()
  private readonly unsubscribe: (() => void)[] = []
  private readonly inner: FileStore
  private readonly space: Space
  private readonly today: () => ISODate
  private readonly state: DocStorage

  private constructor(inner: FileStore, space: Space, today: () => ISODate, state: DocStorage) {
    this.inner = inner
    this.space = space
    this.today = today
    this.state = state
  }

  /**
   * Reconcile the folder with the space, then start listening. Run it before a connection attaches
   * `space` and before Flow loads the folder (it may rewrite files without reporting them). `state`
   * is the space's own `DocStorage` (the disk record lives there). Per synced path:
   * 1. disk = twin text: in sync.
   * 2. disk = lastDisk: the file lags its twin (crash, unparseable merge, failed write): the twin is
   *    written if it parses; a removed path's file is stale and removed (a project to `deleted/`).
   * 3. otherwise edited while closed (or new here): `setText(path, lastDisk ?? twin text, disk)`;
   *    a removed path is revived (edit beats delete); the merged text is written if it differs.
   *    Without a record (new here, or the record was lost) the diff runs from the twin text, so a
   *    live twin whose record was lost is replaced by the disk text where they differ.
   * A file missing on disk is written from its live twin, like 2 (never a delete, see the class
   * comment). A file that fails to parse is logged once and left alone. A write that fails is logged
   * and the next path goes on. With a newer schema nothing is changed at all.
   */
  static async open(inner: FileStore, space: Space, today: () => ISODate, state: DocStorage): Promise<SyncedFileStore> {
    const store = new SyncedFileStore(inner, space, today, state)
    await store.loadRecord()
    if (!store.frozen()) await store.reconcile()
    store.unsubscribe.push(space.onRemote((paths) => { void store.remoteChanged(paths) }))
    store.unsubscribe.push(await inner.watch((paths) => store.externalChanged(paths)))
    return store
  }

  /**
   * Stop listening, wait for work in flight and save the disk record (after flushing the space).
   * Close the space after this.
   */
  async close(): Promise<void> {
    for (const un of this.unsubscribe.splice(0)) un()
    this.watchers.clear()
    await this.idle()
    await this.persist()
  }

  /** Resolves once no path has queued work. */
  async idle(): Promise<void> {
    while (this.queues.size > 0) await Promise.all([...this.queues.values()])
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

  /** `base`: the text the caller's change started from (its diff is base → text); else lastDisk. */
  write(path: string, text: string, base?: string): Promise<void> {
    if (!isSyncedPath(path)) return this.inner.write(path, text)
    return this.serial(path, async () => {
      await this.inner.write(path, text)
      await this.pushLocal(path, text, base, true)
    })
  }

  remove(path: string): Promise<void> {
    if (!isSyncedPath(path)) return this.inner.remove(path)
    return this.serial(path, async () => {
      await this.inner.remove(path)
      if (this.frozen()) return
      this.setDisk(path, null)
      this.space.remove(path)
    })
  }

  async watch(onChange: (paths: string[]) => void): Promise<() => void> {
    this.watchers.add(onChange)
    return () => { this.watchers.delete(onChange) }
  }

  /**
   * Take in what the app saved straight to the folder while this store was still starting (the
   * startup fallback, `useSync`), before the app switches to this store. `edits`: each path saved
   * then → the `base` of its first save there (the text its data was read from; '' = created), or
   * null when its last change was a removal. A saved file is diffed in from that base (not from
   * lastDisk: the app's data may predate a twin this store wrote meanwhile, and that twin's changes
   * must not be undone); a file the app removed is removed from the space. Then the whole folder is
   * reconciled again, as on open (other edits made meanwhile, twins not written yet). Never throws.
   */
  async adopt(edits: Map<string, string | null | undefined>): Promise<void> {
    if (this.frozen()) return
    for (const [path, base] of edits) {
      if (!isSyncedPath(path)) continue
      await this.serial(path, async () => {
        const disk = await this.inner.read(path)
        if (disk === null) {
          if (base === null && this.space.text(path) !== null) {
            this.setDisk(path, null)
            this.space.remove(path)
          }
        } else if (disk !== this.lastDisk.get(path)) await this.pushLocal(path, disk, base ?? undefined, false)
      }).catch((e: unknown) => this.logOnce(path, 'write', `sync could not update the file: ${reasonOf(e)}`))
    }
    await this.reconcile()
  }

  // --- start -------------------------------------------------------------------------------------

  private async loadRecord(): Promise<void> {
    for (const key of await this.state.keys()) {
      if (!key.startsWith(DISK) || !isSyncedPath(key.slice(DISK.length))) continue
      try {
        const bytes = await this.state.load(key)
        const v: unknown = bytes ? JSON.parse(decoder.decode(bytes)) : null
        if (typeof v === 'string') this.lastDisk.set(key.slice(DISK.length), v)
      } catch (e) {
        await this.logOnce('sync', 'state', `disk record ${key} could not be read: ${reasonOf(e)}`)
      }
    }
  }

  private async reconcile(): Promise<void> {
    const onDisk = new Set(ROOT_FILES)
    for (const dir of DIRS) for (const name of await this.inner.list(dir)) onDisk.add(`${dir}/${name}`)
    const paths = new Set([...onDisk, ...this.space.paths(), ...this.lastDisk.keys()].filter(isSyncedPath))
    for (const path of [...paths].sort()) {
      try {
        await this.serial(path, () => this.reconcilePath(path, onDisk.has(path)))
      } catch (e) {
        await this.logOnce(path, 'write', `sync could not update the file: ${reasonOf(e)}`)
      }
    }
  }

  private async reconcilePath(path: string, listed: boolean): Promise<void> {
    const disk = listed ? await this.inner.read(path) : null
    const twin = this.space.text(path)
    const last = this.lastDisk.get(path)
    if (disk === null) {
      if (twin !== null) await this.writeTwin(path, twin) // never a delete (see the class comment)
      return
    }
    if (!(await this.parses(path, disk, 'disk'))) return // never uploaded, never overwritten
    if (twin !== null && disk === twin) {
      this.setDisk(path, disk)
      return
    }
    const removed = this.space.removedText(path)
    if (twin === null && removed !== null && disk === (last ?? removed)) {
      await this.removeStale(path)
      return
    }
    if (last !== undefined && disk === last) {
      if (twin !== null) await this.writeTwin(path, twin)
      return
    }
    // Edited while closed, or new here (no record: the diff runs from the twin text).
    if (!(await this.applyLocal(path, last ?? removed ?? twin, disk))) return // logged; kept
    this.setDisk(path, disk)
    await this.writeMerged(path, disk, false)
  }

  // --- local -------------------------------------------------------------------------------------

  /**
   * A local text (saved by Flow or edited outside it) into the space; never throws. The diff starts
   * at `base` when the caller gave one, else at lastDisk; with neither (a file this store has never
   * reconciled: new here, or created by another program) `before` is null, which diffs against the
   * twin's current content.
   */
  private async pushLocal(path: string, text: string, base: string | undefined, report: boolean): Promise<void> {
    if (this.frozen() || !(await this.parses(path, text, 'disk'))) return
    if (!(await this.applyLocal(path, base ?? this.lastDisk.get(path) ?? null, text))) return
    this.setDisk(path, text)
    await this.writeMerged(path, text, report)
  }

  /**
   * `setText(path, before, text)`. If the merged twin then fails to parse (an invalid remote field
   * the diff did not touch, §13.5), it is repaired from the saved text's frontmatter and the merged
   * body, so the other side's body edits survive; only if that still fails is `text` taken whole.
   * False (logged once) when the space refuses the text, e.g. an integer beyond the safe range.
   */
  private async applyLocal(path: string, before: string | null, text: string): Promise<boolean> {
    try {
      this.space.setText(path, before, text)
      const merged = this.space.text(path)
      if (merged !== null && !this.parsesQuietly(path, merged)) {
        const repaired = withBodyOf(text, merged)
        if (repaired !== null) this.space.setText(path, merged, repaired)
        const now = this.space.text(path)
        if (now !== null && !this.parsesQuietly(path, now)) this.space.setText(path, now, text)
      }
      this.logged.delete(`${path}\0apply`)
      return true
    } catch (e) {
      await this.logOnce(path, 'apply', `not synced: ${reasonOf(e)}`)
      return false
    }
  }

  /** After a local diff: a merged twin that differs from `current` (and parses) is written, reported if asked. */
  private async writeMerged(path: string, current: string, report: boolean): Promise<void> {
    const merged = this.space.text(path)
    if (merged === null || merged === current || !(await this.parses(path, merged, 'remote')) || this.frozen()) return
    try {
      await this.space.flush()
      if (this.space.text(path) !== merged) return // changed meanwhile: a remote change reports it
      await this.inner.write(path, merged)
    } catch (e) {
      await this.logOnce(path, 'write', `sync could not update the file: ${reasonOf(e)}`)
      return
    }
    this.setDisk(path, merged)
    if (report) for (const cb of [...this.watchers]) cb([path])
  }

  private externalChanged(paths: string[]): void {
    for (const cb of [...this.watchers]) cb(paths)
    for (const path of paths.filter(isSyncedPath)) {
      void this.serial(path, async () => {
        const text = await this.inner.read(path)
        // A missing file changes nothing in the space (see the class comment). A merged text written
        // back (remote changes the edit had not seen) is reported, so the app reloads it; a reload
        // only reads, and own writes never come back through the inner watch, so this cannot loop.
        if (text !== null && text !== this.lastDisk.get(path)) await this.pushLocal(path, text, undefined, true)
      })
    }
  }

  // --- remote ------------------------------------------------------------------------------------

  private async remoteChanged(paths: string[]): Promise<void> {
    const results = await Promise.all(paths.map((path) => this.serial(path, () => this.applyRemote(path)).then(
      () => path,
      async (e: unknown) => {
        await this.logOnce(path, 'write', `sync could not update the file: ${reasonOf(e)}`)
        return null
      },
    )))
    const touched = results.filter((p): p is string => p !== null && this.wrote.delete(p))
    if (touched.length > 0) for (const cb of [...this.watchers]) cb(touched)
  }

  private async applyRemote(path: string): Promise<void> {
    if (this.frozen()) return
    const disk = await this.inner.read(path)
    const last = this.lastDisk.get(path)
    if (disk !== null && disk !== last) {
      // Edited here since it was last reconciled: pushed first (edit beats delete; both merge).
      if (!(await this.parses(path, disk, 'disk'))) return
      if (!(await this.applyLocal(path, last ?? null, disk))) return
      this.setDisk(path, disk)
    }
    const text = this.space.text(path)
    if (text === null) {
      if (disk === null) this.setDisk(path, null)
      else {
        await this.removeStale(path)
        this.wrote.add(path)
      }
      return
    }
    if (!(await this.parses(path, text, 'remote'))) return
    const current = await this.inner.read(path)
    if (this.frozen()) return // checked at write time: the newer index may arrive after the file
    if (text !== current) {
      await this.space.flush() // the stored twin holds it before the disk does
      if (this.frozen() || this.space.text(path) !== text) return // changed meanwhile: its own report follows
      await this.inner.write(path, text)
      this.wrote.add(path)
    }
    this.setDisk(path, text)
    this.logged.delete(`${path}\0write`)
  }

  /**
   * Remove a file the space no longer lists (it parses and holds nothing unsynced): a project goes
   * to `deleted/`. A failed move is logged by `moveToDeleted` and the file keeps its record, so it
   * is not mistaken for a local edit (which would bring it back everywhere).
   */
  private async removeStale(path: string): Promise<void> {
    if (path.startsWith('projects/')) {
      if ((await moveToDeleted(this.inner, path, this.today())) === null) return
    } else await this.inner.remove(path)
    this.setDisk(path, null)
  }

  /** Write a twin text to disk (start-up): only if it parses. */
  private async writeTwin(path: string, text: string): Promise<void> {
    if (!(await this.parses(path, text, 'remote'))) return
    await this.space.flush()
    await this.inner.write(path, text)
    this.setDisk(path, text)
  }

  // --- helpers -----------------------------------------------------------------------------------

  /** Run `fn` after everything already queued for `path`; a failure does not block later work. */
  private serial(path: string, fn: () => Promise<void>): Promise<void> {
    const run = (this.queues.get(path) ?? Promise.resolve()).then(fn)
    const done = run.catch(() => {})
    this.queues.set(path, done)
    void done.then(() => { if (this.queues.get(path) === done) this.queues.delete(path) })
    return run
  }

  private setDisk(path: string, text: string | null): void {
    if ((text === null && !this.lastDisk.has(path)) || (text !== null && this.lastDisk.get(path) === text)) return
    if (text === null) this.lastDisk.delete(path)
    else this.lastDisk.set(path, text)
    this.unsaved.add(path)
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; void this.persist() }, PERSIST_MS)
  }

  /** Save the unsaved disk records, after the space has saved its documents (never ahead of them). */
  private persist(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.persisting = this.persisting.then(async () => {
      const paths = [...this.unsaved]
      if (paths.length === 0) return
      this.unsaved.clear()
      try {
        await this.space.flush()
        for (const path of paths) {
          const text = this.lastDisk.get(path)
          await this.state.save(DISK + path, encoder.encode(JSON.stringify(text ?? null)))
        }
        this.logged.delete('sync\0state')
      } catch (e) {
        for (const path of paths) this.unsaved.add(path)
        await this.logOnce('sync', 'state', `sync state could not be saved: ${reasonOf(e)}`)
      }
    })
    return this.persisting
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

  /** Flow's strict parser accepts `text`; otherwise one log line (per path and kind). */
  private async parses(path: string, text: string, kind: 'disk' | 'remote'): Promise<boolean> {
    try {
      parseForPath(path, text, this.today())
      this.logged.delete(`${path}\0${kind}`)
      return true
    } catch (e) {
      const what = kind === 'disk' ? 'not synced: the file does not parse' : 'not written: the synced version does not parse'
      await this.logOnce(path, kind, `${what} (${reasonOf(e)})`)
      return false
    }
  }

  private async logOnce(path: string, kind: Kind, reason: string): Promise<void> {
    const key = `${path}\0${kind}`
    if (this.logged.has(key)) return
    this.logged.add(key)
    await logIssue(this.inner, 'sync', path === 'sync' ? reason : `${path}: ${reason}`)
  }
}

/** `text` (which parses) with its body replaced by `other`'s body; null when `other` cannot be split. */
function withBodyOf(text: string, other: string): string | null {
  try {
    const own = splitFrontmatter(text).body
    return text.slice(0, text.length - own.length) + splitFrontmatter(other).body
  } catch {
    return null
  }
}
