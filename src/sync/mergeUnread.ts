import { randomIdSuffix } from '../model/ids'
import { joinFrontmatter, splitFrontmatter } from '../storage/frontmatter'
import type { Space } from './space'

/**
 * A local save (`base` → `text`) of a file this device could not read: the live twin does not parse
 * and no version of it ever did here, so the app made its version without knowing the content. Only
 * the app's own changes go in (no §13.5 repair, which would replace the frontmatter).
 *
 * The app may have given its items ids the unread file already uses. Those get a fresh id in the
 * twin, or the diff would edit the other item. `renamed` (app id → twin id) is kept by the caller
 * for as long as the file stays unread, so later saves reach the same items. Throws when the space
 * refuses the text.
 */
export function mergeUnread(space: Space, path: string, base: string, text: string, renamed: Map<string, string>): void {
  const taken = idsIn(space.text(path) ?? '')
  const own = idsIn(base)
  for (const id of idsIn(text)) {
    if (own.has(id) || renamed.has(id) || !taken.has(id)) continue
    let fresh = id
    while (taken.has(fresh)) fresh = `${id.replace(/-[0-9a-z]{4}$/, '')}-${randomIdSuffix()}`
    renamed.set(id, fresh)
  }
  space.setText(path, withIds(base, renamed), withIds(text, renamed))
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The ids of the items in the file's top-level lists (Parking lot and calendar items, tasks). */
function idsIn(text: string): Set<string> {
  const lists = Object.values(splitFrontmatter(text).data).filter(Array.isArray) as unknown[][]
  return new Set(lists.flat().flatMap((x) => (isObj(x) && typeof x.id === 'string' ? [x.id] : [])))
}

function withIds(text: string, renamed: Map<string, string>): string {
  if (![...idsIn(text)].some((id) => renamed.has(id))) return text
  const { data, body } = splitFrontmatter(text)
  const rename = (x: unknown) => (isObj(x) && typeof x.id === 'string' ? { ...x, id: renamed.get(x.id) ?? x.id } : x)
  return joinFrontmatter(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Array.isArray(v) ? v.map(rename) : v])), body)
}
