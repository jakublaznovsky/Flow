import { useRef, useState } from 'react'
import { isISODate } from '../../model/dates'
import { GRID_END } from '../../model/timeblock'
import type { ISODate } from '../../model/types'
import { createItem } from '../../ui/calendarDrop'
import { useEnter } from '../../ui/useEnter'
import type { MobileHost } from '../host'
import { BottomSheet } from './BottomSheet'
import { useMobile } from './mobileContext'

const HOUR = 60

/** `length`: how long the item is when its start changes; null: the end was set to a time before the start, so it stays. */
interface Times { start: string; end: string; length: number | null }

/** An item closed without saving, for the next time the sheet opens; `times` only when they were changed. In memory only. */
const drafts = new WeakMap<MobileHost, { title: string; times?: Times }>()

/** Minutes of a time field's value; null while it is not filled. */
const minutes = (value: string): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(value)
  return m && Number(m[1]) * HOUR + Number(m[2])
}
/** A time field's value; midnight at the end of the day is 00:00 there. */
const fieldValue = (min: number) =>
  `${String(Math.floor(min / HOUR) % 24).padStart(2, '0')}:${String(min % HOUR).padStart(2, '0')}`

/** From `start` to `end`; an end of 00:00 is the end of the day. Null when a field is empty or the end is not after the start. */
function block(start: string, end: string) {
  const s = minutes(start)
  const e = minutes(end) === 0 ? GRID_END : minutes(end)
  return s === null || e === null || e <= s ? null : { start: s, end: e }
}

/** Add a calendar item, first offered on `date`; `onAdded` gets the day it was saved to. */
export function ItemSheet({ date: initial, onAdded }: { date: ISODate; onAdded(date: ISODate): void }) {
  const { flow, host, closeSheet } = useMobile()
  const [draft] = useState(() => drafts.get(host))
  const [title, setTitle] = useState(draft?.title ?? '')
  const [date, setDate] = useState(initial)
  const [times, setTimes] = useState<Times>(() => {
    if (draft?.times) return draft.times
    const from = initial === flow.today ? Math.min(host.now().getHours() + 1, 23) * HOUR : 9 * HOUR
    return { start: fieldValue(from), end: fieldValue(from + HOUR), length: HOUR }
  })
  const [changed, setChanged] = useState(draft?.times !== undefined)
  const { start, end, length } = times
  const time = block(start, end)
  const ready = title.trim() !== '' && isISODate(date) && time !== null

  const keep = (text: string, times?: Times) => {
    // Without a title nothing is worth keeping.
    if (text.trim()) drafts.set(host, { title: text, times })
    else drafts.delete(host)
  }
  const changeTitle = (text: string) => {
    setTitle(text)
    keep(text, changed ? times : undefined)
  }
  const changeTimes = (next: Times) => {
    setTimes(next)
    setChanged(true)
    keep(title, next)
  }
  const changeStart = (value: string) => {
    const s = minutes(value)
    changeTimes({ start: value, end: s !== null && length !== null ? fieldValue(Math.min(s + length, GRID_END)) : end, length })
  }
  const changeEnd = (value: string) => {
    const b = block(start, value)
    changeTimes({ start, end: value, length: b && b.end - b.start })
  }

  /** Set by the first of two quick taps, which can both come before the sheet is gone. */
  const saved = useRef(false)
  /** When the week's file cannot be written, the sheet stays open with the text. */
  const save = () => {
    if (!ready || saved.current) return
    flow.apply((d) => {
      const c = createItem(d, title, date, time)
      saved.current = c.changed.length > 0
      return c
    })
    if (!saved.current) return
    drafts.delete(host)
    closeSheet()
    onAdded(date)
  }
  const field = useRef<HTMLInputElement>(null)
  useEnter(field, save)
  return (
    <BottomSheet title="Add item" onClose={closeSheet}>
      <form className="m-form" onSubmit={(e) => { e.preventDefault(); save() }}>
        <label>Title<input ref={field} className="m-field" autoFocus autoComplete="off" enterKeyHint="done" value={title} onChange={(e) => changeTitle(e.target.value)} /></label>
        <label>Date<input type="date" className="m-field" max="9999-12-31" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <div className="m-times">
          <label>Start<input type="time" step={900} className="m-field" value={start} onChange={(e) => changeStart(e.target.value)} /></label>
          <label>End<input type="time" step={900} className="m-field" value={end} onChange={(e) => changeEnd(e.target.value)} /></label>
        </div>
        <button type="submit" className="m-hit m-btn is-primary" disabled={!ready}>Save</button>
      </form>
    </BottomSheet>
  )
}
