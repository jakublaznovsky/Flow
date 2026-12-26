import { dayPath, type Change, type Day, type FlowData, type ISODate } from './types'

/** Set a day's note (its file body). Empty note on a day without a file writes nothing. */
export function setDayNote(d: FlowData, date: ISODate, body: string): Change {
  const existing = d.days[date]
  if (!existing && body === '') return { data: d, changed: [] }
  if ((existing?.body ?? '') === body) return { data: d, changed: [] }
  const day: Day = existing
    ? { ...existing, body }
    : { date, planned: [], done: [], focus: [], body, extra: {} }
  return { data: { ...d, days: { ...d.days, [date]: day } }, changed: [dayPath(date)] }
}

/** What turned `from` into `to`: `text` in place of `from[start..end)`. */
function editOf(from: string[], to: string[]) {
  const shorter = Math.min(from.length, to.length)
  let start = 0
  while (start < shorter && from[start] === to[start]) start++
  let same = 0
  while (same < shorter - start && from[from.length - 1 - same] === to[to.length - 1 - same]) same++
  return { start, end: from.length - same, text: to.slice(start, to.length - same).join('') }
}

/** `a` then `b`, on lines of their own. */
const lines = (a: string, b: string) => (a && b && !a.endsWith('\n') && !b.startsWith('\n') ? `${a}\n${b}` : a + b)

/**
 * A note changed in two places since both held `base`: the change typed here (`mine`) made to what
 * the note is now (`theirs`). Where both changed the same place, both texts are kept, mine first.
 */
export function mergeNote(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine
  if (mine === base) return theirs
  const from = [...base] // whole characters: never half an emoji
  const a = editOf(from, [...mine])
  const b = editOf(from, [...theirs])
  const between = (start: number, end: number) => from.slice(start, end).join('')
  if (a.start === b.start && a.end === a.start && b.end === b.start) return between(0, a.start) + lines(a.text, b.text) + between(a.start, from.length)
  if (a.end <= b.start) return between(0, a.start) + a.text + between(a.end, b.start) + b.text + between(b.end, from.length)
  if (b.end <= a.start) return between(0, b.start) + b.text + between(b.end, a.start) + a.text + between(a.end, from.length)
  const start = Math.min(a.start, b.start)
  const end = Math.max(a.end, b.end)
  const whole = (e: typeof a) => between(start, e.start) + e.text + between(e.end, end)
  return between(0, start) + lines(whole(a), whole(b)) + between(end, from.length)
}
