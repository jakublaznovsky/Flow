import { isISODate } from '../model/dates'
import type { ISODate } from '../model/types'
import { logIssue, reasonOf } from '../storage/flowRepo'
import type { MobileHost } from './host'

/** `length`: how long the item is when its start changes; null: the end was set to a time before the start, so it stays. */
export interface Times { start: string; end: string; length: number | null }

/** What was typed and not saved. `item.times` only when they were changed. */
export interface Drafts {
  capture?: string
  item?: { title: string; times?: Times }
  /** Today's note, only when the space became read-only while typing: `from` → `text` on that day. */
  note?: { date: ISODate; from: string; text: string }
}

/** A local setting of this phone, so drafts never reach the synced data. */
const KEY = 'drafts'

/** `stored`: the JSON in the settings now, or null for none. */
const held = new WeakMap<MobileHost, { drafts: Drafts; stored: string | null }>()
const of = (host: MobileHost) => {
  if (!held.has(host)) held.set(host, { drafts: {}, stored: null })
  return held.get(host)!
}

export const draftOf = <K extends keyof Drafts>(host: MobileHost, key: K): Drafts[K] => of(host).drafts[key]

/** Keeps a draft in memory until the app is paused (`storeDrafts`); undefined, once it is saved or emptied, also removes a stored one. */
export function keepDraft<K extends keyof Drafts>(host: MobileHost, key: K, draft: Drafts[K]): void {
  const h = of(host)
  if (draft !== undefined) h.drafts[key] = draft
  else {
    delete h.drafts[key]
    if (h.stored !== null) void storeDrafts(host)
  }
}

/** On pause: the phone may end the app without another word. A failure is logged and tried again the next time. */
export async function storeDrafts(host: MobileHost): Promise<void> {
  const h = of(host)
  const json = Object.keys(h.drafts).length > 0 ? JSON.stringify(h.drafts) : null
  if (json === h.stored) return
  const before = h.stored
  h.stored = json
  try {
    await host.settings.set(KEY, json === null ? null : JSON.parse(json))
  } catch (e) {
    if (h.stored === json) h.stored = before
    await logIssue(host.deps.local, KEY, `could not be saved: ${reasonOf(e)}`)
  }
}

/** Once at the start. What was typed since wins; what is not a draft is ignored. */
export async function restoreDrafts(host: MobileHost): Promise<void> {
  try {
    const found = await host.settings.get<unknown>(KEY)
    if (found == null) return
    const h = of(host)
    h.stored = JSON.stringify(found)
    h.drafts = { ...clean(found), ...h.drafts }
  } catch (e) {
    await logIssue(host.deps.local, KEY, `could not be read: ${reasonOf(e)}`)
  }
}

/** Syncing was stopped: nothing typed for that space stays. */
export async function dropDrafts(host: MobileHost): Promise<void> {
  of(host).drafts = {}
  await storeDrafts(host)
}

function clean(found: unknown): Drafts {
  const { capture, item, note } = found as Record<string, unknown>
  const drafts: Drafts = {}
  if (typeof capture === 'string') drafts.capture = capture
  const { title, times } = (item ?? {}) as Record<string, unknown>
  if (typeof title === 'string') drafts.item = { title, ...(isTimes(times) ? { times } : {}) }
  const { date, from, text } = (note ?? {}) as Record<string, unknown>
  if (isISODate(date) && typeof from === 'string' && typeof text === 'string') drafts.note = { date, from, text }
  return drafts
}

function isTimes(v: unknown): v is Times {
  const t = v as Times | null | undefined
  return typeof t?.start === 'string' && typeof t.end === 'string' && (t.length === null || typeof t.length === 'number')
}
