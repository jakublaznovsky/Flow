import type { FsApi } from './nativeFiles'
import type { PrefsApi, SecureApi } from './mobileSettings'

/** An error as the native plugins reject with it (`message` + `code`). */
export function pluginError(code: string, message = 'native wording'): Error {
  return Object.assign(new Error(message), { code: `OS-PLUG-FILE-${code}` })
}

/**
 * Capacitor's native Filesystem in memory (tests only), as its Android and iOS sources behave:
 * nothing is atomic (a write empties the file first; a rename deletes the target, then moves),
 * a missing file, a missing parent and an existing directory reject, and calls overlap.
 * `onStep` runs before every change to the disk; throwing there is a crash or a disk error.
 */
export class FakeFs implements FsApi {
  files = new Map<string, Uint8Array<ArrayBuffer>>()
  dirs = new Set<string>()
  onStep: (step: string) => void = () => {}

  /** The same disk after a restart. */
  restarted(): FakeFs {
    const next = new FakeFs()
    next.files = new Map(this.files)
    next.dirs = new Set(this.dirs)
    return next
  }

  readFile: FsApi['readFile'] = async ({ path, encoding }) => {
    await tick()
    const bytes = this.files.get(path)
    if (!bytes) throw pluginError('0008')
    return { data: encoding ? new TextDecoder().decode(bytes) : btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')) }
  }

  writeFile: FsApi['writeFile'] = async ({ path, data, encoding }) => {
    await tick()
    if (!this.dirs.has(parent(path))) throw pluginError('0011')
    this.step(`empty ${path}`)
    this.files.set(path, new Uint8Array())
    await tick()
    this.step(`fill ${path}`)
    const text = data as string
    this.files.set(path, encoding ? new TextEncoder().encode(text) : Uint8Array.from(atob(text), (c) => c.charCodeAt(0)))
    return { uri: path }
  }

  deleteFile: FsApi['deleteFile'] = async ({ path }) => {
    await tick()
    if (!this.files.has(path)) throw pluginError('0008')
    this.step(`delete ${path}`)
    this.files.delete(path)
  }

  rename: FsApi['rename'] = async ({ from, to }) => {
    await tick()
    const bytes = this.files.get(from)
    if (!bytes) throw pluginError('0008')
    if (!this.dirs.has(parent(to))) throw pluginError('0011')
    if (this.files.has(to)) {
      this.step(`delete ${to}`)
      this.files.delete(to)
      await tick()
    }
    this.step(`move ${from}`)
    this.files.delete(from)
    this.files.set(to, bytes)
  }

  mkdir: FsApi['mkdir'] = async ({ path, recursive }) => {
    await tick()
    if (this.dirs.has(path)) throw pluginError('0010')
    if (!recursive && path.includes('/') && !this.dirs.has(parent(path))) throw pluginError('0011')
    await tick()
    if (this.dirs.has(path)) throw pluginError('0013') // made by an overlapping call meanwhile
    for (let p = path; p !== ''; p = parent(p)) this.dirs.add(p)
  }

  readdir: FsApi['readdir'] = async ({ path }) => {
    await tick()
    if (!this.dirs.has(path)) throw pluginError('0008')
    const found = [
      ...[...this.files.keys()].map((p) => ({ p, type: 'file' as const })),
      ...[...this.dirs].map((p) => ({ p, type: 'directory' as const })),
    ].filter(({ p }) => parent(p) === path)
    await tick()
    // Each entry's attributes are read after the listing: one gone meanwhile fails the whole call.
    if (found.some(({ p, type }) => type === 'file' && !this.files.has(p))) throw pluginError('0013')
    return { files: found.map(({ p, type }) => ({ name: p.slice(path.length + 1), type, size: 0, mtime: 0, uri: p })) }
  }

  private step(name: string): void {
    this.onStep(name)
  }
}

export class FakePrefs implements PrefsApi {
  values = new Map<string, string>()
  keys: PrefsApi['keys'] = async () => ({ keys: [...this.values.keys()] })
  get: PrefsApi['get'] = async ({ key }) => ({ value: this.values.get(key) ?? null })
  set: PrefsApi['set'] = async ({ key, value }) => { this.values.set(key, value) }
  remove: PrefsApi['remove'] = async ({ key }) => { this.values.delete(key) }
}

export class FakeSecure implements SecureApi {
  values = new Map<string, string>()
  getItem: SecureApi['getItem'] = async (key) => this.values.get(key) ?? null
  setItem: SecureApi['setItem'] = async (key, value) => { this.values.set(key, value) }
  removeItem: SecureApi['removeItem'] = async (key) => { this.values.delete(key) }
}

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const tick = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })
