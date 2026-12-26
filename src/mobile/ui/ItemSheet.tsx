import { useRef, useState } from 'react'
import { isISODate } from '../../model/dates'
import { GRID_END } from '../../model/timeblock'
import type { ISODate } from '../../model/types'
import { createItem } from '../../ui/calendarDrop'
import { useEnter } from '../../ui/useEnter'
import { BottomSheet } from './BottomSheet'
import { useMobile } from './mobileContext'

const HOUR = 60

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
  // From midnight to midnight is no time at all, not the whole day.
  return s === null || e === null || e <= s || (s === 0 && e === GRID_END) ? null : { start: s, end: e }
}

/** Add a calendar item, first offered on `date`; `onAdded` gets the day it was saved to. */
export function ItemSheet({ date: initial, onAdded }: { date: ISODate; onAdded(date: ISODate): void }) {
  const { flow, host, closeSheet } = useMobile()
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(initial)
  const [start, setStart] = useState(() => fieldValue(initial === flow.today ? Math.min(host.now().getHours() + 1, 23) * HOUR : 9 * HOUR))
  const [end, setEnd] = useState(() => fieldValue(minutes(start)! + HOUR))
  /** How long the item is when its start changes; null: the end was set to a time before the start, so it stays. */
  const [length, setLength] = useState<number | null>(HOUR)
  const time = block(start, end)
  const ready = title.trim() !== '' && isISODate(date) && time !== null

  const changeStart = (value: string) => {
    setStart(value)
    const s = minutes(value)
    if (s !== null && length !== null) setEnd(fieldValue(Math.min(s + length, GRID_END)))
  }
  const changeEnd = (value: string) => {
    setEnd(value)
    const b = block(start, value)
    setLength(b && b.end - b.start)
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
    closeSheet()
    onAdded(date)
  }
  const field = useRef<HTMLInputElement>(null)
  useEnter(field, save)
  return (
    <BottomSheet title="Add item" onClose={closeSheet}>
      <form className="m-form" onSubmit={(e) => { e.preventDefault(); save() }}>
        <label>Title<input ref={field} className="m-field" autoFocus autoComplete="off" enterKeyHint="done" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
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
