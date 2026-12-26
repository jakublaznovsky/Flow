import { Capacitor } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeFs } from './fakes'
import { NativeFiles } from './nativeFiles'

afterEach(() => vi.restoreAllMocks())

/** Every directory the plugin is called with while a file is written, listed, read and removed. */
async function directoriesUsed(platform: string): Promise<Set<unknown>> {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform)
  const fs = new FakeFs()
  const used = new Set<unknown>()
  for (const name of ['readFile', 'writeFile', 'deleteFile', 'readdir', 'mkdir', 'rename'] as const) {
    const real = fs[name] as (options: unknown) => Promise<unknown>
    Object.assign(fs, { [name]: (options: { directory?: string; toDirectory?: string }) => {
      used.add(options.directory)
      if (name === 'rename') used.add(options.toDirectory)
      return real(options)
    } })
  }
  const files = new NativeFiles('sync/s1', fs)
  await files.write('a', 'text')
  await files.list('')
  await files.read('a')
  await files.remove('a')
  return used
}

describe('NativeFiles', () => {
  it('on iOS uses only the folder that backups leave out', async () => {
    expect(await directoriesUsed('ios')).toEqual(new Set(['LIBRARY_NO_CLOUD']))
  })

  it('on Android uses the app\'s private data', async () => {
    expect(await directoriesUsed('android')).toEqual(new Set(['DATA']))
  })
})
