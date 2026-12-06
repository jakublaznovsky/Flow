import { describe, expect, it } from 'vitest'
import { hiddenBlocks } from './offscreen'

const H = 48
const b = (h1: number, h2: number) => ({ start: h1 * 60, end: h2 * 60 })
// The visible part of the grid: 08:00-16:00.
const hidden = (blocks: { start: number; end: number }[]) => hiddenBlocks(blocks, 8 * H, 16 * H, H)

describe('hiddenBlocks', () => {
  it('finds nothing in an empty day', () => {
    expect(hidden([])).toEqual({ above: null, below: null })
  })
  it('a block ending at or above the view top is hidden above', () => {
    expect(hidden([b(6, 7)])).toEqual({ above: b(6, 7), below: null })
    expect(hidden([b(7, 8)])).toEqual({ above: b(7, 8), below: null })
  })
  it('a partly visible block counts as visible', () => {
    expect(hidden([b(7.5, 8.25)])).toEqual({ above: null, below: null })
    expect(hidden([b(15.75, 16.5)])).toEqual({ above: null, below: null })
    expect(hidden([b(2, 23)])).toEqual({ above: null, below: null })
  })
  it('a block starting at or below the view bottom is hidden below', () => {
    expect(hidden([b(16, 17)])).toEqual({ above: null, below: b(16, 17) })
    expect(hidden([b(20, 21)])).toEqual({ above: null, below: b(20, 21) })
  })
  it('picks the hidden block nearest the view in each direction', () => {
    expect(hidden([b(2, 3), b(6, 7), b(10, 11), b(22, 23), b(17, 18)])).toEqual({ above: b(6, 7), below: b(17, 18) })
    expect(hidden([b(6, 7), b(2, 3)]).above).toEqual(b(6, 7))
  })
})
