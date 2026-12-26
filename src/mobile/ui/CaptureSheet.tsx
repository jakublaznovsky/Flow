import { useLayoutEffect, useRef, useState } from 'react'
import { addInboxItem } from '../../model/inbox'
import { addTask } from '../../model/tasks'
import { INBOX_PATH, projectPath } from '../../model/types'
import { useEnter } from '../../ui/useEnter'
import type { MobileHost } from '../host'
import { BottomSheet } from './BottomSheet'
import { ChevronIcon } from './icons'
import { useMobile } from './mobileContext'

/** Text of a sheet closed without saving, for the next time it opens. In memory only. */
const drafts = new WeakMap<MobileHost, string>()

/** Capture a thought: Enter puts it in the Parking lot; or it becomes a task in a project. */
export function CaptureSheet() {
  const { flow, host, closeSheet } = useMobile()
  const { data, today, lastProject } = flow
  const [text, setText] = useState(drafts.get(host) ?? '')
  const [chosen, setChosen] = useState<string | null>(null)
  const active = Object.values(data.projects).filter((p) => p.status === 'active')
  const project = active.find((p) => p.slug === chosen) ?? active.find((p) => p.slug === lastProject) ?? active[0]
  const blank = !text.trim()

  // As tall as its text (CSS `field-sizing` is too new for many phones), up to the CSS max-height.
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = field.current!
    const { scrollTop } = el
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
    el.scrollTop = scrollTop
  }, [text])

  // A kept draft is continued at its end.
  useLayoutEffect(() => { field.current!.setSelectionRange(text.length, text.length) }, [])

  const change = (value: string) => {
    drafts.set(host, value)
    setText(value)
  }
  /** Set by the first of two quick taps, which can both come before the sheet is gone. */
  const saved = useRef(false)
  /** Into the project `slug`, or the Parking lot. When its file cannot be written, the sheet stays open with the text. */
  const save = (slug: string | null) => {
    const line = text.replace(/\s*[\r\n]+\s*/g, ' ')
    if (saved.current) return
    flow.apply((d) => {
      if (d.skipped.includes(slug ? projectPath(slug) : INBOX_PATH)) return { data: d, changed: [] }
      const c = slug ? addTask(d, slug, line, 'todo', today) : addInboxItem(d, line, today)
      saved.current = c.changed.length > 0
      return c
    })
    if (!saved.current) return
    if (slug) flow.remember(slug)
    drafts.delete(host)
    closeSheet()
  }
  useEnter(field, () => save(null))
  return (
    <BottomSheet title="Capture" onClose={closeSheet}>
      <form className="m-form" onSubmit={(e) => { e.preventDefault(); save(null) }}>
        <textarea
          ref={field} className="m-field m-capture" aria-label="Capture a thought" placeholder="Capture a thought" rows={2}
          autoFocus autoComplete="off" enterKeyHint="done" value={text} onChange={(e) => change(e.target.value)}
        />
        <button type="submit" className="m-hit m-btn is-primary" disabled={blank}>Save to Parking lot</button>
        {project && (
          <div className="m-capture-task">
            <button type="button" className="m-hit m-btn" disabled={blank} onClick={() => save(project.slug)}>Add as task in {project.title}</button>
            {active.length > 1 && (
              <span className="m-hit m-icon m-choose">
                <ChevronIcon />
                <select aria-label="Project" value={project.slug} onChange={(e) => setChosen(e.target.value)}>
                  {active.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}
                </select>
              </span>
            )}
          </div>
        )}
      </form>
    </BottomSheet>
  )
}
