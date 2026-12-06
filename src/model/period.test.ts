import { describe, expect, it } from 'vitest'
import {
  centreLabel, monthCell, monthGridDates, offsetForMonth, periodDates, periodStart, periodTitle, titleSizer, unitName,
  weekNumber, type CalendarView, type MonthEntry,
} from './period'
import { addDays } from './dates'
import type { Card } from './board'
import type { WeekDay } from './schedule'
import type { CalendarItem } from './types'

const TODAY = '2026-12-06' // Sunday

describe('periodStart', () => {
  it('day: today + offset', () => {
    expect(periodStart('day', TODAY, -1)).toBe('2026-12-05')
    expect(periodStart('day', TODAY, 0)).toBe(TODAY)
    expect(periodStart('day', TODAY, 1)).toBe('2026-12-07')
  })
  it('week: Monday + 7 * offset', () => {
    expect(periodStart('week', TODAY, -1)).toBe('2026-11-23')
    expect(periodStart('week', TODAY, 0)).toBe('2026-11-30')
    expect(periodStart('week', TODAY, 1)).toBe('2026-12-07')
  })
  it('month: 1st of the month', () => {
    expect(periodStart('month', TODAY, -1)).toBe('2026-11-01')
    expect(periodStart('month', TODAY, 0)).toBe('2026-12-01')
    expect(periodStart('month', TODAY, 1)).toBe('2027-01-01')
  })
})

describe('periodDates / monthGridDates', () => {
  it('day is one date, week seven, month 42', () => {
    expect(periodDates('day', TODAY)).toEqual([TODAY])
    expect(periodDates('week', '2026-11-30')).toHaveLength(7)
    expect(periodDates('month', '2026-12-01')).toHaveLength(42)
  })
  it('month grid starts on the Monday on or before the 1st', () => {
    const g = monthGridDates('2026-11-01')
    expect(g).toHaveLength(42)
    expect(g[0]).toBe('2026-10-26')
    expect(monthGridDates('2027-02-01')[0]).toBe('2027-02-01')
    expect(monthGridDates('2027-01-01')[0]).toBe('2026-12-28')
  })
})

describe('titles', () => {
  it('formats each view', () => {
    expect(periodTitle('day', '2026-12-07')).toBe('Monday 7 Dec 2026')
    expect(periodTitle('month', '2026-12-01')).toBe('December 2026')
    expect(periodTitle('week', '2026-12-28')).toBe('Week of 28 Dec 2026 – 3 Jan 2027')
    expect(periodTitle('week', '2026-12-07')).toBe('Week of 7 Dec – 13 Dec 2026')
  })
  it('sizer is at least as long as every real title in 2026-2027', () => {
    const views: CalendarView[] = ['day', 'week', 'month']
    for (const view of views) {
      let max = 0
      for (let i = 0; i < 730; i++) {
        const date = addDays('2026-01-01', i)
        const start = view === 'month' ? `${date.slice(0, 8)}01` : date
        max = Math.max(max, periodTitle(view, start).length)
      }
      expect(titleSizer(view).length).toBeGreaterThanOrEqual(max)
    }
  })
  it('sizer is at least as wide as every real title in a proportional font (Helvetica widths, tabular digits)', () => {
    // Per-character advance widths (1/1000 em) of Helvetica; digits are tabular (all 556).
    const W: Record<string, number> = {
      A: 667, D: 722, F: 611, J: 500, M: 833, N: 722, O: 778, S: 667, T: 611, W: 944,
      a: 556, b: 556, c: 500, d: 556, e: 556, g: 556, h: 556, i: 222, k: 500, l: 222, m: 833,
      n: 556, o: 556, p: 556, r: 333, s: 500, t: 278, u: 556, v: 500, y: 500, f: 278,
      ' ': 278, '–': 556,
    }
    const width = (text: string) => [...text].reduce((sum, ch) => {
      if (/\d/.test(ch)) return sum + 556
      expect(W[ch], `width of ${JSON.stringify(ch)}`).toBeDefined()
      return sum + W[ch]
    }, 0)
    const views: CalendarView[] = ['day', 'week', 'month']
    for (const view of views) {
      let widest = ''
      for (let i = 0; i < 730; i++) {
        const date = addDays('2026-01-01', i)
        const start = view === 'month' ? `${date.slice(0, 8)}01` : date
        const t = periodTitle(view, start)
        if (width(t) > width(widest)) widest = t
      }
      expect(width(titleSizer(view)), `${view}: "${widest}"`).toBeGreaterThanOrEqual(width(widest))
    }
    // The case from review: a May Wednesday is wider than the old September-based day sizer.
    expect(width(titleSizer('day'))).toBeGreaterThanOrEqual(width('Wednesday 27 May 2026'))
  })
  it('labels', () => {
    expect(centreLabel('day')).toBe('Today')
    expect(centreLabel('week')).toBe('This week')
    expect(centreLabel('month')).toBe('This month')
    expect(unitName('month')).toBe('month')
  })
})

describe('weekNumber / offsetForMonth', () => {
  it('ISO week numbers at year edges', () => {
    expect(weekNumber('2026-12-28')).toBe(53)
    expect(weekNumber('2027-01-03')).toBe(53)
    expect(weekNumber('2027-01-04')).toBe(1)
  })
  it('offsets', () => {
    expect(offsetForMonth('month', TODAY, '2027-03-01')).toBe(3)
    expect(offsetForMonth('week', TODAY, '2027-01-01')).toBe(4)
    expect(offsetForMonth('day', TODAY, '2026-12-01')).toBe(-5)
  })
})

describe('monthCell', () => {
  const card = (key: string, title: string, time?: string): Card =>
    ({ key, kind: 'task', title, created: '2026-11-01', color: '#111', ...(time ? { time } : {}) })
  const item = (id: string, title: string, time: string): CalendarItem =>
    ({ id, title, date: '2026-12-07', time, extra: {} })
  const day: WeekDay = {
    date: '2026-12-07',
    scheduled: [card('a/late', 'Late', '15:00-16:00'), card('a/plain', 'Plain'), card('a/early', 'Early', '09:00-10:00')],
    inToday: [card('a/now', 'Now')],
    done: [{ ref: 'a/fin', title: 'Fin', project: 'a', extra: {} }],
  }
  const ids = (es: MonthEntry[]) => es.map((e) => e.id)

  it('untimed first (scheduled, today, done), then timed tasks and items by start', () => {
    const { shown, more } = monthCell(day, [item('i1', 'Gym', '12:00-13:00')], 10)
    expect(ids(shown)).toEqual(['a/plain', 'a/now', 'a/fin', 'a/early', 'i1', 'a/late'])
    expect(shown.map((e) => e.kind)).toEqual(['task', 'today', 'done', 'task', 'item', 'task'])
    expect(shown[0].color).toBe('#111')
    expect(more).toBe(0)
  })
  it('limits and counts the rest', () => {
    const { shown, more } = monthCell(day, [], 3)
    expect(shown).toHaveLength(3)
    expect(more).toBe(2)
  })
})
