import { useCallback, useEffect, useRef, useState } from 'react'
import { mergeNote, setDayNote } from '../../model/notes-day'
import type { ISODate } from '../../model/types'
import { keepDraft } from '../drafts'
import { useMobile } from './mobileContext'

const SAVE_MS = 1000

/**
 * What is typed since the field got the focus. Every save merges the whole of it anew: `from` →
 * `text` into `theirs`. Merging into the last save's result instead would add to it on every save.
 */
interface Typing {
  text: string
  /** The field's text and the note when they last went separate ways. */
  from: string
  theirs: string
  /** At the last save: the field's text, and the note it made. */
  saved: string
  stored: string
}
const startFrom = (note: string): Typing => ({ text: note, from: note, theirs: note, saved: note, stored: note })

/**
 * The note of `date` (mount it with that as its key: what is typed belongs to that day). Saved on
 * blur, 1 s after typing stops, when the app goes to the background and on unmount
 * (as a draft when the space takes no saves any more). While it has
 * the focus nothing replaces its text; a note changed elsewhere meanwhile is merged when saving.
 */
export function DayNote({ date }: { date: ISODate }) {
  const { flow, host, session, beforePause } = useMobile()
  const { apply } = flow
  const body = flow.data.days[date]?.body ?? ''
  /** The field's text while it has the focus; null: it shows the note. */
  const [draft, setDraft] = useState<string | null>(null)
  const typed = useRef<Typing | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const save = useCallback(() => {
    clearTimeout(timer.current)
    if (!typed.current) return
    const t = typed.current
    if (t.text === t.saved) return // nothing typed: the note may be another device's by now
    if (session.readOnly()) return keepDraft(host, 'note', { date, from: t.saved, text: t.text }) // the shell adds it later
    apply((d) => {
      const note = d.days[date]?.body ?? ''
      // Changed elsewhere since the last save: from here on, that note and the text saved then are merged.
      if (note !== t.stored) Object.assign(t, { from: t.saved, theirs: note })
      t.saved = t.text
      t.stored = mergeNote(t.from, t.text, t.theirs)
      return setDayNote(d, date, t.stored)
    })
  }, [apply, date, host, session])

  useEffect(() => {
    const off = beforePause(save)
    return () => { off(); save() }
  }, [beforePause, save])

  const change = (text: string) => {
    typed.current ??= startFrom(body)
    typed.current.text = text
    setDraft(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(save, SAVE_MS)
  }
  return (
    <textarea
      className="m-field m-note"
      aria-label="Today's note"
      placeholder="What happened today? Anything to remember."
      rows={4}
      value={draft ?? body}
      onFocus={() => { typed.current ??= startFrom(body); setDraft(typed.current.text) }}
      onChange={(e) => change(e.target.value)}
      onBlur={() => { save(); typed.current = null; setDraft(null) }}
    />
  )
}
