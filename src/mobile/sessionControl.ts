import { flushSync } from 'react-dom'
import { localDate } from '../model/dates'
import { logIssue, reasonOf } from '../storage/flowRepo'
import type { SyncStatus } from '../sync/connection'
import { decodeCode } from '../sync/pairing'
import { dropDrafts, restoreDrafts, storeDrafts } from './drafts'
import type { MobileHost } from './host'
import type { MobileSession } from './session'

type SessionModule = Awaited<ReturnType<MobileHost['load']>>

/** What the phone shows. Only `open` has a session whose store may be used. */
export type Phase =
  | { at: 'opening' }
  /** The stored code or the space could not be read (logged): the title, "Try again" and "Enter code". */
  | { at: 'failed' }
  /** Not paired. `note`: why the last try ended, as a sync status. */
  | { at: 'welcome'; note: SyncStatus | null }
  /** Waiting for the first files of a joined space; `session` once there is a connection. */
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
  private readonly unapplied = new Set<() => void>()
  private readonly listeners = new Set<() => void>()
  private started = false
  private queue: Promise<unknown> = Promise.resolve()
  /** The session opened last and not yet stopped by us. */
  private current: MobileSession | null = null
  /** Counts what the user asked for; work begun for an earlier one must not change the phase. */
  private turn = 0
  private abandon: () => void = () => {}
  /**
   * No stored code was read, and none stored since. iOS also reports a code it cannot read (a locked
   * Keychain) as missing, so it is looked for again on resume and before another one is stored.
   */
  private unsure = false
  /** When the app went to the background (ms); null while it is in front. */
  private pausedAt: number | null = null

  constructor(host: MobileHost) {
    this.host = host
    // A build without a sync server has nothing to open: only the welcome's title.
    this.phase = host.deps.baseUrl ? { at: 'opening' } : { at: 'welcome', note: null }
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  /** `cb` applies what a screen holds back (text still being typed); called when the app goes to the background. Returns the way to take it off again. */
  beforePause = (cb: () => void): (() => void) => {
    this.unapplied.add(cb)
    return () => { this.unapplied.delete(cb) }
  }

  /** Open the stored code's space, once however often it is called (StrictMode runs effects twice). */
  start(): void {
    if (this.started || !this.host.deps.baseUrl) return
    this.started = true
    void this.inOrder(async () => {
      await restoreDrafts(this.host)
      await this.openStored(this.turn)
    })
  }

  /** The app is back: connect again, and try again to read what could not be read. A welcome only changes when that finds something. */
  resume(): void {
    this.current?.wake(this.pausedAt === null ? 0 : this.host.now().getTime() - this.pausedAt)
    this.pausedAt = null
    this.retry()
    if (this.phase.at !== 'welcome') return
    const turn = this.turn
    void this.inOrder(async () => { if (turn === this.turn) await this.foundStored(turn) })
  }

  retry(): void {
    if (this.phase.at !== 'failed') return
    const turn = ++this.turn
    this.show({ at: 'opening' })
    void this.inOrder(() => this.openStored(turn))
  }

  /** Join the space of `code`, also from a running session. True: accepted, the space is on its way (a later refusal ends on the welcome). */
  async join(code: string): Promise<boolean> {
    if (!decodeCode(code)) {
      if (this.phase.at === 'welcome') this.show({ at: 'welcome', note: 'denied' })
      return false
    }
    return this.begin('denied', (m) => m.joinMobile(code, this.host.settings, this.host.deps, this.today), (s) => this.waitFor(s))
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
    }, (s) => this.open(s))
  }

  /** Stop syncing: `leave`, and nothing typed stays either. */
  async stop(): Promise<void> {
    const left = this.leave() // the sheets are gone when this returns
    await dropDrafts(this.host)
    await left
  }

  /** Leave a session (or a join) and forget the code; the documents stay on the phone. */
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

  /** The app goes to the background: everything typed (`beforePause`, the drafts) or applied so far reaches the disk. */
  async pause(): Promise<void> {
    this.pausedAt = this.host.now().getTime()
    for (const cb of this.unapplied) {
      try {
        cb()
      } catch (e) {
        void this.log(`typed text could not be applied: ${reasonOf(e)}`)
      }
    }
    const session = this.current
    const drafts = storeDrafts(this.host)
    await this.saved()
    await drafts
    await session?.flush().catch(() => {}) // logged by the session
  }

  private async openStored(turn: number): Promise<void> {
    try {
      const session = await (await this.load()).openMobile(this.host.settings, this.host.deps, this.today)
      this.current = session
      this.unsure = session === null
      if (turn !== this.turn) return
      if (session) this.open(session)
      else this.show({ at: 'welcome', note: null })
    } catch {
      if (turn === this.turn) this.show({ at: 'failed' })
    }
  }

  /** Look for the stored code again when none could be read before. True when that settles it: opened, not readable, or the user has moved on. */
  private async foundStored(turn: number): Promise<boolean> {
    if (!this.unsure) return false
    try {
      const session = await (await this.load()).openMobile(this.host.settings, this.host.deps, this.today)
      if (turn !== this.turn) {
        await session?.stop() // its code stays
        return true
      }
      if (!session) return false
      this.current = session
      this.unsure = false
      this.open(session)
    } catch {
      if (turn === this.turn) this.show({ at: 'failed' })
    }
    return true
  }

  private begin(failed: SyncStatus, make: (m: SessionModule) => Promise<MobileSession | null>, enter: (s: MobileSession) => void | Promise<void>): Promise<boolean> {
    const turn = ++this.turn
    const from = this.phase.at
    this.abandon()
    this.show({ at: 'joining', session: null })
    return this.inOrder(async () => {
      if (turn !== this.turn) return false
      if (await this.foundStored(turn)) return false
      const before = this.current
      const unsure = this.unsure
      try {
        await this.saved()
        const m = await this.load()
        if (turn !== this.turn) return false
        this.unsure = false // `make` may store a code, which must stay forgotten when the user leaves
        const session = await make(m)
        if (!session) return false // left meanwhile
        this.current = session
        if (turn !== this.turn) return false
        await enter(session)
        return true
      } catch {
        if (turn !== this.turn) return false
        this.unsure = unsure
        // The session before may be stopped by now: open the stored code again.
        if (before) await this.openStored(turn)
        else if (from === 'failed') this.show({ at: 'failed' })
        else this.show({ at: 'welcome', note: failed })
        return false
      }
    })
  }

  private open(session: MobileSession): void {
    this.show({ at: 'open', session })
  }

  /** Wait for `ready`, watching for a refused code: with nothing to show, that ends the join. */
  private async waitFor(session: MobileSession): Promise<void> {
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
      if (waiting()) this.open(session)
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
