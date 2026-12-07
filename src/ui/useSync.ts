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
}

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

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { void closeSync() })

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')

/**
 * Hands out `FileStore` views over the store currently in use (the folder, or the synced store over
 * it). While the app switches stores (`hold` … `set`), operations wait and then go to the new one,
 * so nothing is written through a store that is being closed. Each `view()` is a new object, so
 * `useFlow` (keyed on the store) loads again from the new store.
 */
export class StoreSwitch {
  private target: FileStore
  private gate: Promise<void> = Promise.resolve()
  private open: (() => void) | null = null

  constructor(target: FileStore) {
    this.target = target
  }

  hold(): void {
    if (this.open) return
    this.gate = new Promise((r) => { this.open = r })
  }

  set(target: FileStore): void {
    this.target = target
    const open = this.open
    this.open = null
    open?.()
  }

  private async run<T>(f: (s: FileStore) => Promise<T>): Promise<T> {
    for (;;) {
      const g = this.gate
      await g
      if (g === this.gate && !this.open) break
    }
    return f(this.target)
  }

  view(): FileStore {
    return {
      list: (dir) => this.run((s) => s.list(dir)),
      read: (path) => this.run((s) => s.read(path)),
      write: (path, text, base) => this.run((s) => s.write(path, text, base)),
      append: (path, text) => this.run((s) => s.append(path, text)),
      remove: (path) => this.run((s) => s.remove(path)),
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
  const [asking, setAsking] = useState<string | null>(null)
  const chain = useRef<Promise<void>>(Promise.resolve())
  const session = useRef<SyncSession | null>(null)
  const log = useCallback((reason: string) => logIssue(inner, 'sync', reason), [inner])

  useEffect(() => {
    let cancelled = false
    let mine: SyncSession | null = null
    let stopMine: (() => Promise<void>) | null = null
    let unStatus: (() => void) | undefined
    const run = (f: () => Promise<void>) => { chain.current = chain.current.then(f).catch(() => {}) }
    run(async () => {
      if (cancelled) return
      sw.hold()
      const s = setupRef.current
      try {
        if (await settings.get<string>('syncCode')) {
          const mod = await s.load()
          mine = await mod.startSync(inner, settings, s.storageFor, s.baseUrl, () => todayRef.current(), s.deps)
        }
      } catch (e) {
        await log(`could not start syncing: ${reasonOf(e)}`)
      }
      sw.set(mine?.store ?? inner)
      if (cancelled) return // the cleanup queued after this run stops `mine`
      session.current = mine
      stopMine = mine ? () => mine!.stop() : null
      if (stopMine) running.add(stopMine)
      setCode(mine?.code)
      setState(mine ? mine.status() : 'off')
      unStatus = mine?.onStatus(setState)
      setStore(sw.view())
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

  const restart = useCallback(() => setGen((g) => g + 1), [])

  const onStart = useCallback(() => {
    setBusy(true)
    void (async () => {
      const s = setupRef.current
      try {
        const mod = await s.load()
        await mod.beginSync(settings, s.baseUrl, s.deps)
        restart()
      } catch (e) {
        await log(`could not start syncing: ${reasonOf(e)}`)
        setBusy(false)
      }
    })()
  }, [settings, log, restart])

  const join = useCallback(async (value: string) => {
    const s = setupRef.current
    const mod = await s.load()
    sw.hold()
    let ok = false
    try {
      ok = await mod.joinSync(value, inner, settings, s.storageFor, todayRef.current())
    } finally {
      if (ok) restart()
      else {
        sw.set(inner)
        setBusy(false)
      }
    }
  }, [inner, settings, sw, restart])

  const onJoin = useCallback((value: string) => {
    setBusy(true)
    void (async () => {
      const s = setupRef.current
      try {
        const mod = await s.load()
        const plan = await mod.joinPlan(value, inner, s.storageFor, todayRef.current())
        if (plan === 'invalid') {
          await log('that is not a pairing code; nothing changed')
          setBusy(false)
        } else if (plan === 'move') {
          setAsking(value)
        } else await join(value)
      } catch (e) {
        await log(`could not join: ${reasonOf(e)}`)
        setBusy(false)
      }
    })()
  }, [inner, log, join])

  const onRotate = useCallback(() => {
    const current = session.current
    if (!current) return
    setBusy(true)
    void current.rotate().then(restart, async (e) => {
      await log(`could not make a new code: ${reasonOf(e)}`)
      setBusy(false)
    })
  }, [log, restart])

  const onStop = useCallback(() => {
    setBusy(true)
    void settings.set('syncCode', null).then(restart, async (e) => {
      await log(`could not stop syncing: ${reasonOf(e)}`)
      setBusy(false)
    })
  }, [settings, log, restart])

  const dialog = asking === null ? null : {
    today: todayRef.current(),
    onConfirm: () => {
      setAsking(null)
      void join(asking).catch(async (e) => {
        await log(`could not join: ${reasonOf(e)}`)
        setBusy(false)
      })
    },
    onCancel: () => {
      setAsking(null)
      setBusy(false)
    },
  }

  const props: SyncSettingsProps = { state, code, busy, onStart, onJoin, onRotate, onStop }
  return { store, props, dialog }
}
