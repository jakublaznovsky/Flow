import { createContext, useContext } from 'react'
import type { FlowData, ISODate } from '../../model/types'
import type { SyncStatus } from '../../sync/connection'
import type { Settings } from '../../ui/settings'
import type { useFlow } from '../../ui/useFlow'
import type { MobileHost } from '../host'
import type { MobileSession } from '../session'

export type Tab = 'today' | 'board' | 'calendar' | 'parking'

/** The open bottom sheet; opening another replaces it. `ref` is a card's key (`<slug>/<task id>`). */
export type Sheet =
  | { kind: 'capture' }
  | { kind: 'menu'; ref: string }
  | { kind: 'schedule'; ref: string }
  | { kind: 'edit'; ref: string }
  | { kind: 'item'; date: ISODate; onAdded(date: ISODate): void }
  | { kind: 'picker'; inboxId: string }
  | null

/** Settings and its sub-screens, shown in place of the tab. */
export type SettingsScreen = 'settings' | 'projects' | 'issues'

export interface MobileCtx {
  /** Screens only render once the data is loaded, so `data` is never null here. */
  flow: Omit<ReturnType<typeof useFlow>, 'data'> & { data: FlowData }
  settings: Settings
  host: MobileHost
  session: MobileSession
  /** The session's status, live. */
  status: SyncStatus
  openSheet(s: Sheet): void
  closeSheet(): void
  openScreen(s: SettingsScreen): void
  /** One step back: sub-screen → Settings → the tab. */
  closeScreen(): void
  /** `cb` applies text not applied yet; it runs when the app goes to the background, before that is written. Keep `cb` stable; also apply on unmount. Returns the way to take it off again. */
  beforePause(cb: () => void): () => void
  /** Write the last edits, stop and forget the code (the documents stay); the welcome shows at once. */
  stopSyncing(): Promise<void>
  /** Write the last edits, then sync with `code` instead (offered only while the status is `denied`). True: accepted for joining; when the server then refuses it, that ends on the welcome. False: not a code (nothing changes), or it failed (the stored code is opened again). */
  joinWithCode(code: string): Promise<boolean>
}

export const MobileContext = createContext<MobileCtx | null>(null)

/** What the app's screens and sheets share. */
export function useMobile(): MobileCtx {
  const ctx = useContext(MobileContext)
  if (!ctx) throw new Error('useMobile outside the mobile shell')
  return ctx
}
