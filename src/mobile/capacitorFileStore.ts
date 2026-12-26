import { Encoding } from '@capacitor/filesystem'
import type { FileStore } from '../storage/fileStore'
import { join } from '../storage/safePath'
import { isReserved, NativeFiles, type FsApi } from './nativeFiles'

/** An append rewrites the whole file, so it must not grow for ever. Only the issue log is appended to. */
const MAX_LINES = 500
const newest = (text: string) => (text.match(/[^\n]*\n|[^\n]+/g) ?? []).slice(-MAX_LINES).join('')

/** Throws for a path that could leave the store's folder, or that `NativeFiles` uses itself. */
function check(path: string): void {
  join('', path)
  if (isReserved(path)) throw new Error(`refused a reserved file name: ${JSON.stringify(path)}`)
}

/**
 * Files on this phone only (the issue log, `deleted/…`): UTF-8 text under `<root>/` in the app's
 * private data. Nothing else changes them, so `watch` never reports.
 */
export class CapacitorFileStore implements FileStore {
  private readonly files: NativeFiles

  constructor(root: string, fs?: FsApi) {
    this.files = new NativeFiles(root, fs)
  }

  async list(dir: string): Promise<string[]> {
    if (dir !== '') check(dir)
    return this.files.list(dir)
  }

  async read(path: string): Promise<string | null> {
    check(path)
    return this.files.read(path, Encoding.UTF8)
  }

  async write(path: string, text: string): Promise<void> {
    check(path)
    await this.files.write(path, text, Encoding.UTF8)
  }

  /** Keeps the newest `MAX_LINES` lines of the file. */
  async append(path: string, text: string): Promise<void> {
    check(path)
    await this.files.update(path, (prev) => newest((prev ?? '') + text), Encoding.UTF8)
  }

  async remove(path: string): Promise<void> {
    check(path)
    await this.files.remove(path)
  }

  async watch(): Promise<() => void> {
    return () => {}
  }
}
