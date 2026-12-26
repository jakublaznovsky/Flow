import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { seedFiles } from '../../devSeed'
import type { MemoryFileStore } from '../../storage/fileStore'
import { CODE, fakeHost } from './fakeHost'
import { MobileApp } from './MobileApp'
import { useMobile, type MobileCtx } from './mobileContext'

let ctx: MobileCtx
vi.mock('./TabBar', async (original) => {
  const { TabBar } = await original<typeof import('./TabBar')>()
  return { TabBar: (props: Parameters<typeof TabBar>[0]) => { ctx = useMobile(); return <TabBar {...props} /> } }
})
// jsdom has no PointerEvent; userEvent's pointer-downs still need their type.
beforeAll(() => { if (!('PointerEvent' in window)) Object.assign(window, { PointerEvent: MouseEvent }) })

const TODAY = '2026-12-07' // fakeHost's date
const NOTEBOOK = 'Buy a new notebook'
const FIELD = 'Capture a thought'
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const field = () => screen.getByRole('textbox', { name: FIELD })
const dialog = () => screen.getByRole('dialog')
const option = (name: string) => within(dialog()).getByRole('option', { name })
const radio = (name: string) => within(dialog()).getByRole('radio', { name })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
const inbox = () => ctx.flow.data.inbox.items.map((i) => i.text)
const tasks = (slug: string) => ctx.flow.data.projects[slug].tasks
const item = (text: string) => within(screen.getByRole('main')).getByText(text).closest('li')!

async function open(change: (files: Record<string, string>) => void = () => {}, settings: Record<string, unknown> = {}) {
  const files = seedFiles(TODAY)
  change(files)
  const phone = fakeHost({ files, code: CODE })
  for (const [k, v] of Object.entries(settings)) await phone.settings.set(k, v)
  render(<MobileApp host={phone.host} />)
  await screen.findByRole('heading', { level: 1, name: 'Today' })
  await settle()
  /** A change made on another device. */
  const remote = (path: string, text: string) => act(async () => { await (phone.sessions[0].store as unknown as MemoryFileStore).externalWrite(path, text) })
  return { phone, remote, files: phone.sessions[0].files }
}
const capture = () => userEvent.click(button('Capture'))
const parking = () => userEvent.click(button('Parking'))
const board = async (column: string) => {
  await userEvent.click(button('Board'))
  await userEvent.click(await screen.findByRole('radio', { name: column }))
}
const pick = async (text = NOTEBOOK) => {
  await parking()
  await userEvent.click(within(item(text)).getByRole('button', { name: 'Move to project…' }))
}

describe('capture', () => {
  it('type, Enter: it is in the Parking lot, saved, and the sheet is closed', async () => {
    const { files } = await open()
    await capture()
    expect(field()).toHaveFocus()
    await userEvent.type(field(), 'Call the plumber{Enter}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await parking()
    expect(item('Call the plumber')).toBeInTheDocument()
    await waitFor(() => expect(files['inbox.md']).toContain('Call the plumber'))
    await capture()
    expect(field()).toHaveValue('')
  })

  it('"Save to Parking lot" saves too', async () => {
    await open()
    await capture()
    await userEvent.type(field(), 'Call the plumber')
    await userEvent.click(button('Save to Parking lot'))
    expect(inbox()).toContain('Call the plumber')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the field has the focus within the tap itself (iOS shows the keyboard only then)', async () => {
    await open()
    let focused: Element | null = null
    const after = () => { focused = document.activeElement }
    document.addEventListener('click', after)
    fireEvent.click(button('Capture'))
    document.removeEventListener('click', after)
    expect(focused).toBe(field())
  })

  it('blank: Enter adds nothing and the sheet stays open', async () => {
    await open()
    const before = inbox()
    await capture()
    await userEvent.type(field(), '   {Enter}')
    expect(dialog()).toBeInTheDocument()
    expect(inbox()).toEqual(before)
  })

  it('Enter that ends an IME composition does not save', async () => {
    await open()
    await capture()
    await userEvent.type(field(), 'かな')
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 }) // Safari: just after the composition
    expect(field()).toHaveValue('かな')
    expect(inbox()).not.toContain('かな')
  })

  // Some Android keyboards send 229 for every key; the line break itself then tells a plain Enter.
  it.each([
    ['insertLineBreak', null], ['insertParagraph', null], ['insertText', '\n'],
  ])('Enter that only comes as a line break saves once (%s)', async (inputType, data) => {
    await open()
    const before = inbox()
    await capture()
    await userEvent.type(field(), 'Call the plumber')
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 })
    const target = field()
    const typed = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    fireEvent(target, typed)
    expect(typed.defaultPrevented).toBe(true)
    expect(inbox()).toEqual([...before, 'Call the plumber'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a line break within a composition, or other input, does not save', async () => {
    await open()
    const before = inbox()
    await capture()
    await userEvent.type(field(), 'かな')
    for (const init of [
      { inputType: 'insertLineBreak', isComposing: true },
      { inputType: 'insertText', data: 'a\nb' },
      { inputType: 'insertFromPaste', data: '\n' },
      { inputType: 'insertCompositionText', data: 'かな', isComposing: true },
    ]) {
      const typed = new InputEvent('beforeinput', { ...init, bubbles: true, cancelable: true })
      fireEvent(field(), typed)
      expect(typed.defaultPrevented).toBe(false)
    }
    expect(dialog()).toBeInTheDocument()
    expect(inbox()).toEqual(before)
  })

  it('a double tap on Save adds one item', async () => {
    await open()
    const before = inbox()
    await capture()
    await userEvent.type(field(), 'Call the plumber')
    const save = button('Save to Parking lot')
    act(() => { save.click(); save.click() }) // the second before the sheet is gone
    expect(inbox()).toEqual([...before, 'Call the plumber'])
  })

  it('line breaks in pasted or dictated text become spaces', async () => {
    await open()
    await capture()
    await userEvent.click(field())
    await userEvent.paste('Ask Sam\nabout the shed \r\n\r\n tomorrow\n')
    await userEvent.keyboard('{Enter}')
    expect(inbox().at(-1)).toBe('Ask Sam about the shed tomorrow')
  })

  it('adds a task to the last project, not to the inbox', async () => {
    const { phone } = await open(undefined, { lastProject: 'garden-shed' })
    await capture()
    await userEvent.type(field(), 'Buy nails')
    await userEvent.click(button('Add as task in Garden shed'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(inbox()).not.toContain('Buy nails')
    expect(await phone.settings.get('lastProject')).toBe('garden-shed')
    await board('To do')
    expect(screen.getByText('Buy nails')).toBeInTheDocument()
  })

  it('another project can be chosen; it is the last project from then on', async () => {
    const { phone } = await open()
    await capture()
    await userEvent.type(field(), 'Buy nails')
    expect(button('Add as task in Flow app')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), 'Garden shed')
    expect(field()).toHaveValue('Buy nails')
    await userEvent.click(button('Add as task in Garden shed'))
    expect(tasks('garden-shed').at(-1)).toMatchObject({ title: 'Buy nails', status: 'todo' })
    expect(await phone.settings.get('lastProject')).toBe('garden-shed')
    await capture()
    expect(button('Add as task in Garden shed')).toBeInTheDocument()
  })

  it('a last project that is not active any more: the first active one; none active: no such line', async () => {
    const pause = (files: Record<string, string>, slug: string) => { files[`projects/${slug}.md`] = files[`projects/${slug}.md`].replace('status: active', 'status: paused') }
    const { remote, files } = await open((f) => pause(f, 'garden-shed'), { lastProject: 'garden-shed' })
    await capture()
    expect(button('Add as task in Flow app')).toBeInTheDocument()
    for (const slug of ['flow-app', 'learn-spanish']) {
      const next = { ...files }
      pause(next, slug)
      await remote(`projects/${slug}.md`, next[`projects/${slug}.md`])
    }
    expect(screen.queryByRole('button', { name: /Add as task/ })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('text not saved is there again, however the sheet was closed', async () => {
    const { phone } = await open()
    await capture()
    await userEvent.type(field(), 'Half a')
    await userEvent.click(screen.getByTestId('sheet-backdrop'))
    await capture()
    expect(field()).toHaveValue('Half a')
    expect((field() as HTMLTextAreaElement).selectionStart).toBe(6)
    await userEvent.keyboard(' tho')
    act(() => { phone.back() })
    expect(screen.queryByRole('dialog')).toBeNull()
    await capture()
    await userEvent.type(field(), 'ught')
    await userEvent.click(button('Close'))
    await capture()
    expect(field()).toHaveValue('Half a thought')
  })

  it('typed text stays when another device changes the inbox and when the app is paused', async () => {
    const { phone, remote } = await open()
    await capture()
    await userEvent.type(field(), 'Half a')
    await remote('inbox.md', `---\nitems:\n  - id: i9\n    text: From the computer\n    created: ${TODAY}\n---\n`)
    act(() => { phone.pause(); phone.resume() })
    expect(inbox()).toEqual(['From the computer'])
    expect(field()).toHaveValue('Half a')
    expect(field()).toHaveFocus()
  })

  it('an inbox that cannot be saved to: the sheet stays open with the text', async () => {
    await open((f) => { f['inbox.md'] = '---\nitems: nope\n---\n' })
    await capture()
    await userEvent.type(field(), 'Call the plumber{Enter}')
    expect(field()).toHaveValue('Call the plumber')
    expect(inbox()).toEqual([])
    await userEvent.click(button('Add as task in Flow app'))
    expect(tasks('flow-app').at(-1)!.title).toBe('Call the plumber')
  })

  it('a project that cannot be saved to: the sheet stays open with the text', async () => {
    const { phone, remote } = await open()
    await remote('projects/flow-app.md', '---\ntitle: [\n---\n')
    await capture()
    await userEvent.type(field(), 'Call the plumber')
    await userEvent.click(button('Add as task in Flow app'))
    expect(field()).toHaveValue('Call the plumber')
    expect(tasks('flow-app').some((t) => t.title === 'Call the plumber')).toBe(false)
    expect(await phone.settings.get('lastProject')).toBeUndefined()
  })
})

describe('parking tab', () => {
  it("lists the inbox in the desktop column's order", async () => {
    await open(undefined, { columnOrder: { inbox: ['inbox/i1'] } })
    await parking()
    expect(within(screen.getByRole('main')).getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Look into Spanish podcasts', NOTEBOOK])
  })

  it('Delete removes the item, a double tap only one; an empty list says so', async () => {
    await open()
    await parking()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    fireEvent.click(within(item(NOTEBOOK)).getByRole('button', { name: 'Delete' }))
    clock.mockReturnValue(10_390)
    fireEvent.click(button('Delete'))
    expect(inbox()).toEqual(['Look into Spanish podcasts'])
    clock.mockReturnValue(10_800)
    fireEvent.click(button('Delete'))
    clock.mockRestore()
    expect(screen.getByText('Nothing parked')).toBeInTheDocument()
  })
})

describe('move to project', () => {
  it('To do is preselected', async () => {
    const { phone } = await open()
    await pick()
    expect(within(dialog()).getByRole('radiogroup', { name: 'Move to' })).toBeInTheDocument()
    expect(within(dialog()).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['To do', 'Today', 'Tomorrow', 'Done'])
    expect(radio('To do')).toBeChecked()
    await userEvent.click(option('Garden shed'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(inbox()).not.toContain(NOTEBOOK)
    expect(tasks('garden-shed').at(-1)).toMatchObject({ title: NOTEBOOK, status: 'todo' })
    expect(await phone.settings.get('lastProject')).toBe('garden-shed')
  })

  it('Tomorrow: on the Board in Tomorrow, not in the inbox', async () => {
    await open()
    await pick()
    await userEvent.click(radio('Tomorrow'))
    await userEvent.click(option('Garden shed'))
    expect(inbox()).not.toContain(NOTEBOOK)
    await board('Tomorrow')
    expect(screen.getByText(NOTEBOOK)).toBeInTheDocument()
  })

  it('Done without a project counts in "Done today"', async () => {
    await open()
    expect(button('Done today (1)')).toBeInTheDocument()
    await pick()
    expect(within(dialog()).queryByRole('option', { name: 'No project' })).toBeNull()
    await userEvent.click(radio('Done'))
    expect(screen.getByRole('dialog', { name: 'Done in which project?' })).toBeInTheDocument()
    await userEvent.click(option('No project'))
    expect(inbox()).not.toContain(NOTEBOOK)
    await userEvent.click(button('Today'))
    expect(button('Done today (2)')).toBeInTheDocument()
  })

  it('a new project is made together with its task', async () => {
    await open()
    await pick()
    await userEvent.click(radio('Today'))
    await userEvent.click(option('+ New project'))
    await userEvent.type(screen.getByRole('textbox', { name: 'New project name' }), 'Stationery{Enter}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(tasks('stationery')).toMatchObject([{ title: NOTEBOOK, status: 'today' }])
  })

  it('back, Escape and a tap outside close it once and change nothing', async () => {
    const { phone } = await open()
    const before = inbox()
    const again = () => userEvent.click(within(item(NOTEBOOK)).getByRole('button', { name: 'Move to project…' }))
    await pick()
    act(() => { expect(phone.back()).toBe(true) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(phone.back()).toBe(false)
    await again()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(phone.back()).toBe(false)
    await again()
    // Closed by the tap's click: closing on its pointer-down would hand the click to what is behind.
    fireEvent.pointerDown(screen.getByTestId('sheet-backdrop'))
    expect(dialog()).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(phone.back()).toBe(false)
    expect(inbox()).toEqual(before)
  })

  it('Escape closes only the picker when a Settings screen is behind it', async () => {
    await open()
    await parking()
    act(() => ctx.openScreen('settings'))
    act(() => ctx.openSheet({ kind: 'picker', inboxId: 'i2' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })

  it('a tap outside keeps a typed project name; Close does not', async () => {
    await open()
    await pick()
    await userEvent.click(option('+ New project'))
    await userEvent.type(screen.getByRole('textbox', { name: 'New project name' }), 'Statio')
    await userEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.getByRole('textbox', { name: 'New project name' })).toHaveValue('Statio')
    await userEvent.click(button('Close'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes once its item is gone', async () => {
    const { remote } = await open()
    await pick()
    await remote('inbox.md', `---\nitems:\n  - id: i1\n    text: Look into Spanish podcasts\n    created: ${TODAY}\n---\n`)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("closes when another device changes its item's text", async () => {
    const { remote, files } = await open()
    await pick()
    await remote('inbox.md', files['inbox.md'].replace(NOTEBOOK, 'Buy two notebooks'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(item('Buy two notebooks')).toBeInTheDocument()
  })

  it.each([
    ['inbox.md', 'Garden shed'], ['projects/garden-shed.md', 'Garden shed'], ['inbox.md', '+ New project'],
  ])('with %s unreadable, choosing "%s" changes nothing', async (path, name) => {
    const { phone, remote } = await open()
    await remote(path, '---\ntitle: [\n---\n')
    const before = ctx.flow.data
    await pick()
    await userEvent.click(option(name))
    if (name === '+ New project') await userEvent.type(screen.getByRole('textbox', { name: 'New project name' }), 'Stationery{Enter}')
    expect(ctx.flow.data).toBe(before)
    expect(inbox()).toContain(NOTEBOOK)
    expect(await phone.settings.get('lastProject')).toBeUndefined()
  })

  it('Enter that ends an IME composition in the project name does not create it', async () => {
    await open()
    await pick()
    await userEvent.click(option('+ New project'))
    const name = screen.getByRole('textbox', { name: 'New project name' })
    await userEvent.type(name, 'かな')
    fireEvent.keyDown(name, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(name, { key: 'Enter', keyCode: 229 })
    expect(name).toHaveValue('かな')
    expect(inbox()).toContain(NOTEBOOK)
  })
})
