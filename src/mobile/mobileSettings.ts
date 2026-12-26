import { SecureStorage, type SecureStoragePlugin } from '@aparajita/capacitor-secure-storage'
import { Preferences, type PreferencesPlugin } from '@capacitor/preferences'
import { SYNC_CODE, type Settings } from '../ui/settings'

export type PrefsApi = Pick<PreferencesPlugin, 'keys' | 'get' | 'set' | 'remove'>
export type SecureApi = Pick<SecureStoragePlugin, 'getItem' | 'setItem' | 'removeItem'>

/**
 * The phone's local settings: JSON in Capacitor Preferences, all read once by `open`, then answered
 * from memory. Null or undefined removes a setting. Saves run in call order.
 *
 * The pairing code (`syncCode`) is only ever in secure storage (Keychain / Android Keystore). When
 * it cannot be read, `open` still succeeds and `get('syncCode')` tries again, rejecting if that
 * fails too: an unreadable code is not "no code".
 */
export class MobileSettings implements Settings {
  private readonly values = new Map<string, unknown>()
  /** The pairing code, null for none, undefined when the stored one is not known. */
  private code: string | null | undefined
  private saving: Promise<unknown> = Promise.resolve()
  private readonly prefs: PrefsApi
  private readonly secure: SecureApi

  private constructor(prefs: PrefsApi, secure: SecureApi) {
    this.prefs = prefs
    this.secure = secure
  }

  static async open(prefs: PrefsApi = Preferences, secure: SecureApi = SecureStorage): Promise<MobileSettings> {
    const s = new MobileSettings(prefs, secure)
    await Promise.all([s.loadPrefs(), s.readCode().catch(() => {})])
    return s
  }

  async get<T>(key: string): Promise<T | undefined> {
    if (key !== SYNC_CODE) return this.values.get(key) as T | undefined
    const code = this.code === undefined ? await this.inOrder(() => this.readCode()) : this.code
    return (code ?? undefined) as T | undefined
  }

  async set(key: string, value: unknown): Promise<void> {
    if (key === SYNC_CODE) return this.setCode(value == null ? null : String(value))
    if (value == null) {
      this.values.delete(key)
      return this.inOrder(() => this.prefs.remove({ key }))
    }
    this.values.set(key, value)
    const json = JSON.stringify(value)
    return this.inOrder(() => this.prefs.set({ key, value: json }))
  }

  private async setCode(code: string | null): Promise<void> {
    this.code = code
    try {
      await this.inOrder(() => (code === null ? this.secure.removeItem(SYNC_CODE) : this.secure.setItem(SYNC_CODE, code)))
    } catch (e) {
      if (this.code === code) this.code = undefined // not stored: the next `get` reads what is
      throw e
    }
  }

  private async readCode(): Promise<string | null> {
    if (this.code === undefined) {
      const stored = (await this.secure.getItem(SYNC_CODE)) ?? null
      if (this.code === undefined) this.code = stored // unless set meanwhile
    }
    return this.code ?? null
  }

  private async loadPrefs(): Promise<void> {
    const { keys } = await this.prefs.keys()
    await Promise.all(keys.filter((key) => key !== SYNC_CODE).map(async (key) => {
      const { value } = await this.prefs.get({ key })
      try {
        if (value !== null) this.values.set(key, JSON.parse(value))
      } catch {
        // Not JSON, so not written here: the setting keeps its default.
      }
    }))
  }

  /** Runs `op` after the ones before it, whether or not they failed. */
  private inOrder<T>(op: () => Promise<T>): Promise<T> {
    const result = this.saving.then(op)
    this.saving = result.catch(() => {})
    return result
  }
}
