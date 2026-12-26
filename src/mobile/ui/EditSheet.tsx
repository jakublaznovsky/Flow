import { useState, type FormEvent } from 'react'
import { editTask, findTask } from '../../model/tasks'
import { BottomSheet } from './BottomSheet'
import { useMobile } from './mobileContext'

/**
 * Edit a task's title, and its first step when it has one. The fields are filled once, so a change
 * from another device never replaces what is typed; only a field changed here is saved.
 */
export function EditSheet({ taskRef }: { taskRef: string }) {
  const { flow, closeSheet } = useMobile()
  const task = findTask(flow.data, taskRef)?.task
  const [start] = useState(() => ({ title: task?.title ?? '', firstStep: task?.firstStep }))
  const [title, setTitle] = useState(start.title)
  const [firstStep, setFirstStep] = useState(start.firstStep)
  const save = (e: FormEvent) => {
    e.preventDefault()
    closeSheet()
    const patch = {
      ...(title !== start.title ? { title } : {}),
      ...(firstStep !== start.firstStep ? { firstStep } : {}),
    }
    if (Object.keys(patch).length > 0) flow.apply((d) => editTask(d, taskRef, patch, flow.today))
  }
  return (
    <BottomSheet title="Edit" onClose={closeSheet}>
      <form className="m-form" onSubmit={save}>
        <label>Title<input className="m-field" autoFocus autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        {firstStep !== undefined && (
          <label>First step<input className="m-field" autoComplete="off" value={firstStep} onChange={(e) => setFirstStep(e.target.value)} /></label>
        )}
        {/* Deleted on another device meanwhile: the text stays here, but there is no task to save it to. */}
        <button type="submit" className="m-hit m-btn is-primary" disabled={!task || !title.trim()}>Save</button>
      </form>
    </BottomSheet>
  )
}
