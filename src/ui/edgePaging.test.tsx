import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import App from '../App'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from './settings'
import { HOUR_PX } from './CalendarBlock'

// jsdom has no PointerEvent; a MouseEvent subclass carries clientX/clientY (and isPrimary, which
// dnd-kit's PointerSensor checks) for the grid gestures and dnd-kit drags.
beforeAll(() => {
  if (!('PointerEvent' in window)) {
    class PointerEventShim extends MouseEvent {
      pointerId: number
      isPrimary: boolean
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.isPrimary = init.isPrimary ?? true
      }
    }
    Object.assign(window, { PointerEvent: PointerEventShim })
  }
})

const NOW = new Date(2026, 11, 2, 10, 0) // Wednesday 2026-12-02 (ISO week 2026-W49: Mon 30 Nov – Sun 6 Dec)
const project = (tasks: string) =>
  `---\ntitle: Flow app\nstatus: active\ncolor: "#4f8cff"\ncreated: 2026-11-01\ntasks:\n${tasks}---\n`
const task = (id: string, title: string, more = '') =>
  `  - id: ${id}\n    title: ${title}\n    status: todo\n    created: 2026-11-01\n${more}`
const seed = (): Record<string, string> => ({
  'inbox.md': '---\nitems: []\n---\n',
  'projects/flow-app.md': project(
    task('t1', 'Write spec', '    scheduled: 2026-12-03\n    time: "09:00-10:00"\n') +
    task('t2', 'Plan release', '    scheduled: 2026-12-04\n')),
  'calendar/2026-W49.md': '---\nweek: "2026-W49"\nitems:\n  - id: c1\n    title: Swim\n    date: 2026-12-03\n    time: "18:00-19:30"\n---\n',
})

/** The calendar area is 0…1000 px wide; seven equal day columns under it. */
const W = 1000
const COL = W / 7
const colX = (i: number) => Math.round(i * COL + COL / 2)
const RIGHT = W - 10
const Y0 = 7 * HOUR_PX
const original = document.elementsFromPoint

/**
 * Hit testing for jsdom: the point's column (by x) in the shown period, its grid below `stripY`,
 * else its strip.
 */
function stubLayout() {
  const board = document.querySelector<HTMLElement>('.week-board')!
  board.getBoundingClientRect = () => ({ left: 0, right: W, top: -100, bottom: 4000, width: W, height: 4100, x: 0, y: -100, toJSON: () => ({}) })
  document.elementsFromPoint = (x: number, y: number) => {
    const cols = [...document.querySelectorAll<HTMLElement>('.week-col')]
    const col = cols[Math.min(cols.length - 1, Math.max(0, Math.floor(x / COL)))]
    if (!col) return []
    return [y < 0 ? col.querySelector('.week-strip')! : col.querySelector('.cal-day')!]
  }
}
afterEach(() => { document.elementsFromPoint = original })

async function open() {
  const store = new MemoryFileStore(seed())
  const settings = new MemorySettings()
  const user = userEvent.setup()
  render(<App store={store} settings={settings} now={() => NOW} />)
  await screen.findByText('Plan release')
  await user.keyboard('w')
  await screen.findByRole('region', { name: 'Calendar' })
  stubLayout()
  return { store, user }
}

const title = () => document.querySelector('.week-title-text > span:not([aria-hidden])')!.textContent
const day = (name: string) => screen.getByRole('region', { name })
const hold = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const move = (x: number, y: number) => fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1 })
const edge = () => document.querySelector('.cal-edge')

describe('Edge paging: grid block drags', () => {
  it('holding a block at the right edge pages to next week; the release lands there (item → next week\'s file)', async () => {
    const { store } = await open()
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    const swim = within(day('Thu 3 Dec').querySelector<HTMLElement>('.cal-day')!).getByRole('button', { name: /^Swim/ })
    const y = Y0 + 11 * HOUR_PX + 10
    fireEvent.pointerDown(swim, { clientX: colX(3), clientY: y, button: 0, pointerId: 1 })
    move(colX(4), y) // a real drag crosses the middle on its way to the edge (that arms paging)
    move(RIGHT, y)
    expect(edge()).toHaveClass('is-next')
    await hold(400)
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    await hold(400)
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    // The ghost follows into the new period under the still pointer (Sunday 13 Dec).
    expect(day('Sun 13 Dec').querySelector('.cal-block.is-ghost')).not.toBeNull()
    // Paging applied nothing by itself.
    expect(store.files['calendar/2026-W49.md']).toContain('date: 2026-12-03')
    move(colX(0), y)
    expect(edge()).toBeNull()
    fireEvent.pointerUp(window, { clientX: colX(0), clientY: y, pointerId: 1 })
    await waitFor(() => expect(store.files['calendar/2026-W50.md']).toContain('date: 2026-12-07'))
    expect(store.files['calendar/2026-W50.md']).toContain('time: "18:00-19:30"')
    expect(store.files['calendar/2026-W49.md']).not.toContain('Swim')
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    expect(within(day('Mon 7 Dec')).getByRole('button', { name: 'Swim, Monday 18:00 to 19:30' })).toBeInTheDocument()
  })

  it('a task block paged to next week follows the grid drop rules (new day and time)', async () => {
    const { store } = await open()
    const spec = within(day('Thu 3 Dec')).getByRole('button', { name: /^Write spec/ })
    const y = Y0 + 2 * HOUR_PX + 10
    fireEvent.pointerDown(spec, { clientX: colX(3), clientY: y, button: 0, pointerId: 1 })
    move(colX(4), y)
    move(RIGHT, y)
    await hold(800)
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    move(colX(1), y + HOUR_PX)
    fireEvent.pointerUp(window, { clientX: colX(1), clientY: y + HOUR_PX, pointerId: 1 })
    await waitFor(() => expect(store.files['projects/flow-app.md']).toContain('scheduled: 2026-12-08'))
    expect(store.files['projects/flow-app.md']).toContain('time: "10:00-11:00"')
  })

  it('the left edge pages back; Escape cancels the drag with no change but keeps the paged period', async () => {
    const { store } = await open()
    const before = { ...store.files }
    const swim = within(day('Thu 3 Dec')).getByRole('button', { name: /^Swim/ })
    const y = Y0 + 11 * HOUR_PX + 10
    fireEvent.pointerDown(swim, { clientX: colX(3), clientY: y, button: 0, pointerId: 1 })
    move(colX(2), y)
    move(10, y)
    expect(edge()).toHaveClass('is-prev')
    await hold(800)
    expect(title()).toBe('Week of 23 Nov – 29 Nov 2026')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(edge()).toBeNull()
    await hold(800)
    expect(title()).toBe('Week of 23 Nov – 29 Nov 2026')
    fireEvent.pointerUp(window, { clientX: 10, clientY: y, pointerId: 1 })
    await hold(30)
    expect(store.files).toEqual(before)
  })

  it('a block grabbed inside the band and moved along it never pages (paging arms only after leaving the band)', async () => {
    const { store } = await open()
    const before = { ...store.files }
    const swim = within(day('Thu 3 Dec')).getByRole('button', { name: /^Swim/ })
    const y = Y0 + 11 * HOUR_PX + 10
    fireEvent.pointerDown(swim, { clientX: 10, clientY: y, button: 0, pointerId: 1 })
    move(12, y + 40)
    move(14, y + 80)
    expect(edge()).toBeNull()
    await hold(1000)
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(store.files).toEqual(before)
  })

  it('a resize never pages', async () => {
    await open()
    const swim = within(day('Thu 3 Dec')).getByRole('button', { name: /^Swim/ })
    const bottom = swim.closest('.cal-block')!.querySelector<HTMLElement>('.cal-block-edge.is-bottom')!
    const y = Y0 + 12.5 * HOUR_PX
    fireEvent.pointerDown(bottom, { clientX: colX(3), clientY: y, button: 0, pointerId: 1 })
    move(RIGHT, y)
    await hold(800)
    expect(edge()).toBeNull()
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    fireEvent.keyDown(window, { key: 'Escape' })
  })
})

describe('Edge paging: dnd-kit drags', () => {
  it('a strip card held at the right edge pages; it drops on next week\'s Monday strip although its source unmounted', async () => {
    const { store } = await open()
    const card = within(day('Fri 4 Dec').querySelector<HTMLElement>('.week-strip')!).getByText('Plan release')
    fireEvent.pointerDown(card, { clientX: colX(4), clientY: -20, button: 0, pointerId: 1, isPrimary: true })
    fireEvent.pointerMove(document, { clientX: colX(4) + 20, clientY: -20, pointerId: 1 })
    move(colX(5), -20) // through the middle (arms paging), then to the edge
    move(RIGHT, -20)
    fireEvent.pointerMove(document, { clientX: RIGHT, clientY: -20, pointerId: 1 })
    await waitFor(() => expect(edge()).toHaveClass('is-next'))
    await hold(800)
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    // The card's own strip (Fri 4 Dec) is gone; the drag goes on.
    expect(screen.queryByRole('region', { name: 'Fri 4 Dec' })).toBeNull()
    expect(store.files['projects/flow-app.md']).toContain('scheduled: 2026-12-04')
    move(colX(0), -20)
    fireEvent.pointerMove(document, { clientX: colX(0), clientY: -20, pointerId: 1 })
    expect(edge()).toBeNull()
    fireEvent.pointerUp(document, { clientX: colX(0), clientY: -20, pointerId: 1 })
    await waitFor(() => expect(store.files['projects/flow-app.md']).toContain('scheduled: 2026-12-07'))
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
  })

  it('a strip card dragged from inside the right band along it does not page', async () => {
    const { store } = await open()
    const before = { ...store.files }
    const card = within(day('Fri 4 Dec').querySelector<HTMLElement>('.week-strip')!).getByText('Plan release')
    fireEvent.pointerDown(card, { clientX: RIGHT, clientY: -20, button: 0, pointerId: 1, isPrimary: true })
    fireEvent.pointerMove(document, { clientX: RIGHT, clientY: -40, pointerId: 1 })
    move(RIGHT, -60)
    fireEvent.pointerMove(document, { clientX: RIGHT, clientY: -60, pointerId: 1 })
    await hold(1000)
    expect(edge()).toBeNull()
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    fireEvent.pointerUp(document, { clientX: RIGHT, clientY: -60, pointerId: 1 })
    await hold(30)
    expect(store.files).toEqual(before)
  })

  it('Escape during a dnd-kit drag after paging changes no file and keeps the paged period', async () => {
    const { store } = await open()
    const before = { ...store.files }
    const card = within(day('Fri 4 Dec').querySelector<HTMLElement>('.week-strip')!).getByText('Plan release')
    fireEvent.pointerDown(card, { clientX: colX(4), clientY: -20, button: 0, pointerId: 1, isPrimary: true })
    fireEvent.pointerMove(document, { clientX: colX(4) + 20, clientY: -20, pointerId: 1 })
    move(colX(5), -20)
    // An overshoot past the area's right edge still pages.
    move(W + 30, -20)
    fireEvent.pointerMove(document, { clientX: W + 30, clientY: -20, pointerId: 1 })
    await waitFor(() => expect(edge()).toHaveClass('is-next'))
    await hold(800)
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(edge()).toBeNull())
    fireEvent.pointerUp(document, { clientX: colX(0), clientY: -20, pointerId: 1 })
    await hold(800)
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    expect(store.files).toEqual(before)
  })
})
