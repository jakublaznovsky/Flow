import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from './settings'
import { MONTH_LIMIT, monthLimit } from './MonthView'

const NOW = new Date(2026, 11, 6, 10, 0) // Sunday 2026-12-06
const task = (id: string, title: string, status: string, more = '') =>
  `  - id: ${id}\n    title: ${title}\n    status: ${status}\n    created: 2026-11-01\n${more}`
const calItem = (id: string, title: string, date: string, time: string) =>
  `  - id: ${id}\n    title: ${title}\n    date: ${date}\n    time: "${time}"\n`
const seed = (): Record<string, string> => ({
  'inbox.md': '---\nitems: []\n---\n',
  'projects/flow-app.md':
    '---\ntitle: Flow app\nstatus: active\ncolor: "#4f8cff"\ncreated: 2026-11-01\ntasks:\n' +
    task('t1', 'Set up Tauri', 'todo') +
    task('t2', 'Write spec', 'todo', '    scheduled: 2026-12-10\n    time: "09:00-10:30"\n') +
    task('t3', 'Plan release', 'todo', '    scheduled: 2026-12-10\n') +
    task('t4', 'Ship beta', 'todo', '    scheduled: 2026-12-10\n') +
    task('t5', 'Polish', 'todo', '    scheduled: 2026-12-10\n    time: "14:00-15:00"\n') +
    task('t6', 'Old chore', 'done', '    done: 2026-12-02\n') +
    '---\n',
  'days/2026-12-02.md': '---\ndate: 2026-12-02\nplanned: []\ndone:\n  - ref: flow-app/t6\n    title: Old chore\n    project: flow-app\n---\n',
  'calendar/2026-W50.md': '---\nweek: "2026-W50"\nitems:\n' +
    calItem('c1', 'Swim', '2026-12-10', '18:00-19:30') + calItem('c2', 'Dentist', '2026-12-10', '08:00-09:00') + '---\n',
})

async function open(opts: { weekNumber?: boolean } = {}) {
  const settings = new MemorySettings()
  await settings.set('calendarView', 'month')
  if (opts.weekNumber) await settings.set('showWeekNumber', true)
  const user = userEvent.setup()
  render(<App store={new MemoryFileStore(seed())} settings={settings} now={() => NOW} />)
  await screen.findByText('Set up Tauri')
  const nav = within(screen.getByRole('navigation', { name: 'Sidebar' }))
  await user.click(nav.getByRole('button', { name: 'Calendar' }))
  const view = await screen.findByRole('region', { name: 'Calendar' })
  await screen.findByRole('region', { name: 'Thu 10 Dec' })
  return { user, view }
}

const head = () => within(screen.getByRole('group', { name: 'Calendar navigation' }))
const title = () => head().getByRole('heading', { level: 2 }).querySelector('.week-title-text > span:not([aria-hidden])')!.textContent
const cells = (view: HTMLElement) => [...view.querySelectorAll<HTMLElement>('section[data-month-date]')]
const cell = (name: string) => screen.getByRole('region', { name })
const entryTitles = (el: HTMLElement) => [...el.querySelectorAll('.month-entry')].map((e) => e.textContent)

describe('Month view', () => {
  it('shows 42 day cells from Mon 30 Nov; outside days dimmed, today marked', async () => {
    const { view } = await open()
    const all = cells(view)
    expect(all).toHaveLength(42)
    expect(all[0]).toHaveAttribute('aria-label', 'Mon 30 Nov')
    expect(all[0]).toHaveAttribute('data-month-date', '2026-11-30')
    expect(all[41]).toHaveAttribute('aria-label', 'Sun 10 Jan')
    expect(all[0]).toHaveClass('is-outside')
    expect(all[41]).toHaveClass('is-outside')
    expect(cell('Tue 1 Dec')).not.toHaveClass('is-outside')
    expect(cell('Sun 6 Dec')).toHaveClass('is-today')
    expect(cell('Sat 5 Dec')).toHaveClass('is-past')
    expect(view.querySelectorAll('section.week-col')).toHaveLength(0)
  })

  it('lists entries by title only: untimed first, then by start; 4 shown and "+2 more"', async () => {
    const { view } = await open()
    const thu = cell('Thu 10 Dec')
    expect(entryTitles(thu)).toEqual(['Plan release', 'Ship beta', 'Dentist', 'Write spec'])
    expect(within(thu).getByRole('button', { name: '+2 more' })).toBeInTheDocument()
    expect(entryTitles(cell('Wed 2 Dec'))).toEqual(['Old chore'])
    expect(cell('Wed 2 Dec').querySelector('.month-entry')).toHaveClass('is-done')
    expect(thu.querySelector('.month-entry.is-item')?.textContent).toBe('Dentist')
    expect(view.textContent).not.toMatch(/\d:\d\d/)
  })

  it('task, item and movable done entries are draggable', async () => {
    await open()
    const thu = cell('Thu 10 Dec')
    for (const e of thu.querySelectorAll('.month-entry')) expect(e).toHaveAttribute('aria-roledescription', 'draggable')
    expect(cell('Wed 2 Dec').querySelector('.month-entry')).toHaveAttribute('aria-roledescription', 'draggable')
  })

  it('"+2 more" opens that day in Day view', async () => {
    const { user } = await open()
    await user.click(within(cell('Thu 10 Dec')).getByRole('button', { name: '+2 more' }))
    expect(head().getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true')
    expect(title()).toBe('Thursday 10 Dec 2026')
  })

  it('the day number opens that day in Day view', async () => {
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: 'Open Thursday 10 December' }))
    expect(head().getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true')
    expect(title()).toBe('Thursday 10 Dec 2026')
  })

  it('a week number column only with the setting on', async () => {
    const { view } = await open()
    expect(view.querySelectorAll('.month-week-num')).toHaveLength(0)
  })

  it('with "Show week number" each row starts with its ISO week number', async () => {
    const { view } = await open({ weekNumber: true })
    const nums = [...view.querySelectorAll('.month-week-num')]
    expect(nums.map((n) => n.textContent)).toEqual(['Week 49', 'Week 50', 'Week 51', 'Week 52', 'Week 53', 'Week 1'])
    expect(head().queryByText(/^Week \d+$/)).toBeNull()
  })

  it('keeps the Unscheduled tray above the month', async () => {
    const { view } = await open()
    const tray = within(view).getByRole('region', { name: 'Unscheduled' })
    expect(within(tray).getByText('Set up Tauri')).toBeInTheDocument()
  })
})

describe('monthLimit', () => {
  it('shows every entry that fits, else one line fewer for "+N more"; unmeasured: MONTH_LIMIT', () => {
    expect(monthLimit(3, 3)).toBe(3)
    expect(monthLimit(2, 3)).toBe(3)
    expect(monthLimit(4, 3)).toBe(2)
    expect(monthLimit(9, 1)).toBe(0)
    expect(monthLimit(9, null)).toBe(MONTH_LIMIT)
  })
})
