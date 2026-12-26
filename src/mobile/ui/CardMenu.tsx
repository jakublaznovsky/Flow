import { taskColumn, type ColumnId } from '../../model/board'
import { parkTask } from '../../model/inbox'
import { moveToColumn } from '../../model/schedule'
import { deleteTask } from '../../model/tasks'
import type { Change, FlowData } from '../../model/types'
import { BottomSheet } from './BottomSheet'
import { CheckIcon } from './icons'
import { useMobile } from './mobileContext'
import { useSheetTask } from './useSheetTask'

const MOVES: { to: Exclude<ColumnId, 'inbox'>; label: string }[] = [
  { to: 'today', label: 'Move to Today' },
  { to: 'tomorrow', label: 'Move to Tomorrow' },
  { to: 'todo', label: 'Move to To do' },
  { to: 'done', label: 'Move to Done' },
]

/** A task's "⋯" menu: every move and action, always the same eight; the column it is in is ticked and disabled. */
export function CardMenu({ taskRef }: { taskRef: string }) {
  const { flow, openSheet, closeSheet } = useMobile()
  const { today } = flow
  const task = useSheetTask(taskRef)
  if (!task) return null
  const column = taskColumn(task, today)
  const act = (change: (d: FlowData) => Change) => {
    closeSheet()
    flow.apply(change)
  }
  return (
    <BottomSheet title={task.title} onClose={closeSheet}>
      <div className="m-menu">
        {MOVES.map(({ to, label }) => (
          <button key={to} type="button" className="m-hit" disabled={to === column} aria-current={to === column || undefined} onClick={() => act((d) => moveToColumn(d, taskRef, to, today))}>
            {label}{to === column && <CheckIcon />}
          </button>
        ))}
        <button type="button" className="m-hit" onClick={() => openSheet({ kind: 'schedule', ref: taskRef })}>Schedule…</button>
        <button type="button" className="m-hit" onClick={() => act((d) => parkTask(d, taskRef, today))}>Park</button>
        <button type="button" className="m-hit" onClick={() => openSheet({ kind: 'edit', ref: taskRef })}>Edit</button>
        <button type="button" className="m-hit is-danger" onClick={() => act((d) => deleteTask(d, taskRef))}>Delete</button>
      </div>
    </BottomSheet>
  )
}
