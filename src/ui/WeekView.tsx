import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext, DragOverlay, PointerSensor, useSensor, useSensors,
  type DragEndEvent, type DragMoveEvent, type DragStartEvent,
} from '@dnd-kit/core'
import type { Card as CardData } from '../model/board'
import { itemsOn, splitByTime } from '../model/calendar'
import { addDays, dayParts } from '../model/dates'
import {
  centreLabel, offsetForMonth, periodDates, periodStart, periodTitle, titleSizer, unitName, weekNumber,
  type CalendarView,
} from '../model/period'
import { periodPlan, type WeekDay } from '../model/schedule'
import { findTask } from '../model/tasks'
import { DEFAULT_SCROLL_MIN, GRID_START, minutesToY, parseTime, type TimeBlock } from '../model/timeblock'
import type { CalendarItem, ISODate } from '../model/types'
import { HOUR_PX, type BlockData } from './CalendarBlock'
import { dropDragged, stripDropBlock, weekdayName, type Dragged, type WeekTarget } from './calendarDrop'
import { OffscreenHints } from './offscreen'
import MonthPicker from './MonthPicker'
import MonthView, { MonthEntryFace } from './MonthView'
import { DayGrid, hitAt, minutesAt, TimeAxis, useGridGestures, type Gestures, type Over } from './TimeGrid'
import type { useFlow } from './useFlow'
import { useEdgeScroll } from './edgeScroll'
import { useEdgePaging } from './edgePage'
import WeekStrip, { CardFace, DoneFace, InTodayFace, WeekCard, type DragItem } from './WeekStrip'

type Flow = ReturnType<typeof useFlow>

/**
 * A dnd-kit drop in the calendar (a task: To do, Today or done, by `cardKey`; or a Month entry,
 * `drag`), applied once (`dropDragged`):
 * - a future day → planned for it (a done task is reopened first; a Today task leaves Today);
 * - today's column → straight to Today (a done task is reopened);
 * - a past day → done that day (`completeOn`; a task done elsewhere is re-dated);
 * - `unscheduled` → an undated To do task.
 * On a day's strip the task has no time; on its grid it gets the target's block. A Month cell
 * (`month`) acts as a strip, except that a task dropped on its own day keeps its time (no change).
 * A week-only item moves only to another day (keeping its time); elsewhere nothing changes.
 */
export function handleWeekDrop(
  args: { cardKey: string; drag?: undefined; target: WeekTarget } | { cardKey?: undefined; drag: Dragged; target: WeekTarget },
  ctx: { flow: Flow; today: ISODate; month?: boolean },
): void {
  const { flow, today, month } = ctx
  const drag: Dragged = args.drag ?? { kind: 'card', ref: args.cardKey }
  if (flow.data) flow.apply((d) => dropDragged(d, drag, args.target, today, { month }))
}

const VIEWS: readonly CalendarView[] = ['day', 'week', 'month']
const VIEW_LABEL: Record<CalendarView, string> = { day: 'Day', week: 'Week', month: 'Month' }

/**
 * The date a period is "about" when the view changes: today if the period shows it (for a month,
 * its own days, not the grid's spill-over), else the period's first date.
 */
function anchorOf(view: CalendarView, start: ISODate, today: ISODate): ISODate {
  const shows = view === 'month' ? today.slice(0, 7) === start.slice(0, 7) : periodDates(view, start).includes(today)
  return shows ? today : start
}

const Chevron = () => (
  <svg className="week-title-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5l3 3 3-3" /></svg>
)

/**
 * The period title as a button opening the month/year picker. The title and an invisible sizer (the
 * longest real title of this view) share one grid cell, so the arrows after it never move.
 */
function WeekTitle({ view, start, today, onChooseMonth }: {
  view: CalendarView; start: ISODate; today: ISODate; onChooseMonth: (first: ISODate) => void
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }
  return (
    <div className="week-title">
      <h2>
        <button
          ref={buttonRef} type="button" className="week-title-btn" aria-haspopup="dialog" aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="week-title-text">
            <span>{periodTitle(view, start)}<Chevron /></span>
            <span className="week-title-sizer" aria-hidden="true">{titleSizer(view)}<Chevron /></span>
          </span>
        </button>
      </h2>
      {open && (
        <MonthPicker
          // A week's month is the month of its Sunday: a week that contains the 1st of a month
          // counts as that month, so choosing a month highlights it next time.
          current={view === 'week' ? addDays(start, 6) : start} today={today} anchor={buttonRef} onClose={close}
          onChoose={(first) => { close(true); onChooseMonth(first) }}
        />
      )}
    </div>
  )
}

const ChevronLeft = () => (
  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4.5L6.5 10l5.5 5.5" /></svg>
)
const ChevronRight = () => (
  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4.5l5.5 5.5L8 15.5" /></svg>
)

/**
 * Day | Week | Month as a segmented radio group: one tab stop (the chosen view); Left/Right (and
 * Up/Down) move to the previous/next view and choose it.
 */
function ViewSwitch({ view, onView }: { view: CalendarView; onView: (v: CalendarView) => void }) {
  const refs = useRef<Partial<Record<CalendarView, HTMLButtonElement | null>>>({})
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length]
    onView(next)
    refs.current[next]?.focus()
  }
  return (
    <div className="view-switch" role="radiogroup" aria-label="Calendar view" onKeyDown={onKeyDown}>
      {VIEWS.map((v) => (
        <button
          key={v} ref={(el) => { refs.current[v] = el }} type="button" role="radio"
          aria-checked={v === view} tabIndex={v === view ? 0 : -1} onClick={() => onView(v)}
        >
          {VIEW_LABEL[v]}
        </button>
      ))}
    </div>
  )
}

/** Blocks for one day's grid: timed To do and Today tasks, and week-only items. */
function dayBlocks(cards: CardData[], items: CalendarItem[], date: ISODate): BlockData[] {
  const out: BlockData[] = []
  for (const c of splitByTime(cards).timed) out.push({ kind: 'task', id: c.key, title: c.title, color: c.color, date, block: c.block })
  for (const i of items) out.push({ kind: 'item', id: i.id, title: i.title, date, block: parseTime(i.time) })
  return out
}

interface DayProps {
  day: WeekDay
  today: ISODate
  items: CalendarItem[]
  movable: (ref: string, date: ISODate) => boolean
  over: Over
  g: Gestures
  incoming: { title: string; color?: string; block: TimeBlock } | null
  scroller: RefObject<HTMLElement | null>
}

/**
 * A day: header and untimed strip on top (they stay in view), its 00:00–24:00 grid below, with
 * arrows to blocks scrolled out of view.
 */
function DayColumn({ day, today, items, movable, over, g, incoming, scroller }: DayProps) {
  const past = day.date < today
  const isToday = day.date === today
  const p = dayParts(day.date)
  const scheduled = splitByTime(day.scheduled)
  const inToday = splitByTime(day.inToday)
  const stripOver = over?.kind === 'strip' && over.date === day.date
  const isOver = stripOver || (over?.kind === 'grid' && over.date === day.date)
  const blocks = dayBlocks([...day.scheduled, ...day.inToday], items, day.date)
  return (
    <section
      aria-label={`${p.weekday} ${p.day} ${p.month}`}
      aria-current={isToday ? 'date' : undefined}
      className={`week-col${isToday ? ' is-today' : ''}${past ? ' is-past' : ''}${isOver ? ' is-over' : ''}`}
    >
      <WeekStrip
        date={day.date} header={<header><h3>{p.weekday} {p.day}</h3></header>}
        scheduled={scheduled.untimed} inToday={inToday.untimed} done={day.done} movable={movable} pointerOver={stripOver}
      />
      <DayGrid date={day.date} g={g} incoming={incoming} blocks={blocks}>
        <OffscreenHints scroller={scroller} blocks={blocks.map((b) => b.block)} weekday={weekdayName(day.date)} pxPerHour={HOUR_PX} />
      </DayGrid>
    </section>
  )
}

/**
 * The Unscheduled drawer above the days: one horizontally scrolling row of compact cards. Its
 * header button opens and closes it; open or closed, it is the `unscheduled` drop target.
 */
function Tray({ cards, open, onToggle, over }: { cards: CardData[]; open: boolean; onToggle: () => void; over: boolean }) {
  return (
    <section aria-label="Unscheduled" data-drop="unscheduled" className={`week-tray${open ? ' is-open' : ''}${over ? ' is-over' : ''}`}>
      <h3 className="week-tray-head">
        <button type="button" className="week-tray-toggle" aria-expanded={open} aria-controls={open ? 'week-tray-cards' : undefined} onClick={onToggle}>
          <svg className="week-tray-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 3l3 3-3 3" /></svg>
          Unscheduled <span className="count">{cards.length}</span>
        </button>
      </h3>
      {open && (
        <ul id="week-tray-cards" className="week-tray-cards">
          {cards.map((c) => <WeekCard key={c.key} card={c} />)}
          {cards.length === 0 && <li className="week-tray-empty">Nothing waiting</li>}
        </ul>
      )}
    </section>
  )
}

interface Props {
  flow: Flow
  /** Day, Week or Month (local setting `calendarView`). */
  view?: CalendarView
  onView?: (v: CalendarView) => void
  /** Show the ISO week number after the title (local setting `showWeekNumber`). */
  showWeekNumber?: boolean
  /** Whether the Unscheduled drawer shows its cards (local setting `weekTrayOpen`). */
  trayOpen?: boolean
  onToggleTray?: () => void
  /**
   * Where the calendar header (title, ‹ centre ›, view switcher) goes: the shell's top bar, on the search box's
   * line. Without one (or before it mounts) the header renders at the top of the view.
   */
  headerSlot?: HTMLElement | null
  /** The clock (the grid opens scrolled to the current hour). */
  now?: () => Date
}

const sameOver = (a: Over, b: Over) => JSON.stringify(a) === JSON.stringify(b)

/** Where a strip/drawer card would land with the pointer at (x, y). */
function targetAt(x: number, y: number): Over {
  const hit = hitAt(x, y)
  if (hit?.kind === 'grid') return { kind: 'grid', date: hit.date, block: stripDropBlock(minutesAt(hit.date, y)) }
  return hit as Exclude<typeof hit, { kind: 'grid' }>
}

export default function WeekView({
  flow, view = 'week', onView, showWeekNumber = false, trayOpen = true, onToggleTray, headerSlot, now = () => new Date(),
}: Props) {
  const { data, today, filter } = flow
  // The shown period: `offset` views from the one containing today. When the view changes (switcher
  // or stored setting), the new period is the one holding the old period's anchor date.
  const [period, setPeriod] = useState<{ view: CalendarView; offset: number }>({ view, offset: 0 })
  let shown = period
  if (period.view !== view) {
    shown = { view, offset: offsetForMonth(view, today, anchorOf(period.view, periodStart(period.view, today, period.offset), today)) }
    setPeriod(shown)
  }
  const { offset } = shown
  /** Show `view` at the period containing `date` (Month "+N more" opens a day this way). */
  const goTo = (v: CalendarView, date: ISODate) => {
    setPeriod({ view: v, offset: offsetForMonth(v, today, date) })
    if (v !== view) onView?.(v)
  }
  /** Page `delta` periods forward (negative: back). */
  const page = (delta: number) => setPeriod((p) => ({ ...p, offset: p.offset + delta }))
  const chooseView = (v: CalendarView) => { if (v !== view) onView?.(v) }
  const [dragging, setDragging] = useState<DragItem | null>(null)
  // What the dnd-kit drag carries, kept from its start: paging can unmount the dragged entry's
  // column/cell, and dnd-kit then reports empty `active.data` (the drag itself goes on, and the
  // DragOverlay keeps its last measured rect).
  const dragged = useRef<DragItem | null>(null)
  const [dndOver, setDndOver] = useState<Over>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const scroller = useRef<HTMLDivElement>(null)
  // Edge-drag paging: holding a drag (dnd-kit or a block move) in the left/right band of the
  // calendar area (the drawer and the days or month below it) pages the period. It applies nothing.
  const area = useRef<HTMLDivElement>(null)
  const pager = useEdgePaging({ area, onPage: (dir) => page(dir) })
  const g = useGridGestures({ apply: flow.apply, today, scroller, pager })
  // The pointer during a dnd-kit drag, read from the pointer events themselves: dnd-kit's delta also
  // counts scrolling, which would put the drop off the pointer. dnd-kit's own auto-scroll is off (it
  // scrolled the grid while the pointer was nowhere near its edges); like a block drag, the grid
  // scrolls only in its edge bands (`useEdgeScroll`), also while the pointer is held still there.
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const edge = useEdgeScroll(scroller, () => {
    const p = pointer.current
    if (!p) return
    const next = targetAt(p.x, p.y)
    setDndOver((cur) => (sameOver(cur, next) ? cur : next))
  })
  const isDragging = dragging !== null
  useEffect(() => {
    if (!isDragging) return
    const onMove = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
      // In a paging band the period pages sideways; the vertical edge scroll waits meanwhile.
      if (pager.update(e.clientX, e.clientY)) edge.stop()
      else edge.update(e.clientX, e.clientY)
    }
    window.addEventListener('pointermove', onMove, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      edge.stop()
      pager.stop()
    }
  }, [isDragging, edge.update, edge.stop, pager.update, pager.stop])

  // After a page under a held drag, the pointer is over another period's day: hit-test it again
  // (the grid ghost / highlights follow, and the release lands there).
  const retrack = useRef(() => {})
  retrack.current = () => {
    g.retrack()
    const p = pointer.current
    if (!dragging || !p) return
    const next = targetAt(p.x, p.y)
    setDndOver((cur) => (sameOver(cur, next) ? cur : next))
  }
  useLayoutEffect(() => { retrack.current() }, [view, offset])

  // When the grid first appears (the view opens, or Month switches to Day/Week): the current hour
  // (one hour of context above it) in the current period, 07:00 otherwise. The strips stay on top
  // (sticky), so the hour lands just below them.
  const hasGrid = data !== null && view !== 'month'
  const nowRef = useRef(now)
  nowRef.current = now
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const t = nowRef.current()
    const thisPeriod = offset === 0
    const minute = thisPeriod ? Math.max(GRID_START, (t.getHours() - 1) * 60) : DEFAULT_SCROLL_MIN
    const firstGrid = el.querySelector<HTMLElement>('.cal-day')
    const top = el.querySelector<HTMLElement>('.week-col-top')
    const gridTop = firstGrid ? firstGrid.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0
    el.scrollTop = minute === GRID_START ? 0 : Math.max(0, gridTop - (top?.offsetHeight ?? 0) + minutesToY(minute, HOUR_PX))
    // Only when the grid appears: paging between periods, Day ↔ Week and data reloads keep the position.
  }, [hasGrid])

  if (!data) return null

  const start = periodStart(view, today, offset)
  const plan = periodPlan(data, periodDates(view, start), filter, today)
  // A done entry drags only while its task still exists in an active project and is done that day
  // (a stale snapshot, e.g. after an external edit, stays static).
  const movable = (ref: string, date: ISODate) => {
    const found = findTask(data, ref)
    return !!found && found.project.status === 'active' && found.task.status === 'done' && found.task.done === date
  }

  /** Where a dnd-kit drag (strip, drawer, done entry) is now: the pointer, hit-tested. */
  const dndTarget = (e: DragMoveEvent | DragEndEvent): Over => {
    const start = e.activatorEvent as PointerEvent
    if (typeof start?.clientX !== 'number') return null
    const { x, y } = pointer.current ?? { x: start.clientX + e.delta.x, y: start.clientY + e.delta.y }
    return targetAt(x, y)
  }
  const onDragStart = (e: DragStartEvent) => {
    pointer.current = null
    dragged.current = (e.active.data.current as DragItem | undefined) ?? null
    setDragging(dragged.current)
  }
  const onDragMove = (e: DragMoveEvent) => {
    const next = dndTarget(e)
    setDndOver((cur) => (sameOver(cur, next) ? cur : next))
  }
  const onDragEnd = (e: DragEndEvent) => {
    pager.stop()
    setDragging(null)
    setDndOver(null)
    const drag: Dragged = dragged.current ?? { kind: 'card', ref: String(e.active.id) }
    dragged.current = null
    const target = dndTarget(e)
    if (target) handleWeekDrop({ drag, target }, { flow, today, month: view === 'month' })
  }
  const onDragCancel = () => { pager.stop(); dragged.current = null; setDragging(null); setDndOver(null) }

  const over: Over = g.moving?.to ?? dndOver
  const incoming = (date: ISODate) => (dragging && dndOver?.kind === 'grid' && dndOver.date === date
    ? { title: dragging.title, color: dragging.color, block: dndOver.block } : null)

  const unit = unitName(view)
  const header = (
    <header className="week-head" role="group" aria-label="Calendar navigation">
      <WeekTitle
        view={view} start={start} today={today}
        // Day: the 1st; Week: the week containing it; Month: that month.
        onChooseMonth={(first) => goTo(view, first)}
      />
      {showWeekNumber && view !== 'month' && <span className="week-num">{`Week ${weekNumber(start)}`}</span>}
      <div className="week-nav">
        <button type="button" className="icon-btn" aria-label={`Previous ${unit}`} onClick={() => page(-1)}><ChevronLeft /></button>
        <button type="button" className="btn" onClick={() => goTo(view, today)}>{centreLabel(view)}</button>
        <button type="button" className="icon-btn" aria-label={`Next ${unit}`} onClick={() => page(1)}><ChevronRight /></button>
      </div>
      <ViewSwitch view={view} onView={chooseView} />
    </header>
  )

  return (
    <section className={`week-view is-${view}${g.gesture ? ' is-gesture' : ''}`} aria-label="Calendar">
      {headerSlot ? createPortal(header, headerSlot) : header}
      <DndContext sensors={sensors} autoScroll={false} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={onDragCancel}>
        <div className="week-board" ref={area}>
          <Tray cards={plan.unscheduled} open={trayOpen} onToggle={() => onToggleTray?.()} over={over?.kind === 'unscheduled'} />
          {view === 'month' ? (
            <MonthView
              days={plan.days} month={start} today={today} itemsOn={(date) => itemsOn(data, date)} movable={movable}
              showWeekNumber={showWeekNumber} onOpenDay={(date) => goTo('day', date)} over={over}
            />
          ) : (
            <div className="week-cal" ref={scroller} style={{ '--hour-px': `${HOUR_PX}px` } as CSSProperties}>
              <div className="week-cal-corner" aria-hidden="true" />
              <TimeAxis />
              {plan.days.map((day) => (
                <DayColumn
                  key={day.date} day={day} today={today} items={itemsOn(data, day.date)} movable={movable}
                  over={over} g={g} incoming={incoming(day.date)} scroller={scroller}
                />
              ))}
            </div>
          )}
          {pager.side !== 0 && <div className={`cal-edge ${pager.side < 0 ? 'is-prev' : 'is-next'}`} aria-hidden="true" />}
        </div>
        {/* Over a grid the drop ghost shows where it lands; the floating card would only cover it. */}
        <DragOverlay dropAnimation={null}>
          {view === 'month' && dragging && (
            <div className={`month-entry is-${dragging.kind === 'card' ? 'task' : dragging.kind} is-overlay`} style={{ '--project': dragging.color ?? 'var(--border-strong)' } as CSSProperties}>
              <MonthEntryFace kind={dragging.kind === 'card' ? 'task' : dragging.kind} title={dragging.title} />
            </div>
          )}
          {view !== 'month' && dndOver?.kind !== 'grid' && dragging?.kind === 'card' && (
            <div className="card week-card is-overlay" style={{ '--project': dragging.color ?? 'var(--border-strong)' } as CSSProperties}>
              <CardFace card={dragging} />
            </div>
          )}
          {view !== 'month' && dndOver?.kind !== 'grid' && dragging?.kind === 'today' && (
            <div className="week-in-today is-overlay" style={{ '--project': dragging.color ?? 'var(--border-strong)' } as CSSProperties}>
              <InTodayFace title={dragging.title} />
            </div>
          )}
          {view !== 'month' && dndOver?.kind !== 'grid' && dragging?.kind === 'done' && (
            <div className="week-done is-overlay is-done"><DoneFace title={dragging.title} /></div>
          )}
        </DragOverlay>
      </DndContext>
    </section>
  )
}
