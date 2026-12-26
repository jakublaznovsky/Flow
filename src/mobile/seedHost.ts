import { seedFiles } from '../devSeed'
import { localDate } from '../model/dates'
import { encodeCode } from '../sync/pairing'
import { SYNC_CODE } from '../ui/settings'
import { browserHost } from './browserHost'
import type { MobileHost } from './host'

/** A server that never answers. */
const deadSocket = () => ({ readyState: 0, send() {}, close() {} }) as unknown as WebSocket

/** Browser dev with `?seed=1`: already paired, with the example data in its space; nothing leaves the page. */
export async function seedHost(): Promise<MobileHost> {
  const host = browserHost()
  host.deps.socket = deadSocket
  await host.settings.set(SYNC_CODE, encodeCode({ spaceId: 'S'.repeat(21) + 'A', secret: 's'.repeat(22) }))
  return {
    ...host,
    load: async () => {
      const m = await host.load()
      return {
        ...m,
        openMobile: async (settings, deps, today) => {
          const session = await m.openMobile(settings, deps, today)
          if (session && (await session.store.list('projects')).length === 0) {
            for (const [path, text] of Object.entries(seedFiles(localDate(host.now())))) await session.store.write(path, text)
          }
          return session
        },
      }
    },
  }
}
