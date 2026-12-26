import { useState } from 'react'
import { isISODate } from '../../model/dates'
import { planTask } from '../../model/schedule'
import type { ISODate } from '../../model/types'
import { BottomSheet } from './BottomSheet'
import { useMobile } from './mobileContext'
import { useSheetTask } from './useSheetTask'

/** Plan a task for a day, by the rules of the desktop's "Plan" menu (today or earlier = Today). */
export function ScheduleSheet({ taskRef }: { taskRef: string }) {
  const { flow, closeSheet } = useMobile()
  const { today } = flow
  const task = useSheetTask(taskRef)
  // A date field passes through other dates while it is set, so the date applies only on Set.
  const [date, setDate] = useState(task?.status === 'today' ? today : task?.scheduled ?? '')
  if (!task) return null
  const plan = (day: ISODate | null) => {
    closeSheet()
    flow.apply((d) => planTask(d, taskRef, day, today))
  }
  return (
    <BottomSheet title="Schedule" onClose={closeSheet}>
      <form className="m-form" onSubmit={(e) => { e.preventDefault(); if (isISODate(date)) plan(date) }}>
        <p className="m-muted m-clamp">{task.title}</p>
        <input type="date" className="m-field" max="9999-12-31" aria-label="Pick a date" value={date} onChange={(e) => setDate(e.target.value)} />
        <button type="submit" className="m-hit m-btn is-primary" disabled={!isISODate(date)}>Set</button>
        {task.scheduled !== undefined && <button type="button" className="m-hit m-btn" onClick={() => plan(null)}>Remove date</button>}
      </form>
    </BottomSheet>
  )
}
