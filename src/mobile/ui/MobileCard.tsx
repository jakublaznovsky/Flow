import { useState, type CSSProperties, type FormEvent } from 'react'
import { taskColumn, type Card } from '../../model/board'
import { dayParts } from '../../model/dates'
import { moveToColumn } from '../../model/schedule'
import { addStep, toggleStep } from '../../model/steps'
import { findTask } from '../../model/tasks'
import type { Step } from '../../model/types'
import { MoreIcon } from './icons'
import { useMobile } from './mobileContext'

/** A round checkbox in a full touch target. */
export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange(): void }) {
  return (
    <label className="m-hit m-check">
      <input type="checkbox" aria-label={label} checked={checked} onChange={onChange} />
    </label>
  )
}

/** The checklist: tick a step, add one. */
function Steps({ taskRef, steps }: { taskRef: string; steps: Step[] }) {
  const { apply } = useMobile().flow
  const [text, setText] = useState('')
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    apply((d) => addStep(d, taskRef, text))
    setText('')
  }
  return (
    <div className="m-steps">
      {steps.length > 0 && (
        <ul role="list">
          {steps.map((s, i) => (
            <li key={i}>
              <label className="m-hit m-step">
                <input type="checkbox" checked={s.done} onChange={() => apply((d) => toggleStep(d, taskRef, i))} />
                <span>{s.text}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add}>
        <input className="m-hit m-add-step" aria-label="Add step" placeholder="Add step" enterKeyHint="done" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      </form>
    </div>
  )
}

/**
 * A task as a list item: checkbox, title, steps, project and the "⋯" menu. Done tasks are small
 * (no checklist), as in the desktop's Done bar.
 */
export function MobileCard({ card }: { card: Card }) {
  const { flow, openSheet } = useMobile()
  const { data, today, apply } = flow
  const task = findTask(data, card.key)?.task
  const column = task && taskColumn(task, today)
  const done = column === 'done'
  const steps = card.steps ?? []
  const ticked = steps.filter((s) => s.done).length
  // In Tomorrow the day is the column itself.
  const day = card.scheduled && column !== 'tomorrow' ? dayParts(card.scheduled) : undefined
  return (
    <li className={`m-card${done ? ' is-done' : ''}`} style={{ '--project': card.color ?? 'var(--border-strong)' } as CSSProperties}>
      <Check label={`Done: ${card.title}`} checked={done} onChange={() => apply((d) => moveToColumn(d, card.key, done ? 'today' : 'done', today))} />
      <div className="m-card-head">
        <span className="m-card-title">{card.title}</span>
        {steps.length > 0 && <span className="m-pill" role="img" aria-label={`${ticked} of ${steps.length} steps done`}>{ticked}/{steps.length}</span>}
      </div>
      <button type="button" className="m-hit m-icon" aria-label={`More actions for ${card.title}`} onClick={() => openSheet({ kind: 'menu', ref: card.key })}><MoreIcon /></button>
      <div className="m-card-body">
        {!done && <Steps taskRef={card.key} steps={steps} />}
        {(card.projectTitle || day) && (
          <div className="m-card-meta">
            {card.projectTitle && <span className="m-tag"><span>{card.projectTitle}</span></span>}
            {day && <span className="m-day-chip" role="img" aria-label={`Planned for ${day.weekday} ${day.day} ${day.month}`}>{day.weekday} {day.day}</span>}
          </div>
        )}
      </div>
    </li>
  )
}
