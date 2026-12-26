import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { logIssue, reasonOf } from '../storage/flowRepo'
import { AutomergeFileStore } from '../sync/automergeFileStore'
import { Connection, createSpace, type SyncStatus } from '../sync/connection'
import { decodeCode, encodeCode } from '../sync/pairing'
import { SCHEMA } from '../sync/protocol'
import { Space } from '../sync/space'
import { suffixOn } from '../sync/start'
import type { DocStorage } from '../sync/storage'
import { SYNC_CODE, type Settings } from '../ui/settings'

/**
 * The phone's sync session: a space without a folder (`src/sync/start.ts` is the desktop's).
 * Imports Automerge, so the mobile entry loads this file lazily.
 *
 * One session runs at a time, and this file sees to it: opens and stops run one after another, and
 * an open first stops the session still running (two sessions on one space would overwrite each
 * other's documents). A stopped session's store refuses saves, so the caller's queued saves must be
 * done before it stops the session or opens another.
 *
 * What fails here is logged to `local`'s issue log, then rejects. A connection problem or a refused
 * code is a status, never an error.
 */

export interface MobileDeps {
  storageFor(spaceId: string): DocStorage
  /** Last good texts; its own root, not the one of `storageFor`. */
  cacheFor(spaceId: string): DocStorage
  /** Files of this phone only: the issue log, `deleted/`. */
  local: FileStore
  baseUrl: string
  socket?: (url: string) => WebSocket
  createSpace?: typeof createSpace
}

export interface MobileSession {
  store: AutomergeFileStore
  status(): SyncStatus
  onStatus(cb: (s: SyncStatus) => void): () => void
  code: string
  /**
   * The space was written by a newer Flow: the store refuses every save, and this app must not show
   * the data as if it could be changed. It stays so until the app is updated; `onStatus` tells when it becomes true.
   */
  readOnly(): boolean
  /**
   * Resolves once there is something to show: at once when this phone holds files of the space,
   * else at the first `synced`, or `READY_MS` after the first files arrived (one document that can
   * never sync must not hold up the rest). Stays pending when neither comes (`denied`, offline, stopped).
   */
  ready: Promise<void>
  /** The app is back after `awayMs` in the background: see `Connection.wake`. */
  wake(awayMs: number): void
  /** Save everything now; rejects (logged) when a document could not be saved. */
  flush(): Promise<void>
  /** Save everything and close; the code stays. Never rejects: what could not be saved is logged. */
  stop(): Promise<void>
}

const READY_MS = 10_000

let running: MobileSession | null = null
/** Sessions opened so far. */
let opens = 0
/** An invalid stored code was logged: once per app run, not each time the app looks for one. */
let invalidLogged = false
let queue: Promise<unknown> = Promise.resolve()

/** Runs `op` after the opens and stops before it, whether or not they failed. */
function inOrder<T>(op: () => Promise<T>): Promise<T> {
  const result = queue.then(op)
  queue = result.catch(() => {})
  return result
}

/** An open: a failure is logged, then rejects. */
async function opening<T>(local: FileStore, op: () => Promise<T>): Promise<T> {
  try {
    return await op()
  } catch (e) {
    await logIssue(local, 'sync', `could not start syncing: ${reasonOf(e)}`)
    throw e
  }
}

/** Open the space of the stored code, without waiting for the network. Null: not paired (no code, or not one: logged). Rejects when the code or the space cannot be read; the code stays. */
export function openMobile(settings: Settings, deps: MobileDeps, today: () => ISODate): Promise<MobileSession | null> {
  return opening(deps.local, () => inOrder(async () => {
    const code = await settings.get<string>(SYNC_CODE)
    if (!code) return null
    if (!decodeCode(code)) {
      if (!invalidLogged) await logIssue(deps.local, 'sync', 'the stored pairing code is not valid; not syncing')
      invalidLogged = true
      return null
    }
    return start(code, deps, today)
  }))
}

/** Open the space of `code` (one this phone already holds: merges) and store the code. Null: not a code, nothing changed. Rejects, with the code not kept, when that fails. */
export function joinMobile(code: string, settings: Settings, deps: MobileDeps, today: () => ISODate): Promise<MobileSession | null> {
  if (!decodeCode(code)) return Promise.resolve(null)
  return opening(deps.local, () => inOrder(() => startAndStore(code.trim(), settings, deps, today)))
}

/** Make a space on the server, open it and store its code. Rejects when the server cannot be reached, or when another session was opened before it answered (that one stays). */
export function startNewMobile(settings: Settings, deps: MobileDeps, today: () => ISODate): Promise<MobileSession> {
  return opening(deps.local, async () => {
    const before = opens
    const pairing = await (deps.createSpace ?? createSpace)(deps.baseUrl) // not in the queue: it may take long
    return inOrder(async () => {
      if (opens !== before) throw new Error('another session was opened meanwhile')
      return startAndStore(encodeCode(pairing), settings, deps, today)
    })
  })
}

/** Stop `session` and forget the code; the documents stay on the phone. Rejects, with the session closed, when the code could not be cleared. */
export function stopMobile(session: MobileSession, settings: Settings): Promise<void> {
  return inOrder(async () => {
    await session.stop()
    if (!running) await settings.set(SYNC_CODE, null) // else the code is that of a session opened since
  })
}

async function startAndStore(code: string, settings: Settings, deps: MobileDeps, today: () => ISODate): Promise<MobileSession> {
  const session = await start(code, deps, today)
  try {
    await settings.set(SYNC_CODE, code)
  } catch (e) {
    await session.stop()
    throw e
  }
  return session
}

/** Ids get a suffix first and for as long as the store is used; then the space, the store, the connection. */
async function start(code: string, deps: MobileDeps, today: () => ISODate): Promise<MobileSession> {
  await running?.stop()
  const pairing = decodeCode(code)!
  const log = (reason: string) => { void logIssue(deps.local, 'sync', reason.replace(/^sync: /, '')) }
  const suffixOff = suffixOn()
  let opened: Space | null = null
  try {
    const space = opened = await Space.open(pairing.spaceId, deps.storageFor(pairing.spaceId), log)
    const store = await AutomergeFileStore.open(space, deps.local, deps.cacheFor(pairing.spaceId), today)
    const conn = new Connection(deps.baseUrl, pairing, space, deps.socket, { onIssue: log })
    let readyTimer: ReturnType<typeof setTimeout> | undefined
    const ready = space.paths().length > 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
        conn.onStatus((s) => { if (s === 'synced') resolve() })
        const off = space.onRemote(() => {
          if (space.paths().length === 0) return
          off()
          readyTimer = setTimeout(resolve, READY_MS)
        })
      })
    conn.start()

    let stopped: Promise<void> | null = null
    const close = async () => {
      try {
        // Flushed first, while connected, so the last changes are also sent.
        await store.flush().catch(() => {}) // `space.close` tries again and reports
        await store.close()
        conn.stop()
        await space.close()
      } catch (e) {
        log(`could not save the sync state: ${reasonOf(e)}`)
      } finally {
        conn.stop()
        clearTimeout(readyTimer)
        suffixOff()
        if (running === session) running = null
      }
    }
    const session: MobileSession = {
      store,
      code,
      ready,
      status: () => conn.status(),
      readOnly: () => space.schema() > SCHEMA,
      onStatus: (cb) => conn.onStatus(cb),
      wake: (awayMs) => { if (!stopped) conn.wake(awayMs) },
      flush: async () => {
        if (stopped) return stopped // a later session may own the documents now
        try {
          await store.flush()
        } catch (e) {
          log(reasonOf(e))
          throw e
        }
      },
      stop: () => (stopped ??= close()),
    }
    running = session
    opens++
    return session
  } catch (e) {
    suffixOff()
    await opened?.close().catch(() => {})
    throw e
  }
}
