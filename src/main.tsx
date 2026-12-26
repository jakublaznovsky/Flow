import { StrictMode, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { addInboxItem } from './model/inbox'
import { seedFiles } from './devSeed'
import { localDate } from './model/dates'
import FolderSetup from './ui/FolderSetup'
import QuickCapture from './ui/QuickCapture'
import { logIssue } from './storage/flowRepo'
import type { BoardApi } from './ui/Board'
import { MemoryFileStore, type FileStore } from './storage/fileStore'
import { MemorySettings } from './ui/settings'
import { MemoryDocStorage, type DocStorage } from './sync/storage'
import { registerShortcut, type ShortcutStatus } from './shortcut'
import { syncUrl } from './syncUrl'
import { closeSync, type SyncSetup } from './ui/useSync'

// Browser dev: in-memory store seeded with example data (nothing persists).
const store = new MemoryFileStore(seedFiles(localDate()))

// The sync server, baked in at build time (CI sets VITE_SYNC_URL); dev talks to `wrangler dev`.
const SYNC_URL = syncUrl(import.meta.env)
/** Sync for the app, or undefined when this build has no server. The sync code (and Automerge) loads only when used. */
const syncSetup = (storageFor: (spaceId: string) => DocStorage): SyncSetup | undefined =>
  SYNC_URL ? { load: () => import('./sync/load').then((m) => m.loadSync()), storageFor, baseUrl: SYNC_URL } : undefined

const rootEl = document.getElementById('root')!

async function renderBrowser() {
  const settings = new MemorySettings()
  // Browser dev: documents in memory too (nothing persists, like the folder and the settings).
  const docs = new Map<string, DocStorage>()
  const sync = syncSetup((spaceId) => {
    if (!docs.has(spaceId)) docs.set(spaceId, new MemoryDocStorage())
    return docs.get(spaceId)!
  })
  // Dev-only `?fakeAi=1`: a canned Claude client (no key, no network) for checking the AI panel by eye.
  let ai: ComponentProps<typeof App>['ai']
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('fakeAi')) {
    const { fakeAiClient } = await import('./ai/fake')
    await settings.set('anthropicApiKey', 'fake')
    ai = () => fakeAiClient
  }
  createRoot(rootEl).render(
    <StrictMode>
      <App store={store} settings={settings} ai={ai} sync={sync} />
    </StrictMode>,
  )
}

// Tauri-only modules are imported dynamically so the browser build/tests never load them.
async function renderTauri() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  const { emit, listen } = await import('@tauri-apps/api/event')
  const { invoke } = await import('@tauri-apps/api/core')
  const label = getCurrentWindow().label

  if (label === 'capture') {
    const win = getCurrentWindow()
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') void win.hide() })
    createRoot(rootEl).render(
      <StrictMode>
        <QuickCapture onSubmit={(text) => { void emit('flow:capture', text).then(() => win.hide()) }} />
      </StrictMode>,
    )
    return
  }

  const [{ exists }, { open }, { register, unregister }, { Window }, { TauriSettings }, { TauriFileStore }] = await Promise.all([
    import('@tauri-apps/plugin-fs'),
    import('@tauri-apps/plugin-dialog'),
    import('@tauri-apps/plugin-global-shortcut'),
    import('@tauri-apps/api/window'),
    import('./tauriSettings'),
    import('./storage/tauriFileStore'),
  ])
  const settings = new TauriSettings()
  const SHORTCUT = 'CommandOrControl+Shift+Space'
  const SHORTCUT_LABEL = /Mac/i.test(navigator.userAgent) ? 'Cmd+Shift+Space' : 'Ctrl+Shift+Space'

  // Registered once per app run, outside React (StrictMode would register → unregister → register).
  // The global shortcut shows and focuses the capture window; only failures reach the issue log.
  const registerQuickCapture = (store: FileStore) => registerShortcut(
    {
      register: (acc, handler) => register(acc, (ev) => { if (ev.state === 'Pressed') handler() }),
      unregister: (acc) => unregister(acc),
    },
    SHORTCUT,
    () => {
      void Window.getByLabel('capture').then(async (cap) => {
        await cap?.show()
        await cap?.setFocus()
      }).catch(() => {})
    },
    (reason) => { void logIssue(store, 'shortcut', reason) },
  )

  // App's onReady only listens for captured text, which lands in the inbox.
  const onReady = (board: BoardApi) => {
    let un: (() => void) | undefined
    let cancelled = false
    void listen<string>('flow:capture', (ev) => board.apply((d) => addInboxItem(d, ev.payload, board.today()))).then((f) => {
      if (cancelled) f()
      else un = f
    })
    return () => {
      cancelled = true
      un?.()
    }
  }

  // Closing the main window must also close the hidden capture window, or the process lingers.
  // Registered before the folder setup screen so quitting from setup also exits.
  void getCurrentWindow().onCloseRequested(async () => {
    // Sync: finish queued work and save (and send) local changes first, best effort (≤ 2 s).
    await closeSync()
    await (await Window.getByLabel('capture'))?.destroy()
  })

  // Mic next to the search box: Windows voice typing only (Rust `start_dictation` presses Win+H).
  const dictate = /Windows/.test(navigator.userAgent) ? () => invoke<void>('start_dictation') : undefined

  // Sync documents live in the app data dir ($APPDATA/sync/<spaceId>/), never in the Flow folder.
  // The capture window never syncs: its text reaches this window as an event (onReady above).
  const sync = syncSetup((spaceId) => {
    let storage: Promise<DocStorage> | null = null
    const get = () => (storage ??= import('./sync/tauriDocStorage').then((m) => new m.TauriDocStorage(spaceId)))
    return {
      load: async (key) => (await get()).load(key),
      save: async (key, bytes) => (await get()).save(key, bytes),
      keys: async () => (await get()).keys(),
    }
  })

  const folder = await settings.get<string>('folder')
  const showApp = (dir: string) => {
    const store = new TauriFileStore(dir)
    // The folder's path goes with the space's records: another folder is moved aside before syncing.
    const appSync = sync && { ...sync, folder: dir }
    const root = createRoot(rootEl)
    const renderApp = (shortcut?: ShortcutStatus) => root.render(
      <StrictMode>
        <App store={store} settings={settings} onReady={onReady} shortcut={shortcut} dictate={dictate} sync={appSync} />
      </StrictMode>,
    )
    renderApp()
    void registerQuickCapture(store).then((ok) => renderApp({ ok, label: SHORTCUT_LABEL }))
  }

  // An out-of-$HOME folder loses its runtime scope grant on restart; fall back to setup then.
  let valid = false
  try { valid = !!folder && (await exists(folder)) } catch { valid = false }
  if (folder && valid) return showApp(folder)

  const root = createRoot(rootEl)
  root.render(
    <FolderSetup
      onChoose={() => {
        // Open at the previously chosen folder (if any) so re-confirming it is one click.
        void open({ directory: true, recursive: true, ...(folder ? { defaultPath: folder } : {}) }).then(async (picked) => {
          if (typeof picked !== 'string') return
          await settings.set('folder', picked)
          root.unmount()
          showApp(picked)
        }).catch(() => {})
      }}
    />,
  )
}

if ('__TAURI_INTERNALS__' in window) renderTauri().catch(() => {})
else renderBrowser().catch(() => {})
