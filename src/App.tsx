import { lazy, Suspense } from 'react'
import type { AiClient } from './ai/claude'
import { localDate } from './model/dates'
import type { FileStore } from './storage/fileStore'
import Board, { type BoardApi } from './ui/Board'
import type { Settings } from './ui/settings'
import { useSync, type SyncSetup } from './ui/useSync'
import type { ShortcutStatus } from './shortcut'

// The join dialog is loaded only when it is needed.
const JoinDialog = lazy(() => import('./ui/JoinDialog'))

interface Props {
  store: FileStore
  settings: Settings
  now?: () => Date
  onReady?: (api: BoardApi) => void | (() => void)
  /** Claude client for an API key (tests and the browser dev fake); defaults to the real SDK. */
  ai?: (apiKey: string) => AiClient
  /** Quick-capture shortcut state (Tauri only); omitted in the browser, so Settings shows no line. */
  shortcut?: ShortcutStatus
  /** Starts Windows voice typing (Tauri on Windows only); shows the mic next to the search box. */
  dictate?: () => Promise<void>
  /** Sync between devices (Settings → Sync); omitted = no Sync section and the folder is used as is. */
  sync?: SyncSetup
}

function SyncedApp({ sync, ...props }: Props & { sync: SyncSetup }) {
  const { store, settings, now } = props
  const { store: current, props: syncProps, dialog } = useSync(store, settings, sync, () => localDate((now ?? (() => new Date()))()))
  if (!current) return null
  return (
    <>
      <Board {...props} store={current} sync={syncProps} />
      {dialog && <Suspense fallback={null}><JoinDialog today={dialog.today} onConfirm={dialog.onConfirm} onCancel={dialog.onCancel} /></Suspense>}
    </>
  )
}

export default function App({ sync, ...props }: Props) {
  if (sync) return <SyncedApp {...props} sync={sync} />
  return <Board {...props} />
}
