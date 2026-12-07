import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ISODate } from '../model/types'
import type { FileStore } from '../storage/fileStore'
import { logIssue } from '../storage/flowRepo'
import type { SyncStatus } from '../sync/connection'
import type { SyncDeps, SyncSession } from '../sync/start'
import type { DocStorage } from '../sync/storage'
import type { Settings } from './settings'
import type { SyncSettingsProps } from './SyncSettings'

/** The lazily loaded sync entry (`src/sync/start.ts`, with Automerge); never imported statically. */
export type SyncModule = typeof import('../sync/start')

/** What the host gives the app for sync (main.tsx: Tauri or browser dev; tests: fakes). */
export interface SyncSetup {
  load: () => Promise<SyncModule>
  /** A space's document storage on this device (Tauri: the app data dir; browser dev: memory). */
  storageFor: (spaceId: string) => DocStorage
  baseUrl: string
  deps?: SyncDeps
  /** How long starting may take before the app works on the folder without syncing (default 20 s). */
  startTimeoutMs?: number
  /** The Flow folder's path (Tauri), recorded with the space: another folder is moved aside first (`startSync`). */
  folder?: string
}

const START_TIMEOUT_MS = 20_000

/** Stops of the sessions running now (see `closeSync`). */
const running = new Set<() => Promise<void>>()

/**
 * Best effort when the window closes: stop every running session (queued work, the disk record,
 * then the documents are saved and local changes sent). Resolves after at most `ms`.
 */
export function closeSync(ms = 2000): Promise<void> {
  const all = Promise.all([...running].map((stop) => stop().catch(() => {}))).then(() => {})
  return Promise.race([all, new Promise<void>((r) => setTimeout(r, ms))])
}

// A page kept in the back/forward cache (`persisted`) comes back with its sessions; only a real unload stops them.
if (typeof window !== 'undefined') window.addEventListener('pagehide', (e) => { if (!e.persisted) void closeSync() })

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')

/** A write or remove through a retired view does nothing; one log line names the path (never the text). */
const retiredWrite = (s: FileStore, path: string) => logIssue(s, path, 'not saved: the folder was moved aside to join')

/**
 * Hands out `FileStore` views over the store currently in use (the folder, or the synced store over
 * it). While the app switches stores (`hold` … `set`), operations wait and then go to the new one,
 * so nothing is written through a store that is being closed. Each `view()` is a new object, so
 * `useFlow` (keyed on the store) loads again from the new store.
 *
 * `hold({ retire: true })` (joining over a folder whose files are moved aside): views made before it
 * never write again (`write` / `remove` only log the path to flow-issues.log), so a save of data read from
 * the old folder cannot reach the joined space. `drain()` waits for operations that already passed
 * the gate (a write in flight lands before the folder is copied).
 */
export class StoreSwitch {
  private target: FileStore
  private gate: Promise<void> = Promise.resolve()
  private open: (() => void) | null = null
  private views = 0
  /** Views numbered below this are retired. */
  private retiredBelow = 0
  private readonly inflight = new Set<Promise<unknown>>()
  /** While recording: path → base of its first write (null: last change was a removal). */
  private recording: Map<string, string | null | undefined> | null = null

  constructor(target: FileStore) {
    this.target = target
  }

  hold(opts: { retire?: boolean } = {}): void {
    if (opts.retire) this.retiredBelow = this.views
    if (this.open) return
    this.gate = new Promise((r) => { this.open = r })
  }

  set(target: FileStore): void {
    this.target = target
    const open = this.open
    this.open = null
    open?.()
  }

  /** Note every write and remove through live views from now on (see `takeRecord`). */
  record(): void {
    this.recording = new Map()
  }

  /**
   * Stop recording; what was noted: each path written → the `base` of its first write (a write
   * after a removal: ''), or null when it was removed last.
   */
  takeRecord(): Map<string, string | null | undefined> {
    const r = this.recording ?? new Map<string, string | null | undefined>()
    this.recording = null
    return r
  }

  private note(path: string, base: string | null | undefined): void {
    const r = this.recording
    if (!r) return
    if (base === null) r.set(path, null)
    else if (!r.has(path)) r.set(path, base)
    else if (r.get(path) === null) r.set(path, '')
  }

  /** Resolves once every operation that passed the gate has settled. */
  async drain(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight])
  }

  private async run<T>(f: (s: FileStore) => Promise<T>): Promise<T> {
    for (;;) {
      const g = this.gate
      await g
      if (g === this.gate && !this.open) break
    }
    const p = f(this.target)
    this.inflight.add(p)
    try {
      return await p
    } finally {
      this.inflight.delete(p)
    }
  }

  view(): FileStore {
    const id = this.views++
    const live = () => id >= this.retiredBelow
    return {
      list: (dir) => this.run((s) => s.list(dir)),
      read: (path) => this.run((s) => s.read(path)),
      write: (path, text, base) => this.run((s) => {
        if (!live()) return retiredWrite(s, path)
        this.note(path, base)
        return s.write(path, text, base)
      }),
      append: (path, text) => this.run((s) => s.append(path, text)),
      remove: (path) => this.run((s) => {
        if (!live()) return retiredWrite(s, path)
        this.note(path, null)
        return s.remove(path)
      }),
      watch: (cb) => this.run((s) => s.watch(cb)),
    }
  }
}

/**
 * Sync for the app: on mount (and after Start / Join / New code / Stop) reads `syncCode` from local
 * settings and, when there is one, loads the sync module and starts a session over `inner`; the
 * app then uses the session's store. `store` is null until the first start has finished. Problems
 * go to flow-issues.log only (`sync`).
 */
export function useSync(inner: FileStore, settings: Settings, setup: SyncSetup, today: () => ISODate) {
  const sw = useMemo(() => new StoreSwitch(inner), [inner])
  const setupRef = useRef(setup)
  setupRef.current = setup
  const todayRef = useRef(today)
  todayRef.current = today
  const [store, setStore] = useState<FileStore | null>(null)
  const [state, setState] = useState<'off' | SyncStatus>('off')
  const [code, setCode] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [gen, setGen] = useState(0)
  const [asking, setAsking] = useState<{ code: string; dir: string } | null>(null)
  const chain = useRef<Promise<void>>(Promise.resolve())
  const session = useRef<SyncSession | null>(null)
  /** True when an action already handed the app a view of the store being switched to (no second reload). */
  const viewGiven = useRef(false)
  const log = useCallback((reason: string) => logIssue(inner, 'sync', reason), [inner])

  useEffect(() => {
    let cancelled = false
    let mine: SyncSession | null = null
    let stopMine: (() => Promise<void>) | null = null
    let unStatus: (() => void) | undefined
    const run = (f: () => Promise<void>) => { chain.current = chain.current.then(f).catch(() => {}) }
    /** Use `l` from now on, like a session that started in time (the app gets a new view and reloads). */
    const use = (l: SyncSession | null) => {
      mine = l
      session.current = l
      stopMine = l ? () => l.stop() : null
      if (stopMine) running.add(stopMine)
      setCode(l?.code)
      setState(l ? l.status() : 'off')
      unStatus = l?.onStatus(setState)
    }
    /**
     * A session that started after the fallback is adopted: the app's operations wait at once (no
     * save of the unsynced data races the session), operations in flight finish, the session takes
     * in what the app saved to the folder meanwhile, and the app gets a view of the session's store,
     * so `useFlow` reloads (seeing what the session wrote) and replays changes made while waiting.
     */
    const adoptLate = (l: SyncSession | null) => {
      if (!l || cancelled) {
        sw.takeRecord()
        void l?.stop()
        return
      }
      sw.hold()
      run(async () => {
        await sw.drain()
        const edits = sw.takeRecord()
        try {
          await l.adopt?.(edits)
        } catch (e) {
          await log(`could not take in the changes saved while sync was starting: ${reasonOf(e)}`)
        }
        sw.set(l.store)
        if (cancelled) {
          mine = l // the cleanup queued after this run stops it
          return
        }
        use(l)
        setStore(sw.view())
      })
    }
    run(async () => {
      if (cancelled) return
      sw.hold()
      await sw.drain()
      const s = setupRef.current
      const started = (async () => {
        if (!(await settings.get<string>('syncCode'))) return null
        const mod = await s.load()
        return mod.startSync(inner, settings, s.storageFor, s.baseUrl, () => todayRef.current(), s.deps, s.folder)
      })()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), s.startTimeoutMs ?? START_TIMEOUT_MS) })
      try {
        const first = await Promise.race([started, late])
        if (first === 'late') {
          await log('starting sync took too long; working on the folder without syncing until it has started')
          // Saves made meanwhile go to the folder; the switch notes them so a session that still
          // starts takes them in when it is adopted.
          sw.record()
          void started.then(adoptLate, () => { sw.takeRecord() })
        } else mine = first
      } catch (e) {
        await log(`could not start syncing: ${reasonOf(e)}`)
      } finally {
        clearTimeout(timer)
      }
      sw.set(mine?.store ?? inner)
      if (cancelled) return // the cleanup queued after this run stops `mine`
      use(mine)
      if (!viewGiven.current) setStore(sw.view())
      viewGiven.current = false
      setBusy(false)
    })
    return () => {
      cancelled = true
      run(async () => {
        unStatus?.()
        if (stopMine) running.delete(stopMine)
        if (!mine) return
        sw.hold()
        if (session.current === mine) session.current = null
        await mine.stop()
      })
    }
  }, [inner, settings, sw, gen, log])

  /**
   * Switch stores: from now on the app's operations wait for the new store, and the app gets a new
   * view at once, so `useFlow` drops its data now (changes made meanwhile are replayed on the data
   * loaded from the new store). Then the session restarts.
   */
  const switchStore = useCallback((opts: { retire?: boolean } = {}) => {
    sw.hold(opts)
    viewGiven.current = true
    setStore(sw.view())
  }, [sw])
  const restart = useCallback(() => {
    if (!viewGiven.current) switchStore()
    setGen((g) => g + 1)
  }, [switchStore])

  /** Run an action with the buttons waiting; a failure is logged ("could not <what>: …") and the buttons come back. */
  const task = (what: string, f: () => Promise<unknown>) => {
    setBusy(true)
    f().catch(async (e) => {
      await log(`could not ${what}: ${reasonOf(e)}`)
      setBusy(false)
    })
  }

  /** The space of the session running now (a new code for it rejoins, never moves files aside). */
  const runningSpace = (mod: SyncModule) => (session.current ? mod.decodeCode(session.current.code)?.spaceId : undefined)

  /** Join (the plan's move confirmed, or nothing to move). The switch starts before any await. */
  const join = async (value: string, move: boolean) => {
    switchStore({ retire: move })
    let ok = false
    try {
      await sw.drain()
      const s = setupRef.current
      const mod = await s.load()
      ok = await mod.joinSync(value, inner, settings, s.storageFor, todayRef.current(), runningSpace(mod))
    } finally {
      if (ok) restart()
      else {
        viewGiven.current = false
        sw.set(inner)
        setBusy(false)
      }
    }
  }

  const props: SyncSettingsProps = {
    state, code, busy,
    onStart: () => task('start syncing', async () => {
      const s = setupRef.current
      await (await s.load()).beginSync(settings, s.baseUrl, s.deps)
      restart()
    }),
    onJoin: (value) => task('join', async () => {
      const s = setupRef.current
      const mod = await s.load()
      const plan = await mod.joinPlan(value, inner, s.storageFor, todayRef.current(), runningSpace(mod))
      if (plan.kind === 'move') setAsking({ code: value, dir: plan.dir })
      else if (plan.kind !== 'invalid') await join(value, false)
      else {
        await log('that is not a pairing code; nothing changed')
        setBusy(false)
      }
    }),
    onRotate: () => task('make a new code', async () => {
      await session.current?.rotate()
      restart()
    }),
    onStop: () => task('stop syncing', async () => {
      await settings.set('syncCode', null)
      restart()
    }),
  }

  const dialog = asking && {
    dir: asking.dir,
    onConfirm: () => {
      setAsking(null)
      task('join', () => join(asking.code, true))
    },
    onCancel: () => {
      setAsking(null)
      setBusy(false)
    },
  }

  return { store, props, dialog }
}
