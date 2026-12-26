import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { Project } from '../model/types'

/**
 * "Delete project?" — the one confirmation dialog in Flow (owner's exception to the no-pop-ups
 * rule, for this destructive action only). Focus starts on Cancel and stays inside; Escape and a
 * backdrop click cancel. `after`: what happens to the project then (default: its file moves to the deleted folder).
 */
export default function DeleteDialog({ project, after = 'Its file moves to the deleted folder inside your Flow folder, so it can be restored.', onConfirm, onCancel }: { project: Project; after?: string; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const cancelCb = useRef(onCancel)
  cancelCb.current = onCancel

  useEffect(() => {
    cancelRef.current?.focus()
    // Capture phase on window: runs before the app's shortcuts and any other key handler.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); cancelCb.current(); return }
      if (e.key !== 'Tab') return
      e.preventDefault()
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])]
      if (items.length === 0) return
      const i = items.indexOf(document.activeElement as HTMLElement)
      const next = i === -1 ? (e.shiftKey ? items.length - 1 : 0)
        : e.shiftKey ? (i === 0 ? items.length - 1 : i - 1) : (i === items.length - 1 ? 0 : i + 1)
      items[next].focus()
    }
    // Focus that lands outside the dialog comes back to Cancel.
    const onFocusIn = (e: FocusEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) cancelRef.current?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  const n = project.tasks.length
  return createPortal(
    <div className="modal-backdrop" data-testid="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div
        ref={ref} className="modal" role="alertdialog" aria-modal="true"
        aria-labelledby="delete-project-title" aria-describedby="delete-project-text"
        // Clicking the title or text must not move focus out of the dialog (to <body>).
        onMouseDown={(e) => { if (!(e.target as Element).closest('button')) e.preventDefault() }}
      >
        <h2 id="delete-project-title">Delete project?</h2>
        <p id="delete-project-text">
          Delete “{project.title}” and its {n} {n === 1 ? 'task' : 'tasks'}? {after}
        </p>
        <div className="modal-actions">
          <button type="button" className="btn" ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>Delete</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
