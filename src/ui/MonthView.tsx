import { Fragment, type CSSProperties } from 'react'
import { dayParts } from '../model/dates'
import { MONTH_NAMES, monthCell, weekNumber, type MonthEntry } from '../model/period'
import type { WeekDay } from '../model/schedule'
import type { CalendarItem, ISODate } from '../model/types'
import { weekdayName } from './calendarDrop'
import type { Over } from './TimeGrid'
import { DoneFace, useWeekDrag, type DragItem } from './WeekStrip'

/** Entries shown per cell; the rest are behind "+N more". */
export const MONTH_LIMIT = 4

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const DRAG_KIND = { task: 'card', today: 'today', done: 'done' } as const

/** The entry's text: its title only (a done entry is struck through with a check). */
export function MonthEntryFace({ kind, title }: { kind: MonthEntry['kind']; title: string }) {
  if (kind === 'done') return <DoneFace title={title} />
  return <span className="month-entry-title">{title}</span>
}

const entryClass = (kind: MonthEntry['kind']) => `month-entry is-${kind}`
const entryStyle = (color?: string) => ({ '--project': color ?? 'var(--border-strong)' } as CSSProperties)

function DraggableEntry({ entry, date, drag }: { entry: MonthEntry; date: ISODate; drag: DragItem }) {
  const id = entry.kind === 'item' ? `item:${entry.id}` : entry.kind === 'done' ? `done:${date}:${entry.id}` : entry.id
  const { setNodeRef, listeners, attributes, isDragging } = useWeekDrag(id, drag)
  return (
    <li
      ref={setNodeRef} {...listeners} {...attributes} style={entryStyle(entry.color)}
      className={`${entryClass(entry.kind)} is-draggable${isDragging ? ' is-placeholder' : ''}`}
    >
      <MonthEntryFace kind={entry.kind} title={entry.title} />
    </li>
  )
}

interface CellProps {
  day: WeekDay
  month: ISODate
  today: ISODate
  items: CalendarItem[]
  movable: (ref: string, date: ISODate) => boolean
  onOpenDay: (date: ISODate) => void
  over: boolean
}

function DayCell({ day, month, today, items, movable, onOpenDay, over }: CellProps) {
  const { date } = day
  const p = dayParts(date)
  const { shown, more } = monthCell(day, items, MONTH_LIMIT)
  const dragOf = (e: MonthEntry): DragItem | null => {
    if (e.kind === 'item') {
      const item = items.find((i) => i.id === e.id)
      return item ? { kind: 'item', id: item.id, title: item.title, time: item.time } : null
    }
    if (e.kind === 'done' && !movable(e.id, date)) return null
    return { kind: DRAG_KIND[e.kind], ref: e.id, title: e.title, ...(e.color ? { color: e.color } : {}) }
  }
  const cls = [
    'month-cell',
    date.slice(0, 7) !== month.slice(0, 7) && 'is-outside',
    date === today && 'is-today',
    date < today && 'is-past',
    over && 'is-over',
  ].filter(Boolean).join(' ')
  return (
    <section aria-label={`${p.weekday} ${p.day} ${p.month}`} aria-current={date === today ? 'date' : undefined} data-month-date={date} className={cls}>
      <header>
        <button
          type="button" className="month-day-num" onClick={() => onOpenDay(date)}
          aria-label={`Open ${weekdayName(date)} ${p.day} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]}`}
        >
          {p.day}
        </button>
      </header>
      <ul className="month-entries">
        {shown.map((e) => {
          const drag = dragOf(e)
          const key = `${e.kind}-${e.id}`
          return drag
            ? <DraggableEntry key={key} entry={e} date={date} drag={drag} />
            : <li key={key} className={entryClass(e.kind)} style={entryStyle(e.color)}><MonthEntryFace kind={e.kind} title={e.title} /></li>
        })}
      </ul>
      {more > 0 && <button type="button" className="month-more" onClick={() => onOpenDay(date)}>{`+${more} more`}</button>}
    </section>
  )
}

interface Props {
  /** The 42 days of the grid (`periodPlan` over `periodDates('month', month)`). */
  days: WeekDay[]
  /** The month's 1st. */
  month: ISODate
  today: ISODate
  itemsOn: (date: ISODate) => CalendarItem[]
  /** A done entry drags only while its task can still move (as in the Week strip). */
  movable: (ref: string, date: ISODate) => boolean
  showWeekNumber: boolean
  /** The day number and "+N more" open that day in Day view. */
  onOpenDay: (date: ISODate) => void
  /** The drop target under a dnd-kit drag (a cell is a `strip` target). */
  over: Over
}

/**
 * Month: 6 rows × 7 days (Mon–Sun) of equal cells filling the area, each listing entries by title
 * only (untimed first, then by start time; times never show). Entries drag between cells and to the
 * Unscheduled tray within the view's DndContext; cells are found by `data-month-date`.
 */
export default function MonthView({ days, month, today, itemsOn, movable, showWeekNumber, onOpenDay, over }: Props) {
  const rows = Array.from({ length: Math.ceil(days.length / 7) }, (_, r) => days.slice(r * 7, r * 7 + 7))
  return (
    <div className={`month-grid${showWeekNumber ? ' has-week-num' : ''}`} style={{ '--month-rows': rows.length } as CSSProperties}>
      {showWeekNumber && <div className="month-corner" aria-hidden="true" />}
      {WEEKDAYS.map((w) => <div key={w} className="month-weekday" aria-hidden="true">{w}</div>)}
      {rows.map((row) => (
        <Fragment key={row[0].date}>
          {showWeekNumber && (
            <div className="month-week-num"><span className="visually-hidden">Week </span>{weekNumber(row[0].date)}</div>
          )}
          {row.map((day) => (
            <DayCell
              key={day.date} day={day} month={month} today={today} items={itemsOn(day.date)} movable={movable}
              onOpenDay={onOpenDay} over={over?.kind === 'strip' && over.date === day.date}
            />
          ))}
        </Fragment>
      ))}
    </div>
  )
}
