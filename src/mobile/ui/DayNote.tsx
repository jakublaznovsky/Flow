import { useCallback, useEffect, useRef, useState } from 'react'
import { mergeNote, setDayNote } from '../../model/notes-day'
import type { ISODate } from '../../model/types'
import { useMobile } from './mobileContext'

const SAVE_MS = 1000

/**
 * The note of `date` (mount it with that as its key: what is typed belongs to that day). Saved on
 * blur, 1 s after typing stops, when the app goes to the background and on unmount. While it has
 * the focus nothing replaces its text; a note changed elsewhere meanwhile is merged when saving.
 */
export function DayNote({ date }: { date: ISODate }) {
  const { flow, beforePause } = useMobile()
  const { apply } = flow
  const body = flow.data.days[date]?.body ?? ''
  /** The field's text while it has the focus; null: it shows the note. */
  const [draft, setDraft] = useState<string | null>(null)
  /** The same text for `save`, and the text its typing started from (or was last saved as). */
  const typed = useRef<{ from: string; text: string } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const save = useCallback(() => {
    clearTimeout(timer.current)
    if (!typed.current) return
    const { from, text } = typed.current
    if (text === from) return // nothing typed: the note may be another device's by now
    typed.current.from = text
    apply((d) => setDayNote(d, date, mergeNote(from, text, d.days[date]?.body ?? '')))
  }, [apply, date])

  useEffect(() => {
    const off = beforePause(save)
    return () => { off(); save() }
  }, [beforePause, save])

  const change = (text: string) => {
    typed.current = { from: typed.current?.from ?? body, text }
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
      onFocus={() => { typed.current ??= { from: body, text: body }; setDraft(typed.current.text) }}
      onChange={(e) => change(e.target.value)}
      onBlur={() => { save(); typed.current = null; setDraft(null) }}
    />
  )
}
