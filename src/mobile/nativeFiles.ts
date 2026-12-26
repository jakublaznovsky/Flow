import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem, type Encoding, type FilesystemPlugin } from '@capacitor/filesystem'

/** The part of Capacitor's Filesystem used here (the tests have one in memory). */
export type FsApi = Pick<FilesystemPlugin, 'readFile' | 'writeFile' | 'deleteFile' | 'readdir' | 'mkdir' | 'rename'>

/** Being written: may be incomplete, so never read or listed. */
const TMP = '.tmp'
/** Written completely, not yet in place of the file it replaces. */
const NEW = '.new'

/**
 * The app's private data. On iOS that is `Library/NoCloud`, which iCloud and Finder backups leave
 * out: the plugin makes it with the first folder in it and marks it so on every call.
 */
const privateDirectory = () => (Capacitor.getPlatform() === 'ios' ? Directory.LibraryNoCloud : Directory.Data)

/** Android and iOS reject with these codes (messages differ); the browser version has only a message. */
const isMissing = (e: unknown) =>
  codeOf(e) === 'OS-PLUG-FILE-0008' || (codeOf(e) === undefined && /^(File|Entry) does not exist\.$/.test(messageOf(e)))
const isExisting = (e: unknown) =>
  codeOf(e) === 'OS-PLUG-FILE-0010' || (codeOf(e) === undefined && messageOf(e) === 'Current directory does already exist.')
const codeOf = (e: unknown) => (e as { code?: string } | null)?.code
const messageOf = (e: unknown) => (e as { message?: string } | null)?.message ?? ''

/** True for a name `NativeFiles` needs for itself. */
export const isReserved = (path: string) => path.endsWith(TMP) || path.endsWith(NEW)

/**
 * Files under one folder of the app's private data (`privateDirectory`). Contents are text in
 * `encoding`, or base64 without one.
 *
 * The plugin's `rename` is not atomic: on Android and iOS it deletes the target, then moves. So a
 * write goes `x.tmp` → `x.new` → `x`, and a read takes `x.new` first. If the app is killed at any
 * point, `x` or a complete `x.new` is there. A write first finishes an earlier one that stopped at
 * `x.new`, which may be the only complete copy.
 *
 * Not covered: where Android's own rename fails, its library copies the file instead, and a kill
 * during a copy to `x.new` leaves it incomplete. Within one folder that rename is not expected to fail.
 *
 * Work on one path runs in call order. A listing runs alone, because the plugin fails or leaves
 * files out when they are renamed meanwhile. Only a missing file reads as null; any other
 * error rejects.
 */
export class NativeFiles {
  private readonly root: string
  private readonly fs: FsApi
  private readonly directory = privateDirectory()
  /** The last operation per path, and the last listing; they never reject. */
  private readonly tails = new Map<string, Promise<unknown>>()
  private listing: Promise<unknown> = Promise.resolve()
  /** Folders made in this run. */
  private readonly made = new Set<string>()
  private making: Promise<unknown> = Promise.resolve()

  constructor(root: string, fs: FsApi = Filesystem) {
    this.root = root
    this.fs = fs
  }

  read(path: string, encoding?: Encoding): Promise<string | null> {
    return this.onPath(path, () => this.readNow(path, encoding))
  }

  write(path: string, data: string, encoding?: Encoding): Promise<void> {
    return this.onPath(path, () => this.writeNow(path, data, encoding))
  }

  /** Replaces the contents with `change(contents)`, with no other operation on the path in between. */
  update(path: string, change: (data: string | null) => string, encoding?: Encoding): Promise<void> {
    return this.onPath(path, async () => this.writeNow(path, change(await this.readNow(path, encoding)), encoding))
  }

  remove(path: string): Promise<void> {
    return this.onPath(path, async () => {
      for (const p of [path + NEW, path, path + TMP]) {
        await this.fs.deleteFile({ path: this.full(p), directory: this.directory }).catch((e) => { if (!isMissing(e)) throw e })
      }
    })
  }

  /**
   * The names of the files directly in `dir` ('' = the root folder). The folder is made first, so
   * "missing" never has to be told from a real failure: whatever the listing rejects with is one.
   */
  list(dir: string): Promise<string[]> {
    const result = Promise.all([this.listing, ...this.tails.values()]).then(async () => {
      const path = dir === '' ? this.root : this.full(dir)
      await this.makeDir(path)
      const { files } = await this.fs.readdir({ path, directory: this.directory })
      const names = files.filter((f) => f.type === 'file' && !f.name.endsWith(TMP))
        .map((f) => (f.name.endsWith(NEW) ? f.name.slice(0, -NEW.length) : f.name))
      return [...new Set(names)]
    })
    this.listing = result.catch(() => {})
    return result
  }

  // --- internals ---------------------------------------------------------------------------------

  private full(path: string): string {
    return `${this.root}/${path}`
  }

  private onPath<T>(path: string, op: () => Promise<T>): Promise<T> {
    const result = Promise.all([this.listing, this.tails.get(path)]).then(op)
    const tail = result.catch(() => {}).then(() => { if (this.tails.get(path) === tail) this.tails.delete(path) })
    this.tails.set(path, tail)
    return result
  }

  private async readNow(path: string, encoding?: Encoding): Promise<string | null> {
    const pending = await this.readFile(path + NEW, encoding)
    if (pending === null) return this.readFile(path, encoding)
    // Finish the interrupted write. If that fails, `x.new` stays and is read again.
    await this.rename(path + NEW, path).catch(() => {})
    return pending
  }

  private async readFile(path: string, encoding?: Encoding): Promise<string | null> {
    try {
      return (await this.fs.readFile({ path: this.full(path), directory: this.directory, encoding })).data as string // a Blob only for files stored as one
    } catch (e) {
      if (isMissing(e)) return null
      throw e
    }
  }

  private async writeNow(path: string, data: string, encoding?: Encoding): Promise<void> {
    const full = this.full(path)
    const noDir = await this.makeDir(full.slice(0, full.lastIndexOf('/')))
    await this.fs.writeFile({ path: full + TMP, data, directory: this.directory, encoding }).catch((e) => { throw noDir ?? e })
    await this.rename(path + NEW, path).catch((e) => { if (!isMissing(e)) throw e })
    await this.rename(path + TMP, path + NEW)
    await this.rename(path + NEW, path)
  }

  private rename(from: string, to: string): Promise<void> {
    return this.fs.rename({ from: this.full(from), to: this.full(to), directory: this.directory, toDirectory: this.directory })
  }

  /**
   * One at a time: two overlapping calls for the same new folder make one of them fail on Android.
   * Never rejects: resolves to the error of a folder that may not be there (what uses it next tells),
   * and the next call tries again.
   */
  private makeDir(path: string): Promise<unknown> {
    const result = this.making.then(async () => {
      if (this.made.has(path)) return undefined
      try {
        await this.fs.mkdir({ path, directory: this.directory, recursive: true })
      } catch (e) {
        if (!isExisting(e)) return e
      }
      this.made.add(path)
      return undefined
    })
    this.making = result
    return result
  }
}
