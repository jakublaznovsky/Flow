import { useRef, type KeyboardEvent } from 'react'

/** A choice of a few, side by side: a radio group, also with the arrow keys. */
export function Segments<T extends string>({ label, options, value, onChange }: {
  label: string
  options: readonly { id: T; title: string }[]
  value: T
  onChange(id: T): void
}) {
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({})
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const i = options.findIndex((o) => o.id === value)
    const next = options[(i + step + options.length) % options.length].id
    onChange(next)
    refs.current[next]?.focus()
  }
  return (
    <div className="m-segments" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map(({ id, title }) => (
        <button
          key={id} ref={(el) => { refs.current[id] = el }} type="button" role="radio" className="m-hit"
          aria-checked={id === value} tabIndex={id === value ? 0 : -1} onClick={() => onChange(id)}
        >
          {title}
        </button>
      ))}
    </div>
  )
}
