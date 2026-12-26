import type { ColumnId } from '../model/board'

const COLUMN_IDS: readonly ColumnId[] = ['inbox', 'todo', 'today', 'tomorrow', 'done']

/** The four real board columns; the Done bar is hidden or shown on its own. */
export const BOARD_COLUMN_IDS: readonly ColumnId[] = COLUMN_IDS.filter((id) => id !== 'done')

/**
 * Stored `hiddenColumns`, cleaned: known ids only, and never all four columns (one always stays
 * visible; the Done bar does not count, so it can be hidden on its own).
 */
export function cleanHiddenColumns(v: unknown): ColumnId[] {
  if (!Array.isArray(v)) return []
  const hidden = COLUMN_IDS.filter((id) => v.includes(id))
  return BOARD_COLUMN_IDS.every((id) => hidden.includes(id)) ? hidden.filter((id) => !BOARD_COLUMN_IDS.includes(id)) : hidden
}
