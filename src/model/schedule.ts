import { taskCard, taskColumn, sortCards, type Card, type ColumnId } from './board'
import { addDays } from './dates'
import { doneOn } from './stats'
import { findTask, moveTask } from './tasks'
import { isLooseDone, projectPath, type Change, type DoneEntry, type FlowData, type ISODate, type Task } from './types'

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])]

/** Set or clear the `scheduled` field of a task (no other bookkeeping). */
function setScheduled(d: FlowData, ref: string, date: ISODate | undefined): Change {
  const found = findTask(d, ref)
  if (!found || found.task.scheduled === date) return { data: d, changed: [] }
  const project = structuredClone(found.project)
  const task = project.tasks.find((t) => t.id === found.task.id)!
  if (date === undefined) delete task.scheduled
  else task.scheduled = date
  return { data: { ...d, projects: { ...d.projects, [project.slug]: project } }, changed: [projectPath(project.slug)] }
}

/** Remove a task's Week-grid time (no other bookkeeping). */
function dropTime(d: FlowData, ref: string): Change {
  const found = findTask(d, ref)
  if (!found || found.task.time === undefined) return { data: d, changed: [] }
  const project = structuredClone(found.project)
  delete project.tasks.find((t) => t.id === found.task.id)!.time
  return { data: { ...d, projects: { ...d.projects, [project.slug]: project } }, changed: [projectPath(project.slug)] }
}

/** The day a task is on in the Calendar: its scheduled day, or today for a Today task. */
const weekDayOf = (t: Task, today: ISODate): ISODate | undefined => (t.status === 'today' ? today : t.scheduled)

/**
 * Plan a task for a day. A future date keeps (or puts) it in To do with `scheduled` set;
 * today or earlier moves it to Today now and clears the date; null clears the date only.
 * Done tasks are left alone. When the task's Week day changes (or it becomes unscheduled), its
 * `time` is removed, unless `keepTime` (Board moves between To do / Today / Tomorrow keep it).
 * A caller that gives it a new time calls `setTaskTime` afterwards.
 */
export function scheduleTask(
  d: FlowData, ref: string, date: ISODate | null, today: ISODate, opts: { keepTime?: boolean } = {},
): Change {
  const found = findTask(d, ref)
  if (!found || found.task.status === 'done') return { data: d, changed: [] }
  const newDay = date === null ? undefined : date <= today ? today : date
  // Unscheduling always removes the time (even from a task already without a Week day).
  const timeGoes = !opts.keepTime && found.task.time !== undefined && (date === null || weekDayOf(found.task, today) !== newDay)
  const cleared = timeGoes ? dropTime(d, ref) : { data: d, changed: [] }
  if (date === null) {
    const set = setScheduled(cleared.data, ref, undefined)
    return { data: set.data, changed: merge(cleared.changed, set.changed) }
  }
  const moved = moveTask(cleared.data, ref, date <= today ? 'today' : 'todo', today)
  const set = setScheduled(moved.data, ref, date <= today ? undefined : date)
  return { data: set.data, changed: merge(merge(cleared.changed, moved.changed), set.changed) }
}

/** `scheduleTask`, also for a done task: that one is first reopened (a date of null leaves it alone). */
export function planTask(
  d: FlowData, ref: string, date: ISODate | null, today: ISODate, opts: { keepTime?: boolean } = {},
): Change {
  const reopen = date !== null && findTask(d, ref)?.task.status === 'done'
  const reopened = reopen ? moveTask(d, ref, date <= today ? 'today' : 'todo', today) : { data: d, changed: [] }
  const planned = scheduleTask(reopened.data, ref, date, today, opts)
  return { data: planned.data, changed: merge(reopened.changed, planned.changed) }
}

/**
 * Move a task to a board column, as one Change; nothing changes when it is there already. Tomorrow
 * plans it for the next day, Tomorrow → To do clears that day; both keep a Week time.
 */
export function moveToColumn(d: FlowData, ref: string, to: Exclude<ColumnId, 'inbox'>, today: ISODate): Change {
  const found = findTask(d, ref)
  const from = found && taskColumn(found.task, today)
  if (from === undefined || from === to) return { data: d, changed: [] }
  if (to === 'tomorrow') return planTask(d, ref, addDays(today, 1), today, { keepTime: true })
  if (from === 'tomorrow' && to === 'todo') return scheduleTask(d, ref, null, today, { keepTime: true })
  return moveTask(d, ref, to, today)
}

/**
 * Every To do task of an active project scheduled on or before today moves to Today and loses
 * its date; one Change. Tasks of paused/done/archived projects keep waiting with their date.
 */
export function promoteScheduled(d: FlowData, today: ISODate): Change {
  let data = d
  let changed: string[] = []
  for (const project of Object.values(d.projects)) {
    if (project.status !== 'active') continue
    for (const t of project.tasks) {
      if (t.status !== 'todo' || t.scheduled === undefined || t.scheduled > today) continue
      const c = scheduleTask(data, `${project.slug}/${t.id}`, today, today)
      data = c.data
      changed = merge(changed, c.changed)
    }
  }
  return { data, changed }
}

/** `inToday`: tasks in the Today column, listed on today's day only (empty on other days). */
export interface WeekDay { date: ISODate; scheduled: Card[]; inToday: Card[]; done: DoneEntry[] }

/**
 * The given `dates` with scheduled To do tasks and completed entries, plus unscheduled To do
 * tasks. When `today` is given and is one of the dates, that day also lists the Today tasks.
 */
export function periodPlan(
  d: FlowData, dates: ISODate[], filter: string | null, today?: ISODate,
): { days: WeekDay[]; unscheduled: Card[] } {
  const byDate = new Map<ISODate, Card[]>(dates.map((date) => [date, []]))
  const unscheduled: Card[] = []
  const inToday: Card[] = []
  for (const project of Object.values(d.projects)) {
    if (project.status !== 'active') continue
    if (filter !== null && project.slug !== filter) continue
    for (const t of project.tasks) {
      if (t.status === 'today') inToday.push(taskCard(project, t))
      if (t.status !== 'todo') continue
      if (t.scheduled === undefined) unscheduled.push(taskCard(project, t))
      else byDate.get(t.scheduled)?.push(taskCard(project, t))
    }
  }
  const inFilter = (e: DoneEntry) => filter === null || (!isLooseDone(e) && e.ref.startsWith(`${filter}/`))
  return {
    days: dates.map((date) => ({
      date,
      scheduled: sortCards(byDate.get(date)!, undefined),
      inToday: date === today ? sortCards(inToday, undefined) : [],
      done: doneOn(d, date).filter(inFilter),
    })),
    unscheduled: sortCards(unscheduled, undefined),
  }
}

/** The 7 days from `weekStartDate` (see `periodPlan`). */
export function weekPlan(
  d: FlowData, weekStartDate: ISODate, filter: string | null, today?: ISODate,
): { days: WeekDay[]; unscheduled: Card[] } {
  return periodPlan(d, Array.from({ length: 7 }, (_, i) => addDays(weekStartDate, i)), filter, today)
}
