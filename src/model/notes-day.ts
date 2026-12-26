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

/** For each part of `from`, where it is in `to` (their longest common sequence, the earliest one), or -1. */
function matches(from: string[], to: string[]): number[] {
  const found = from.map(() => -1)
  let i = 0
  for (; i < from.length && from[i] === to[i]; i++) found[i] = i
  // rest[k][l]: how many parts from[k..] and to[l..] have in common.
  const rest = Array.from({ length: from.length + 1 }, () => new Uint32Array(to.length + 1))
  for (let k = from.length - 1; k >= i; k--) {
    for (let l = to.length - 1; l >= i; l--) {
      rest[k][l] = from[k] === to[l] ? rest[k + 1][l + 1] + 1 : Math.max(rest[k + 1][l], rest[k][l + 1])
    }
  }
  for (let k = i, l = i; k < from.length && l < to.length;) {
    if (from[k] === to[l]) found[k++] = l++
    else if (rest[k + 1][l] >= rest[k][l + 1]) k++
    else l++
  }
  return found
}

type Merge = (base: string, mine: string, theirs: string) => string | null

/**
 * Three-way merge of texts split into `parts`: between the parts all three share, a change made on
 * one side is taken; where both sides changed, `both` decides (null: the merge as a whole is null).
 */
function mergeParts(parts: RegExp, both: Merge): Merge {
  return (base, mine, theirs) => {
    const [o, a, b] = [base, mine, theirs].map((text): string[] => text.match(parts) ?? [])
    const inA = matches(o, a)
    const inB = matches(o, b)
    let merged = ''
    let [i, j, k] = [0, 0, 0]
    for (let next = 0; next <= o.length; next++) {
      const end = next === o.length
      if (!end && (inA[next] < 0 || inB[next] < 0)) continue
      const was = o.slice(i, next).join('')
      const here = a.slice(j, end ? undefined : inA[next]).join('')
      const there = b.slice(k, end ? undefined : inB[next]).join('')
      const text = there === was || there === here ? here : here === was ? there : both(was, here, there)
      if (text === null) return null
      merged += text + (end ? '' : o[next])
      ;[i, j, k] = [next + 1, inA[next] + 1, inB[next] + 1]
    }
    return merged
  }
}

/** Both changed the same few words: merged only when they changed different letters, or one of them went on with a new line. */
const mergeLetters: Merge = (base, mine, theirs) => {
  const from = [...base] // whole characters: never half an emoji
  const edit = (text: string) => {
    const to = [...text]
    const shorter = Math.min(from.length, to.length)
    let start = 0
    while (start < shorter && from[start] === to[start]) start++
    let same = 0
    while (same < shorter - start && from[from.length - 1 - same] === to[to.length - 1 - same]) same++
    return { start, end: from.length - same, text: to.slice(start, to.length - same).join('') }
  }
  const [a, b] = [edit(mine), edit(theirs)]
  for (const [first, then] of [[a, b], [b, a]]) {
    if (first.end < then.start || (first.end === then.start && then.text.startsWith('\n'))) {
      return from.slice(0, first.start).join('') + first.text + from.slice(first.end, then.start).join('') + then.text + from.slice(then.end).join('')
    }
  }
  return null
}

const mergeWords = mergeParts(/\s|\S+/g, mergeLetters)

const mergeLines = mergeParts(/[^\n]*\n|[^\n]+/g, (base, mine, theirs) =>
  // The same words changed on both sides: both versions of these lines, mine first.
  mergeWords(base, mine, theirs) ?? (mine && theirs && !mine.endsWith('\n') ? `${mine}\n${theirs}` : mine + theirs))

/**
 * A note changed in two places since both held `base`: what was typed here (`base` → `mine`) added
 * to what the note is now (`theirs`). Lines both sides changed in the same place are kept twice, once
 * in each version. A field that keeps its own text after a save passes that text as the next `base`.
 */
export function mergeNote(base: string, mine: string, theirs: string): string {
  return mergeLines(base, mine, theirs)!
}
