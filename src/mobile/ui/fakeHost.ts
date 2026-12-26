import { MemoryFileStore } from '../../storage/fileStore'
import type { AutomergeFileStore } from '../../sync/automergeFileStore'
import type { SyncStatus } from '../../sync/connection'
import { MemoryDocStorage } from '../../sync/storage'
import { MemorySettings, SYNC_CODE } from '../../ui/settings'
import type { MobileHost } from '../host'
import type { MobileSession } from '../session'
import type { Theme } from '../theme'

export const CODE = `flow1.${'A'.repeat(21)}a.${'s'.repeat(22)}`
export const OTHER_CODE = `flow1.${'B'.repeat(21)}b.${'s'.repeat(22)}`

/** Every callback registered with `on`; `fire` calls the newest first, as `deviceHost` does for back. */
function event<T extends boolean | void>() {
  const cbs: (() => T)[] = []
  return {
    cbs,
    on: (cb: () => T) => {
      cbs.push(cb)
      return () => { cbs.splice(cbs.lastIndexOf(cb), 1) }
    },
  }
}

export type FakeSession = MobileSession & { files: Record<string, string>; setStatus(s: SyncStatus): void; setReady(): void; stopped: boolean; woken: number[]; setReadOnly(): void }

/**
 * A phone in memory with a fake sync session (tests only). `files`: what the space holds; with
 * `code` the phone is already paired. A session opened from the stored code is ready at once, a
 * joined or new one when the test calls `setReady` (only a join waits for it). `log` lists the calls in order; `fail` makes
 * the named call reject.
 */
export function fakeHost({ files = {}, code, now = new Date(2026, 11, 7, 10, 0) }: { files?: Record<string, string>; code?: string; now?: Date } = {}) {
  const settings = new MemorySettings()
  if (code) void settings.set(SYNC_CODE, code)
  const local = new MemoryFileStore()
  const back = event<boolean>()
  const pause = event<void>()
  const resume = event<void>()
  const log: string[] = []
  const themes: Theme[] = []
  const sessions: FakeSession[] = []
  const fail = new Set<'open' | 'join' | 'new' | 'stop'>()
  const clock = { now }

  const session = (withCode: string, ready: boolean): FakeSession => {
    const store = new MemoryFileStore(files)
    const write = store.write.bind(store)
    store.write = async (path, text) => { log.push(`write ${path}`); await write(path, text) }
    const listeners = new Set<(s: SyncStatus) => void>()
    let status: SyncStatus = 'syncing'
    let setReady = () => {}
    let readOnly = false
    const s: FakeSession = {
      store: store as unknown as AutomergeFileStore,
      files: store.files,
      code: withCode,
      stopped: false,
      woken: [],
      wake: (awayMs) => { s.woken.push(awayMs) },
      ready: ready ? Promise.resolve() : new Promise((resolve) => { setReady = resolve }),
      setReady: () => setReady(),
      status: () => status,
      readOnly: () => readOnly,
      setReadOnly: () => { readOnly = true; s.setStatus('outdated') },
      setStatus: (next) => { status = next; for (const cb of listeners) cb(next) },
      onStatus: (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
      flush: async () => { log.push('flush') },
      stop: async () => { s.stopped = true },
    }
    sessions.push(s)
    return s
  }
  const called = (name: 'open' | 'join' | 'new' | 'stop') => {
    log.push(name)
    if (fail.has(name)) throw new Error(`${name} failed`)
  }
  const stopLast = async () => { await sessions.at(-1)?.stop() }

  const host: MobileHost = {
    settings,
    deps: { storageFor: () => new MemoryDocStorage(), cacheFor: () => new MemoryDocStorage(), local, baseUrl: 'http://sync.test' },
    load: async () => ({
      openMobile: async () => {
        called('open')
        const stored = await settings.get<string>(SYNC_CODE)
        await stopLast()
        return stored ? session(stored, true) : null
      },
      joinMobile: async (joined) => {
        await stopLast()
        called('join')
        await settings.set(SYNC_CODE, joined.trim())
        return session(joined.trim(), false)
      },
      startNewMobile: async () => {
        called('new')
        await settings.set(SYNC_CODE, CODE)
        return session(CODE, false)
      },
      stopMobile: async (s) => {
        await s.stop()
        called('stop')
        await settings.set(SYNC_CODE, null)
      },
    }),
    onBack: back.on,
    onPause: pause.on,
    onResume: resume.on,
    showTheme: (theme) => { themes.push(theme) },
    now: () => clock.now,
  }
  return {
    host, settings, local, log, themes, sessions, fail, clock,
    /** The phone's back button: true when the app handled it. */
    back: () => [...back.cbs].reverse().some((cb) => cb()),
    pause: () => { for (const cb of [...pause.cbs]) cb() },
    resume: () => { for (const cb of [...resume.cbs]) cb() },
  }
}
