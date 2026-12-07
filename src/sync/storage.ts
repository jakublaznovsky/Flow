/** Where a space keeps its documents on this device (the app data dir; never the Flow folder). */
export interface DocStorage {
  load(key: string): Promise<Uint8Array | null>
  save(key: string, bytes: Uint8Array): Promise<void>
  keys(): Promise<string[]>
}

/** Documents in memory (tests, browser dev). Bytes are copied in and out. */
export class MemoryDocStorage implements DocStorage {
  readonly docs = new Map<string, Uint8Array>()

  async load(key: string): Promise<Uint8Array | null> {
    const bytes = this.docs.get(key)
    return bytes ? bytes.slice() : null
  }

  async save(key: string, bytes: Uint8Array): Promise<void> {
    this.docs.set(key, bytes.slice())
  }

  async keys(): Promise<string[]> {
    return [...this.docs.keys()]
  }
}
