import { isLooseDone, type FlowData } from './types'

/** URL-safe slug: diacritics stripped, lowercase, non-alphanumerics collapsed to '-'. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'project'
}

/** Slug for a title that does not collide with any taken slug (appends -2, -3, ...). */
export function uniqueSlug(title: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  const base = slugify(title)
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

let suffixMaker: (() => string) | null = null

/** Make new ids carry a random suffix (`t8-k3f9`) so two devices never mint the same id; `null` = plain ids. */
export function configureIdSuffix(make: (() => string) | null): void {
  suffixMaker = make
}

/** 4 random chars of [0-9a-z]. */
export function randomIdSuffix(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return Array.from(bytes, (b) => '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36]).join('')
}

function nextNumericId(prefix: string, items: { id: string }[]): string {
  const pattern = new RegExp(`^${prefix}(\\d+)(?:-[0-9a-z]{4})?$`)
  let max = 0
  for (const { id } of items) {
    const m = pattern.exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}${max + 1}${suffixMaker ? `-${suffixMaker()}` : ''}`
}

export function nextTaskId(tasks: { id: string }[]): string {
  return nextNumericId('t', tasks)
}

/**
 * Next task id for a project, past every id it has ever used: current tasks plus any
 * `<slug>/tN` ref in the days' planned and done lists (so a deleted task's id is never reused).
 */
export function nextTaskIdFor(d: FlowData, slug: string): string {
  const used: { id: string }[] = [...(d.projects[slug]?.tasks ?? [])]
  const prefix = `${slug}/`
  for (const day of Object.values(d.days)) {
    // Project-less done entries (`inbox/<id>`) are never a project's task ids.
    for (const ref of [...day.planned, ...day.done.filter((e) => !isLooseDone(e)).map((e) => e.ref)]) {
      if (ref.startsWith(prefix)) used.push({ id: ref.slice(prefix.length) })
    }
  }
  return nextTaskId(used)
}

export function nextInboxId(items: { id: string }[]): string {
  return nextNumericId('i', items)
}

/**
 * Next Parking lot item id, past every id it has ever used: current items plus any `inbox/iN`
 * ref in the days' done lists (items done without a project), so a done item's id is never reused.
 */
export function nextInboxIdFor(d: FlowData): string {
  const used: { id: string }[] = [...d.inbox.items]
  for (const day of Object.values(d.days)) {
    for (const e of day.done) if (isLooseDone(e)) used.push({ id: e.ref.slice('inbox/'.length) })
  }
  return nextInboxId(used)
}

/** Next week-only calendar item id (`c1`, `c2`, …) past the given ones. */
export function nextCalendarItemId(items: { id: string }[]): string {
  return nextNumericId('c', items)
}

export const PROJECT_COLORS: string[] = [
  '#e5484d', '#f76b15', '#f5a524', '#30a46c',
  '#0091ff', '#8e4ec6', '#d6409f', '#12a594',
]

export function pickColor(usedCount: number): string {
  return PROJECT_COLORS[usedCount % PROJECT_COLORS.length]
}
