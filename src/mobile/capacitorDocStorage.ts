import type { DocStorage } from '../sync/storage'
import { decodeKey, encodeKey } from '../sync/storageKey'
import { NativeFiles, type FsApi } from './nativeFiles'

/** Bytes per `String.fromCharCode` call: a whole document would be too many arguments. */
const CHUNK = 0x8000

function toBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)))
  return btoa(parts.join(''))
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * A space's documents on the phone: `<root>/<spaceId>/<encoded key>.bin` in the app's private data.
 * Another `root` (a cache) keeps its entries out of the space's own `keys()`.
 */
export class CapacitorDocStorage implements DocStorage {
  private readonly files: NativeFiles

  constructor(spaceId: string, fs?: FsApi, root = 'sync') {
    this.files = new NativeFiles(`${root}/${spaceId}`, fs)
  }

  async load(key: string): Promise<Uint8Array | null> {
    const data = await this.files.read(encodeKey(key))
    return data === null ? null : fromBase64(data)
  }

  async save(key: string, bytes: Uint8Array): Promise<void> {
    await this.files.write(encodeKey(key), toBase64(bytes))
  }

  async keys(): Promise<string[]> {
    return (await this.files.list('')).map(decodeKey).filter((key) => key !== null)
  }
}
