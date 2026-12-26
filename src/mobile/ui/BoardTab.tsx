import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { boardColumns, type ColumnId } from '../../model/board'
import { logIssue } from '../../storage/flowRepo'
import { cleanHiddenColumns } from '../../ui/hiddenColumns'
import { MobileCard } from './MobileCard'
import { useMobile, type MobileCtx } from './mobileContext'
import { Screen } from './Screen'

type Column = 'todo' | 'today' | 'tomorrow'
const COLUMNS: { id: Column; title: string }[] = [
  { id: 'todo', title: 'To do' },
  { id: 'today', title: 'Today' },
  { id: 'tomorrow', title: 'Tomorrow' },
]
const SWIPE_MIN = 60
/** Where a swipe may not start: it belongs to the control. */
const OWN_GESTURE = 'input:not([type=checkbox]), textarea, select'

/** The column last shown, per session: the tab remembers it while the app runs, nothing is stored. */
const chosen = new WeakMap<MobileCtx['session'], Column>()

/** The hidden columns, read once per session (null until known); a failed read shows all and logs one line. */
const hiddenOf = new WeakMap<MobileCtx['session'], readonly ColumnId[]>()

/** Columns not turned off in the local setting `hiddenColumns`; all three if that would leave none. Null until the setting is read. */
function useShownColumns() {
  const { settings, session, host } = useMobile()
  const [hidden, setHidden] = useState<readonly ColumnId[] | undefined>(hiddenOf.get(session))
  useEffect(() => {
    if (hiddenOf.has(session)) return
    let gone = false
    settings.get<unknown>('hiddenColumns').then(cleanHiddenColumns, (e) => {
      void logIssue(host.deps.local, 'hiddenColumns', `could not be read: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }).then((v) => {
      hiddenOf.set(session, v)
      if (!gone) setHidden(v)
    })
    return () => { gone = true }
  }, [settings, session, host])
  if (!hidden) return null
  const shown = COLUMNS.filter(({ id }) => !hidden.includes(id))
  return shown.length > 0 ? shown : COLUMNS
}

/** The board, one column at a time; a horizontal swipe changes the column, the cards never move. */
export function BoardTab() {
  const shown = useShownColumns()
  return shown ? <Board shown={shown} /> : <Screen title="Board" />
}

function Board({ shown }: { shown: typeof COLUMNS }) {
  const { flow, session } = useMobile()
  const { data, today, order, filter, setFilter } = flow
  const [picked, setPicked] = useState<Column>(chosen.get(session) ?? 'todo')
  const column = shown.some((c) => c.id === picked) ? picked : shown[0].id
  const body = useRef<HTMLDivElement>(null)
  const choose = (id: Column) => {
    chosen.set(session, id)
    setPicked(id)
    const scroller = body.current?.closest('.m-scroll')
    if (scroller) scroller.scrollTop = 0
  }
  const refs = useRef<Partial<Record<Column, HTMLButtonElement | null>>>({})

  const projects = Object.values(data.projects).filter((p) => p.status === 'active')
  const filterGone = filter !== null && !projects.some((p) => p.slug === filter)
  useEffect(() => { if (filterGone) setFilter(null) }, [filterGone, setFilter])
  const cards = boardColumns(data, today, filterGone ? null : filter, order)[column]

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const i = shown.findIndex((c) => c.id === column)
    const next = shown[(i + step + shown.length) % shown.length].id
    choose(next)
    refs.current[next]?.focus()
  }

  // A swipe is decided on pointerup, from where the one primary pointer began.
  const start = useRef<{ id: number; x: number; y: number; ex: number; ey: number } | null>(null)
  const swiped = useRef(false)
  const down = (e: PointerEvent) => {
    start.current = null
    swiped.current = false
    const typing = document.activeElement
    if ((typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement) && typing.value !== '' && body.current?.contains(typing)) return
    if (!e.isPrimary || (e.target as Element).closest(OWN_GESTURE)) return
    start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, ex: e.clientX, ey: e.clientY }
  }
  const move = (e: PointerEvent) => {
    const s = start.current
    if (s && s.id === e.pointerId) { s.ex = e.clientX; s.ey = e.clientY }
  }
  const up = (e: PointerEvent) => {
    const s = start.current
    start.current = null
    if (!s || s.id !== e.pointerId) return
    const dx = s.ex - s.x
    const dy = s.ey - s.y
    if (Math.abs(dx) <= SWIPE_MIN || Math.abs(dx) <= 2 * Math.abs(dy)) return
    // The click that follows a swipe must not tick or open anything.
    swiped.current = true
    setTimeout(() => { swiped.current = false }, 100)
    const next = shown[shown.findIndex((c) => c.id === column) + (dx < 0 ? 1 : -1)]
    if (next) choose(next.id)
  }
  const clickCapture = (e: MouseEvent) => {
    if (!swiped.current) return
    swiped.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <Screen title="Board">
      <div className="m-board-bar">
        <div className="m-segments" role="radiogroup" aria-label="Column" onKeyDown={onKeyDown}>
          {shown.map(({ id, title }) => (
            <button
              key={id} ref={(el) => { refs.current[id] = el }} type="button" role="radio" className="m-hit"
              aria-checked={id === column} tabIndex={id === column ? 0 : -1} onClick={() => choose(id)}
            >
              {title}
            </button>
          ))}
        </div>
        <div className="m-chips" role="group" aria-label="Project filter">
          <button type="button" className="m-hit" aria-pressed={filter === null || filterGone} onClick={() => setFilter(null)}>All projects</button>
          {projects.map((p) => (
            <button key={p.slug} type="button" className="m-hit" aria-pressed={filter === p.slug} onClick={() => setFilter(p.slug)}>{p.title}</button>
          ))}
        </div>
      </div>
      <div
        ref={body} className="m-board-cols" onPointerDown={down} onPointerMove={move} onPointerUp={up}
        onPointerCancel={() => { start.current = null }} onClickCapture={clickCapture}
      >
        {cards.length > 0
          ? <ul role="list" className="m-cards">{cards.map((c) => <MobileCard key={c.key} card={c} />)}</ul>
          : <p className="m-empty">Nothing here.</p>}
      </div>
    </Screen>
  )
}
