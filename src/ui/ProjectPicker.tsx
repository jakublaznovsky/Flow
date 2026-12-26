import { useEffect, useId, useRef, useState } from 'react'
import type { PromoteTo } from '../model/inbox'
import { useEnter } from './useEnter'

interface Props {
  projects: { slug: string; title: string }[]
  onChoose: (slug: string) => void
  /** Create a project with this (non-blank) name and use it for the pending promotion. */
  onCreate: (title: string) => void
  onCancel: () => void
  /** Done drops only: a "No project" row after the projects (the item is done today without a project). */
  onNoProject?: () => void
  /** Phone only: a "Move to" choice above the list (the desktop knows the column from the drop). */
  targets?: { value: PromoteTo; label: string }[]
  /** The chosen one of `targets`. */
  target?: PromoteTo
  onTarget?: (value: PromoteTo) => void
}

const NEW_ID = 'pp-new-project'
const NONE_ID = 'pp-no-project'

/**
 * Listbox of active projects (then "No project" for a Done drop), ending with "+ New project":
 * choosing that swaps its row for a name input (Enter creates, Escape goes back to the list).
 * Escape anywhere else, or a pointer-down outside the picker, cancels (an outside click keeps it
 * open while the name input holds text).
 */
export default function ProjectPicker({ projects, onChoose, onCreate, onCancel, onNoProject, targets, target, onTarget }: Props) {
  const [index, setIndex] = useState(0)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const targetName = useId()
  const ref = useRef<HTMLUListElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // The projects, then "No project" (Done drops only), then "+ New project".
  const noneIndex = onNoProject ? projects.length : -1
  const count = projects.length + (onNoProject ? 1 : 0) + 1
  const newIndex = count - 1
  useEffect(() => { ref.current?.focus() }, [])

  // Latest values for the window/document listeners below (registered once).
  const live = useRef({ onCancel, naming, name })
  useEffect(() => { live.current = { onCancel, naming, name } })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Escape in the name input only returns to the list (its own handler).
      if (live.current.naming && e.target === inputRef.current) return
      // The picker owns Escape while open: no other handler or shortcut sees it.
      e.preventDefault()
      e.stopPropagation()
      live.current.onCancel()
    }
    const onPointer = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (target && (rootRef.current?.contains(target) || target.closest('.picker-wrap'))) return
      // Typed text is kept, as in the add forms.
      if (live.current.naming && live.current.name.trim()) return
      live.current.onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])

  const pick = (i: number) => {
    if (onNoProject && i === noneIndex) { onNoProject(); return }
    const p = projects[i]
    if (p) onChoose(p.slug)
    else if (i === newIndex) { setIndex(newIndex); setNaming(true) }
  }
  const backToList = () => {
    setNaming(false)
    setName('')
    setIndex(newIndex)
    ref.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, count - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(index) }
  }
  useEnter(inputRef, () => { if (name.trim()) onCreate(name.trim()) })
  const onNameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      backToList()
    }
  }

  const idAt = (i: number) => {
    if (i === noneIndex) return NONE_ID
    const p = projects[i]
    return p ? `pp-${p.slug}` : i === newIndex ? NEW_ID : undefined
  }
  const activeId = naming ? undefined : idAt(index)
  const row = (i: number) => ({
    role: 'option' as const,
    'aria-selected': !naming && i === index,
    onMouseEnter: () => { if (!naming) setIndex(i) },
  })
  return (
    <div className="project-picker" ref={rootRef}>
      {targets && (
        <div className="project-picker-targets" role="radiogroup" aria-label="Move to">
          {targets.map(({ value, label }) => (
            <label key={value}>
              {/* The rows change with the target ("No project"), so the highlight starts over. */}
              <input type="radio" name={targetName} checked={value === target} onChange={() => { setIndex(0); onTarget?.(value) }} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
      <ul
        ref={ref}
        className="project-picker-list"
        role="listbox"
        aria-label="Choose a project"
        tabIndex={0}
        aria-activedescendant={activeId}
        onKeyDown={onKeyDown}
      >
        {projects.map((p, i) => (
          <li key={p.slug} id={`pp-${p.slug}`} {...row(i)}
            className={!naming && i === index ? 'active' : undefined} onClick={() => onChoose(p.slug)}>
            {p.title}
          </li>
        ))}
        {onNoProject && (
          <li id={NONE_ID} {...row(noneIndex)} className={`project-picker-none${!naming && index === noneIndex ? ' active' : ''}`}
            onClick={onNoProject}>
            No project
          </li>
        )}
        {!naming && (
          <li id={NEW_ID} {...row(newIndex)} className={`project-picker-add${index === newIndex ? ' active' : ''}`}
            onClick={() => pick(newIndex)}>
            + New project
          </li>
        )}
      </ul>
      {/* Outside the listbox (which may only own options), in place of the "+ New project" row. */}
      {naming && (
        <div className="project-picker-new">
          <input
            ref={inputRef}
            type="text"
            aria-label="New project name"
            placeholder="New project name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={onNameKeyDown}
          />
        </div>
      )}
    </div>
  )
}
