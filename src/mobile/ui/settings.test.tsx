import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryFileStore } from '../../storage/fileStore'
import { MemoryDocStorage } from '../../sync/storage'
import { SYNC_CODE } from '../../ui/settings'
import type { MobileSession } from '../session'
import { CODE, fakeHost, OTHER_CODE } from './fakeHost'
import { MobileApp } from './MobileApp'

const LOG = 'flow-issues.log'
const project = (title: string, status = 'active') => `---\ntitle: ${title}\nstatus: ${status}\ncolor: "#000"\ncreated: 2026-12-01\ntasks: []\n---\n`
const button = (name: string) => screen.getByRole('button', { name })
const title = (name: string) => screen.findByRole('heading', { level: 1, name })
/** Until a tap no longer counts as the second one of a double tap. */
const afterDoubleTap = () => act(async () => { await new Promise((r) => setTimeout(r, 410)) })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })

async function show(host: Parameters<typeof MobileApp>[0]['host'], path: string[] = []) {
  render(<MobileApp host={host} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  for (const name of path) await userEvent.click(button(name))
}
/** A phone on a fake session. */
async function open(path: string[] = [], files: Record<string, string> = {}) {
  const phone = fakeHost({ files: { 'inbox.md': '---\nitems: []\n---\n', ...files }, code: CODE })
  await show(phone.host, path)
  return { ...phone, file: (p: string) => phone.sessions[0].files[p] }
}
/** A phone on a real session, whose server never answers. */
async function openReal(path: string[] = []) {
  const phone = fakeHost({ code: CODE })
  const docs = new MemoryDocStorage()
  const cache = new MemoryDocStorage()
  Object.assign(phone.host.deps, {
    storageFor: () => docs, cacheFor: () => cache,
    socket: () => ({ readyState: 0, send() {}, close() {} }) as unknown as WebSocket,
  })
  let session: MobileSession | null = null
  phone.host.load = async () => {
    const m = await import('../session')
    return { ...m, openMobile: async (...args) => (session = await m.openMobile(...args)) }
  }
  await show(phone.host, path)
  sessions.push(session!)
  return { ...phone, docs, session: session! }
}
/** Another device changed or (null) removed a file. */
function fromElsewhere(phone: Awaited<ReturnType<typeof open>>, path: string, text: string | null) {
  const store = phone.sessions[0].store as unknown as MemoryFileStore
  if (text === null) store.read = async () => null
  act(() => store.externalWrite(path, text ?? ''))
}
const sessions: MobileSession[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const s of sessions.splice(0)) await s.stop()
  delete document.documentElement.dataset.theme
})

describe('Settings', () => {
  it('sections in order, and the version last', async () => {
    await open()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Sync', 'Projects', 'Theme', 'Issue log'])
    expect(screen.getByRole('main').lastElementChild).toHaveTextContent(/^Flow \d+\.\d+\.\d+$/)
  })

  it('the status line is live', async () => {
    const phone = await open()
    act(() => phone.sessions[0].setStatus('synced'))
    expect(screen.getByText('Synced')).toBeInTheDocument()
    act(() => phone.sessions[0].setStatus('offline'))
    expect(screen.getByText('Offline — changes will sync later')).toBeInTheDocument()
  })

  it('the code is hidden until asked for, and again once Settings was left', async () => {
    const writeText = vi.fn(async (_: string) => {})
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
    const phone = await open()
    expect(document.body.innerHTML).not.toContain(CODE)
    await userEvent.click(button('Show code'))
    expect(button('Show code')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(CODE)).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'Pairing code as a QR code' })).toBeInTheDocument()
    await userEvent.click(button('Copy'))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(CODE)
    act(() => { phone.back() })
    await title('Today')
    await userEvent.click(button('Settings'))
    expect(document.body.innerHTML).not.toContain(CODE)
    expect(phone.local.files[LOG]).toBeUndefined()
  })

  it('without a clipboard, Copy selects the code', async () => {
    await open()
    await userEvent.click(button('Show code'))
    await userEvent.click(button('Copy'))
    await waitFor(() => expect(getSelection()?.toString()).toBe(CODE))
    getSelection()!.removeAllRanges()
    await userEvent.click(button('Copy')) // again
    await waitFor(() => expect(getSelection()?.toString()).toBe(CODE))
    expect(button('Copy')).toBeInTheDocument()
  })

  it('Stop syncing shows the welcome, forgets the code and keeps the documents', async () => {
    const phone = await openReal()
    await act(() => phone.session.store.write('projects/a.md', project('A')))
    await phone.session.flush()
    const kept = await phone.docs.keys()
    expect(kept.length).toBeGreaterThan(0)
    expect(screen.getByText('Your notes and tasks stay on this phone, and you need the code to see them again.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop syncing' })).toBeNull()
    await userEvent.click(button('Stop syncing on this device'))
    expect(screen.getByText(CODE)).toBeInTheDocument()
    await afterDoubleTap()
    await userEvent.click(button('Stop syncing'))
    await title('Flow syncs with your computer.')
    await waitFor(async () => expect(await phone.settings.get(SYNC_CODE)).toBeNull())
    expect(await phone.docs.keys()).toEqual(expect.arrayContaining(kept))
  })

  it('Stop syncing on this device alone stops nothing; leaving the screen starts it over', async () => {
    const phone = await open()
    await userEvent.click(button('Stop syncing on this device'))
    expect(button('Stop syncing on this device')).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(button('Show code')) // the code is on the page once
    expect(screen.getAllByText(CODE)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Stop syncing' })).toBeNull()
    await userEvent.click(button('Stop syncing on this device'))
    await userEvent.click(button('Today'))
    await userEvent.click(button('Settings'))
    expect(screen.queryByRole('button', { name: 'Stop syncing' })).toBeNull()
    expect(document.body.innerHTML).not.toContain(CODE)
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
    expect(phone.log).not.toContain('stop')
  })

  it('a double tap does one of the two steps, never both', async () => {
    const phone = await open()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    fireEvent.click(button('Stop syncing on this device'))
    clock.mockReturnValue(10_200)
    fireEvent.click(button('Stop syncing on this device')) // does not close it again
    fireEvent.click(button('Stop syncing'))
    await settle()
    expect(phone.log).not.toContain('stop')
    clock.mockReturnValue(10_410)
    fireEvent.click(button('Stop syncing'))
    clock.mockRestore()
    await title('Flow syncs with your computer.')
  })

  it('the second tap of a double tap on Stop does nothing on the welcome', async () => {
    const phone = await open()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(9000)
    fireEvent.click(button('Stop syncing on this device'))
    clock.mockReturnValue(10_000)
    fireEvent.click(button('Stop syncing'))
    clock.mockReturnValue(10_390)
    fireEvent.click(button('Start a new Flow'))
    fireEvent.click(button('Enter code'))
    expect(screen.queryByRole('textbox')).toBeNull()
    clock.mockReturnValue(10_410)
    await settle()
    expect(phone.log).not.toContain('new')
    fireEvent.click(button('Start a new Flow'))
    clock.mockRestore()
    await waitFor(() => expect(phone.log).toContain('new'))
  })

  it('Enter code only while the code is refused; back closes its field first; Join uses the new code', async () => {
    const phone = await open()
    expect(screen.queryByRole('button', { name: 'Enter code' })).toBeNull()
    act(() => phone.sessions[0].setStatus('denied'))
    expect(screen.getByText('Not syncing')).toBeInTheDocument()
    await userEvent.click(button('Enter code'))
    act(() => { phone.back() })
    expect(screen.queryByRole('textbox')).toBeNull()
    await title('Settings')
    await userEvent.click(button('Enter code'))
    await userEvent.type(screen.getByRole('textbox', { name: 'Pairing code' }), OTHER_CODE)
    await userEvent.click(button('Join'))
    await waitFor(() => expect(phone.sessions).toHaveLength(2))
    expect(await phone.settings.get(SYNC_CODE)).toBe(OTHER_CODE)
    act(() => phone.sessions[1].setReady())
    await title('Today')
  })

  it('back does nothing for a code field that went away because the code works again', async () => {
    const phone = await open()
    act(() => phone.sessions[0].setStatus('denied'))
    await userEvent.click(button('Enter code'))
    act(() => phone.sessions[0].setStatus('synced'))
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => { phone.back() })
    await title('Today')
  })

  it('Theme: applied at once and kept; System leaves it to the phone', async () => {
    const phone = await open()
    const theme = within(screen.getByRole('radiogroup', { name: 'Theme' }))
    expect(theme.getAllByRole('radio').map((r) => r.textContent)).toEqual(['System', 'Light', 'Dark'])
    expect(theme.getByRole('radio', { name: 'System' })).toBeChecked()
    await userEvent.click(theme.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(await phone.settings.get('theme')).toBe('dark')
    expect(phone.themes).toEqual(['dark'])
    await userEvent.click(button('Today'))
    await userEvent.click(button('Settings'))
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    await userEvent.click(screen.getByRole('radio', { name: 'System' }))
    expect(document.documentElement).not.toHaveAttribute('data-theme')
    expect(await phone.settings.get('theme')).toBeNull()
    expect(phone.themes).toEqual(['dark', 'system'])
  })

  it('a theme that cannot be kept is logged', async () => {
    const phone = await open()
    vi.spyOn(phone.settings, 'set').mockRejectedValueOnce(new Error('full'))
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    await waitFor(() => expect(phone.local.files[LOG]).toContain('theme  could not be saved: full'))
  })
})

describe('Projects', () => {
  const FILES = {
    'projects/a.md': project('Alpha'), 'projects/p.md': project('Pi', 'paused'),
    'projects/d.md': project('Delta', 'done'), 'projects/z.md': project('Zed', 'archived'),
  }
  const names = () => screen.getAllByRole('listitem').map((l) => l.textContent)
  const groups = () => screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent)
  const menu = (name: string) => userEvent.click(button(`Project menu for ${name}`))
  const choices = () => within(screen.getByRole('dialog')).getAllByRole('button').map((b) => b.textContent).filter(Boolean)

  it('groups by status; only those with projects', async () => {
    await open(['Projects'], FILES)
    expect(groups()).toEqual(['Active', 'Paused', 'Done', 'Archived'])
    expect(names()).toEqual(['Alpha', 'Pi', 'Delta', 'Zed'])
  })

  it('no projects: only the field', async () => {
    await open(['Projects'])
    expect(groups()).toEqual([])
    expect(screen.getByRole('textbox', { name: 'New project' })).toBeInTheDocument()
  })

  it('Enter makes one project, also when pressed twice; blank makes none', async () => {
    const phone = await open(['Projects'])
    const field = screen.getByRole('textbox', { name: 'New project' })
    await userEvent.type(field, '  {Enter}')
    expect(groups()).toEqual([])
    await userEvent.clear(field)
    await userEvent.type(field, 'Garden')
    act(() => { fireEvent.keyDown(field, { key: 'Enter' }); fireEvent.keyDown(field, { key: 'Enter' }) })
    expect(groups()).toEqual(['Active'])
    expect(names()).toEqual(['Garden'])
    expect(field).toHaveValue('')
    await userEvent.type(field, 'Garden{Enter}') // the same name again is another project
    expect(names()).toEqual(['Garden', 'Garden'])
    await waitFor(() => expect(phone.file('projects/garden-2.md')).toContain('title: Garden'))
    expect(await phone.settings.get('lastProject')).toBe('garden-2')
  })

  it('Pause, Resume and Archive move a project between the groups', async () => {
    const phone = await open(['Projects'], FILES)
    await menu('Alpha')
    expect(choices()).toEqual(['Rename', 'Pause', 'Archive', 'Delete'])
    await userEvent.click(button('Pause'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(groups()).toEqual(['Paused', 'Done', 'Archived'])
    await waitFor(() => expect(phone.file('projects/a.md')).toContain('status: paused'))
    for (const name of ['Pi', 'Delta']) {
      await menu(name)
      expect(choices()).toEqual(['Rename', 'Resume', 'Archive', 'Delete'])
      await userEvent.click(button('Close'))
    }
    await menu('Delta')
    await userEvent.click(button('Archive'))
    await menu('Zed')
    expect(choices()).toEqual(['Rename', 'Resume', 'Delete'])
    await userEvent.click(button('Resume'))
    expect(groups()).toEqual(['Active', 'Paused', 'Archived'])
    await waitFor(() => expect(phone.file('projects/z.md')).toContain('status: active'))
  })

  describe('rename', () => {
    const start = async (name = 'Alpha') => {
      await menu(name)
      await userEvent.click(button('Rename'))
      return screen.getByRole('textbox', { name: `New name for ${name}` })
    }

    it('Enter saves; the file keeps its name', async () => {
      const phone = await open(['Projects'], FILES)
      const field = await start()
      expect(field).toHaveFocus()
      expect(field).toHaveValue('Alpha')
      await userEvent.clear(field)
      await userEvent.type(field, 'Yard{Enter}')
      expect(names()[0]).toBe('Yard')
      await waitFor(() => expect(phone.file('projects/a.md')).toContain('title: Yard'))
      expect(phone.file('projects/yard.md')).toBeUndefined()
      expect(button('Project menu for Yard')).toHaveFocus()
    })

    it('blank changes nothing', async () => {
      const phone = await open(['Projects'], FILES)
      await userEvent.clear(await start())
      await userEvent.keyboard('{Enter}')
      expect(names()[0]).toBe('Alpha')
      await settle()
      expect(phone.file('projects/a.md')).toBe(FILES['projects/a.md'])
    })

    it('Escape and back cancel only the rename', async () => {
      const phone = await open(['Projects'], FILES)
      await userEvent.type(await start(), 'x{Escape}')
      expect(names()[0]).toBe('Alpha')
      await title('Projects')
      await userEvent.type(await start(), 'x')
      act(() => { phone.back() })
      expect(names()[0]).toBe('Alpha')
      await title('Projects')
      act(() => { phone.back() })
      await title('Settings')
    })

    it("another project's menu ends it and keeps the focus", async () => {
      await open(['Projects'], FILES)
      await start()
      await menu('Pi')
      expect(screen.queryByRole('textbox', { name: /New name/ })).toBeNull()
      expect(screen.getByRole('dialog', { name: 'Pi' })).toContainElement(document.activeElement as HTMLElement)
      await userEvent.click(button('Close'))
      expect(button('Project menu for Pi')).toHaveFocus()
    })

    it('typed text survives a change of the project on another device', async () => {
      const phone = await open(['Projects'], FILES)
      await userEvent.type(await start(), 'bet')
      fromElsewhere(phone, 'projects/a.md', project('Other', 'paused'))
      await waitFor(() => expect(groups()).toEqual(['Paused', 'Done', 'Archived']))
      const field = screen.getByRole('textbox', { name: 'New name for Other' })
      expect(field).toHaveValue('Alphabet')
      expect(field).toHaveFocus()
    })
  })

  describe('delete', () => {
    const ask = async (name: string) => {
      await menu(name)
      const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() - 1000) // long enough ago to be no double tap
      fireEvent.click(button('Delete'))
      clock.mockRestore()
      return screen.getByRole('alertdialog', { name: 'Delete project?' })
    }

    it('create, rename, delete on a real store: a copy stays on the phone, the synced file goes', async () => {
      const phone = await openReal(['Projects'])
      await userEvent.type(screen.getByRole('textbox', { name: 'New project' }), 'Garden{Enter}')
      await waitFor(async () => expect(await phone.session.store.list('projects')).toEqual(['garden.md']))
      await menu('Garden')
      await userEvent.click(button('Rename'))
      const field = screen.getByRole('textbox', { name: 'New name for Garden' })
      await userEvent.clear(field)
      await userEvent.type(field, 'Yard{Enter}')
      await waitFor(async () => expect(await phone.session.store.read('projects/garden.md')).toContain('title: Yard'))
      const dialog = await ask('Yard')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('alertdialog')).toBeNull()
      await title('Projects')
      expect(button('Project menu for Yard')).toHaveFocus()
      await ask('Yard')
      await userEvent.click(button('Delete'))
      await waitFor(() => expect(screen.queryByRole('listitem')).toBeNull())
      expect(phone.local.files['deleted/garden-2026-12-07.md']).toContain('title: Yard')
      expect(await phone.session.store.read('projects/garden.md')).toBeNull()
    })

    it('back and a tap outside cancel only the dialog', async () => {
      const phone = await open(['Projects'], FILES)
      await ask('Alpha')
      act(() => { phone.back() })
      expect(screen.queryByRole('alertdialog')).toBeNull()
      await title('Projects')
      await ask('Alpha')
      // Not on the press: the tap's click would then reach what is behind.
      fireEvent.mouseDown(screen.getByTestId('modal-backdrop'))
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
      await userEvent.click(screen.getByText('Delete project?')) // inside
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
      await userEvent.click(screen.getByTestId('modal-backdrop'))
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(names()).toHaveLength(4)
    })

    it('says what happens to a synced project', async () => {
      await open(['Projects'], FILES)
      expect(await ask('Alpha')).toHaveAccessibleDescription('Delete “Alpha” and its 0 tasks? It disappears from every device that syncs. A computer that syncs keeps a copy in its deleted folder.')
    })

    it('the second tap of a double tap on Delete does nothing in the dialog', async () => {
      await open(['Projects'], FILES)
      await menu('Alpha')
      const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000)
      fireEvent.click(button('Delete'))
      clock.mockReturnValue(10_390)
      fireEvent.click(screen.getByTestId('modal-backdrop'))
      fireEvent.click(button('Delete'))
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
      clock.mockReturnValue(10_410)
      fireEvent.click(screen.getByTestId('modal-backdrop'))
      clock.mockRestore()
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(names()).toHaveLength(4)
    })

    it('a delete that fails keeps the project and is logged', async () => {
      const phone = await open(['Projects'], FILES)
      phone.sessions[0].store.remove = async () => { throw new Error('locked') }
      await ask('Alpha')
      await userEvent.click(button('Delete'))
      await settle()
      expect(names()[0]).toBe('Alpha')
      expect(phone.file('projects/a.md')).toBe(FILES['projects/a.md'])
      expect(phone.file(LOG)).toContain('projects/a.md  not deleted: locked')
    })
  })

  it('an open menu closes when its project is gone', async () => {
    const phone = await open(['Projects'], FILES)
    await menu('Alpha')
    fromElsewhere(phone, 'projects/a.md', null)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(() => { phone.back() })
    await title('Settings')
  })
})

describe('Issue log', () => {
  const lines = () => screen.queryAllByRole('listitem').map((l) => l.textContent)

  it('says so when there is nothing', async () => {
    await open(['Issue log'])
    expect(await screen.findByText('No problems recorded.')).toBeInTheDocument()
  })

  it('shows a refused write', async () => {
    const phone = await openReal()
    await phone.session.store.write('projects/bad.md', 'no frontmatter')
    await userEvent.click(button('Issue log'))
    expect(await screen.findByText(/projects\/bad\.md/)).toBeInTheDocument()
  })

  it('newest first, at most 200 lines', async () => {
    const phone = await open()
    await phone.local.write(LOG, Array.from({ length: 250 }, (_, i) => `line ${i + 1}\n`).join(''))
    await userEvent.click(button('Issue log'))
    await screen.findByText('line 250')
    expect(lines()).toHaveLength(200)
    expect(lines()[0]).toBe('line 250')
    expect(lines().at(-1)).toBe('line 51')
  })

  it('a log that cannot be read is not shown as empty', async () => {
    const phone = await open()
    vi.spyOn(phone.local, 'read').mockRejectedValueOnce(new Error('broken'))
    await userEvent.click(button('Issue log'))
    await settle()
    expect(screen.queryByText('No problems recorded.')).toBeNull()
    expect(phone.local.files[LOG]).toContain('could not be read: broken')
  })
})
