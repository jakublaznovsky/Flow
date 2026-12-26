import { flushSync } from 'react-dom'
import { localDate } from '../model/dates'
import { logIssue } from '../storage/flowRepo'
import type { SyncStatus } from '../sync/connection'
import { decodeCode } from '../sync/pairing'
import type { MobileHost } from './host'
import type { MobileSession } from './session'

type SessionModule = Awaited<ReturnType<MobileHost['load']>>

/** What the phone shows. Only `open` has a session whose store may be used. */
export type Phase =
  | { at: 'opening' }
  /** The stored code or the space could not be read (logged): the title and "Try again". */
  | { at: 'failed' }
  /** Not paired. `note`: why the last try ended, as a sync status. */
  | { at: 'welcome'; note: SyncStatus | null }
  /** Waiting for the space; `session` once there is a connection. */
  | { at: 'joining'; session: MobileSession | null }
  | { at: 'open'; session: MobileSession }

/**
 * The phone's one session as the shell sees it. Opens, joins and stops run one after another. A
 * session is only ended after its screens are gone (the phase leaves `open` first) and their edits
 * are written (`saved`). No method rejects.
 */
export class SessionControl {
  phase: Phase
  /** Set by the app screens: their `useFlow`'s `saved`. */
  saved: () => Promise<void> = async () => {}

  private readonly host: MobileHost
  private readonly listeners = new Set<() => void>()
  private started = false
  private queue: Promise<unknown> = Promise.resolve()
  /** The session opened last and not yet stopped by us. */
  private current: MobileSession | null = null
  /** Counts what the user asked for; work begun for an earlier one must not change the phase. */
  private turn = 0
  private abandon: () => void = () => {}

  constructor(host: MobileHost) {
    this.host = host
    // A build without a sync server has nothing to open: only the welcome's title.
    this.phase = host.deps.baseUrl ? { at: 'opening' } : { at: 'welcome', note: null }
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  /** Open the stored code's space, once however often it is called (StrictMode runs effects twice). */
  start(): void {
    if (this.started || !this.host.deps.baseUrl) return
    this.started = true
    void this.inOrder(() => this.openStored(this.turn))
  }

  retry(): void {
    if (this.phase.at !== 'failed') return
    const turn = ++this.turn
    this.show({ at: 'opening' })
    void this.inOrder(() => this.openStored(turn))
  }

  /** Join the space of `code`, also from a running session. False: not a code, or it failed. */
  async join(code: string): Promise<boolean> {
    if (!decodeCode(code)) {
      if (this.phase.at === 'welcome') this.show({ at: 'welcome', note: 'denied' })
      return false
    }
    return this.begin('denied', (m) => m.joinMobile(code, this.host.settings, this.host.deps, this.today))
  }

  startNew(): Promise<boolean> {
    return this.begin('offline', (m) => {
      const made = m.startNewMobile(this.host.settings, this.host.deps, this.today)
      // The server may never answer: leaving must not wait for it. A late session is closed.
      return new Promise((resolve, reject) => {
        let left = false
        this.abandon = () => { left = true; resolve(null) }
        made.then((s) => { if (left) void this.forget(s); else resolve(s) }, reject)
      })
    })
  }

  /** Stop syncing (or leave a join) and forget the code; the documents stay on the phone. */
  leave(note: SyncStatus | null = null): Promise<void> {
    this.turn++
    this.show({ at: 'welcome', note })
    this.abandon()
    return this.inOrder(async () => {
      await this.saved()
      const session = this.current
      this.current = null
      if (session) await this.forget(session)
    })
  }

  /** The app goes to the background: everything applied so far reaches the disk. */
  async pause(): Promise<void> {
    const session = this.current
    await this.saved()
    await session?.flush().catch(() => {}) // logged by the session
  }

  private async openStored(turn: number): Promise<void> {
    try {
      const session = await (await this.load()).openMobile(this.host.settings, this.host.deps, this.today)
      this.current = session
      if (turn !== this.turn) return
      if (session) await this.enter(session)
      else this.show({ at: 'welcome', note: null })
    } catch {
      if (turn === this.turn) this.show({ at: 'failed' })
    }
  }

  private begin(failed: SyncStatus, make: (m: SessionModule) => Promise<MobileSession | null>): Promise<boolean> {
    const turn = ++this.turn
    this.show({ at: 'joining', session: null })
    return this.inOrder(async () => {
      if (turn !== this.turn) return false
      const before = this.current
      try {
        await this.saved()
        const session = await make(await this.load())
        if (!session) return false // left meanwhile
        this.current = session
        if (turn !== this.turn) return false
        await this.enter(session)
        return true
      } catch {
        if (turn !== this.turn) return false
        // The session before may be stopped by now: open the stored code again.
        if (before) await this.openStored(turn)
        else this.show({ at: 'welcome', note: failed })
        return false
      }
    })
  }

  /** Wait for `ready`, watching for a refused code: with nothing to show, that ends the join. */
  private async enter(session: MobileSession): Promise<void> {
    const waiting = () => this.phase.at === 'joining' && this.phase.session === session
    const check = (status: SyncStatus) => {
      if (status !== 'denied' && status !== 'outdated') return
      off()
      if (waiting()) void this.leave(status)
    }
    this.show({ at: 'joining', session })
    const off = session.onStatus(check)
    void session.ready.then(() => {
      off()
      if (waiting()) this.show({ at: 'open', session })
    })
    await null // a space the phone holds is ready already, whatever the server says
    check(session.status())
  }

  private async forget(session: MobileSession): Promise<void> {
    try {
      await (await this.load()).stopMobile(session, this.host.settings)
    } catch (e) {
      await this.log(`could not forget the pairing code: ${reasonOf(e)}`)
    }
  }

  private async load(): Promise<SessionModule> {
    try {
      return await this.host.load()
    } catch (e) {
      await this.log(`could not load: ${reasonOf(e)}`)
      throw e
    }
  }

  private readonly today = () => localDate(this.host.now())

  private log(reason: string): Promise<void> {
    return logIssue(this.host.deps.local, 'sync', reason)
  }

  /** At once: when this returns, the screens of the phase before are gone and have applied their last edits. */
  private show(phase: Phase): void {
    this.phase = phase
    flushSync(() => { for (const cb of this.listeners) cb() })
  }

  private inOrder<T>(op: () => Promise<T>): Promise<T> {
    const result = this.queue.then(op)
    this.queue = result.catch(() => {})
    return result
  }
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ')
