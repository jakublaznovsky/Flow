import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import { deleteCalendarItem, itemsOn, splitByTime } from '../../model/calendar'
import { addDays, dayParts } from '../../model/dates'
import { periodDates, periodStart, periodTitle } from '../../model/period'
import { periodPlan, type WeekDay } from '../../model/schedule'
import { findTask } from '../../model/tasks'
import { parseTime, type TimeBlock } from '../../model/timeblock'
import type { CalendarItem, FlowData, ISODate } from '../../model/types'
import { blockLabel } from '../../ui/calendarDrop'
import { BackIcon, CheckIcon, ClockIcon, CloseIcon, NextIcon, PlusIcon } from './icons'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'
import { Segments } from './Segments'
import { useDelete } from './useDelete'
import { useSessionSetting } from './useSessionSetting'

type View = 'day' | 'week'
const VIEWS: { id: View; title: string }[] = [{ id: 'day', title: 'Day' }, { id: 'week', title: 'Week' }]
/** The desktop's Month (or anything else) is Day here. */
const cleanView = (stored: unknown): View => (stored === 'week' ? 'week' : 'day')

const holds = (view: View, date: ISODate, day: ISODate) => periodStart(view, date, 0) === periodStart(view, day, 0)

/** A line of a day. `ref`: the task it opens; `itemId`: the calendar item it is. */
interface Entry { key: string; title: string; ref?: string; itemId?: string; color?: string; done?: boolean; block?: TimeBlock }

/** What the desktop shows on the day: tasks without a time and what is done, then all that has a time, by its start. */
function dayEntries(data: FlowData, day: WeekDay, items: CalendarItem[]): Entry[] {
  const { timed, untimed } = splitByTime([...day.scheduled, ...day.inToday])
  // Only a task still there, in an active project, can be opened.
  const live = (ref: string) => (findTask(data, ref)?.project.status === 'active' ? ref : undefined)
  return [
    ...untimed.map((c) => ({ key: c.key, title: c.title, ref: c.key, color: c.color })),
    ...day.done.map((e, i) => ({ key: `done-${e.ref}-${i}`, title: e.title, ref: live(e.ref), done: true })),
    ...[
      ...timed.map((c) => ({ key: c.key, title: c.title, ref: c.key, color: c.color, block: c.block })),
      ...items.map((i) => ({ key: `item-${i.id}`, title: i.title, itemId: i.id, color: 'var(--success)', block: parseTime(i.time) })),
    ].sort((a, b) => a.block.start - b.block.start),
  ]
}

/** One line: a task is a button for its menu, an item has its Delete. A time is only in the accessible name. */
function EntryRow({ entry, date }: { entry: Entry; date: ISODate }) {
  const { openSheet } = useMobile()
  const remove = useDelete()
  const { title, ref, itemId, block } = entry
  const label = block && blockLabel(title, date, block)
  const text = (
    <>
      {entry.done && <span className="m-agenda-cue" role="img" aria-label="Done"><CheckIcon /></span>}{' '}
      <span className="m-agenda-title">{title}</span>
      {block && <span className="m-agenda-cue"><ClockIcon /></span>}
    </>
  )
  return (
    <li className={entry.done ? 'is-done' : undefined} style={entry.color ? { '--project': entry.color } as CSSProperties : undefined}>
      {ref
        ? <button type="button" className="m-hit m-agenda-entry" aria-label={label} aria-haspopup="dialog" onClick={() => openSheet({ kind: 'menu', ref })}>{text}</button>
        // An img, as phone screen readers skip the name of a list item or a group.
        : <span className="m-agenda-entry" role={label && 'img'} aria-label={label}>{text}</span>}
      {itemId && (
        <button type="button" className="m-hit m-icon" aria-label={`Delete ${title}`} onClick={() => remove((d) => deleteCalendarItem(d, itemId))}><CloseIcon /></button>
      )}
    </li>
  )
}

/** The Calendar: Day or Week as lists, without a time grid. All projects, whatever the Board's filter. */
export function CalendarTab() {
  const [view, setView] = useSessionSetting('calendarView', cleanView)
  return view ? <Agenda view={view} onView={setView} /> : <Screen title="Calendar" />
}

function Agenda({ view, onView }: { view: View; onView(v: View): void }) {
  const { flow, openSheet } = useMobile()
  const { data, today } = flow
  /** The day looked at: Week shows its week, and going back to Day shows it again. */
  const [date, setDate] = useState(today)
  const [seenToday, setSeenToday] = useState(today)
  if (seenToday !== today) {
    // A new day: a view that showed today still does.
    setSeenToday(today)
    if (holds(view, date, seenToday)) setDate(today)
  }
  const start = periodStart(view, date, 0)

  // A new period starts at its top; in Week the day gone to is then brought into view.
  const [jump, setJump] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const headId = useId()
  const shownStart = useRef('')
  useLayoutEffect(() => {
    const el = list.current!
    const period = `${view} ${start}`
    if (shownStart.current !== period) el.closest('.m-scroll')!.scrollTop = 0
    shownStart.current = period
    if (view === 'week') el.querySelector(`[data-date="${date}"]`)?.scrollIntoView?.({ block: 'nearest' })
    // Not on `date`: a new day within the week leaves the scroll alone.
  }, [view, start, jump])
  const go = (to: ISODate) => {
    setDate(to)
    setJump((n) => n + 1)
  }
  const page = (dir: 1 | -1) => {
    const to = addDays(start, view === 'week' ? 7 * dir : dir)
    go(holds(view, to, today) ? today : to)
  }

  const title = periodTitle(view, start)
  const { days } = periodPlan(data, periodDates(view, start), null, today)
  // flushSync: the title field gets the focus within the tap; only then does iOS show the keyboard.
  const add = (day: ISODate) => flushSync(() => openSheet({ kind: 'item', date: day, onAdded: go }))
  return (
    <Screen
      title={<button type="button" className={`m-hit m-period${view === 'day' && date === today ? ' is-today' : ''}`} aria-label={`${title}, go to today`} onClick={() => go(today)}>{title}</button>}
      action={(
        <>
          <button type="button" className="m-hit m-icon" aria-label={`Previous ${view}`} onClick={() => page(-1)}><BackIcon /></button>
          <button type="button" className="m-hit m-icon" aria-label={`Next ${view}`} onClick={() => page(1)}><NextIcon /></button>
        </>
      )}
    >
      <div className="m-board-bar"><Segments label="Calendar view" options={VIEWS} value={view} onChange={onView} /></div>
      <div ref={list} className="m-agenda">
        {days.map((day) => {
          const p = dayParts(day.date)
          const name = `${p.weekday} ${p.day} ${p.month}`
          const entries = dayEntries(data, day, itemsOn(data, day.date))
          return (
            <section key={day.date} data-date={day.date} aria-label={name} aria-current={day.date === today ? 'date' : undefined}>
              {view === 'week' && (
                <div className="m-agenda-head">
                  <h2 id={`${headId}-${day.date}`}>{name}</h2>
                  <button type="button" className="m-hit m-icon" aria-label="Add item" aria-describedby={`${headId}-${day.date}`} onClick={() => add(day.date)}><PlusIcon /></button>
                </div>
              )}
              {entries.length > 0
                ? <ul role="list">{entries.map((e) => <EntryRow key={e.key} entry={e} date={day.date} />)}</ul>
                : view === 'day' && <p className="m-empty">Nothing planned</p>}
              {view === 'day' && <button type="button" className="m-hit m-agenda-add" onClick={() => add(day.date)}><PlusIcon />Add item</button>}
            </section>
          )
        })}
      </div>
    </Screen>
  )
}
