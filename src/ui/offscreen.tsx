import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { GRID_END, GRID_START, minutesToY, type TimeBlock } from '../model/timeblock'

/**
 * The blocks of one day that lie entirely outside the visible part of its grid, nearest the view in
 * each direction. `viewTop`/`viewBottom` are px from the grid's 00:00; a block that is even partly
 * visible counts as visible (above: it ends at or above `viewTop`; below: it starts at or below
 * `viewBottom`).
 */
export function hiddenBlocks(blocks: TimeBlock[], viewTop: number, viewBottom: number, pxPerHour: number): { above: TimeBlock | null; below: TimeBlock | null } {
  let above: TimeBlock | null = null
  let below: TimeBlock | null = null
  for (const b of blocks) {
    if (minutesToY(b.end, pxPerHour) <= viewTop) {
      if (!above || b.end > above.end) above = b
    } else if (minutesToY(b.start, pxPerHour) >= viewBottom) {
      if (!below || b.start < below.start) below = b
    }
  }
  return { above, below }
}

/** Top of `el` in the scroller's content (scroll-independent), from the offsetParent chain. */
function offsetIn(el: HTMLElement, scroller: HTMLElement): number {
  let y = 0
  let cur: HTMLElement | null = el
  while (cur && cur !== scroller) {
    y += cur.offsetTop
    const parent = cur.offsetParent as HTMLElement | null
    // The scroller is not on the chain (not positioned): fall back to layout boxes.
    if (parent && parent !== scroller && !scroller.contains(parent)) {
      return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    }
    cur = parent
  }
  return y
}

/**
 * The visible part of a day's grid, in px from its 00:00: below the sticky header/strip row, above
 * the scroller's bottom edge. `grid` is an element whose top is the grid's 00:00.
 */
function visibleWindow(scroller: HTMLElement, grid: HTMLElement): { top: number; bottom: number; gridTop: number; strip: number } {
  const gridTop = offsetIn(grid, scroller)
  const strip = grid.closest('.week-col')?.querySelector<HTMLElement>('.week-col-top')?.offsetHeight ?? 0
  return {
    top: scroller.scrollTop + strip - gridTop,
    bottom: scroller.scrollTop + scroller.clientHeight - gridTop,
    gridTop, strip,
  }
}

const same = (a: TimeBlock | null, b: TimeBlock | null) => a === b || (!!a && !!b && a.start === b.start && a.end === b.end)

const Arrow = ({ up }: { up: boolean }) => (
  <svg viewBox="0 0 12 12" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d={up ? 'M2.5 8l3.5-3.5 3.5 3.5' : 'M2.5 4l3.5 3.5 3.5-3.5'} />
  </svg>
)

interface HintsProps {
  scroller: RefObject<HTMLElement | null>
  /** This day's timed blocks (tasks and items). */
  blocks: TimeBlock[]
  /** Full weekday name, for the labels ("Thursday"). */
  weekday: string
  pxPerHour: number
}

/**
 * Up/down arrows for one day column (rendered inside its grid, which is their containing block):
 * shown while a block lies entirely above / below the visible grid, at the top edge of the visible
 * area (sticky below the strips) / at the scroller's bottom. A click scrolls the nearest such block
 * into view with an hour of context. Recomputed on scroll and on size changes of the scroller, the
 * column's strip (a growing strip moves every grid down) and the grid (once per frame), and when
 * the blocks change. No time text: the buttons have only aria-labels.
 */
export function OffscreenHints({ scroller, blocks, weekday, pxPerHour }: HintsProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ above: TimeBlock | null; below: TimeBlock | null; strip: number }>({ above: null, below: null, strip: 0 })
  const blocksRef = useRef(blocks)

  const measure = useCallback(() => {
    const el = scroller.current
    const grid = ref.current
    if (!el || !grid) return
    const w = visibleWindow(el, grid)
    const h = hiddenBlocks(blocksRef.current, w.top, w.bottom, pxPerHour)
    setState((s) => (same(s.above, h.above) && same(s.below, h.below) && s.strip === w.strip ? s : { ...h, strip: w.strip }))
  }, [scroller, pxPerHour])

  // Blocks are rebuilt on every render; compare their times so a re-render alone does not re-measure.
  const key = blocks.map((b) => `${b.start}-${b.end}`).join(',')
  useLayoutEffect(() => {
    blocksRef.current = blocks
    measure()
    // `key` stands for `blocks` (same times, same measurement).
  }, [measure, key])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let frame: number | null = null
    const schedule = () => {
      if (frame !== null) return
      frame = requestAnimationFrame(() => { frame = null; measure() })
    }
    el.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    if (ro) {
      ro.observe(el)
      const grid = ref.current?.closest<HTMLElement>('.cal-day')
      const strip = grid?.closest('.week-col')?.querySelector<HTMLElement>('.week-col-top')
      if (grid) ro.observe(grid)
      if (strip) ro.observe(strip)
    }
    return () => {
      el.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      ro?.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [scroller, measure])

  const reveal = (dir: 'up' | 'down') => {
    const el = scroller.current
    const grid = ref.current
    const b = dir === 'up' ? state.above : state.below
    if (!el || !grid || !b) return
    const w = visibleWindow(el, grid)
    el.scrollTop = dir === 'up'
      ? Math.max(0, w.gridTop - w.strip + minutesToY(Math.max(GRID_START, b.start - 60), pxPerHour))
      : Math.max(0, w.gridTop + minutesToY(Math.min(GRID_END, b.end + 60), pxPerHour) - el.clientHeight)
    measure()
  }

  // A press on an arrow is not a press on the grid (it would start a new item).
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return (
    <div ref={ref} className="cal-hints">
      {state.above && (
        <button
          type="button" className="cal-hint is-up" aria-label={`Earlier items on ${weekday}`}
          style={{ top: `${state.strip + 4}px` }} onPointerDown={stop} onClick={() => reveal('up')}
        >
          <Arrow up />
        </button>
      )}
      {state.below && (
        <button
          type="button" className="cal-hint is-down" aria-label={`Later items on ${weekday}`}
          onPointerDown={stop} onClick={() => reveal('down')}
        >
          <Arrow up={false} />
        </button>
      )}
    </div>
  )
}
