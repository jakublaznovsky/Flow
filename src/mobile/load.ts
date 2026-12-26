import { initAutomerge } from '../sync/load'

/** The phone's lazy door to its sync session (and Automerge), like src/sync/load.ts for the desktop. */
export async function loadSession(): Promise<typeof import('./session')> {
  await initAutomerge()
  return import('./session')
}
