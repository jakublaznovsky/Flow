import type { ISODate } from '../model/types'
import { classify, parsePath } from '../storage/flowRepo'

/** A file sync covers: exactly the files `loadFlow` reads (projects, inbox, days, calendar, reviews, notes). */
export function isSyncedPath(path: string): boolean {
  return classify(path) !== null
}

/** Throws exactly when Flow's strict parser for `path` rejects `text` (and for a path sync does not cover). */
export function parseForPath(path: string, text: string, today: ISODate): void {
  if (parsePath(path, text, today) === null) throw new Error(`${path} is not a synced path`)
}
