import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { seedFiles } from '../../devSeed'
import type { MemoryFileStore } from '../../storage/fileStore'
import { CODE, fakeHost } from './fakeHost'
import { MobileApp } from './MobileApp'

// jsdom has no PointerEvent; userEvent's pointer-downs still need their type.
beforeAll(() => { if (!('PointerEvent' in window)) Object.assign(window, { PointerEvent: MouseEvent }) })

const TODAY = '2026-12-07' // fakeHost's date, a Monday, 10:00
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => userEvent.click(button(name))
const view = (name: string) => screen.getByRole('radio', { name })
const day = (name: string) => screen.getByRole('region', { name })
const days = () => screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'))
const main = () => screen.getByRole('main')
const rows = (within_: HTMLElement = main()) => [...within_.querySelectorAll('.m-agenda-title')].map((e) => e.textContent)
const title = () => screen.getByRole('heading', { level: 1 }).textContent
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const set = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const save = () => button('Save')

async function open({ change = () => {}, settings = {}, now }: { change?(files: Record<string, string>): void; settings?: Record<string, unknown>; now?: Date } = {}) {
  const files = seedFiles(TODAY)
  change(files)
  const phone = fakeHost({ files, code: CODE, now })
  for (const [k, v] of Object.entries(settings)) await phone.settings.set(k, v)
  render(<MobileApp host={phone.host} />)
  await screen.findByRole('heading', { level: 1, name: 'Today' })
  await settle()
  await click('Calendar')
  await screen.findByRole('radiogroup', { name: 'Calendar view' })
  const remote = (path: string, text: string) => act(async () => { await (phone.sessions[0].store as unknown as MemoryFileStore).externalWrite(path, text) })
  return { phone, remote, files: phone.sessions[0].files }
}
const nextDay = async (at: Date, phone: ReturnType<typeof fakeHost>) => {
  phone.clock.now = at
  await act(async () => phone.resume())
  await settle()
}

describe('calendar: what a day holds', () => {
  it('Day opens on today: In Today, done, then the timed entries by start', async () => {
    await open()
    expect(title()).toBe('Monday 7 Dec 2026')
    expect(view('Day')).toBeChecked()
    expect(rows()).toEqual(['Build the week view', 'Learn the 50 most common verbs', 'Paint the fence', 'Morning run', 'Lunch with Sam'])
    expect(screen.getByText('Paint the fence').closest('li')).toHaveClass('is-done')
  })

  it('tomorrow: the time is in the accessible name only', async () => {
    await open()
    await click('Next day')
    expect(button('Write the README, Tuesday 09:30 to 11:00')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Dentist, Tuesday 14:00 to 14:45' })).toBeInTheDocument()
    expect(rows()).toEqual(['Write the README', 'Dentist'])
    expect(document.querySelector('.m-screen')!.textContent).not.toMatch(/\d{1,2}:\d{2}/)
  })

  it('timed tasks and items share one order; a timed Today task is among them', async () => {
    await open({ change: (f) => {
      f['projects/flow-app.md'] = f['projects/flow-app.md'].replace('title: "Build the week view"', 'title: "Build the week view"\n    time: "08:00-09:00"')
    } })
    expect(rows()).toEqual(['Learn the 50 most common verbs', 'Paint the fence', 'Morning run', 'Build the week view', 'Lunch with Sam'])
    expect(button('Build the week view, Monday 08:00 to 09:00')).toBeInTheDocument()
  })

  it('a task opens its card menu', async () => {
    await open()
    await click('Learn the 50 most common verbs')
    expect(screen.getByRole('dialog', { name: 'Learn the 50 most common verbs' })).toBeInTheDocument()
    await click('Move to Tomorrow')
    expect(rows()).not.toContain('Learn the 50 most common verbs')
    await click('Next day')
    expect(rows()).toContain('Learn the 50 most common verbs')
  })

  it('a past day lists what was done: a live task opens its menu, the rest is plain text', async () => {
    await open({ change: (f) => {
      f['days/2026-12-06.md'] = '---\ndate: 2026-12-06\ndone:\n  - ref: garden-shed/t1\n    title: Measure\n    project: Garden shed\n  - ref: garden-shed/t99\n    title: Gone task\n    project: Garden shed\n  - ref: inbox/i9\n    title: Loose one\n---\n'
    } })
    await click('Previous day')
    expect(rows()).toEqual(['Measure', 'Gone task', 'Loose one'])
    expect(main().querySelectorAll('li.is-done')).toHaveLength(3)
    expect(button('Done Measure')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Gone task|Loose one/ })).toBeNull()
  })

  it('the Board\'s project filter does not apply', async () => {
    await open()
    await click('Board')
    await click('Garden shed')
    await click('Calendar')
    expect(rows()).toContain('Build the week view')
  })

  it('an empty day says so', async () => {
    await open()
    await click('Next day')
    await click('Next day')
    await click('Next day')
    await click('Next day')
    expect(screen.getByText('Nothing planned')).toBeInTheDocument()
  })
})

describe('calendar: moving around', () => {
  it('Week lists seven days, Monday first', async () => {
    const { phone } = await open()
    await userEvent.click(view('Week'))
    expect(title()).toBe('Week of 7 Dec – 13 Dec 2026')
    expect(days()).toEqual(['Mon 7 Dec', 'Tue 8 Dec', 'Wed 9 Dec', 'Thu 10 Dec', 'Fri 11 Dec', 'Sat 12 Dec', 'Sun 13 Dec'])
    expect(rows(day('Thu 10 Dec'))).toEqual(['Swim'])
    expect(day('Mon 7 Dec')).toHaveAttribute('aria-current', 'date')
    expect(await phone.settings.get('calendarView')).toBe('week')
    await click('Next week')
    expect(days()[0]).toBe('Mon 14 Dec')
  })

  it('the arrow keys change the view', async () => {
    await open()
    view('Day').focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(view('Week')).toBeChecked()
    expect(view('Week')).toHaveFocus()
  })

  it('the title goes back to today', async () => {
    await open()
    await click('Previous day')
    await click('Previous day')
    await click('Saturday 5 Dec 2026, go to today')
    expect(title()).toBe('Monday 7 Dec 2026')
  })

  it('changing the view keeps the day', async () => {
    await open()
    await click('Next day')
    await userEvent.click(view('Week'))
    await userEvent.click(view('Day'))
    expect(title()).toBe('Tuesday 8 Dec 2026')
    await userEvent.click(view('Week'))
    await click('Next week')
    await userEvent.click(view('Day'))
    expect(title()).toBe('Monday 14 Dec 2026')
    await userEvent.click(view('Week'))
    await click('Previous week')
    await userEvent.click(view('Day'))
    expect(title()).toBe('Monday 7 Dec 2026')
  })

  it.each([['week', 'Week'], ['month', 'Day'], [7, 'Day']])('a stored view %s opens as %s and is read once', async (stored, shown) => {
    const { phone } = await open({ settings: { calendarView: stored } })
    expect(view(shown)).toBeChecked()
    const get = vi.spyOn(phone.settings, 'get')
    await click('Board')
    await userEvent.click(button('Calendar'))
    expect(view(shown)).toBeChecked() // at once
    expect(get).not.toHaveBeenCalledWith('calendarView')
  })

  it('a view that cannot be read opens as Day, with one line in the log', async () => {
    const phone = fakeHost({ files: seedFiles(TODAY), code: CODE })
    const get = phone.settings.get.bind(phone.settings)
    vi.spyOn(phone.settings, 'get').mockImplementation((key) => (key === 'calendarView' ? Promise.reject(new Error('locked')) : get(key)))
    render(<MobileApp host={phone.host} />)
    await screen.findByRole('heading', { level: 1, name: 'Today' })
    await click('Calendar')
    expect(await screen.findByRole('radio', { name: 'Day' })).toBeChecked()
    await waitFor(() => expect(phone.local.files['flow-issues.log']).toContain('calendarView'))
  })

  it('a view that cannot be stored still changes, with one line in the log', async () => {
    const { phone } = await open()
    vi.spyOn(phone.settings, 'set').mockRejectedValue(new Error('disk full'))
    await userEvent.click(view('Week'))
    expect(view('Week')).toBeChecked()
    await waitFor(() => expect(phone.local.files['flow-issues.log']).toMatch(/calendarView.*disk full/))
  })

  it('a day changed by the clock: a view on today follows, another stays', async () => {
    const { phone } = await open()
    await nextDay(new Date(2026, 11, 8, 8), phone)
    expect(title()).toBe('Tuesday 8 Dec 2026')
    await click('Next day')
    await click('Next day')
    await nextDay(new Date(2026, 11, 9, 8), phone)
    expect(title()).toBe('Thursday 10 Dec 2026')
  })

  it('this week follows to the next week, another week stays', async () => {
    const { phone } = await open({ settings: { calendarView: 'week' } })
    await nextDay(new Date(2026, 11, 14, 8), phone)
    expect(days()[0]).toBe('Mon 14 Dec')
    await click('Previous week')
    await nextDay(new Date(2026, 11, 21, 8), phone)
    expect(days()[0]).toBe('Mon 7 Dec')
  })
})

describe('calendar: items', () => {
  it('adds an item and deletes it', async () => {
    const { files } = await open()
    await click('Next day')
    await click('Add item')
    expect(field('Title')).toHaveFocus()
    expect(field('Date')).toHaveValue('2026-12-08')
    expect([field('Start').value, field('End').value]).toEqual(['09:00', '10:00'])
    expect(save()).toBeDisabled()
    await userEvent.type(field('Title'), 'Yoga')
    set('Start', '18:00')
    expect(field('End')).toHaveValue('19:00')
    set('End', '19:30')
    await userEvent.click(save())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('img', { name: 'Yoga, Tuesday 18:00 to 19:30' })).toBeInTheDocument()
    expect(rows()).toEqual(['Write the README', 'Dentist', 'Yoga'])
    await waitFor(() => expect(files['calendar/2026-W50.md']).toContain('18:00-19:30'))
    await click('Delete Yoga')
    expect(rows()).toEqual(['Write the README', 'Dentist'])
    await waitFor(() => expect(files['calendar/2026-W50.md']).not.toContain('Yoga'))
  })

  it('the title field has the focus within the tap (iOS shows the keyboard only then)', async () => {
    await open()
    let focused: Element | null = null
    const after = () => { focused = document.activeElement }
    document.addEventListener('click', after)
    fireEvent.click(button('Add item'))
    document.removeEventListener('click', after)
    expect(focused).toBe(field('Title'))
  })

  it.each([
    [new Date(2026, 11, 7, 10, 20), '11:00', '12:00'],
    [new Date(2026, 11, 7, 23, 20), '23:00', '00:00'],
  ])('today starts at the next full hour (%s)', async (now, start, end) => {
    await open({ now })
    await click('Add item')
    expect([field('Start').value, field('End').value]).toEqual([start, end])
  })

  it('Enter saves; a blank title or a second Enter adds nothing', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), '  {Enter}')
    expect(screen.getByRole('dialog', { name: 'Add item' })).toBeInTheDocument()
    await userEvent.type(field('Title'), 'Yoga')
    act(() => {
      field('Title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      document.querySelector('.m-sheet form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(rows().filter((t) => t === 'Yoga')).toHaveLength(1)
  })

  it('an end not after the start, a cleared field or date: no Save', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga')
    expect(save()).toBeEnabled()
    for (const [label, bad, good] of [['End', '11:00', '12:00'], ['End', '', '12:00'], ['Date', '', '2026-12-08'], ['Start', '', '11:00']]) {
      set(label, bad)
      expect(save()).toBeDisabled()
      set(label, good)
      expect(save()).toBeEnabled()
    }
  })

  it('00:00 to 00:00 is the whole day', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Trip')
    set('Start', '00:00')
    set('End', '00:00')
    await userEvent.click(save())
    expect(screen.getByRole('img', { name: 'Trip, Monday 00:00 to 24:00' })).toBeInTheDocument()
  })

  it.each([
    ['Close', () => click('Close')],
    ['the backdrop', () => userEvent.click(screen.getByTestId('sheet-backdrop'))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['back', (phone: ReturnType<typeof fakeHost>) => act(async () => { phone.back() })],
  ])('closed by %s, a typed item is still there the next time', async (_, close) => {
    const { phone } = await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga')
    set('Start', '18:00')
    set('End', '19:30')
    await close(phone)
    expect(screen.queryByRole('dialog')).toBeNull()
    await click('Next day')
    await click('Add item')
    expect([field('Title').value, field('Date').value, field('Start').value, field('End').value]).toEqual(['Yoga', '2026-12-08', '18:00', '19:30'])
    set('Start', '10:00')
    expect(field('End')).toHaveValue('11:30')
    await userEvent.click(save())
    await click('Add item')
    expect([field('Title').value, field('Start').value, field('End').value]).toEqual(['', '09:00', '10:00'])
  })

  it('times nobody changed are not kept: they are those of the day tapped', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga')
    await click('Close')
    await click('Next day')
    await click('Add item')
    expect([field('Title').value, field('Start').value, field('End').value]).toEqual(['Yoga', '09:00', '10:00'])
    await userEvent.clear(field('Title'))
    set('Start', '18:00')
    await click('Close')
    await click('Add item')
    expect([field('Title').value, field('Start').value]).toEqual(['', '09:00']) // nothing typed, nothing to keep
  })

  it('a double tap on Delete deletes one item', async () => {
    await open()
    const clock = vi.spyOn(performance, 'now')
    clock.mockReturnValue(10_000)
    fireEvent.click(button('Delete Morning run'))
    clock.mockReturnValue(10_390)
    fireEvent.click(button('Delete Lunch with Sam'))
    expect(rows()).toContain('Lunch with Sam')
    clock.mockReturnValue(10_800)
    fireEvent.click(button('Delete Lunch with Sam'))
    expect(rows()).not.toContain('Lunch with Sam')
    expect(rows()).not.toContain('Morning run')
    clock.mockRestore()
  })

  it('a week across the year end keeps its item in its own file', async () => {
    const { files } = await open({ settings: { calendarView: 'week' }, now: new Date(2026, 11, 30, 10) })
    expect(title()).toBe('Week of 28 Dec 2026 – 3 Jan 2027')
    expect([days()[0], days()[6]]).toEqual(['Mon 28 Dec', 'Sun 3 Jan'])
    await userEvent.click(within(day('Fri 1 Jan')).getByRole('button', { name: 'Add item' }))
    expect(field('Date')).toHaveValue('2027-01-01')
    await userEvent.type(field('Title'), 'New Year walk{Enter}')
    expect(rows(day('Fri 1 Jan'))).toEqual(['New Year walk'])
    await waitFor(() => expect(files['calendar/2026-W53.md']).toMatch(/title: New Year walk\n +date: 2027-01-01/))
  })

  it('an end of 00:00 is midnight; a start moved late and back keeps the length', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Late show')
    set('Start', '20:00')
    set('End', '22:00')
    set('Start', '23:00')
    expect(field('End')).toHaveValue('00:00')
    set('Start', '')
    set('Start', '19:00')
    expect(field('End')).toHaveValue('21:00')
    set('Start', '22:30')
    await userEvent.click(save())
    expect(screen.getByRole('img', { name: 'Late show, Monday 22:30 to 24:00' })).toBeInTheDocument()
  })

  it('an end picked before its start stays when the start is set', async () => {
    await open()
    await click('Add item')
    set('End', '09:00')
    set('Start', '01:00')
    set('Start', '07:00')
    expect(field('End')).toHaveValue('09:00')
  })

  it.each([
    ['18:07', '19:23', '18:00 to 19:30'],
    ['10:00', '10:05', '10:00 to 10:15'],
    ['23:55', '00:00', '23:45 to 24:00'],
  ])('snaps %s–%s to 15 minutes', async (start, end, spoken) => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga')
    set('Start', start)
    set('End', end)
    await userEvent.click(save())
    expect(screen.getByRole('img', { name: `Yoga, Monday ${spoken}` })).toBeInTheDocument()
  })

  it('a date outside the shown period moves the view to it', async () => {
    await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga')
    set('Date', '2027-01-05')
    await userEvent.click(save())
    expect(title()).toBe('Tuesday 5 Jan 2027')
    expect(rows()).toEqual(['Yoga'])
  })

  it('in Week each day adds to itself', async () => {
    await open({ settings: { calendarView: 'week' } })
    expect(within(day('Fri 11 Dec')).getByRole('button', { name: 'Add item' })).toHaveAccessibleDescription('Fri 11 Dec')
    await userEvent.click(within(day('Fri 11 Dec')).getByRole('button', { name: 'Add item' }))
    expect(field('Date')).toHaveValue('2026-12-11')
    await userEvent.type(field('Title'), 'Yoga{Enter}')
    expect(rows(day('Fri 11 Dec'))).toEqual(['Yoga'])
  })

  it('a week file that cannot be read: the sheet stays open with the text', async () => {
    const { files } = await open({ change: (f) => { f['calendar/2026-W50.md'] = '---\nitems: nonsense\n---\n' } })
    await click('Add item')
    await userEvent.type(field('Title'), 'Yoga{Enter}')
    expect(field('Title')).toHaveValue('Yoga')
    await settle()
    expect(files['calendar/2026-W50.md']).toBe('---\nitems: nonsense\n---\n')
    set('Date', '2026-12-14')
    await userEvent.click(save())
    expect(rows()).toEqual(['Yoga'])
  })

  it('a change from another device leaves the typed text alone', async () => {
    const { remote, files } = await open()
    await click('Add item')
    await userEvent.type(field('Title'), 'Yo')
    set('Start', '15:00')
    await remote('calendar/2026-W50.md', files['calendar/2026-W50.md'].replace('Lunch with Sam', 'Lunch with Eve'))
    await settle()
    expect(rows()).toContain('Lunch with Eve')
    expect(field('Title')).toHaveValue('Yo')
    expect(field('Start')).toHaveValue('15:00')
  })
})
