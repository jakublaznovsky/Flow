import { MemoryFileStore } from '../storage/fileStore'
import { MemoryDocStorage, type DocStorage } from '../sync/storage'
import { syncUrl } from '../syncUrl'
import { MemorySettings } from '../ui/settings'
import type { MobileHost } from './host'

/** Storage per space, kept for as long as the page is open. */
function memoryStorage(): (spaceId: string) => DocStorage {
  const spaces = new Map<string, DocStorage>()
  return (spaceId) => {
    if (!spaces.has(spaceId)) spaces.set(spaceId, new MemoryDocStorage())
    return spaces.get(spaceId)!
  }
}

/** Browser dev: everything in memory, nothing persists. No camera, back button or background. */
export function browserHost(): MobileHost {
  return {
    settings: new MemorySettings(),
    deps: {
      storageFor: memoryStorage(),
      cacheFor: memoryStorage(),
      local: new MemoryFileStore(),
      baseUrl: syncUrl(import.meta.env),
    },
    load: () => import('./load').then((m) => m.loadSession()),
    onBack: () => () => {},
    onPause: () => () => {},
    onResume: () => () => {},
    showTheme: () => {},
    now: () => new Date(),
  }
}
