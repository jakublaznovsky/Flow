import type { ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable'

interface Props {
  keys: string[]
  /** Today's project-less done entries (Parking lot items done without a project). */
  loose?: LooseDone[]
  open: boolean
  onToggle: () => void
  children: ReactNode
}

/** A project-less done entry of today: `nth` tells apart entries that share a ref. */
export interface LooseDone { ref: string; nth: number; title: string; onReopen: () => void }

/**
 * A compact done card for a project-less entry: ticked checkbox, title, muted "No project" pill.
 * Not draggable (there is no task behind it); unticking puts it back in the Parking lot.
 */
function LooseDoneCard({ title, onReopen }: { title: string; onReopen: () => void }) {
  return (
    <li className="card is-done is-compact is-loose">
      <input type="checkbox" aria-label={`Done: ${title}`} checked onChange={onReopen} />
      <div className="card-body">
        <div className="card-head"><span className="card-title">{title}</span></div>
        <div className="card-meta"><span className="no-project-pill">No project</span></div>
      </div>
    </li>
  )
}

/**
 * Done as a bar under the board: "Done today (N)" with a toggle; when open, today's done cards in
 * one horizontally scrolling row (project-less entries after the task cards, not draggable). Open or
 * closed, the whole bar is the `done` drop target.
 */
export default function DoneBar({ keys, loose = [], open, onToggle, children }: Props) {
  const count = keys.length + loose.length
  const { setNodeRef, isOver } = useDroppable({ id: 'done' })
  return (
    <section
      ref={setNodeRef} aria-label="Done"
      className={`done-bar${open ? ' is-open' : ''}${isOver ? ' is-over' : ''}`}
    >
      <h2 className="done-bar-head">
        <button type="button" className="done-bar-toggle" aria-expanded={open} aria-controls={open ? 'done-bar-cards' : undefined} onClick={onToggle}>
          <svg className="done-bar-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 3l3 3-3 3" /></svg>
          Done today <span className="done-bar-count">({count})</span>
        </button>
      </h2>
      {open && (
        <SortableContext items={keys} strategy={horizontalListSortingStrategy}>
          <ul id="done-bar-cards" className="done-cards">
            {children}
            {loose.map((e) => <LooseDoneCard key={`loose-${e.ref}-${e.nth}`} title={e.title} onReopen={e.onReopen} />)}
            {count === 0 && <li className="done-empty">Tick a card or drop it here when it's done</li>}
          </ul>
        </SortableContext>
      )}
    </section>
  )
}
