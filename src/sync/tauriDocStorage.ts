import { BaseDirectory, exists, mkdir, readDir, readFile, rename, writeFile } from '@tauri-apps/plugin-fs'
import type { DocStorage } from './storage'
import { decodeKey, encodeKey } from './storageKey'

/**
 * A space's documents on this device: `$APPDATA/sync/<spaceId>/<encoded key>.bin` (the app data
 * dir, never the Flow folder). Writes go to a `.tmp` file first, then rename (atomic).
 */
export class TauriDocStorage implements DocStorage {
  private readonly dir: string
  private readonly opts = { baseDir: BaseDirectory.AppData }

  constructor(spaceId: string) {
    this.dir = `sync/${spaceId}`
  }

  async load(key: string): Promise<Uint8Array | null> {
    const path = `${this.dir}/${encodeKey(key)}`
    return (await exists(path, this.opts)) ? readFile(path, this.opts) : null
  }

  async save(key: string, bytes: Uint8Array): Promise<void> {
    const path = `${this.dir}/${encodeKey(key)}`
    await mkdir(this.dir, { ...this.opts, recursive: true })
    await writeFile(`${path}.tmp`, bytes, this.opts)
    await rename(`${path}.tmp`, path, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData })
  }

  async keys(): Promise<string[]> {
    if (!(await exists(this.dir, this.opts))) return []
    const out: string[] = []
    for (const e of await readDir(this.dir, this.opts)) {
      const key = e.isFile ? decodeKey(e.name) : null
      if (key !== null) out.push(key)
    }
    return out
  }
}
