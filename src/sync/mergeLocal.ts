import type { ISODate } from '../model/types'
import { splitFrontmatter } from '../storage/frontmatter'
import { parseForPath } from './paths'
import type { Space } from './space'

/**
 * A local save (`text`, which parses) into the space: `setText(path, before, text)`. If the merged
 * twin then fails to parse (an invalid remote field the diff did not touch, §13.5), it is repaired
 * from the saved text's frontmatter and the merged body, so the other side's body edits survive;
 * only if that still fails is `text` taken whole. Throws when the space refuses the text.
 */
export function mergeLocal(space: Space, path: string, before: string | null, text: string, today: ISODate): void {
  space.setText(path, before, text)
  const merged = space.text(path)
  if (merged === null || parses(path, merged, today)) return
  const repaired = withBodyOf(text, merged)
  if (repaired !== null) space.setText(path, merged, repaired)
  const now = space.text(path)
  if (now !== null && !parses(path, now, today)) space.setText(path, now, text)
}

function parses(path: string, text: string, today: ISODate): boolean {
  try {
    parseForPath(path, text, today)
    return true
  } catch {
    return false
  }
}

/** `text` (which parses) with its body replaced by `other`'s body; null when `other` cannot be split. */
function withBodyOf(text: string, other: string): string | null {
  try {
    const own = splitFrontmatter(text).body
    return text.slice(0, text.length - own.length) + splitFrontmatter(other).body
  } catch {
    return null
  }
}
