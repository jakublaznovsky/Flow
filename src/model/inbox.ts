import { INBOX_PATH, dayPath, isLooseDone, projectPath, type Change, type Day, type FlowData, type ISODate } from './types'
import { addDays } from './dates'
import { nextInboxIdFor } from './ids'
import { createProject } from './projects'
import { scheduleTask } from './schedule'
import { addTask, deleteTask, findTask, moveTask } from './tasks'

const noChange = (d: FlowData): Change => ({ data: d, changed: [] })

export function addInboxItem(d: FlowData, text: string, today: ISODate): Change {
  const clean = text.trim()
  if (!clean) return noChange(d)
  const inbox = structuredClone(d.inbox)
  inbox.items.push({ id: nextInboxIdFor(d), text: clean, created: today, extra: {} })
  return { data: { ...d, inbox }, changed: [INBOX_PATH] }
}

export function editInboxItem(d: FlowData, id: string, text: string): Change {
  const clean = text.trim()
  const item = d.inbox.items.find((i) => i.id === id)
  if (!item || !clean || item.text === clean) return noChange(d)
  const inbox = structuredClone(d.inbox)
  inbox.items.find((i) => i.id === id)!.text = clean
  return { data: { ...d, inbox }, changed: [INBOX_PATH] }
}

export function deleteInboxItem(d: FlowData, id: string): Change {
  if (!d.inbox.items.some((i) => i.id === id)) return noChange(d)
  const inbox = structuredClone(d.inbox)
  inbox.items = inbox.items.filter((i) => i.id !== id)
  return { data: { ...d, inbox }, changed: [INBOX_PATH] }
}

/**
 * Turn a Parking lot item into a task in `slug`: in To do, in Today (planned today), or done
 * today (added, then completed in the same change). Never writes half a move: nothing changes
 * when inbox.md, the project file or (Today/Done) today's day file failed to parse.
 */
export function promoteInboxItem(
  d: FlowData, id: string, slug: string, to: 'todo' | 'today' | 'done', today: ISODate,
): Change {
  const item = d.inbox.items.find((i) => i.id === id)
  if (!item || !d.projects[slug]) return noChange(d)
  const writes = [INBOX_PATH, projectPath(slug), ...(to === 'todo' ? [] : [dayPath(today)])]
  if (writes.some((p) => d.skipped.includes(p))) return noChange(d)
  let added = addTask(d, slug, item.text, to === 'today' ? 'today' : 'todo', today)
  if (added.changed.length === 0) return noChange(d)
  // The id is read back: while syncing, asking for the next id twice gives two different ones.
  if (to === 'done') added = moveTask(added.data, `${slug}/${added.data.projects[slug].tasks.at(-1)!.id}`, 'done', today)
  if (added.changed.length === 0) return noChange(d)
  const inbox = structuredClone(d.inbox)
  inbox.items = inbox.items.filter((i) => i.id !== id)
  return { data: { ...added.data, inbox }, changed: writes }
}

/** Where an inbox item can be promoted to (Tomorrow = To do planned for tomorrow; Done = done today). */
export type PromoteTo = 'todo' | 'today' | 'tomorrow' | 'done'

/**
 * `promoteInboxItem` into an existing project, or into one created here with the title `create`.
 * One change, all or nothing: a new project only exists together with its task. `added`: that task.
 */
export function promoteToProject(
  d: FlowData, id: string, target: { slug: string } | { create: string }, to: PromoteTo, today: ISODate,
): Change & { added?: { slug: string; ref: string } } {
  const base = 'create' in target ? createProject(d, target.create, today) : { data: d, changed: [], slug: target.slug }
  const { slug } = base
  const promoted = promoteInboxItem(base.data, id, slug, to === 'tomorrow' ? 'todo' : to, today)
  if (promoted.changed.length === 0) return noChange(d)
  const ref = `${slug}/${promoted.data.projects[slug].tasks.at(-1)!.id}`
  // Tomorrow: the new To do task is planned for the next day in the same change.
  const planned = to === 'tomorrow' ? scheduleTask(promoted.data, ref, addDays(today, 1), today) : { data: promoted.data, changed: [] }
  return { data: planned.data, changed: [...new Set([...base.changed, ...promoted.changed, ...planned.changed])], added: { slug, ref } }
}

const dayCopy = (d: FlowData, date: ISODate): Day =>
  d.days[date] ? structuredClone(d.days[date]) : { date, planned: [], done: [], focus: [], body: '', extra: {} }

/**
 * Done without a project: the Parking lot item leaves inbox.md and today's day file gets a done
 * entry `inbox/<id>` with project '' (the item's extra kept). One change; nothing changes when
 * inbox.md or today's day file failed to parse.
 */
export function completeInboxItem(d: FlowData, id: string, today: ISODate): Change {
  const item = d.inbox.items.find((i) => i.id === id)
  const writes = [INBOX_PATH, dayPath(today)]
  if (!item || writes.some((p) => d.skipped.includes(p))) return noChange(d)
  const inbox = structuredClone(d.inbox)
  inbox.items = inbox.items.filter((i) => i.id !== id)
  const day = dayCopy(d, today)
  // The item's extra rides along, minus keys the entry owns; `created` is kept for a reopen.
  const { ref: _r, title: _t, project: _p, created: _c, ...extra } = structuredClone(item.extra)
  day.done.push({ ref: `inbox/${id}`, title: item.text, project: '', extra: { ...extra, created: item.created } })
  return { data: { ...d, inbox, days: { ...d.days, [today]: day } }, changed: writes }
}

/** A day's project-less done entries; `nth` tells apart entries that share a ref (see `reopenLooseDone`). */
export function looseDoneOn(d: FlowData, date: ISODate): { ref: string; nth: number; title: string }[] {
  const loose = (d.days[date]?.done ?? []).filter(isLooseDone)
  return loose.map(({ ref, title }, i) => ({ ref, nth: loose.slice(0, i).filter((e) => e.ref === ref).length, title }))
}

/**
 * Untick a project-less done entry of today (`nth` = which of several entries with this ref, a
 * guard for hand-edited files): its text goes back to the Parking lot as a new item (extra kept,
 * its original `created` restored, else today) and the entry leaves the day file, in one change;
 * nothing changes when either file failed to parse.
 */
export function reopenLooseDone(d: FlowData, ref: string, today: ISODate, nth = 0): Change {
  const entries = d.days[today]?.done ?? []
  const at = entries.map((e, i) => (e.ref === ref && isLooseDone(e) ? i : -1)).filter((i) => i >= 0)[nth]
  const writes = [INBOX_PATH, dayPath(today)]
  if (at === undefined || writes.some((p) => d.skipped.includes(p))) return noChange(d)
  const entry = entries[at]
  const itemId = nextInboxIdFor(d)
  const added = addInboxItem(d, entry.title, today)
  if (added.changed.length === 0) return noChange(d)
  const item = added.data.inbox.items.find((i) => i.id === itemId)
  if (item) {
    const { created, ...extra } = structuredClone(entry.extra)
    if (typeof created === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(created)) item.created = created
    item.extra = extra
  }
  const day = dayCopy(d, today)
  day.done.splice(at, 1)
  return { data: { ...added.data, days: { ...d.days, [today]: day } }, changed: writes }
}

/**
 * "Park" a task: it leaves its project and becomes a Parking lot item whose text is the title
 * plus any details on one line (`Title — first step: X; steps: a ✓, b; planned: YYYY-MM-DD`).
 * Any status; day files are untouched (their done/planned snapshots stay).
 */
export function parkTask(d: FlowData, ref: string, today: ISODate): Change & { itemId?: string } {
  const found = findTask(d, ref)
  // Never write half a move: if either file failed to parse, nothing changes.
  if (!found || d.skipped.includes(INBOX_PATH) || d.skipped.includes(projectPath(found.project.slug))) return noChange(d)
  const { task } = found
  const details: string[] = []
  if (task.firstStep) details.push(`first step: ${task.firstStep}`)
  if (task.steps && task.steps.length > 0) details.push(`steps: ${task.steps.map((s) => (s.done ? `${s.text} ✓` : s.text)).join(', ')}`)
  const planned = task.scheduled ?? task.planned
  if (planned) details.push(`planned: ${planned}`)
  const text = task.title + (details.length > 0 ? ` — ${details.join('; ')}` : '')
  const removed = deleteTask(d, ref)
  const itemId = nextInboxIdFor(d)
  const added = addInboxItem(removed.data, text, today)
  // Unknown task fields travel with the item (preserved on write).
  const item = added.data.inbox.items.find((i) => i.id === itemId)
  if (item) item.extra = structuredClone(task.extra)
  return { data: added.data, changed: [projectPath(found.project.slug), INBOX_PATH], itemId }
}
