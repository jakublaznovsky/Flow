import { configureIdSuffix, randomIdSuffix } from '../model/ids'
import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { parseInbox } from '../storage/files'
import { logIssue } from '../storage/flowRepo'
import type { Settings } from '../ui/settings'
import { Connection, createSpace, rotate as rotateSecret, type SyncStatus } from './connection'
import { decodeCode, encodeCode, type Pairing } from './pairing'
import { isSyncedPath } from './paths'
import { Space } from './space'
import type { DocStorage } from './storage'
import { SyncedFileStore } from './syncedFileStore'

/**
 * The sync entry point, loaded lazily (with Automerge) only when this device has a pairing code or
 * the owner presses Start syncing / Join. The pairing code lives in local app settings under
 * `syncCode`; the documents live in the `DocStorage` for the space (the app data dir), never in the
 * Flow folder.
 */

export const SYNC_CODE = 'syncCode'

/** Network seams (tests); default to the real server calls and `WebSocket`. */
export type SyncDeps = {
  createSpace?: (baseUrl: string) => Promise<Pairing>
  rotate?: (baseUrl: string, p: Pairing) => Promise<Pairing>
  socket?: (url: string) => WebSocket
}

/** A running sync session: the store Flow uses, the connection's status, and the code. */
export interface SyncSession {
  store: FileStore
  status(): SyncStatus
  onStatus(cb: (s: SyncStatus) => void): () => void
  code: string
  /** Stop the connection, finish queued work, save everything (store, then space); ids lose their suffix once no other session runs. */
  stop(): Promise<void>
  /** Make a new code (the old one stops working on every device), store it and return it. Restart the session after. */
  rotate(): Promise<string>
  /**
   * A session that started after the startup fallback: take in what the app saved to the folder
   * meanwhile (path → base of its first save, null = removed) before the app switches to `store`.
   */
  adopt?(edits: Map<string, string | null | undefined>): Promise<void>
}

/** How a pasted code would be joined: not a code; a space this device already holds (merge); a new space over a folder with data (move it aside first); a new space over an empty folder. */
export type JoinPlan = 'invalid' | 'rejoin' | 'move' | 'fresh'

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')
const ROOT_FILES = ['inbox.md', 'notes.md']
const DIRS = ['projects', 'days', 'reviews', 'calendar']

export { decodeCode }

/**
 * Sessions that turned the id suffix on and have not stopped yet. A late session (started after the
 * startup fallback, then stopped) must not switch the suffix off under a newer live session, so the
 * suffix goes off only when the last one stops.
 */
let suffixUsers = 0
function suffixOn(): () => void {
  suffixUsers++
  configureIdSuffix(randomIdSuffix)
  let done = false
  return () => {
    if (done) return
    done = true
    if (--suffixUsers === 0) configureIdSuffix(null)
  }
}

/**
 * Start syncing with the stored code, or null when there is none (or it is not a code: logged).
 * Order matters: ids get a suffix, the folder is checked (`folder`: its path, see `checkFolder`;
 * browser dev and tests may leave it out), the space opens, the store reconciles the folder with it
 * (it may rewrite files, so this runs before Flow loads the folder), and only then the connection
 * starts.
 */
export async function startSync(
  inner: FileStore, settings: Settings, storageFor: (spaceId: string) => DocStorage, baseUrl: string,
  today: () => ISODate, deps: SyncDeps = {}, folder?: string,
): Promise<SyncSession | null> {
  const code = await settings.get<string>(SYNC_CODE)
  if (!code) return null
  const pairing = decodeCode(code)
  if (!pairing) {
    await logIssue(inner, 'sync', 'the stored pairing code is not valid; not syncing')
    return null
  }
  const log = (reason: string) => { void logIssue(inner, 'sync', reason.replace(/^sync: /, '')) }
  const storage = storageFor(pairing.spaceId)
  const suffixOff = suffixOn()
  let space: Space | null = null
  try {
    if (folder !== undefined) await checkFolder(inner, storage, folder, today())
    space = await Space.open(pairing.spaceId, storage, log)
    const store = await SyncedFileStore.open(inner, space, today, storage)
    const opened = space
    // The session's status listeners outlive a connection (rotate pauses it and may make a new one).
    const listeners = new Set<(s: SyncStatus) => void>()
    const connect = () => {
      const c = new Connection(baseUrl, pairing, opened, deps.socket, { onIssue: log })
      c.onStatus((st) => { for (const cb of [...listeners]) cb(st) })
      c.start()
      return c
    }
    let conn = connect()
    let stopped: Promise<void> | null = null
    return {
      store,
      code,
      adopt: (edits) => store.adopt(edits),
      status: () => conn.status(),
      onStatus: (cb) => {
        listeners.add(cb)
        return () => { listeners.delete(cb) }
      },
      stop: () => {
        stopped ??= (async () => {
          try {
            // The store first (queued work, then a space flush, which also sends while connected),
            // then the connection, then the space.
            await store.close()
            conn.stop()
            await opened.close()
          } catch (e) {
            conn.stop()
            log(`could not save the sync state: ${reasonOf(e)}`)
          } finally {
            suffixOff()
          }
        })()
        return stopped
      },
      rotate: async () => {
        await opened.flush().catch(() => {})
        // Paused first: the server closes every socket (4001) once the secret changes, and this
        // connection must not come back with the old secret (a denial, "Not syncing" for a moment).
        // The status shown stays as it was; the caller restarts the session with the new code.
        conn.stop()
        let next: Pairing
        try {
          next = await (deps.rotate ?? rotateSecret)(baseUrl, pairing)
        } catch (e) {
          if (!stopped) conn = connect() // the old code still works: carry on with it
          throw e
        }
        const nextCode = encodeCode(next)
        try {
          await settings.set(SYNC_CODE, nextCode)
        } catch (e) {
          // The server already has the new secret: this device's old code no longer works (the
          // connection made again is refused, so the status line honestly says Not syncing).
          if (!stopped) conn = connect()
          throw new Error(`new code made but not stored on this device (${reasonOf(e)}); the old code no longer works, files stay as they are`)
        }
        return nextCode
      },
    }
  } catch (e) {
    suffixOff()
    if (space) await space.close().catch(() => {})
    await logIssue(inner, 'sync', `could not start syncing: ${reasonOf(e)}`)
    return null
  }
}

/** Create a space on the server and store its code (the folder is uploaded when the session starts). Throws when the server cannot be reached. */
export async function beginSync(settings: Settings, baseUrl: string, deps: SyncDeps = {}): Promise<string> {
  const pairing = await (deps.createSpace ?? createSpace)(baseUrl)
  const code = encodeCode(pairing)
  await settings.set(SYNC_CODE, code)
  return code
}

/** Forget the code on this device; the folder and the stored documents stay (rejoining merges). */
export async function stopSync(settings: Settings): Promise<void> {
  await settings.set(SYNC_CODE, null)
}

/** The synced files in the folder (sorted). */
async function syncedFiles(inner: FileStore): Promise<string[]> {
  const out: string[] = []
  for (const name of ROOT_FILES) if ((await inner.read(name)) !== null) out.push(name)
  for (const dir of DIRS) for (const name of await inner.list(dir)) if (isSyncedPath(`${dir}/${name}`)) out.push(`${dir}/${name}`)
  return out.sort()
}

/** Whether a synced file holds anything (an empty parking lot or blank notes do not count; a file that does not parse does). */
async function hasData(inner: FileStore, path: string, today: ISODate): Promise<boolean> {
  const text = await inner.read(path)
  if (text === null) return false
  if (path === 'notes.md') return text.trim() !== ''
  if (path === 'inbox.md') {
    try {
      return parseInbox(text, today).items.length > 0
    } catch {
      return true
    }
  }
  return true
}

/**
 * How `code` would be joined; for `move`, the folder the files would go to. `running`: the space id
 * of a session running now (its documents may not be saved yet), which counts as held.
 */
export async function joinPlan(
  code: string, inner: FileStore, storageFor: (spaceId: string) => DocStorage, today: ISODate, running?: string,
): Promise<{ kind: Exclude<JoinPlan, 'move'> } | { kind: 'move'; dir: string }> {
  const pairing = decodeCode(code)
  if (!pairing) return { kind: 'invalid' }
  if (pairing.spaceId === running || (await storageFor(pairing.spaceId).keys()).length > 0) return { kind: 'rejoin' }
  for (const path of await syncedFiles(inner)) if (await hasData(inner, path, today)) return { kind: 'move', dir: await asideDir(inner, today) }
  return { kind: 'fresh' }
}

/**
 * Move every synced file of the folder into `before-sync-<today>[-n]/` (same relative paths): all
 * are copied and verified first, only then are the originals removed. Throws (nothing removed) when
 * a copy fails. Returns the folder, or null when there was nothing to move.
 */
async function moveAside(inner: FileStore, today: ISODate): Promise<string | null> {
  const files = await syncedFiles(inner)
  if (files.length === 0) return null
  const dir = await asideDir(inner, today)
  for (const path of files) {
    const text = await inner.read(path)
    if (text === null) continue
    await inner.write(`${dir}/${path}`, text)
    if ((await inner.read(`${dir}/${path}`)) !== text) throw new Error(`the copy of ${path} could not be verified`)
  }
  for (const path of files) await inner.remove(path)
  return dir
}

/** Storage key (in the space's `DocStorage`, local only: never synced) of the Flow folder it was last synced with. */
const FOLDER = 'folder'

/**
 * The Flow folder this space was last synced with on this device (recorded on the first start). A
 * different folder (the owner pointed Flow at another copy) is treated like joining from a new
 * folder: its synced files are moved aside (no dialog), so the space's files are written instead
 * of the other copy's older text being taken for edits made while closed. One log line. Throws
 * (nothing recorded) when the move fails.
 */
async function checkFolder(inner: FileStore, storage: DocStorage, folder: string, today: ISODate): Promise<void> {
  const bytes = await storage.load(FOLDER)
  let recorded: unknown = null
  try {
    recorded = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null
  } catch {
    // An unreadable record counts as none (recorded again below, like a first start).
  }
  if (recorded === folder) return
  if (typeof recorded === 'string') {
    const dir = await moveAside(inner, today)
    await logIssue(inner, 'sync', dir
      ? `this Flow folder is not the one this device synced before; its files were moved to ${dir}/ and the synced files written`
      : 'this Flow folder is not the one this device synced before; the synced files were written')
  }
  await storage.save(FOLDER, new TextEncoder().encode(JSON.stringify(folder)))
}

/** `before-sync-<today>` (or `-2`, `-3`… when that folder already holds files). */
async function asideDir(inner: FileStore, today: ISODate): Promise<string> {
  const taken = async (dir: string) => {
    for (const sub of ['', ...DIRS.map((d) => `/${d}`)]) if ((await inner.list(dir + sub)).length > 0) return true
    return false
  }
  let dir = `before-sync-${today}`
  for (let n = 2; await taken(dir); n++) dir = `before-sync-${today}-${n}`
  return dir
}

/**
 * Join the space of `code` (spec §8, §13.4). A space this device already holds documents for (or
 * the space of the session running now, `running`: a new code after "Not syncing"): the code is
 * stored and the next start merges, nothing moves. A new space over a folder with data:
 * every synced file is first copied to `before-sync-<today>/` (same relative paths, verified), then
 * the originals are removed; the code is stored only after that. Returns false (after logging) when
 * the code is not valid or the move failed; nothing is stored then.
 */
export async function joinSync(
  code: string, inner: FileStore, settings: Settings, storageFor: (spaceId: string) => DocStorage, today: ISODate, running?: string,
): Promise<boolean> {
  const plan = await joinPlan(code, inner, storageFor, today, running)
  if (plan.kind === 'invalid') {
    await logIssue(inner, 'sync', 'that is not a pairing code; nothing changed')
    return false
  }
  if (plan.kind === 'move') {
    try {
      await moveAside(inner, today)
    } catch (e) {
      await logIssue(inner, 'sync', `could not move the folder's files aside to join: ${reasonOf(e)}`)
      return false
    }
  }
  await settings.set(SYNC_CODE, code.trim())
  return true
}
