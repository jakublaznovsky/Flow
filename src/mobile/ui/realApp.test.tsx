import * as Automerge from '@automerge/automerge'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoryFileStore } from '../../storage/fileStore'
import { FakeSocket, serve } from '../../sync/fakeSocket'
import { fromBase64, toBase64 } from '../../sync/protocol'
import { Space } from '../../sync/space'
import { MemoryDocStorage } from '../../sync/storage'
import { SyncedFileStore } from '../../sync/syncedFileStore'
import { MemorySettings, SYNC_CODE } from '../../ui/settings'
import type { MobileHost } from '../host'
import { MobileApp } from './MobileApp'

/** The whole phone app: only the phone itself and the network are stand-ins. */

const SPACE = `${'A'.repeat(21)}a`
const CODE = `flow1.${SPACE}.${'s'.repeat(22)}`
const LOG = 'flow-issues.log'
const TODAY = '2026-12-07'
const PROJECT = (title: string, task: string) =>
  `---\ntitle: ${title}\nstatus: active\ncolor: "#000"\ncreated: 2026-12-01\ntasks:\n  - id: t1\n    title: ${task}\n    status: today\n    planned: ${TODAY}\n    created: 2026-12-01\n---\n`

/** What stays on a phone when the app is gone. */
interface Disk { docs: MemoryDocStorage; cache: MemoryDocStorage; local: MemoryFileStore; settings: MemorySettings }
function newDisk(): Disk {
  const settings = new MemorySettings()
  void settings.set(SYNC_CODE, CODE)
  return { docs: new MemoryDocStorage(), cache: new MemoryDocStorage(), local: new MemoryFileStore(), settings }
}
/** The disk as it is now: what a killed app still does later never reaches the copy. */
async function killed(disk: Disk): Promise<Disk> {
  const copy = newDisk()
  for (const [k, v] of disk.docs.docs) copy.docs.docs.set(k, v.slice())
  for (const [k, v] of disk.cache.docs) copy.cache.docs.set(k, v.slice())
  Object.assign(copy.local.files, disk.local.files)
  await copy.settings.set('drafts', await disk.settings.get('drafts'))
  cleanup()
  return copy
}

let sockets: FakeSocket[] = []
let closing: (() => Promise<unknown>)[] = []
beforeEach(() => { sockets = [] })
afterEach(async () => {
  cleanup()
  for (const close of closing.splice(0)) await close()
})

/** Start the app on `disk`; `server` is the other side of its socket (without one the phone is offline). */
async function start(disk: Disk, server?: Space) {
  const pauses = new Set<() => void>()
  const host: MobileHost = {
    settings: disk.settings,
    deps: {
      storageFor: () => disk.docs, cacheFor: () => disk.cache, local: disk.local, baseUrl: 'http://sync.test',
      socket: (url) => {
        const s = new FakeSocket(url)
        sockets.push(s)
        if (server) queueMicrotask(() => serve(s, server))
        return s as unknown as WebSocket
      },
    },
    load: async () => {
      const m = await import('../session')
      return { ...m, openMobile: async (...args) => {
        const session = await m.openMobile(...args)
        if (session) closing.push(() => session.stop())
        return session
      } }
    },
    onBack: () => () => {}, onResume: () => () => {}, showTheme: () => {},
    onPause: (cb) => { pauses.add(cb); return () => { pauses.delete(cb) } },
    now: () => new Date(2026, 11, 7, 10, 0),
  }
  render(<MobileApp host={host} />)
  return { pause: async () => { act(() => { for (const cb of pauses) cb() }); await settle() } }
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const button = (name: string) => screen.getByRole('button', { name })
const tabs = () => screen.findByRole('navigation', { name: 'Tabs' })
const captureField = () => screen.getByRole('textbox', { name: 'Capture a thought' })
const note = () => screen.getByRole('textbox', { name: 'Today\'s note' })
async function capture(text: string) {
  await userEvent.click(button('Capture'))
  await userEvent.type(captureField(), text)
}
async function parked() {
  await userEvent.click(button('Parking'))
  return [...document.querySelectorAll('.m-parked p')].map((p) => p.textContent)
}

/** The index of `docs`, as a newer Flow would leave it. */
const newerIndex = (docs: MemoryDocStorage) =>
  Automerge.change(Automerge.load<{ schema: number }>(docs.docs.get('index')!), (d) => { d.schema = 2 })

describe('the app on a real session', () => {
  it('a captured thought is there after a pause and the end of the app', async () => {
    const disk = newDisk()
    const app = await start(disk)
    await tabs()
    await capture('remember the milk{Enter}')
    await app.pause()
    await start(await killed(disk))
    await tabs()
    expect(await parked()).toEqual(['remember the milk'])
  })

  it('a space already written by a newer Flow opens read-only; nothing in it changes', async () => {
    const disk = newDisk()
    const app = await start(disk)
    await tabs()
    await capture('kept{Enter}')
    await app.pause()
    const next = await killed(disk)
    const stored = Automerge.save(newerIndex(next.docs))
    next.docs.docs.set('index', stored)
    await start(next)
    expect(await screen.findByRole('status')).toHaveTextContent('Not syncing — update Flow')
    expect(screen.queryByRole('navigation')).toBeNull()
    await settle()
    expect(next.docs.docs.get('index')).toEqual(stored)
    expect(next.local.files[LOG]).toContain('update Flow')
    expect(next.local.files[LOG]).not.toContain('not saved')
  })

  it('a newer Flow writes while the app runs: read-only at once, and what was being typed is there after the update', async () => {
    const disk = newDisk()
    const docs = new MemoryDocStorage()
    const server = await Space.open(SPACE, docs)
    closing.push(() => server.close())
    const app = await start(disk, server)
    await tabs()
    await capture('kept{Enter}')
    await capture('half a tho')
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'Went for a w' } })
    await app.pause() // stores the draft and the note so far
    fireEvent.change(note(), { target: { value: 'Went for a walk' } })
    await server.flush()
    const before = disk.docs.docs.get('index')!.slice()

    // The computer was updated: its server connection now sends an index with a newer schema.
    let index = newerIndex(docs)
    let state = Automerge.initSyncState()
    const socket = sockets.at(-1)!
    const send = () => {
      const [next, msg] = Automerge.generateSyncMessage(index, state)
      state = next
      if (msg) socket.deliver({ t: 'sync', doc: 'index', msg: toBase64(msg) })
    }
    socket.server = (f) => {
      if (f.t !== 'sync' || f.doc !== 'index') return
      queueMicrotask(() => {
        ;[index, state] = Automerge.receiveSyncMessage(index, state, fromBase64(f.msg)!)
        send()
      })
    }
    await act(async () => { send() })
    expect(await screen.findByRole('status')).toHaveTextContent('Not syncing — update Flow')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(socket.closedWith).toBe(1000)
    await app.pause()

    const next = await killed(disk)
    next.docs.docs.set('index', before) // stands in for an app that knows the schema
    await start(next)
    await tabs()
    await waitFor(() => expect(note()).toHaveValue('Went for a walk'))
    await userEvent.click(button('Capture'))
    expect(captureField()).toHaveValue('half a tho')
    await userEvent.click(button('Close'))
    expect(await parked()).toEqual(['kept'])
  })

  it('a project deleted and created again under the same name starts empty, on the phone and on the computer', async () => {
    const folder = new MemoryFileStore({ 'projects/garden.md': PROJECT('Garden', 'Old task') })
    const docs = new MemoryDocStorage()
    const computer = await Space.open(SPACE, docs)
    const store = await SyncedFileStore.open(folder, computer, () => TODAY, docs)
    closing.push(async () => { await store.close(); await computer.close() })
    const disk = newDisk()
    const app = await start(disk, computer)
    await tabs()
    expect(await screen.findByText('Old task')).toBeInTheDocument()

    await userEvent.click(button('Settings'))
    await userEvent.click(button('Projects'))
    await userEvent.click(button('Project menu for Garden'))
    await userEvent.click(button('Delete'))
    await act(async () => { await new Promise((r) => setTimeout(r, 410)) }) // past the double-tap guard
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Garden')).toBeNull())
    await userEvent.type(screen.getByRole('textbox', { name: 'New project' }), 'Garden{Enter}')
    await app.pause()

    await waitFor(() => expect(folder.files['projects/garden.md']).toContain('tasks: []'))
    expect(folder.files['projects/garden.md']).not.toContain('Old task')
    await start(await killed(disk))
    await tabs()
    expect(screen.queryByText('Old task')).toBeNull()
    await userEvent.click(button('Settings'))
    await userEvent.click(button('Projects'))
    expect(screen.getByText('Garden')).toBeInTheDocument()
  })
})
