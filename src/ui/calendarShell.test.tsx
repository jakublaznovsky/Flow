import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from './settings'

const NOW = new Date(2026, 11, 6, 10, 0) // Sunday 2026-12-06, ISO week 49
const seed = (): Record<string, string> => ({
  'inbox.md': '---\nitems: []\n---\n',
  'projects/flow-app.md':
    '---\ntitle: Flow app\nstatus: active\ncolor: "#4f8cff"\ncreated: 2026-11-01\ntasks:\n' +
    '  - id: t1\n    title: Set up Tauri\n    status: todo\n    created: 2026-11-01\n---\n',
})

async function open(settings = new MemorySettings(), store = new MemoryFileStore(seed())) {
  const user = userEvent.setup()
  render(<App store={store} settings={settings} now={() => NOW} />)
  await screen.findByText('Set up Tauri')
  const nav = within(screen.getByRole('navigation', { name: 'Sidebar' }))
  await user.click(nav.getByRole('button', { name: 'Calendar' }))
  const view = await screen.findByRole('region', { name: 'Calendar' })
  return { store, settings, user, view, nav }
}

const group = () => screen.getByRole('group', { name: 'Calendar navigation' })
const head = () => within(group())
/** The visible title (the invisible sizer beside it is aria-hidden). */
const title = () => head().getByRole('heading', { level: 2 }).querySelector('.week-title-text > span:not([aria-hidden])')!.textContent
const radio = (name: string) => head().getByRole('radio', { name })

describe('Calendar shell', () => {
  it('the sidebar tab is "Calendar" and opens the Calendar region with the week by default', async () => {
    const { nav } = await open()
    expect(nav.getByRole('button', { name: 'Calendar' })).toHaveAttribute('aria-pressed', 'true')
    expect(nav.queryByRole('button', { name: 'Week' })).toBeNull()
    expect(title()).toBe('Week of 30 Nov – 6 Dec 2026')
    expect(radio('Week')).toHaveAttribute('aria-checked', 'true')
    expect(head().getByRole('button', { name: 'This week' })).toBeInTheDocument()
  })

  it('header order: title, week number, previous, centre, next, then the view switcher', async () => {
    const settings = new MemorySettings()
    await settings.set('showWeekNumber', true)
    await open(settings)
    await waitFor(() => expect(head().getByText('Week 49')).toBeInTheDocument())
    const g = group()
    const order = [
      head().getByRole('heading', { level: 2 }),
      head().getByText('Week 49'),
      head().getByRole('button', { name: 'Previous week' }),
      head().getByRole('button', { name: 'This week' }),
      head().getByRole('button', { name: 'Next week' }),
      head().getByRole('radiogroup', { name: 'Calendar view' }),
    ]
    for (const el of order) expect(g).toContainElement(el)
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(within(head().getByRole('radiogroup', { name: 'Calendar view' })).getAllByRole('radio').map((r) => r.textContent))
      .toEqual(['Day', 'Week', 'Month'])
  })

  it('Day shows one column for today, pages by one day and returns with Today', async () => {
    const { user, view } = await open()
    await user.click(radio('Day'))
    expect(radio('Day')).toHaveAttribute('aria-checked', 'true')
    expect(radio('Week')).toHaveAttribute('aria-checked', 'false')
    expect(title()).toBe('Sunday 6 Dec 2026')
    expect(view.querySelectorAll('section.week-col')).toHaveLength(1)
    expect(within(view).getByRole('region', { name: 'Sun 6 Dec' })).toBeInTheDocument()
    await user.click(head().getByRole('button', { name: 'Previous day' }))
    expect(title()).toBe('Saturday 5 Dec 2026')
    await user.click(head().getByRole('button', { name: 'Next day' }))
    await user.click(head().getByRole('button', { name: 'Next day' }))
    expect(title()).toBe('Monday 7 Dec 2026')
    await user.click(head().getByRole('button', { name: 'Today' }))
    expect(title()).toBe('Sunday 6 Dec 2026')
  })

  it('Month: title, centre "This month", month arrows; nothing else rendered yet', async () => {
    const { user } = await open()
    await user.click(radio('Month'))
    expect(title()).toBe('December 2026')
    expect(head().getByRole('button', { name: 'This month' })).toBeInTheDocument()
    await user.click(head().getByRole('button', { name: 'Next month' }))
    expect(title()).toBe('January 2027')
    await user.click(head().getByRole('button', { name: 'Previous month' }))
    await user.click(head().getByRole('button', { name: 'Previous month' }))
    expect(title()).toBe('November 2026')
  })

  it('switching views keeps the anchor date', async () => {
    const { user } = await open()
    // Week → Day: today when today is in the shown week, else that week's Monday.
    await user.click(radio('Day'))
    expect(title()).toBe('Sunday 6 Dec 2026')
    await user.click(radio('Week'))
    await user.click(head().getByRole('button', { name: 'Next week' }))
    await user.click(radio('Day'))
    expect(title()).toBe('Monday 7 Dec 2026')
    // Day → Week: the week of the shown day.
    await user.click(head().getByRole('button', { name: 'Next day' }))
    await user.click(radio('Week'))
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    // Day → Month: the month of the shown day.
    await user.click(radio('Day'))
    expect(title()).toBe('Monday 7 Dec 2026')
    for (let i = 0; i < 25; i++) await user.click(head().getByRole('button', { name: 'Next day' }))
    expect(title()).toBe('Friday 1 Jan 2027')
    await user.click(radio('Month'))
    expect(title()).toBe('January 2027')
    // Month → Day / Week: the 1st (or today in this month).
    await user.click(head().getByRole('button', { name: 'Next month' }))
    await user.click(radio('Day'))
    expect(title()).toBe('Monday 1 Feb 2027')
    await user.click(radio('Month'))
    await user.click(head().getByRole('button', { name: 'Next month' }))
    await user.click(radio('Week'))
    expect(title()).toBe('Week of 1 Mar – 7 Mar 2027')
    await user.click(radio('Month'))
    await user.click(head().getByRole('button', { name: 'This month' }))
    await user.click(radio('Day'))
    expect(title()).toBe('Sunday 6 Dec 2026')
  })

  it('the switcher is one tab stop; Left/Right arrows move and select', async () => {
    const { user } = await open()
    expect(radio('Week')).toHaveAttribute('tabindex', '0')
    expect(radio('Day')).toHaveAttribute('tabindex', '-1')
    expect(radio('Month')).toHaveAttribute('tabindex', '-1')
    radio('Week').focus()
    await user.keyboard('{ArrowRight}')
    expect(radio('Month')).toHaveAttribute('aria-checked', 'true')
    expect(radio('Month')).toHaveFocus()
    expect(title()).toBe('December 2026')
    await user.keyboard('{ArrowRight}')
    expect(radio('Day')).toHaveAttribute('aria-checked', 'true')
    expect(radio('Day')).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(radio('Month')).toHaveAttribute('aria-checked', 'true')
    expect(radio('Month')).toHaveFocus()
  })

  it('remembers the chosen view in local settings, never in the Flow folder', async () => {
    const { user, settings, store } = await open()
    await user.click(radio('Day'))
    await waitFor(async () => expect(await settings.get('calendarView')).toBe('day'))
    expect(Object.keys(store.files).some((p) => p.includes('calendarView'))).toBe(false)
    expect(Object.values(store.files).some((t) => t.includes('calendarView'))).toBe(false)
  })

  it('opens in the stored view after a restart', async () => {
    const settings = new MemorySettings()
    await settings.set('calendarView', 'day')
    await open(settings)
    await waitFor(() => expect(title()).toBe('Sunday 6 Dec 2026'))
    expect(radio('Day')).toHaveAttribute('aria-checked', 'true')
  })

  it('ignores an unknown stored view', async () => {
    const settings = new MemorySettings()
    await settings.set('calendarView', 'year')
    await open(settings)
    await new Promise((r) => setTimeout(r, 20))
    expect(radio('Week')).toHaveAttribute('aria-checked', 'true')
  })

  it('hides the week number by default', async () => {
    await open()
    expect(head().queryByText(/^Week \d+$/)).toBeNull()
  })

  it('week number follows the period; Month hides it in the header', async () => {
    const settings = new MemorySettings()
    await settings.set('showWeekNumber', true)
    const { user } = await open(settings)
    await waitFor(() => expect(head().getByText('Week 49')).toBeInTheDocument())
    await user.click(head().getByRole('button', { name: 'Next week' }))
    expect(head().getByText('Week 50')).toBeInTheDocument()
    await user.click(radio('Day')) // Monday 7 Dec
    expect(head().getByText('Week 50')).toBeInTheDocument()
    await user.click(head().getByRole('button', { name: 'Previous day' })) // Sunday 6 Dec
    expect(head().getByText('Week 49')).toBeInTheDocument()
    await user.click(radio('Month'))
    expect(head().queryByText(/^Week \d+$/)).toBeNull()
  })

  it('Settings "Show week number" turns it on, stored locally', async () => {
    const { user, settings, nav } = await open()
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const s = within(await screen.findByRole('region', { name: 'Settings' }))
    const box = s.getByRole('checkbox', { name: 'Show week number' })
    expect(box).not.toBeChecked()
    await user.click(box)
    expect(box).toBeChecked()
    await waitFor(async () => expect(await settings.get('showWeekNumber')).toBe(true))
    await user.click(nav.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByText('Week 49')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await user.click(within(await screen.findByRole('region', { name: 'Settings' })).getByRole('checkbox', { name: 'Show week number' }))
    await waitFor(async () => expect(await settings.get('showWeekNumber')).toBe(false))
  })

  it('the title opens the month picker; in Day choosing a month shows its 1st', async () => {
    const { user } = await open()
    await user.click(radio('Day'))
    await user.click(head().getByRole('button', { name: 'Sunday 6 Dec 2026' }))
    const picker = within(screen.getByRole('dialog', { name: 'Choose month' }))
    expect(picker.getByRole('button', { name: 'December 2026' })).toHaveAttribute('aria-current', 'true')
    await user.click(picker.getByRole('button', { name: 'February 2026' }))
    expect(title()).toBe('Sunday 1 Feb 2026')
    await user.click(head().getByRole('button', { name: 'Sunday 1 Feb 2026' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Choose month' })).getByRole('button', { name: 'October 2026' }))
    expect(title()).toBe('Thursday 1 Oct 2026')
  })

  it('in Month choosing a month shows that month', async () => {
    const { user } = await open()
    await user.click(radio('Month'))
    await user.click(head().getByRole('button', { name: 'December 2026' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Choose month' })).getByRole('button', { name: 'March 2026' }))
    expect(title()).toBe('March 2026')
  })
})
