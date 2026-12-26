import { useCallback, useSyncExternalStore } from 'react'
import type { SyncStatus } from '../../sync/connection'
import type { MobileSession } from '../session'

/** The session's status, live; `syncing` while there is no session yet. */
export function useSyncStatus(session: MobileSession | null): SyncStatus {
  const subscribe = useCallback((cb: () => void) => session?.onStatus(cb) ?? (() => {}), [session])
  return useSyncExternalStore(subscribe, () => session?.status() ?? 'syncing')
}
