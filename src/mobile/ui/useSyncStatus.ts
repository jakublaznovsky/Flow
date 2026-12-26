import { useCallback, useSyncExternalStore } from 'react'
import type { SyncStatus } from '../../sync/connection'
import type { MobileSession } from '../session'

const useSession = <T>(session: MobileSession | null, read: () => T): T => {
  const subscribe = useCallback((cb: () => void) => session?.onStatus(cb) ?? (() => {}), [session])
  return useSyncExternalStore(subscribe, read)
}

/** The session's status, live; `syncing` while there is no session yet. */
export function useSyncStatus(session: MobileSession | null): SyncStatus {
  return useSession(session, () => session?.status() ?? 'syncing')
}

/** Whether the space was written by a newer Flow, live. */
export function useReadOnly(session: MobileSession | null): boolean {
  return useSession(session, () => session?.readOnly() ?? false)
}
