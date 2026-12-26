import { Capacitor } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeFs, pluginError } from './fakes'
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

  it('opens and saves whatever codes the phone uses for a folder that is missing or already there', async () => {
    const fs = new FakeFs()
    const { mkdir, readdir } = fs
    fs.mkdir = async (o) => { await mkdir(o).catch(() => { throw pluginError('9999', 'exists') }) }
    fs.readdir = async (o) => readdir(o).catch(() => { throw pluginError('9998', 'no such folder') })
    expect(await new NativeFiles('sync/s1', fs).list('')).toEqual([])
    expect(await new NativeFiles('sync/s1', fs).list('days')).toEqual([])
    const again = new NativeFiles('sync/s1', fs) // as after a restart: the folder exists
    expect(await again.list('')).toEqual([])
    await again.write('a', 'text')
    expect(await new NativeFiles('sync/s1', fs).list('')).toEqual(['a'])
  })

  it('makes the folder once', async () => {
    const fs = new FakeFs()
    const mkdir = vi.spyOn(fs, 'mkdir')
    const files = new NativeFiles('sync/s1', fs)
    await files.list('')
    await files.list('')
    await files.write('a', 'text')
    expect(mkdir).toHaveBeenCalledTimes(1)
  })

  it('a folder that cannot be made or read is a failure, never an empty one', async () => {
    const fs = new FakeFs()
    fs.mkdir = async () => { throw pluginError('0013', 'no folder') }
    await expect(new NativeFiles('sync/s1', fs).list('')).rejects.toThrow()
    const other = new FakeFs()
    await new NativeFiles('sync/s1', other).write('a', 'text')
    other.readdir = async () => { throw pluginError('0008') } // "missing", though it was just made
    await expect(new NativeFiles('sync/s1', other).list('')).rejects.toThrow()
  })
})
