import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import App from '../App'
import { configureIdSuffix, nextTaskId } from '../model/ids'
import { MemoryFileStore } from '../storage/fileStore'
import type { SyncStatus } from '../sync/connection'
import type { SyncDeps, SyncSession } from '../sync/start'
import { MemoryDocStorage } from '../sync/storage'
import { MemorySettings } from './settings'
import { StoreSwitch, type SyncModule, type SyncSetup } from './useSync'
import type { BoardApi } from './Board'
import { addInboxItem } from '../model/inbox'
import { editTask } from '../model/tasks'
import { Space } from '../sync/space'
import { decode, encode, type Frame } from '../sync/protocol'

const NOW = new Date(2026, 11, 7, 10, 0)
const TODAY = '2026-12-07'
const SPACE = 'A'.repeat(21) + 'a'
const OTHER = 'B'.repeat(21) + 'b'
const SECRET = 's'.repeat(22)
const SECRET2 = 't'.repeat(22)
const code = (space: string, secret = SECRET) => `flow1.${space}.${secret}`
const LOG = 'flow-issues.log'

const PROJECT = `---
title: Garden
status: active
created: 2026-11-01
tasks:
  - id: t1
    title: Water the roses
    status: todo
    created: 2026-11-01
---
`
const seed = (): Record<string, string> => ({
  'inbox.md': '---\nitems:\n  - id: i1\n    text: Buy seeds\n    created: 2026-12-01\n---\n',
  'projects/garden.md': PROJECT,
})

/** A socket that never opens (no server in tests): the connection stays at "Syncing…". */
class QuietSocket {
  readyState = 0
  onopen: unknown = null
  onmessage: unknown = null
  onclose: unknown = null
  onerror: unknown = null
  send() {}
  close() {}
}

function setup(opts: {
  files?: Record<string, string>; settings?: MemorySettings; load?: () => Promise<SyncModule>; deps?: Partial<SyncDeps>
  onReady?: (api: BoardApi) => void; startTimeoutMs?: number; store?: MemoryFileStore; docs?: Map<string, MemoryDocStorage>
} = {}) {
  const store = opts.store ?? new MemoryFileStore(opts.files ?? seed())
  const settings = opts.settings ?? new MemorySettings()
  const docs = opts.docs ?? new Map<string, MemoryDocStorage>()
  const storageFor = (id: string) => {
    if (!docs.has(id)) docs.set(id, new MemoryDocStorage())
    return docs.get(id)!
  }
  let loads = 0
  const sync: SyncSetup = {
    load: () => { loads++; return opts.load ? opts.load() : import('../sync/start') },
    storageFor,
    baseUrl: 'http://sync.test',
    deps: {
      createSpace: async () => ({ spaceId: SPACE, secret: SECRET }),
      rotate: async (_url, p) => ({ spaceId: p.spaceId, secret: SECRET2 }),
      socket: () => new QuietSocket() as unknown as WebSocket,
      ...opts.deps,
    },
    startTimeoutMs: opts.startTimeoutMs,
  }
  render(<App store={store} settings={settings} now={() => NOW} sync={sync} onReady={opts.onReady} />)
  return { store, settings, docs, user: userEvent.setup(), loads: () => loads }
}

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Settings' }))
  const region = await screen.findByRole('region', { name: 'Settings' })
  // Settings → Sync is a lazy chunk.
  await waitFor(() => expect(region.querySelector('.settings-sync')).not.toBeNull())
  return within(region)
}

const logLines = (store: MemoryFileStore) => (store.files[LOG] ?? '').split('\n').filter(Boolean)
const noScaryWords = () => expect(document.body.textContent ?? '').not.toMatch(/error|warning/i)

afterEach(async () => {
  cleanup()
  // Let a session stopped by unmounting finish, and leave ids plain for other tests.
  await new Promise((r) => setTimeout(r, 0))
  configureIdSuffix(null)
})

describe('Settings → Sync (off)', () => {
  it('a build without a sync server (no sync passed) shows no Sync section at all', async () => {
    render(<App store={new MemoryFileStore(seed())} settings={new MemorySettings()} now={() => NOW} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Settings' }))
    const region = await screen.findByRole('region', { name: 'Settings' })
    expect(within(region).getByText(/^Flow \d+\.\d+\.\d+$/)).toBeInTheDocument()
    expect(within(region).queryByRole('heading', { name: 'Sync' })).toBeNull()
    expect(region.querySelector('.settings-sync')).toBeNull()
    expect(within(region).queryByRole('button', { name: 'Start syncing' })).toBeNull()
  })

  it('shows the off state; sync code is not loaded until asked', async () => {
    const { user, loads } = setup()
    const s = await openSettings(user)
    expect(s.getByRole('heading', { name: 'Sync' })).toBeInTheDocument()
    expect(s.getByText('Sync this Flow folder with your other devices')).toBeInTheDocument()
    expect(s.getByRole('button', { name: 'Start syncing' })).toBeInTheDocument()
    expect(s.getByRole('button', { name: 'Join with a code' })).toBeInTheDocument()
    expect(s.queryByLabelText('Pairing code')).toBeNull()
    expect(loads()).toBe(0)
    noScaryWords()
  })

  it('Start syncing stores syncCode in settings (never in the folder), shows the status line, and new ids get a suffix', async () => {
    const { user, store, settings } = setup()
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    expect(await settings.get('syncCode')).toBe(code(SPACE))
    for (const text of Object.values(store.files)) {
      expect(text).not.toContain(SECRET)
      expect(text).not.toContain(SPACE)
    }
    expect(nextTaskId([{ id: 't1' }])).toMatch(/^t2-[0-9a-z]{4}$/)
    expect(s.getByRole('button', { name: 'Show code' })).toBeInTheDocument()
    expect(s.getByRole('button', { name: 'New code' })).toBeInTheDocument()
    expect(s.getByRole('button', { name: 'Stop syncing on this device' })).toBeInTheDocument()
    // The board still shows the folder's data through the synced store.
    await user.click(screen.getByRole('button', { name: 'Board' }))
    expect(await screen.findByText('Water the roses')).toBeInTheDocument()
    noScaryWords()
  })

  it('a failed start (server unreachable) changes nothing on screen; the reason goes to flow-issues.log', async () => {
    const { user, store, settings } = setup({ deps: { createSpace: async () => { throw new Error('fetch failed') } } })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(logLines(store).some((l) => l.includes('  sync  ') && l.includes('fetch failed'))).toBe(true))
    expect(await settings.get('syncCode')).toBeUndefined()
    expect(s.getByText('Sync this Flow folder with your other devices')).toBeInTheDocument()
    await waitFor(() => expect(s.getByRole('button', { name: 'Start syncing' })).toBeEnabled())
    noScaryWords()
  })

  it('Join with a code: an invalid code shows nothing new, keeps the field and value, and logs the reason', async () => {
    const { user, store, settings } = setup()
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    const field = s.getByLabelText('Pairing code')
    await user.type(field, 'not a code')
    await user.click(s.getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(logLines(store).some((l) => l.includes('  sync  ') && l.includes('not a pairing code'))).toBe(true))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(s.getByLabelText('Pairing code')).toHaveValue('not a code')
    expect(await settings.get('syncCode')).toBeUndefined()
    expect(store.files['projects/garden.md']).toBe(PROJECT)
    noScaryWords()
  })

  it('joining a new space over a folder with data asks first (focus on Cancel); Escape moves nothing', async () => {
    const { user, store, settings } = setup()
    const s = await openSettings(user)
    const before = { ...store.files }
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Join this sync space?' })
    expect(dialog).toHaveTextContent(`This folder's current files will be moved to before-sync-${TODAY} inside your Flow folder, then the synced files will be downloaded.`)
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(store.files).toEqual(before)
    expect(await settings.get('syncCode')).toBeUndefined()
  })

  it('a backdrop click cancels too', async () => {
    const { user, store, settings } = setup()
    const s = await openSettings(user)
    const before = { ...store.files }
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    await screen.findByRole('alertdialog')
    await user.click(screen.getByTestId('modal-backdrop'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(store.files).toEqual(before)
    expect(await settings.get('syncCode')).toBeUndefined()
  })

  it('Join moves the synced files into before-sync-<today>/; they are not loaded as projects', async () => {
    const files = { ...seed(), 'README.md': '# Flow\n', 'deleted/old-2026-11-01.md': PROJECT }
    const { user, store, settings } = setup({ files })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    expect(await settings.get('syncCode')).toBe(code(OTHER))
    expect(store.files[`before-sync-${TODAY}/projects/garden.md`]).toBe(PROJECT)
    expect(store.files[`before-sync-${TODAY}/inbox.md`]).toBe(seed()['inbox.md'])
    expect(store.files['projects/garden.md']).toBeUndefined()
    // Not synced files stay where they are.
    expect(store.files['README.md']).toBe('# Flow\n')
    expect(store.files['deleted/old-2026-11-01.md']).toBe(PROJECT)
    await user.click(screen.getByRole('button', { name: 'Board' }))
    await screen.findByRole('region', { name: 'To do' })
    expect(screen.queryByText('Water the roses')).toBeNull()
    expect(screen.queryByText('Garden')).toBeNull()
    noScaryWords()
  })

  it('joining over a folder with no data (an empty parking lot) asks nothing and moves nothing', async () => {
    const { user, store, settings } = setup({ files: { 'inbox.md': '---\nitems: []\n---\n' } })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await settings.get('syncCode')).toBe(code(OTHER))
    expect(Object.keys(store.files).some((p) => p.startsWith('before-sync-'))).toBe(false)
  })

  it('a second before-sync folder on the same day gets -2', async () => {
    const files = { ...seed(), [`before-sync-${TODAY}/projects/old.md`]: PROJECT }
    const { user, store } = setup({ files })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(`moved to before-sync-${TODAY}-2 inside your Flow folder`)
    await user.click(within(dialog).getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(store.files[`before-sync-${TODAY}-2/projects/garden.md`]).toBe(PROJECT))
    expect(store.files[`before-sync-${TODAY}/projects/old.md`]).toBe(PROJECT)
  })
})

describe('Settings → Sync (on)', () => {
  it('rejoining a space this device already holds asks nothing and moves nothing (§13.4)', async () => {
    const { user, store, settings, docs } = setup()
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    await user.click(s.getByRole('button', { name: 'Stop syncing on this device' }))
    await waitFor(() => expect(s.getByText('Sync this Flow folder with your other devices')).toBeInTheDocument())
    expect((await docs.get(SPACE)!.keys()).length).toBeGreaterThan(0)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(SPACE, SECRET2))
    await user.click(s.getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await settings.get('syncCode')).toBe(code(SPACE, SECRET2))
    expect(Object.keys(store.files).some((p) => p.startsWith('before-sync-'))).toBe(false)
    expect(store.files['projects/garden.md']).toBe(PROJECT)
  })

  it('Stop syncing on this device removes syncCode, keeps every file, and new ids are plain again', async () => {
    const { user, store, settings } = setup()
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    const files = Object.fromEntries(Object.entries(store.files).filter(([p]) => p !== LOG))
    await user.click(s.getByRole('button', { name: 'Stop syncing on this device' }))
    await waitFor(() => expect(s.getByText('Sync this Flow folder with your other devices')).toBeInTheDocument())
    expect(await settings.get('syncCode')).toBeFalsy()
    for (const [p, text] of Object.entries(files)) expect(store.files[p]).toBe(text)
    expect(store.files['projects/garden.md']).toBe(PROJECT)
    expect(nextTaskId([{ id: 't1' }])).toBe('t2')
    noScaryWords()
  })

  it('Show code reveals the code with Copy and a QR code; New code stores and shows the new code', async () => {
    const { user, settings } = setup()
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    expect(s.queryByText(code(SPACE))).toBeNull()
    await user.click(s.getByRole('button', { name: 'Show code' }))
    expect(s.getByText(code(SPACE))).toBeInTheDocument()
    expect(s.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(await s.findByRole('img', { name: 'Pairing code as a QR code' })).toBeInTheDocument()
    await user.click(s.getByRole('button', { name: 'New code' }))
    await waitFor(() => expect(s.getByText(code(SPACE, SECRET2))).toBeInTheDocument())
    expect(await settings.get('syncCode')).toBe(code(SPACE, SECRET2))
  })

  it('starts on launch when a code is stored', async () => {
    const settings = new MemorySettings()
    await settings.set('syncCode', code(SPACE))
    const { user, loads } = setup({ settings })
    const s = await openSettings(user)
    expect(await s.findByText('Syncing…')).toBeInTheDocument()
    expect(loads()).toBe(1)
  })

  it('status line texts for each SyncStatus (denied → Not syncing, outdated → Not syncing — update Flow)', async () => {
    const settings = new MemorySettings()
    await settings.set('syncCode', code(SPACE))
    let emit: (s: SyncStatus) => void = () => {}
    const real = await import('../sync/start')
    const fake: SyncModule = {
      ...real,
      startSync: async (inner) => {
        let current: SyncStatus = 'syncing'
        const listeners = new Set<(s: SyncStatus) => void>()
        emit = (s) => { current = s; for (const cb of listeners) cb(s) }
        const session: SyncSession = {
          store: inner,
          code: code(SPACE),
          status: () => current,
          onStatus: (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
          stop: async () => {},
          rotate: async () => code(SPACE, SECRET2),
        }
        return session
      },
    }
    const { user } = setup({ settings, load: async () => fake })
    const s = await openSettings(user)
    const line = await s.findByText('Syncing…')
    const texts: [SyncStatus, string][] = [
      ['synced', 'Synced'],
      ['offline', 'Offline — changes will sync later'],
      ['denied', 'Not syncing'],
      ['outdated', 'Not syncing — update Flow'],
      ['syncing', 'Syncing…'],
    ]
    for (const [status, text] of texts) {
      act(() => emit(status))
      expect(line).toHaveTextContent(new RegExp(`^${text}$`))
      noScaryWords()
    }
  })
})

/** A socket that opens at once and answers hello like the server: ok for `secret`, denied for any other. */
class ServerSocket {
  static secret = SECRET
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: unknown = null
  constructor() {
    setTimeout(() => { this.readyState = 1; this.onopen?.() }, 0)
  }
  send(data: string) {
    const f = decode(data)
    if (f?.t !== 'hello') return
    const answer: Frame = f.secret === ServerSocket.secret ? { t: 'ok' } : { t: 'denied', reason: 'secret' }
    setTimeout(() => this.onmessage?.({ data: encode(answer) }), 0)
  }
  close() { this.readyState = 3 }
}

describe('Settings → Sync (Not syncing: the code was replaced elsewhere)', () => {
  it('offers Join with a code; the new code of the same space rejoins (merge, nothing moved) and syncing recovers', async () => {
    ServerSocket.secret = SECRET2 // New code was made on another device: this device's code is refused.
    const settings = new MemorySettings()
    await settings.set('syncCode', code(SPACE))
    const { user, store, docs } = setup({ settings, deps: { socket: () => new ServerSocket() as unknown as WebSocket } })
    const s = await openSettings(user)
    expect(await s.findByText('Not syncing')).toBeInTheDocument()
    const files = { ...store.files }
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(SPACE, SECRET2))
    await user.click(s.getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(s.getByText(/^(Syncing…|Synced)$/)).toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await settings.get('syncCode')).toBe(code(SPACE, SECRET2))
    expect(Object.keys(store.files).some((p) => p.startsWith('before-sync-'))).toBe(false)
    expect(store.files['projects/garden.md']).toBe(files['projects/garden.md'])
    expect(store.files['inbox.md']).toBe(files['inbox.md'])
    expect((await docs.get(SPACE)!.keys()).length).toBeGreaterThan(0)
    expect(s.queryByLabelText('Pairing code')).toBeNull()
    noScaryWords()
  })
})

describe('switching stores', () => {
  it('a change made while joining (folder moved aside) lands in the joined space only, never with the moved-aside data', async () => {
    let api: BoardApi | null = null
    // Starting the joined session waits until the test lets it go (the window in question).
    let go: () => void = () => {}
    const gate = new Promise<void>((r) => { go = r })
    const real = await import('../sync/start')
    const slow: SyncModule = { ...real, startSync: async (...args) => { await gate; return real.startSync(...args) } }
    const { user, store, docs } = setup({ onReady: (a) => { api = a }, load: async () => slow })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Join with a code' }))
    await user.type(s.getByLabelText('Pairing code'), code(OTHER))
    await user.click(s.getByRole('button', { name: 'Join' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Join' }))
    // Straight after confirming, before the joined store has loaded: a quick capture arrives.
    act(() => {
      api!.apply((d) => addInboxItem(d, 'Captured while joining', TODAY))
      // A change to the old folder's data (a project that is being moved aside).
      api!.apply((d) => editTask(d, 'garden/t1', { title: 'Water the tulips' }, TODAY))
    })
    await new Promise((r) => setTimeout(r, 10))
    go()
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    await waitFor(() => expect(store.files['inbox.md'] ?? '').toContain('Captured while joining'))
    expect(store.files['inbox.md']).not.toContain('Buy seeds')
    expect(store.files[`before-sync-${TODAY}/inbox.md`]).toBe(seed()['inbox.md'])
    expect(store.files['projects/garden.md']).toBeUndefined()
    // The joined space holds the new item and none of the moved-aside data.
    cleanup()
    await new Promise((r) => setTimeout(r, 20))
    const space = await Space.open(OTHER, docs.get(OTHER)!)
    expect(space.text('inbox.md')).toContain('Captured while joining')
    expect(space.text('inbox.md')).not.toContain('Buy seeds')
    expect(space.paths()).not.toContain('projects/garden.md')
    expect(store.files['projects/garden.md']).toBeUndefined()
  })

  it('a change made while starting to sync is kept (replayed on the reloaded data)', async () => {
    let api: BoardApi | null = null
    let go: () => void = () => {}
    const gate = new Promise<void>((r) => { go = r })
    const real = await import('../sync/start')
    const slow: SyncModule = { ...real, startSync: async (...args) => { await gate; return real.startSync(...args) } }
    const { user, store } = setup({ onReady: (a) => { api = a }, load: async () => slow })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    act(() => api!.apply((d) => addInboxItem(d, 'Captured while starting', TODAY)))
    await new Promise((r) => setTimeout(r, 10))
    go()
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    await waitFor(() => expect(store.files['inbox.md']).toContain('Captured while starting'))
    expect(store.files['inbox.md']).toContain('Buy seeds')
  })

  it('a start that does not settle in time: the folder is used unsynced (one log line); the late session is then adopted', async () => {
    const settings = new MemorySettings()
    await settings.set('syncCode', code(SPACE))
    let finish: (s: SyncSession) => void = () => {}
    let stopped = false
    const adopted: Map<string, string | null | undefined>[] = []
    const real = await import('../sync/start')
    const fake: SyncModule = { ...real, startSync: () => new Promise<SyncSession>((r) => { finish = r }) }
    const { user, store } = setup({ settings, load: async () => fake, startTimeoutMs: 30 })
    const s = await openSettings(user)
    expect(s.getByText('Sync this Flow folder with your other devices')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Board' }))
    expect(await screen.findByText('Water the roses')).toBeInTheDocument()
    expect(logLines(store).filter((l) => l.includes('took too long'))).toHaveLength(1)
    const late = new MemoryFileStore({ ...store.files, 'projects/garden.md': PROJECT.replace('Water the roses', 'Water the tulips') })
    finish({
      store: late, code: code(SPACE), status: () => 'synced', onStatus: () => () => {},
      stop: async () => { stopped = true }, rotate: async () => code(SPACE),
      adopt: async (edits) => { adopted.push(edits) },
    })
    // The app now uses the session's store (it reloads from it) and Settings shows its state.
    expect(await screen.findByText('Water the tulips')).toBeInTheDocument()
    expect(adopted).toHaveLength(1)
    expect(stopped).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByText('Synced')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop syncing on this device' })).toBeInTheDocument()
  })

  it('an adopted late session takes in what was saved unsynced meanwhile, and what it wrote reaches the app', async () => {
    // This device holds the space; another device made a project the folder does not have yet.
    const docs = new Map<string, MemoryDocStorage>([[SPACE, new MemoryDocStorage()]])
    const held = await Space.open(SPACE, docs.get(SPACE)!)
    held.setText('projects/remote.md', null, PROJECT.replace('title: Garden', 'title: Remote').replace('Water the roses', 'Made on the other device'))
    await held.close()
    const settings = new MemorySettings()
    await settings.set('syncCode', code(SPACE))
    // Starting is slow: the session's write of the remote project waits until the test lets it go.
    let go: () => void = () => {}
    const gate = new Promise<void>((r) => { go = r })
    class Slow extends MemoryFileStore {
      async write(path: string, text: string) {
        if (path === 'projects/remote.md') await gate
        return super.write(path, text)
      }
    }
    let api: BoardApi | null = null
    const store = new Slow(seed())
    const { user } = setup({ settings, store, docs, startTimeoutMs: 30, onReady: (a) => { api = a } })
    await user.click(await screen.findByRole('button', { name: 'Board' }))
    expect(await screen.findByText('Water the roses')).toBeInTheDocument()
    expect(screen.queryByText('Made on the other device')).toBeNull()
    // Unsynced: saved straight to the folder.
    act(() => api!.apply((d) => addInboxItem(d, 'Captured unsynced', TODAY)))
    await waitFor(() => expect(store.files['inbox.md']).toContain('Captured unsynced'))
    go()
    // Adopted: the app reloads from the session's store (the remote project is there now).
    expect(await screen.findByText('Made on the other device')).toBeInTheDocument()
    expect(screen.getByText('Captured unsynced')).toBeInTheDocument()
    expect(store.files['inbox.md']).toContain('Buy seeds')
    // The unsynced save reached the space.
    cleanup()
    await new Promise((r) => setTimeout(r, 20))
    const space = await Space.open(SPACE, docs.get(SPACE)!)
    expect(space.text('inbox.md')).toContain('Captured unsynced')
    expect(space.text('inbox.md')).toContain('Buy seeds')
  })

  it('New code: a failure to store the new code is logged as such (never the code itself)', async () => {
    class Flaky extends MemorySettings {
      async set(key: string, value: unknown) {
        if (key === 'syncCode' && value === code(SPACE, SECRET2)) throw new Error('disk full')
        return super.set(key, value)
      }
    }
    const { user, store } = setup({ settings: new Flaky() })
    const s = await openSettings(user)
    await user.click(s.getByRole('button', { name: 'Start syncing' }))
    await waitFor(() => expect(s.getByText('Syncing…')).toBeInTheDocument())
    await user.click(s.getByRole('button', { name: 'New code' }))
    await waitFor(() => expect(logLines(store).some((l) => l.includes('new code made but not stored') && l.includes('disk full'))).toBe(true))
    expect(store.files[LOG]).not.toContain(SECRET2)
    expect(store.files[LOG]).not.toContain(SECRET)
    noScaryWords()
  })
})

describe('StoreSwitch', () => {
  it('drain waits for a write that passed the gate before hold; held operations go to the new store; retired views never write', async () => {
    const a = new MemoryFileStore()
    const b = new MemoryFileStore()
    let release: () => void = () => {}
    const slow = Object.assign(Object.create(a), {
      write: (p: string, t: string) => new Promise<void>((r) => { release = () => { a.files[p] = t; r() } }),
    }) as MemoryFileStore
    const sw = new StoreSwitch(slow)
    const old = sw.view()
    const inFlight = old.write('inbox.md', 'old')
    await Promise.resolve()
    sw.hold({ retire: true })
    const fresh = sw.view()
    let drained = false
    const d = sw.drain().then(() => { drained = true })
    await new Promise((r) => setTimeout(r, 5))
    expect(drained).toBe(false)
    release()
    await d
    await inFlight
    expect(a.files['inbox.md']).toBe('old')
    const heldOld = old.write('notes.md', 'from old data')
    const heldNew = fresh.write('notes.md', 'new')
    sw.set(b)
    await Promise.all([heldOld, heldNew])
    expect(b.files['notes.md']).toBe('new')
    await old.write('x.md', 'late')
    expect(b.files['x.md']).toBeUndefined()
    expect(await old.read('notes.md')).toBe('new')
  })

  it('record notes each written path with the base of its first write (removed: null; written again after: \'\'), until takeRecord', async () => {
    const a = new MemoryFileStore()
    const sw = new StoreSwitch(a)
    const v = sw.view()
    await v.write('inbox.md', 'before record', 'b0')
    sw.record()
    await v.write('inbox.md', 'one', 'b1')
    await v.write('inbox.md', 'two', 'one')
    await v.write('notes.md', 'n', '')
    await v.remove('projects/garden.md')
    await v.write('days/2026-12-07.md', 'x', 'd0')
    await v.remove('days/2026-12-07.md')
    await v.remove('projects/old.md')
    await v.write('projects/old.md', 'again', '')
    expect([...sw.takeRecord()]).toEqual([
      ['inbox.md', 'b1'], ['notes.md', ''], ['projects/garden.md', null], ['days/2026-12-07.md', null], ['projects/old.md', ''],
    ])
    await v.write('inbox.md', 'after', 'two')
    expect([...sw.takeRecord()]).toEqual([])
  })

  it('a write or remove through a retired view is logged (path only), never applied', async () => {
    const a = new MemoryFileStore()
    const b = new MemoryFileStore()
    const sw = new StoreSwitch(a)
    const old = sw.view()
    sw.hold({ retire: true })
    sw.set(b)
    await old.write('projects/garden.md', 'secret text')
    await old.remove('inbox.md')
    expect(b.files['projects/garden.md']).toBeUndefined()
    const lines = logLines(b)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/  projects\/garden\.md  not saved: the folder was moved aside to join$/)
    expect(lines[1]).toMatch(/  inbox\.md  not saved: the folder was moved aside to join$/)
    expect(b.files[LOG]).not.toContain('secret text')
  })
})
