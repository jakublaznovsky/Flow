import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * The one sync dialog (spec §8), same pattern as Sidebar's DeleteDialog: alertdialog, focus on
 * Cancel, Tab stays inside, Escape or a backdrop click cancels, keys never reach app shortcuts.
 * Shown only when joining a space new to this device over a folder that has data.
 */
export default function JoinDialog({ today, onConfirm, onCancel }: { today: string; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const cancelCb = useRef(onCancel)
  cancelCb.current = onCancel

  useEffect(() => {
    cancelRef.current?.focus()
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

  return createPortal(
    <div className="modal-backdrop" data-testid="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div
        ref={ref} className="modal" role="alertdialog" aria-modal="true"
        aria-labelledby="join-sync-title" aria-describedby="join-sync-text"
        onMouseDown={(e) => { if (!(e.target as Element).closest('button')) e.preventDefault() }}
      >
        <h2 id="join-sync-title">Join this sync space?</h2>
        <p id="join-sync-text">
          This folder's current files will be moved to before-sync-{today} inside your Flow folder, then the synced files
          will be downloaded.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn" ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button type="button" className="btn primary" onClick={onConfirm}>Join</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
