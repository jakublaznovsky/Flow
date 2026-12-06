import { addDays, dayParts, isoWeek, localDate, weekStart } from './dates'
import type { WeekDay } from './schedule'
import { parseTime } from './timeblock'
import type { CalendarItem, ISODate } from './types'

export type CalendarView = 'day' | 'week' | 'month'

const parts = (date: ISODate): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number)
  return [y, m, d]
}

/** First date of the period `offset` units from the one containing `today`. */
export function periodStart(view: CalendarView, today: ISODate, offset: number): ISODate {
  if (view === 'day') return addDays(today, offset)
  if (view === 'week') return addDays(weekStart(today), 7 * offset)
  const [y, m] = parts(today)
  return localDate(new Date(y, m - 1 + offset, 1))
}

/** The 42 dates of a month grid: six Monday-first weeks from the week containing `first`. */
export function monthGridDates(first: ISODate): ISODate[] {
  const start = weekStart(first)
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
}

/** Every date a period shows (day 1, week 7, month 42). */
export function periodDates(view: CalendarView, start: ISODate): ISODate[] {
  if (view === 'day') return [start]
  if (view === 'week') return Array.from({ length: 7 }, (_, i) => addDays(start, i))
  return monthGridDates(start)
}

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function periodTitle(view: CalendarView, start: ISODate): string {
  const s = dayParts(start)
  if (view === 'day') {
    const [y, m, d] = parts(start)
    return `${WEEKDAY_NAMES[new Date(y, m - 1, d).getDay()]} ${s.day} ${s.month} ${s.year}`
  }
  if (view === 'month') return `${MONTH_NAMES[parts(start)[1] - 1]} ${s.year}`
  const e = dayParts(addDays(start, 6))
  return `Week of ${s.day} ${s.month}${s.year !== e.year ? ` ${s.year}` : ''} – ${e.day} ${e.month} ${e.year}`
}

/**
 * The widest real title of a view (rendered invisibly so arrows never move). Widths, not lengths:
 * the title font is proportional (digits are tabular, so any digits of the same count are equal).
 */
export function titleSizer(view: CalendarView): string {
  // The longest weekday with the widest month abbreviation in a proportional font ("May": M is wide).
  if (view === 'day') return 'Wednesday 28 May 2026'
  // Cross-year weeks are the longest: they start 26–31 Dec and end 1–6 Jan, both years written.
  if (view === 'week') return 'Week of 28 Dec 2026 – 3 Jan 2027'
  return 'September 2026'
}

/** Offset (in views) from the period containing `today` to the one that shows `first`. */
export function offsetForMonth(view: CalendarView, today: ISODate, first: ISODate): number {
  if (view === 'day') return Math.round((Date.UTC(...utc(first)) - Date.UTC(...utc(today))) / 86_400_000)
  if (view === 'week') return Math.round((Date.UTC(...utc(weekStart(first))) - Date.UTC(...utc(weekStart(today)))) / (7 * 86_400_000))
  const [ty, tm] = parts(today)
  const [fy, fm] = parts(first)
  return (fy - ty) * 12 + (fm - tm)
}

function utc(date: ISODate): [number, number, number] {
  const [y, m, d] = parts(date)
  return [y, m - 1, d]
}

/** ISO 8601 week number of a date. */
export const weekNumber = (date: ISODate): number => Number(isoWeek(date).slice(-2))

export const centreLabel = (view: CalendarView): 'Today' | 'This week' | 'This month' =>
  view === 'day' ? 'Today' : view === 'week' ? 'This week' : 'This month'

export const unitName = (view: CalendarView): 'day' | 'week' | 'month' => view

export interface MonthEntry { kind: 'task' | 'today' | 'done' | 'item'; id: string; title: string; color?: string; start?: number }

/**
 * Entries of one Month cell: untimed first (scheduled, In Today, done), then timed tasks and
 * week-only items by start minute. At most `limit` are shown; `more` counts the rest.
 */
export function monthCell(day: WeekDay, items: CalendarItem[], limit: number): { shown: MonthEntry[]; more: number } {
  const untimed: MonthEntry[] = []
  const timed: MonthEntry[] = []
  const place = (e: MonthEntry, time: string | undefined) => {
    if (time === undefined) untimed.push(e)
    else timed.push({ ...e, start: parseTime(time).start })
  }
  const task = (kind: 'task' | 'today') => (c: WeekDay['scheduled'][number]) =>
    place({ kind, id: c.key, title: c.title, ...(c.color ? { color: c.color } : {}) }, c.time)
  day.scheduled.forEach(task('task'))
  day.inToday.forEach(task('today'))
  day.done.forEach((e) => untimed.push({ kind: 'done', id: e.ref, title: e.title }))
  items.forEach((i) => place({ kind: 'item', id: i.id, title: i.title }, i.time))
  timed.sort((a, b) => a.start! - b.start!)
  const all = [...untimed, ...timed]
  return { shown: all.slice(0, limit), more: Math.max(0, all.length - limit) }
}
