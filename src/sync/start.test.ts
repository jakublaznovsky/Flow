import { afterEach, describe, expect, it } from 'vitest'
import { configureIdSuffix, nextTaskId } from '../model/ids'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from '../ui/settings'
import { startSync, SYNC_CODE } from './start'
import { MemoryDocStorage } from './storage'

const TODAY = '2026-12-07'
const SECRET = 's'.repeat(22)
const code = (space: string) => `flow1.${space}.${SECRET}`

/** A socket that never opens (no server in tests). */
class QuietSocket {
  readyState = 0
  onopen: unknown = null
  onmessage: unknown = null
  onclose: unknown = null
  onerror: unknown = null
  send() {}
  close() {}
}

async function start(space: string) {
  const settings = new MemorySettings()
  await settings.set(SYNC_CODE, code(space))
  const docs = new MemoryDocStorage()
  const s = await startSync(new MemoryFileStore(), settings, () => docs, 'http://sync.test', () => TODAY, {
    socket: () => new QuietSocket() as unknown as WebSocket,
  })
  if (!s) throw new Error('not started')
  return s
}

const project = [{ id: 't1' }]
const suffixed = () => /^t2-[0-9a-z]{4}$/.test(nextTaskId(project))

afterEach(() => configureIdSuffix(null))

describe('id suffix while sessions run', () => {
  it('stopping an older (late) session keeps the suffix for a session still running; the last stop clears it', async () => {
    const late = await start('A'.repeat(21) + 'a')
    const live = await start('B'.repeat(21) + 'b')
    expect(suffixed()).toBe(true)
    await late.stop()
    expect(suffixed()).toBe(true)
    // A second stop of the same session does not count twice.
    await late.stop()
    expect(suffixed()).toBe(true)
    await live.stop()
    expect(nextTaskId(project)).toBe('t2')
  })
})
