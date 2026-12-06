import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export type EdgeSide = -1 | 0 | 1

/** Width of the paging bands at the calendar area's left and right edges, in px. */
export const PAGE_BAND = 40
/** How long the pointer is held in a band before each page, in ms. */
export const PAGE_HOLD = 700

/**
 * Which paging band a pointer at `x` is in: -1 within `band` px of the area's left edge or beyond
 * it, 1 within `band` px of its right edge or beyond it, 0 in between. There is no outer bound: a
 * drag flung past the edge (into the view padding, the sidebar, or off the window) keeps paging.
 */
export function edgeSide(x: number, rect: { left: number; right: number }, band = PAGE_BAND): EdgeSide {
  if (x < rect.left + band) return -1
  if (x > rect.right - band) return 1
  return 0
}

/**
 * Edge-drag paging: while a drag is held in the left/right band of `area` (and within its height),
 * `onPage(-1 | 1)` fires after `hold` ms, then every `hold` ms while it stays there. Leaving the band
 * or `stop()` clears the timer. `update(x, y)` on every pointer move (it returns the band, so a
 * caller can hold its vertical edge scroll while paging); `side` drives the band highlight. Paging
 * only changes the shown period: the drag itself decides what its release applies.
 */
export function useEdgePaging({ area, onPage, hold = PAGE_HOLD }: {
  area: RefObject<HTMLElement | null>
  onPage: (dir: -1 | 1) => void
  hold?: number
}) {
  const [side, setSide] = useState<EdgeSide>(0)
  const sideRef = useRef<EdgeSide>(0)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const onPageRef = useRef(onPage)
  onPageRef.current = onPage

  const clear = useCallback(() => {
    if (timer.current !== null) clearInterval(timer.current)
    timer.current = null
  }, [])

  const enter = useCallback((s: EdgeSide) => {
    if (s === sideRef.current) return
    clear()
    sideRef.current = s
    setSide(s)
    if (s !== 0) timer.current = setInterval(() => onPageRef.current(s), hold)
  }, [clear, hold])

  const update = useCallback((x: number, y: number): EdgeSide => {
    const r = area.current?.getBoundingClientRect()
    const s = r && y >= r.top && y <= r.bottom ? edgeSide(x, r) : 0
    enter(s)
    return s
  }, [area, enter])

  const stop = useCallback(() => enter(0), [enter])

  useEffect(() => clear, [clear])
  return { update, stop, side }
}
