import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { edgeSide, useEdgePaging } from './edgePage'

const rect = { left: 100, right: 900, top: 50, bottom: 650 }

describe('edgeSide', () => {
  it('is -1 within 40 px of the left edge, 1 within 40 px of the right edge, 0 elsewhere', () => {
    expect(edgeSide(rect.left + 39, rect)).toBe(-1)
    expect(edgeSide(rect.left, rect)).toBe(-1)
    expect(edgeSide(rect.left + 40, rect)).toBe(0)
    expect(edgeSide(500, rect)).toBe(0)
    expect(edgeSide(rect.right - 40, rect)).toBe(0)
    expect(edgeSide(rect.right - 39, rect)).toBe(1)
    expect(edgeSide(rect.right, rect)).toBe(1)
  })

  it('keeps paging past the edge (an overshoot into the sidebar or off the window) and honours a custom band', () => {
    expect(edgeSide(rect.right + 30, rect)).toBe(1)
    expect(edgeSide(rect.left - 100, rect)).toBe(-1)
    expect(edgeSide(rect.left + 15, rect, 16)).toBe(-1)
    expect(edgeSide(rect.left + 16, rect, 16)).toBe(0)
  })
})

describe('useEdgePaging', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** By default the drag starts in the area's middle (which arms the pager), as most real drags do. */
  const setup = ({ startX = 500 }: { startX?: number } = {}) => {
    const onPage = vi.fn()
    const area = { current: { getBoundingClientRect: () => rect } as unknown as HTMLElement }
    const hook = renderHook(() => useEdgePaging({ area, onPage }))
    const update = (x: number, y = 300) => act(() => { hook.result.current.update(x, y) })
    const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
    update(startX)
    return { onPage, hook, update, wait }
  }

  it('a drag that starts in the band does not page; it pages only after leaving the band and holding 700 ms back in it', () => {
    const { onPage, hook, update, wait } = setup({ startX: rect.left + 10 })
    expect(hook.result.current.side).toBe(0)
    update(rect.left + 20) // moving within the band (e.g. vertically in a Monday cell)
    wait(3000)
    expect(onPage).not.toHaveBeenCalled()
    expect(hook.result.current.side).toBe(0)
    update(rect.left + 60) // out of the band: armed
    update(rect.left + 10)
    expect(hook.result.current.side).toBe(-1)
    wait(699)
    expect(onPage).not.toHaveBeenCalled()
    wait(1)
    expect(onPage).toHaveBeenCalledTimes(1)
    expect(onPage).toHaveBeenLastCalledWith(-1)
  })

  it('a drag that starts in the band and is flung past the edge still does not page', () => {
    const { onPage, hook, update, wait } = setup({ startX: rect.right - 5 })
    update(rect.right + 50)
    wait(2000)
    expect(hook.result.current.side).toBe(0)
    expect(onPage).not.toHaveBeenCalled()
  })

  it('the middle above or below the area does not arm the pager', () => {
    const { onPage, update, wait } = setup({ startX: rect.right - 5 })
    update(500, rect.top - 10)
    update(rect.right - 5)
    wait(2000)
    expect(onPage).not.toHaveBeenCalled()
  })

  it('stop() disarms the pager: the next drag starting in the band does not page', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10)
    act(() => { hook.result.current.stop() })
    update(rect.right - 10) // next drag starts in the band
    expect(hook.result.current.side).toBe(0)
    wait(2000)
    expect(onPage).not.toHaveBeenCalled()
    update(500)
    update(rect.right - 10)
    wait(700)
    expect(onPage).toHaveBeenCalledTimes(1)
  })

  it('pages after holding 700 ms in the right band, then every 700 ms', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10)
    expect(hook.result.current.side).toBe(1)
    wait(699)
    expect(onPage).not.toHaveBeenCalled()
    wait(1)
    expect(onPage).toHaveBeenCalledTimes(1)
    expect(onPage).toHaveBeenLastCalledWith(1)
    wait(700)
    expect(onPage).toHaveBeenCalledTimes(2)
  })

  it('moving within the band keeps the timer; the left band pages back', () => {
    const { onPage, update, wait } = setup()
    update(rect.left + 5)
    wait(400)
    update(rect.left + 30)
    wait(300)
    expect(onPage).toHaveBeenCalledTimes(1)
    expect(onPage).toHaveBeenLastCalledWith(-1)
  })

  it('leaving the band at 500 ms cancels; re-entering restarts the 700 ms', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10)
    wait(500)
    update(500)
    expect(hook.result.current.side).toBe(0)
    wait(1000)
    expect(onPage).not.toHaveBeenCalled()
    update(rect.right - 10)
    wait(699)
    expect(onPage).not.toHaveBeenCalled()
    wait(1)
    expect(onPage).toHaveBeenCalledTimes(1)
  })

  it('ignores a pointer above or below the area', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10, rect.top - 1)
    expect(hook.result.current.side).toBe(0)
    wait(2000)
    expect(onPage).not.toHaveBeenCalled()
  })

  it('stop() clears the timer and the band', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10)
    wait(300)
    act(() => { hook.result.current.stop() })
    expect(hook.result.current.side).toBe(0)
    wait(2000)
    expect(onPage).not.toHaveBeenCalled()
  })

  it('clears the timer on unmount', () => {
    const { onPage, hook, update, wait } = setup()
    update(rect.right - 10)
    hook.unmount()
    wait(2000)
    expect(onPage).not.toHaveBeenCalled()
  })
})
