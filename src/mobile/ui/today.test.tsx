import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedFiles } from '../../devSeed'
import { editTask } from '../../model/tasks'
import type { FlowData } from '../../model/types'
import type { MemoryFileStore } from '../../storage/fileStore'
import { CODE, fakeHost } from './fakeHost'
import { MobileApp } from './MobileApp'
import { useMobile, type MobileCtx } from './mobileContext'

let ctx: MobileCtx
vi.mock('./TodayTab', async (original) => {
  const { TodayTab } = await original<typeof import('./TodayTab')>()
  return { TodayTab: () => { ctx = useMobile(); return <TodayTab /> } }
})

const TODAY = '2026-12-07' // Monday, fakeHost's date
const DAY = `days/${TODAY}.md`
const FLOW = 'projects/flow-app.md'
const WEEK_VIEW = 'Build the week view'

const withoutWeekView = () => seedFiles(TODAY)[FLOW].replace(/ {2}- id: t3\n[^]*?(?= {2}- id: t4)/, '')
const button = (name: string) => screen.getByRole('button', { name })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
const card = (title: string) => screen.getByText(title).closest('li')!
const task = (ref: string) => {
  const [slug, id] = ref.split('/')
  return ctx.flow.data.projects[slug].tasks.find((t) => t.id === id)
}
const inbox = () => ctx.flow.data.inbox.items.map((i) => i.text)

async function open(change: (files: Record<string, string>) => void = () => {}) {
  const files = seedFiles(TODAY)
  change(files)
  const phone = fakeHost({ files, code: CODE })
  const view = render(<MobileApp host={phone.host} />)
  await screen.findByRole('heading', { level: 1, name: 'Today' })
  await settle()
  const { store } = phone.sessions[0]
  /** A change made on another device. */
  const remote = (path: string, text: string) => act(async () => { await (store as unknown as MemoryFileStore).externalWrite(path, text) })
  return { phone, view, remote, files: phone.sessions[0].files }
}
const menu = async (title: string, item?: string) => {
  await userEvent.click(button(`More actions for ${title}`))
  if (item) await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: item }))
}
afterEach(() => vi.useRealTimers())

describe('card', () => {
  it('ticks a step: the pill follows', async () => {
    const { files } = await open()
    expect(within(card(WEEK_VIEW)).getByText('2/4')).toHaveAccessibleName('2 of 4 steps done')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Unscheduled tray' }))
    expect(within(card(WEEK_VIEW)).getByText('3/4')).toBeInTheDocument()
    await waitFor(() => expect(files[FLOW]).toMatch(/Unscheduled tray\n\s+done: true/))
  })

  it('Add step: Enter adds and keeps the focus; blank does nothing', async () => {
    await open()
    const field = within(card(WEEK_VIEW)).getByRole('textbox', { name: 'Add step' })
    await userEvent.type(field, '  {Enter}')
    expect(within(card(WEEK_VIEW)).getByText('2/4')).toBeInTheDocument()
    await userEvent.type(field, 'Colours{Enter}')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('')
    expect(within(card(WEEK_VIEW)).getByText('2/5')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Colours' })).not.toBeChecked()
  })

  it('a step being typed stays when another device adds one', async () => {
    const { remote } = await open()
    const field = within(card(WEEK_VIEW)).getByRole('textbox', { name: 'Add step' })
    await userEvent.type(field, 'Half a st')
    await remote(FLOW, seedFiles(TODAY)[FLOW].replace('text: "Drag and drop"', 'text: "Drop"'))
    expect(await screen.findByRole('checkbox', { name: 'Drop' })).toBeInTheDocument()
    expect(field).toHaveValue('Half a st')
    expect(field).toHaveFocus()
  })

  it('the checkbox completes the task; in Done today it reopens it', async () => {
    await open()
    await userEvent.click(screen.getByRole('checkbox', { name: `Done: ${WEEK_VIEW}` }))
    expect(screen.queryByText(WEEK_VIEW)).toBeNull()
    await userEvent.click(button('Done today (2)'))
    // Small, like the desktop's Done bar: no checklist.
    expect(within(card(WEEK_VIEW)).queryByRole('textbox')).toBeNull()
    expect(within(card(WEEK_VIEW)).getByText('2/4')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: `Done: ${WEEK_VIEW}` }))
    expect(button('Done today (1)')).toBeInTheDocument()
    expect(task('flow-app/t3')!.status).toBe('today')
  })

  it('shows its project, and every control is a full touch target', async () => {
    await open()
    const c = card(WEEK_VIEW)
    expect(within(c).getByText('Flow app')).toBeInTheDocument()
    for (const b of within(c).getAllByRole('button')) expect(b).toHaveClass('m-hit')
    for (const b of within(c).getAllByRole('checkbox')) expect(b.closest('label')).toHaveClass('m-hit')
    expect(within(c).getByRole('textbox')).toHaveClass('m-hit')
  })
})

describe('menu', () => {
  it('has the eight items in order; the column it is in is disabled', async () => {
    await open()
    await menu(WEEK_VIEW)
    const items = within(screen.getByRole('dialog', { name: WEEK_VIEW })).getAllByRole('button').filter((b) => b.getAttribute('aria-label') !== 'Close')
    expect(items.map((b) => b.textContent)).toEqual(['Move to Today', 'Move to Tomorrow', 'Move to To do', 'Move to Done', 'Schedule…', 'Park', 'Edit', 'Delete'])
    for (const b of items) expect(b).toHaveClass('m-hit')
    expect(items.filter((b) => b.hasAttribute('disabled')).map((b) => b.textContent)).toEqual(['Move to Today'])
    expect(button('Move to Today')).toHaveAttribute('aria-current', 'true')
    expect(button('Move to Today').querySelector('svg')).not.toBeNull()
    expect(button('Park').querySelector('svg')).toBeNull()
  })

  it('Move to Tomorrow: it leaves Today and is in Tomorrow; To do clears the day, both keep the time', async () => {
    await open((f) => { f[FLOW] = f[FLOW].replace('status: today\n', 'status: today\n    time: "09:00-10:00"\n') })
    await menu(WEEK_VIEW, 'Move to Tomorrow')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(WEEK_VIEW)).toBeNull()
    await userEvent.click(button('Tomorrow'))
    expect(card(WEEK_VIEW)).toBeInTheDocument()
    expect(task('flow-app/t3')).toMatchObject({ scheduled: '2026-12-08', time: '09:00-10:00' })
    await menu(WEEK_VIEW)
    expect(button('Move to Tomorrow')).toBeDisabled()
    await userEvent.click(button('Move to To do'))
    expect(screen.queryByText(WEEK_VIEW)).toBeNull()
    expect(task('flow-app/t3')).toMatchObject({ status: 'todo', time: '09:00-10:00' })
    expect(task('flow-app/t3')!.scheduled).toBeUndefined()
  })

  it('Move to Done; a done card moved to Tomorrow reopens first', async () => {
    await open()
    await menu(WEEK_VIEW, 'Move to Done')
    await userEvent.click(button('Done today (2)'))
    await menu(WEEK_VIEW)
    expect(button('Move to Done')).toBeDisabled()
    await userEvent.click(button('Move to Tomorrow'))
    expect(button('Done today (1)')).toBeInTheDocument()
    expect(task('flow-app/t3')).toMatchObject({ status: 'todo', scheduled: '2026-12-08' })
  })

  it('Schedule… plans for the picked day only on Set; Remove date clears it', async () => {
    await open()
    await menu(WEEK_VIEW, 'Schedule…')
    expect(screen.getByRole('dialog', { name: 'Schedule' })).toBeInTheDocument()
    const date = screen.getByLabelText('Pick a date')
    expect(date).toHaveValue(TODAY)
    expect(screen.queryByRole('button', { name: 'Remove date' })).toBeNull()
    fireEvent.change(date, { target: { value: '' } })
    expect(button('Set')).toBeDisabled()
    for (const value of ['12026-12-11', '0050-12-11']) { // a year still being typed
      fireEvent.change(date, { target: { value } })
      expect(date).toHaveValue(value)
      expect(button('Set')).toBeDisabled()
      fireEvent.submit(date.closest('form')!)
      expect(task('flow-app/t3')!.status).toBe('today')
    }
    fireEvent.change(date, { target: { value: '2026-12-11' } })
    expect(task('flow-app/t3')!.status).toBe('today')
    await userEvent.click(button('Set'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(task('flow-app/t3')).toMatchObject({ status: 'todo', scheduled: '2026-12-11' })
    act(() => ctx.openSheet({ kind: 'schedule', ref: 'flow-app/t3' }))
    await userEvent.click(button('Remove date'))
    expect(task('flow-app/t3')!.scheduled).toBeUndefined()
  })

  it('Schedule… on a done card reopens it for that day', async () => {
    await open()
    await userEvent.click(button('Done today (1)'))
    await menu('Paint the fence', 'Schedule…')
    fireEvent.change(screen.getByLabelText('Pick a date'), { target: { value: '2026-12-09' } })
    await userEvent.click(button('Set'))
    expect(button('Done today (0)')).toBeInTheDocument()
    expect(task('garden-shed/t3')).toMatchObject({ status: 'todo', scheduled: '2026-12-09' })
  })

  it('Park: the task becomes a Parking lot item with its steps', async () => {
    await open((f) => { f[FLOW] = f[FLOW].replace(/ {4}first_step: "Draw.*\n/, '') })
    await menu(WEEK_VIEW, 'Park')
    expect(screen.queryByText(WEEK_VIEW)).toBeNull()
    expect(task('flow-app/t3')).toBeUndefined()
    expect(inbox().at(-1)).toBe(`${WEEK_VIEW} — steps: Sketch the layout ✓, Day columns ✓, Unscheduled tray, Drag and drop; planned: ${TODAY}`)
  })

  it('Delete deletes at once', async () => {
    await open()
    await menu(WEEK_VIEW, 'Delete')
    expect(task('flow-app/t3')).toBeUndefined()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes when another device deletes the task', async () => {
    const { remote } = await open()
    await menu(WEEK_VIEW)
    await remote(FLOW, withoutWeekView())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(WEEK_VIEW)).toBeNull()
  })
})

describe('edit', () => {
  const title = () => screen.getByRole('textbox', { name: 'Title' })

  it('changes the title; First step only for a task that has one', async () => {
    await open((f) => { f[FLOW] = f[FLOW].replace('status: todo\n', 'status: today\n') })
    await menu(WEEK_VIEW, 'Edit')
    expect(title()).toHaveFocus()
    await userEvent.clear(screen.getByRole('textbox', { name: 'First step' }))
    await userEvent.clear(title())
    expect(button('Save')).toBeDisabled()
    await userEvent.type(title(), 'Week view{Enter}')
    expect(card('Week view')).toBeInTheDocument()
    expect(task('flow-app/t3')!.firstStep).toBeUndefined()
    await menu('Write the README', 'Edit')
    expect(screen.queryByRole('textbox', { name: 'First step' })).toBeNull()
  })

  it('keeps the typed text during a remote reload, and saves only what was changed here', async () => {
    const { remote } = await open()
    await menu(WEEK_VIEW, 'Edit')
    await userEvent.type(title(), ' soon')
    await remote(FLOW, seedFiles(TODAY)[FLOW].replace(WEEK_VIEW, 'Renamed').replace('Draw seven columns on paper', 'Draw five').replace('text: "Drag and drop"', 'text: "Drop"'))
    expect(await screen.findByText('Renamed')).toBeInTheDocument()
    expect(title()).toHaveValue(`${WEEK_VIEW} soon`)
    expect(title()).toHaveFocus()
    await userEvent.click(button('Save'))
    expect(task('flow-app/t3')).toMatchObject({ title: `${WEEK_VIEW} soon`, firstStep: 'Draw five' })
    expect(task('flow-app/t3')!.steps!.at(-1)!.text).toBe('Drop')
  })

  it('stays open when the task is deleted elsewhere, with Save disabled', async () => {
    const { remote } = await open()
    await menu(WEEK_VIEW, 'Edit')
    await userEvent.type(title(), '!')
    await remote(FLOW, withoutWeekView())
    await waitFor(() => expect(button('Save')).toBeDisabled())
    expect(title()).toHaveValue(`${WEEK_VIEW}!`)
  })

  it('saving with nothing changed leaves a remote rename alone', async () => {
    await open()
    await menu(WEEK_VIEW, 'Edit')
    act(() => ctx.flow.apply((d) => editTask(d, 'flow-app/t3', { title: 'Renamed' }, TODAY)))
    await userEvent.click(button('Save'))
    expect(card('Renamed')).toBeInTheDocument()
  })
})

describe('Today', () => {
  it('Tomorrow and Done today are collapsed; the project filter of the Board does not hide cards', async () => {
    await open()
    expect(button('Tomorrow')).toHaveAttribute('aria-expanded', 'false')
    expect(button('Done today (1)')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Write the README')).toBeNull()
    act(() => ctx.flow.setFilter('garden-shed'))
    expect(screen.getByText(WEEK_VIEW)).toBeInTheDocument()
    await userEvent.click(button('Tomorrow'))
    expect(card('Write the README')).toBeInTheDocument()
  })

  it('unticking a done entry without a project puts it back in the Parking lot', async () => {
    await open((f) => { f[DAY] = f[DAY].replace('done:\n', 'done:\n  - ref: inbox/i9\n    title: Call the plumber\n    created: 2026-12-01\n') })
    await userEvent.click(button('Done today (2)'))
    const loose = card('Call the plumber')
    expect(within(loose).getByText('No project')).toBeInTheDocument()
    expect(within(loose).queryByRole('button')).toBeNull()
    await userEvent.click(within(loose).getByRole('checkbox'))
    expect(button('Done today (1)')).toBeInTheDocument()
    expect(ctx.flow.data.inbox.items.at(-1)).toMatchObject({ text: 'Call the plumber', created: '2026-12-01' })
  })
})

describe('note', () => {
  const note = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: "Today's note" })
  const withNote = (body: string) => (f: Record<string, string>) => { f[DAY] = `---\ndate: ${TODAY}\n---\n${body}` }
  const dayText = (body: string) => `---\ndate: ${TODAY}\n---\n${body}`
  const saved = (d: FlowData = ctx.flow.data) => d.days[TODAY]?.body

  it('is saved on blur', async () => {
    const { files } = await open(withNote(''))
    await userEvent.type(note(), 'Good day')
    expect(saved()).toBe('')
    await userEvent.tab()
    await waitFor(() => expect(files[DAY]).toContain('\n---\nGood day'))
  })

  it('is saved 1 s after typing stops', async () => {
    await open(withNote(''))
    vi.useFakeTimers()
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'a' } })
    act(() => { vi.advanceTimersByTime(900) })
    fireEvent.change(note(), { target: { value: 'ab' } })
    act(() => { vi.advanceTimersByTime(900) })
    expect(saved()).toBe('')
    act(() => { vi.advanceTimersByTime(100) })
    expect(saved()).toBe('ab')
  })

  it('note keeps typed text during a remote reload', async () => {
    const { remote, files } = await open(withNote(''))
    await userEvent.type(note(), 'abc')
    await remote(DAY, dayText('from the computer'))
    await waitFor(() => expect(saved()).toBe('from the computer'))
    expect(note()).toHaveValue('abc')
    expect(note()).toHaveFocus()
    // Saving keeps both.
    await userEvent.tab()
    expect(note()).toHaveValue('abc\nfrom the computer')
    await waitFor(() => expect(files[DAY]).toContain('abc\nfrom the computer'))
  })

  it('typing on after a merge neither repeats nor loses anything', async () => {
    const { phone, remote } = await open(withNote('Morning.'))
    await userEvent.type(note(), ' Lunch.')
    await remote(DAY, dayText('Early. Morning.'))
    await waitFor(() => expect(saved()).toBe('Early. Morning.'))
    act(() => phone.pause())
    expect(saved()).toBe('Early. Morning. Lunch.')
    await userEvent.type(note(), ' Tea.')
    await userEvent.tab()
    expect(note()).toHaveValue('Early. Morning. Lunch. Tea.')
  })

  /** Types into the field and lets it save, as after a pause in typing. */
  const typeAndSave = (phone: { pause(): void }, value: string) => {
    fireEvent.change(note(), { target: { value } })
    act(() => phone.pause())
  }

  it('many saves after one remote edit add nothing but what was typed', async () => {
    const { phone, remote } = await open(withNote('Morning\nWalk\nend'))
    fireEvent.focus(note())
    typeAndSave(phone, 'Morning\n\nWalk\nend')
    typeAndSave(phone, 'Morning\nWalk\nend')
    await remote(DAY, dayText('Morning\nWalk the dog\nend'))
    await waitFor(() => expect(saved()).toBe('Morning\nWalk the dog\nend'))
    for (const typing of ['Shop', 'Shop\n', 'Shop\nCook', 'Shop\nCook\n', 'Shop\nCook\nRest', 'Shop\nCook\nRest\n']) typeAndSave(phone, `Morning\n${typing}Walk\nend`)
    expect(saved()).toBe('Morning\nShop\nCook\nRest\nWalk the dog\nend')
    fireEvent.blur(note())
    expect(note()).toHaveValue('Morning\nShop\nCook\nRest\nWalk the dog\nend')
  })

  it('a second remote edit midway: each edit once, and no growth afterwards', async () => {
    const { phone, remote } = await open(withNote('Morning\nWalk\nend'))
    fireEvent.focus(note())
    await remote(DAY, dayText('Morning\nWalk the dog\nend'))
    await waitFor(() => expect(saved()).toBe('Morning\nWalk the dog\nend'))
    for (const typing of ['Shop', 'Shop\n']) typeAndSave(phone, `Morning\n${typing}Walk\nend`)
    await settle()
    await remote(DAY, dayText('Morning\nShop\nWalk the dog\nend of day'))
    await waitFor(() => expect(saved()).toBe('Morning\nShop\nWalk the dog\nend of day'))
    for (const typing of ['Shop\nCook', 'Shop\nCook\n', 'Shop\nCook\nRest', 'Shop\nCook\nRest\n']) typeAndSave(phone, `Morning\n${typing}Walk\nend`)
    expect(saved()).toBe('Morning\nShop\nCook\nRest\nWalk the dog\nend of day')
  })

  it('a remote note is not touched when nothing was typed, and shows after the focus leaves', async () => {
    const { phone, remote } = await open(withNote('old'))
    await userEvent.click(note())
    await remote(DAY, dayText('new'))
    await waitFor(() => expect(saved()).toBe('new'))
    expect(note()).toHaveValue('old')
    phone.log.length = 0
    await userEvent.tab()
    expect(note()).toHaveValue('new')
    await settle()
    expect(phone.log).toEqual([])
  })

  it('pause stores what was typed before the flush', async () => {
    const { phone } = await open(withNote(''))
    await userEvent.type(note(), 'Last words')
    phone.log.length = 0
    act(() => phone.pause())
    await waitFor(() => expect(phone.log).toEqual([`write ${DAY}`, 'flush']))
    expect(phone.sessions[0].files[DAY]).toContain('Last words')
  })

  it('leaving the tab and Stop syncing store what was typed', async () => {
    const { phone } = await open(withNote(''))
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'one' } })
    fireEvent.click(button('Board'))
    await waitFor(() => expect(phone.sessions[0].files[DAY]).toContain('one'))
    await userEvent.click(button('Today'))
    expect(note()).toHaveValue('one')
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'two' } })
    await act(() => ctx.stopSyncing())
    expect(phone.sessions[0].files[DAY]).toContain('two')
  })

  it('typed while the space became read-only: kept as a draft, and added once the app is updated', async () => {
    const { phone } = await open(withNote('Morning\nend'))
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'Morning\nWalk\nend' } })
    act(() => phone.sessions[0].setReadOnly())
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => phone.pause())
    await settle()
    expect(saved()).toBe('Morning\nend')
    cleanup()

    const next = fakeHost({ files: { ...phone.sessions[0].files, [DAY]: dayText('Morning\nend\nEvening') }, code: CODE, now: new Date(2026, 11, 9, 8, 0) })
    await next.settings.set('drafts', await phone.settings.get('drafts'))
    render(<MobileApp host={next.host} />)
    await waitFor(() => expect(next.sessions[0].files[DAY]).toContain('Morning\nWalk\nend\nEvening'))
    expect(await next.settings.get('drafts')).toBeNull()
  })

  it('belongs to the day it was typed on', async () => {
    const { phone } = await open(withNote(''))
    await userEvent.type(note(), 'Yesterday')
    phone.clock.now = new Date(2026, 11, 8, 0, 1)
    act(() => phone.resume())
    await waitFor(() => expect(phone.sessions[0].files[DAY]).toContain('Yesterday'))
    expect(note()).toHaveValue('')
    expect(ctx.flow.data.days['2026-12-08']?.body ?? '').toBe('')
  })
})
