import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { addTask } from '../../model/tasks'
import { SYNC_CODE } from '../../ui/settings'
import { BottomSheet } from './BottomSheet'
import { CODE, fakeHost, OTHER_CODE } from './fakeHost'
import { MobileApp } from './MobileApp'
import { useMobile, type MobileCtx } from './mobileContext'

// The Today placeholder with a door to the context, for what later screens will do.
let ctx: MobileCtx
vi.mock('./TodayTab', async (original) => {
  const { TodayTab } = await original<typeof import('./TodayTab')>()
  return { TodayTab: () => { ctx = useMobile(); return <TodayTab /> } }
})

const PROJECT = 'projects/a.md'
const files = () => ({
  'inbox.md': '---\nitems: []\n---\n',
  [PROJECT]: '---\ntitle: A\nstatus: active\ncolor: "#000"\ncreated: 2026-12-01\ntasks:\n'
    + '  - id: t1\n    title: Now\n    status: today\n    planned: 2026-12-07\n    created: 2026-12-01\n'
    + '  - id: t2\n    title: Next day\n    status: todo\n    created: 2026-12-01\n    scheduled: 2026-12-08\n---\n',
})
const button = (name: string) => screen.getByRole('button', { name })
const welcome = () => screen.findByRole('heading', { name: 'Flow syncs with your computer.' })
const todayTab = () => screen.findByRole('navigation', { name: 'Tabs' })
/** Lets everything already started finish. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })

async function paired() {
  const phone = fakeHost({ files: files(), code: CODE })
  render(<MobileApp host={phone.host} />)
  await todayTab()
  return phone
}
async function unpaired() {
  const phone = fakeHost({ files: files() })
  render(<MobileApp host={phone.host} />)
  await screen.findByRole('button', { name: 'Enter code' })
  return phone
}
async function join(code = CODE) {
  await userEvent.click(button('Enter code'))
  await userEvent.type(screen.getByRole('textbox', { name: 'Pairing code' }), code)
  await userEvent.click(button('Join'))
}

describe('welcome', () => {
  it('without a code: the title and the ways in; Scan code only with a scanner', async () => {
    await unpaired()
    await welcome()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Enter code', 'Start a new Flow'])
  })

  it('without a sync URL: only the title, and nothing is opened', async () => {
    const phone = fakeHost({ code: CODE })
    phone.host.deps.baseUrl = ''
    const { container } = render(<MobileApp host={phone.host} />)
    await welcome()
    await settle()
    expect(container.textContent).toBe('Flow syncs with your computer.')
    expect(phone.log).toEqual([])
  })

  it('Join waits for a valid code; Today opens once the space is ready', async () => {
    const phone = await unpaired()
    await userEvent.click(button('Enter code'))
    const field = screen.getByRole('textbox', { name: 'Pairing code' })
    expect(field).toHaveFocus()
    await userEvent.type(field, 'abc')
    expect(button('Join')).toBeDisabled()
    await userEvent.clear(field)
    await userEvent.type(field, ` ${CODE} `)
    await userEvent.click(button('Join'))
    expect(await screen.findByText('Syncing…')).toBeInTheDocument()
    await waitFor(() => expect(phone.sessions).toHaveLength(1))
    act(() => phone.sessions[0].setStatus('offline'))
    expect(await screen.findByText('Offline — changes will sync later')).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).toBeNull()
    phone.sessions[0].setReady()
    await todayTab()
    expect(button('Today')).toHaveAttribute('aria-current', 'page')
    expect(phone.sessions[0].code).toBe(CODE)
  })

  it.each(['denied', 'outdated'] as const)('a join answered with %s: back on the buttons, code forgotten, status kept', async (status) => {
    const phone = await unpaired()
    await join()
    await waitFor(() => expect(phone.sessions).toHaveLength(1))
    act(() => phone.sessions[0].setStatus(status))
    expect(await screen.findByText(status === 'denied' ? 'Not syncing' : 'Not syncing — update Flow')).toBeInTheDocument()
    expect(button('Enter code')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    await waitFor(async () => expect(await phone.settings.get(SYNC_CODE)).toBeNull())
    expect(phone.sessions[0].stopped).toBe(true)
  })

  it('Cancel leaves the join and forgets the code', async () => {
    const phone = await unpaired()
    await join()
    await waitFor(() => expect(phone.sessions).toHaveLength(1))
    await userEvent.click(button('Cancel'))
    expect(button('Start a new Flow')).toBeInTheDocument()
    expect(screen.queryByText('Syncing…')).toBeNull()
    await waitFor(async () => expect(await phone.settings.get(SYNC_CODE)).toBeNull())
    phone.sessions[0].setReady()
    await settle()
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('a space the phone already holds opens even when the code is refused at once', async () => {
    const phone = fakeHost({ files: files() })
    const load = phone.host.load
    phone.host.load = async () => {
      const m = await load()
      return { ...m, joinMobile: async (...args) => {
        const s = (await m.joinMobile(...args))!
        phone.sessions[0].setStatus('denied')
        return { ...s, ready: Promise.resolve() }
      } }
    }
    render(<MobileApp host={phone.host} />)
    await screen.findByRole('button', { name: 'Enter code' })
    await join()
    await todayTab()
    await settle()
    expect(phone.log).not.toContain('stop')
  })

  it('Start a new Flow opens Today; when it fails, the buttons return with the offline line', async () => {
    const phone = await unpaired()
    phone.fail.add('new')
    await userEvent.click(button('Start a new Flow'))
    expect(await screen.findByText('Offline — changes will sync later')).toBeInTheDocument()
    phone.fail.clear()
    await userEvent.click(button('Start a new Flow'))
    await todayTab() // without waiting for the server
    expect(phone.sessions).toHaveLength(1)
  })

  it('Cancel while the server does not answer: joining works at once, and a late answer is closed', async () => {
    const phone = fakeHost({ files: files() })
    const load = phone.host.load
    let answer = () => {}
    phone.host.load = async () => {
      const m = await load()
      return { ...m, startNewMobile: async (...args) => {
        await new Promise<void>((resolve) => { answer = resolve })
        return m.startNewMobile(...args)
      } }
    }
    render(<MobileApp host={phone.host} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Start a new Flow' }))
    await settle()
    await userEvent.click(button('Cancel'))
    answer()
    await waitFor(() => expect(phone.sessions[0]?.stopped).toBe(true))
    await join(OTHER_CODE)
    await waitFor(() => expect(phone.sessions).toHaveLength(2))
    phone.sessions[1].setReady()
    await todayTab()
  })

  it('Scan code joins with a scanned code; a cancelled scan changes nothing, another QR code is not synced', async () => {
    const phone = fakeHost({ files: files() })
    const scan = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce('https://example.com').mockResolvedValue(CODE)
    phone.host.scan = scan
    render(<MobileApp host={phone.host} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Scan code' }))
    expect(screen.queryByText('Not syncing')).toBeNull()
    await userEvent.click(button('Scan code'))
    expect(await screen.findByText('Not syncing')).toBeInTheDocument()
    expect(phone.log).toEqual(['open'])
    await userEvent.click(button('Scan code'))
    await waitFor(() => expect(phone.sessions).toHaveLength(1))
  })

  it('the other buttons wait while scanning', async () => {
    const phone = fakeHost()
    let scanned = (_: string | null) => {}
    phone.host.scan = () => new Promise((resolve) => { scanned = resolve })
    render(<MobileApp host={phone.host} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Scan code' }))
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled()
    await act(async () => scanned(null))
    for (const b of screen.getAllByRole('button')) expect(b).toBeEnabled()
  })

  it('Cancel while the sync code still loads: nothing is joined', async () => {
    const phone = await unpaired()
    const load = phone.host.load
    let loaded = () => {}
    phone.host.load = async () => { await new Promise<void>((resolve) => { loaded = resolve }); return load() }
    await join()
    await settle()
    await userEvent.click(button('Cancel'))
    loaded()
    await settle()
    expect(phone.log).not.toContain('join')
  })

  it('back closes the code field', async () => {
    const phone = await unpaired()
    await userEvent.click(button('Enter code'))
    let handled = false
    act(() => { handled = phone.back() })
    expect(handled).toBe(true)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(phone.back()).toBe(false)
  })
})

describe('a stored code the phone reports as missing (a locked Keychain)', () => {
  async function locked() {
    const phone = fakeHost({ files: files(), code: CODE })
    const get = phone.settings.get.bind(phone.settings)
    phone.settings.get = async () => undefined
    render(<MobileApp host={phone.host} />)
    await screen.findByRole('button', { name: 'Enter code' })
    return { phone, unlock: () => { phone.settings.get = get } }
  }

  it('is looked for again on resume', async () => {
    const { phone, unlock } = await locked()
    unlock()
    act(() => phone.resume())
    await todayTab()
    expect(phone.sessions[0].code).toBe(CODE)
  })

  it('resume with truly no code keeps the typed text', async () => {
    const phone = await unpaired()
    await userEvent.click(button('Enter code'))
    await userEvent.type(screen.getByRole('textbox'), 'flow1.')
    act(() => phone.resume())
    await settle()
    expect(phone.log).toEqual(['open', 'open'])
    expect(screen.getByRole('textbox')).toHaveValue('flow1.')
  })

  it('a read that rejects on resume shows Try again', async () => {
    const { phone } = await locked()
    phone.fail.add('open')
    act(() => phone.resume())
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('Start a new Flow opens it instead of overwriting it', async () => {
    const { phone, unlock } = await locked()
    unlock()
    await userEvent.click(button('Start a new Flow'))
    await todayTab()
    expect(phone.log).not.toContain('new')
    expect(phone.sessions[0].code).toBe(CODE)
  })

  it('joining another code opens it too', async () => {
    const { phone, unlock } = await locked()
    unlock()
    await join(OTHER_CODE)
    await todayTab()
    expect(phone.log).not.toContain('join')
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
  })

  it('a scan that ends after resume opened it changes nothing', async () => {
    const phone = fakeHost({ files: files(), code: CODE })
    const get = phone.settings.get.bind(phone.settings)
    phone.settings.get = async () => undefined
    let scanned = (_: string | null) => {}
    phone.host.scan = () => new Promise((resolve) => { scanned = resolve })
    render(<MobileApp host={phone.host} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Scan code' }))
    phone.settings.get = get
    act(() => phone.resume())
    await todayTab()
    await act(async () => scanned(OTHER_CODE))
    await settle()
    expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument()
    expect(phone.log).not.toContain('join')
    expect(phone.sessions[0].stopped).toBe(false)
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
  })

  it('Cancel during that look keeps the code', async () => {
    const { phone, unlock } = await locked()
    unlock()
    const load = phone.host.load
    let opened = () => {}
    phone.host.load = async () => {
      const m = await load()
      return { ...m, openMobile: async (...args) => {
        const s = await m.openMobile(...args)
        await new Promise<void>((resolve) => { opened = resolve })
        return s
      } }
    }
    await userEvent.click(button('Start a new Flow'))
    await settle()
    await userEvent.click(button('Cancel'))
    opened()
    await settle()
    expect(phone.sessions[0].stopped).toBe(true)
    expect(phone.log).not.toContain('stop')
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
  })

  it('is not opened again after Stop syncing, even when it could not be cleared', async () => {
    const phone = await paired()
    phone.fail.add('stop')
    await act(() => ctx.stopSyncing())
    act(() => phone.resume())
    await settle()
    await welcome()
    expect(phone.log.filter((l) => l === 'open')).toHaveLength(1)
  })
})

describe('opening', () => {
  it('a stored code opens at once, also offline with no documents', async () => {
    const phone = fakeHost({ code: CODE })
    const load = phone.host.load
    phone.host.load = async () => {
      const m = await load()
      return { ...m, openMobile: async (...args) => {
        const s = (await m.openMobile(...args))!
        phone.sessions[0].setStatus('offline')
        return { ...s, ready: new Promise<void>(() => {}) }
      } }
    }
    render(<MobileApp host={phone.host} />)
    await todayTab()
    expect(ctx.status).toBe('offline')
  })

  it('data that cannot be loaded: one log line and Try again, which loads it again', async () => {
    const phone = fakeHost({ files: files(), code: CODE })
    const get = phone.settings.get.bind(phone.settings)
    phone.settings.get = async (key) => { if (key === 'columnOrder') throw new Error('disk gone'); return get(key) }
    render(<StrictMode><MobileApp host={phone.host} /></StrictMode>)
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(phone.local.files['flow-issues.log'].trim().split('\n')).toEqual([expect.stringContaining('disk gone')])
    phone.settings.get = get
    await userEvent.click(again)
    expect(await screen.findByText('Now')).toBeInTheDocument()
    expect(phone.sessions).toHaveLength(1)
  })

  it('what cannot be opened also takes a code; a code that fails too comes back here', async () => {
    const phone = fakeHost({ files: files(), code: CODE })
    phone.fail.add('open')
    phone.fail.add('join')
    render(<MobileApp host={phone.host} />)
    await screen.findByRole('button', { name: 'Try again' })
    await userEvent.click(button('Enter code'))
    act(() => { phone.back() })
    expect(screen.queryByRole('textbox')).toBeNull()
    await join(OTHER_CODE)
    await screen.findByRole('button', { name: 'Try again' })
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
    phone.fail.clear()
    await join(OTHER_CODE)
    await waitFor(() => expect(phone.sessions).toHaveLength(1))
    act(() => phone.sessions[0].setReady())
    await todayTab()
    expect(await phone.settings.get(SYNC_CODE)).toBe(OTHER_CODE)
  })

  it('opens one session under StrictMode, whose back button works once', async () => {
    const phone = fakeHost({ files: files(), code: CODE })
    render(<StrictMode><MobileApp host={phone.host} /></StrictMode>)
    await todayTab()
    await settle()
    expect(phone.log.filter((l) => l === 'open')).toHaveLength(1)
    expect(phone.sessions).toHaveLength(1)
    await userEvent.click(button('Capture'))
    act(() => { expect(phone.back()).toBe(true) })
    expect(phone.back()).toBe(false)
  })

  it('a code that cannot be read: Try again, never the welcome; the code stays', async () => {
    const phone = fakeHost({ files: files(), code: CODE })
    phone.fail.add('open')
    render(<MobileApp host={phone.host} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Flow' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start a new Flow' })).toBeNull()
    expect(await phone.settings.get(SYNC_CODE)).toBe(CODE)
    phone.fail.clear()
    act(() => phone.resume())
    await todayTab()
  })
})

describe('the app', () => {
  it('five tabs in order; + opens the capture sheet and keeps the tab', async () => {
    await paired()
    const nav = await todayTab()
    expect(within(nav).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Today', 'Board', 'Capture', 'Calendar', 'Parking'])
    for (const b of within(nav).getAllByRole('button')) expect(b).toHaveClass('m-hit')
    await userEvent.click(within(nav).getByRole('button', { name: 'Board' }))
    expect(within(nav).getByRole('button', { name: 'Board' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('button', { name: 'Today' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('heading', { level: 1, name: 'Board' })).toBeInTheDocument()
    await userEvent.click(within(nav).getByRole('button', { name: 'Capture' }))
    expect(screen.getByRole('dialog', { name: 'Capture' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: 'Board' })).toHaveAttribute('aria-current', 'page')
  })

  it('back closes the capture sheet first', async () => {
    const phone = await paired()
    await userEvent.click(button('Capture'))
    let handled = false
    act(() => { handled = phone.back() })
    expect(handled).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { handled = phone.back() })
    expect(handled).toBe(false)
  })

  it('back goes from a sheet to the Settings sub-screen, Settings, then the tab', async () => {
    const phone = await paired()
    await userEvent.click(button('Settings'))
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    act(() => ctx.openScreen('projects'))
    act(() => ctx.openSheet({ kind: 'capture' }))
    act(() => { phone.back() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument()
    act(() => { phone.back() })
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    await userEvent.click(button('Back'))
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument()
    expect(phone.back()).toBe(false)
  })

  it('a tab leaves Settings', async () => {
    const phone = await paired()
    await userEvent.click(button('Settings'))
    await userEvent.click(button('Today'))
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument()
    expect(phone.back()).toBe(false)
  })

  it('resume on the next day shows the new today', async () => {
    const phone = await paired()
    expect(await screen.findByText('Now')).toBeInTheDocument()
    expect(screen.queryByText('Next day')).toBeNull()
    phone.clock.now = new Date(2026, 11, 8, 7, 0)
    act(() => phone.resume())
    expect(await screen.findByText('Next day')).toBeInTheDocument()
    await waitFor(() => expect(phone.sessions[0].files[PROJECT]).not.toContain('scheduled'))
  })

  it('typed and not saved: there again after the phone ended the app; gone once saved, and after Stop syncing', async () => {
    const phone = await paired()
    const capture = () => screen.getByRole('textbox', { name: 'Capture a thought' })
    await userEvent.click(button('Capture'))
    await userEvent.type(capture(), 'half a tho')
    act(() => phone.pause())
    await settle()
    cleanup()

    const next = fakeHost({ files: files(), code: CODE })
    await next.settings.set('drafts', await phone.settings.get('drafts'))
    render(<MobileApp host={next.host} />)
    await todayTab()
    await userEvent.click(button('Capture'))
    expect(capture()).toHaveValue('half a tho')
    await userEvent.type(capture(), 'ught{Enter}')
    expect(await next.settings.get('drafts')).toBeNull()

    await userEvent.click(button('Capture'))
    await userEvent.type(capture(), 'secret')
    act(() => next.pause())
    await settle()
    expect(await next.settings.get('drafts')).toEqual({ capture: 'secret' })
    await act(() => ctx.stopSyncing())
    expect(await next.settings.get('drafts')).toBeNull()
  })

  it('resume wakes the connection, and tells how long the app was away', async () => {
    const phone = await paired()
    act(() => phone.pause())
    phone.clock.now = new Date(2026, 11, 7, 10, 5)
    act(() => phone.resume())
    act(() => phone.resume()) // Android can also report one without a pause
    expect(phone.sessions[0].woken).toEqual([5 * 60_000, 0])
  })

  it('pause stores the last edit', async () => {
    const phone = await paired()
    await settle()
    phone.log.length = 0
    act(() => {
      ctx.flow.apply((d) => addTask(d, 'a', 'Last', 'todo', '2026-12-07'))
      phone.pause()
    })
    await waitFor(() => expect(phone.log).toContain('flush'))
    await settle()
    expect(phone.log).toEqual([`write ${PROJECT}`, 'flush'])
    expect(phone.sessions[0].files[PROJECT]).toContain('Last')
  })

  it('pause stores and logs, also when something typed cannot be applied', async () => {
    const phone = await paired()
    await settle()
    phone.log.length = 0
    const second = vi.fn()
    ctx.beforePause(() => { throw new Error('no text') })
    ctx.beforePause(second)
    act(() => phone.pause())
    await waitFor(() => expect(phone.log).toContain('flush'))
    expect(second).toHaveBeenCalledOnce()
    expect(phone.local.files['flow-issues.log']).toContain('no text')
  })

  it('data of a newer Flow: two lines in place of the tabs, at once and when it comes while running; typed text is kept', async () => {
    const phone = await paired()
    await userEvent.click(button('Capture'))
    await userEvent.type(screen.getByRole('textbox', { name: 'Capture a thought' }), 'half a tho')
    act(() => phone.sessions[0].setStatus('outdated')) // the server is the old one: everything still works
    expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument()
    act(() => phone.sessions[0].setReadOnly())
    expect(screen.getByRole('status')).toHaveTextContent('Not syncing — update Flow')
    expect(screen.getByText(/Update the app on this phone/)).toHaveClass('m-muted')
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => phone.pause())
    await settle()
    expect(await phone.settings.get('drafts')).toEqual({ capture: 'half a tho' })
  })

  it('a refused code later keeps the app open, with its status', async () => {
    const phone = await paired()
    act(() => phone.sessions[0].setStatus('denied'))
    await settle()
    expect(ctx.status).toBe('denied')
    expect(phone.sessions[0].stopped).toBe(false)
  })

  it('stopSyncing writes the last edit, stops, and shows the welcome', async () => {
    const phone = await paired()
    await settle()
    phone.log.length = 0
    await act(async () => {
      ctx.flow.apply((d) => addTask(d, 'a', 'Last', 'todo', '2026-12-07'))
      await ctx.stopSyncing()
    })
    await welcome()
    expect(phone.log).toEqual([`write ${PROJECT}`, 'stop'])
    expect(await phone.settings.get(SYNC_CODE)).toBeNull()
  })

  it('a code that cannot be cleared is logged; the welcome still shows', async () => {
    const phone = await paired()
    phone.fail.add('stop')
    await act(() => ctx.stopSyncing())
    await welcome()
    expect(phone.local.files['flow-issues.log']).toContain('stop failed')
  })

  it('joinWithCode writes the last edit, then opens the new session', async () => {
    const phone = await paired()
    await settle()
    phone.log.length = 0
    await act(async () => {
      ctx.flow.apply((d) => addTask(d, 'a', 'Last', 'todo', '2026-12-07'))
      expect(await ctx.joinWithCode('nonsense')).toBe(false)
      expect(await ctx.joinWithCode(OTHER_CODE)).toBe(true)
    })
    expect(phone.log).toEqual([`write ${PROJECT}`, 'join'])
    expect(phone.sessions[0].stopped).toBe(true)
    expect(screen.queryByRole('navigation')).toBeNull()
    phone.sessions[1].setReady()
    await todayTab()
    expect(ctx.session.code).toBe(OTHER_CODE)
  })

  it('a failed joinWithCode opens the stored code again', async () => {
    const phone = await paired()
    phone.fail.add('join')
    await act(async () => { expect(await ctx.joinWithCode(OTHER_CODE)).toBe(false) })
    await todayTab()
    expect(ctx.session).toBe(phone.sessions[1])
    expect(phone.sessions[1].stopped).toBe(false)
    expect(ctx.session.code).toBe(CODE)
  })
})

describe('BottomSheet', () => {
  function Demo() {
    const [open, setOpen] = useState<'a' | 'b' | null>(null)
    return (
      <>
        <button onClick={() => setOpen('a')}>Open</button>
        {open === 'a' && <BottomSheet key="a" title="First" onClose={() => setOpen(null)}><button onClick={() => setOpen('b')}>Next</button></BottomSheet>}
        {open === 'b' && <BottomSheet key="b" title="Second" onClose={() => setOpen(null)}><input aria-label="Text" autoFocus /></BottomSheet>}
      </>
    )
  }

  it('focus moves in, stays in, and returns, also after one sheet replaced another', async () => {
    render(<Demo />)
    await userEvent.click(button('Open'))
    expect(screen.getByRole('dialog', { name: 'First' })).toHaveFocus()
    await userEvent.click(button('Next'))
    expect(screen.getByRole('textbox')).toHaveFocus()
    await userEvent.tab()
    expect(button('Close')).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('textbox')).toHaveFocus()
    await userEvent.click(button('Close'))
    expect(button('Open')).toHaveFocus()
  })

  it('a tap on the backdrop closes it, a tap inside does not; Escape closes it in the app', async () => {
    await paired()
    await userEvent.click(button('Capture'))
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(button('Capture'))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('Capture')).toHaveFocus()
  })

  it('stays above the on-screen keyboard', async () => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    try {
      render(<Demo />)
      await userEvent.click(button('Open'))
      const root = screen.getByRole('dialog').parentElement!
      expect(root.style.getPropertyValue('--m-keyboard')).toBe('0px')
      viewport.height -= 300
      viewport.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--m-keyboard')).toBe('300px')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
