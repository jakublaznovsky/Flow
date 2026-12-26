import { SecureStorage, type SecureStoragePlugin } from '@aparajita/capacitor-secure-storage'
import { Preferences, type PreferencesPlugin } from '@capacitor/preferences'
import { SYNC_CODE, type Settings } from '../ui/settings'

export type PrefsApi = Pick<PreferencesPlugin, 'keys' | 'get' | 'set' | 'remove'>
export type SecureApi = Pick<SecureStoragePlugin, 'getItem' | 'setItem' | 'removeItem'>

/** In Preferences once this install has been opened. Preferences go with the app; the iOS Keychain does not. */
const INSTALLED = 'flow.installed'

/**
 * The phone's local settings: JSON in Capacitor Preferences, all read once by `open`, then answered
 * from memory. Null or undefined removes a setting. Saves run in call order.
 *
 * The pairing code (`syncCode`) is only ever in secure storage (Keychain / Android Keystore). When
 * it cannot be read, `open` still succeeds and `get('syncCode')` tries again, rejecting if that
 * fails too: an unreadable code is not "no code". A code left by an earlier install is removed by
 * the first `open` (uninstalling removes all Flow data) and never returned.
 */
export class MobileSettings implements Settings {
  private readonly values = new Map<string, unknown>()
  /** The pairing code, null when removed, undefined when `get` has to read the stored one. */
  private code: string | null | undefined
  /** False while secure storage may hold a code from an earlier install. */
  private installed = false
  private saving: Promise<unknown> = Promise.resolve()
  private readonly prefs: PrefsApi
  private readonly secure: SecureApi

  private constructor(prefs: PrefsApi, secure: SecureApi) {
    this.prefs = prefs
    this.secure = secure
  }

  static async open(prefs: PrefsApi = Preferences, secure: SecureApi = SecureStorage): Promise<MobileSettings> {
    const s = new MobileSettings(prefs, secure)
    await s.loadPrefs()
    if (s.installed) await s.readCode().catch(() => {})
    else await s.setCode(null).catch(() => {}) // the next `open` tries again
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
      await this.inOrder(async () => {
        await (code === null ? this.secure.removeItem(SYNC_CODE) : this.secure.setItem(SYNC_CODE, code))
        if (this.installed) return
        await this.prefs.set({ key: INSTALLED, value: 'true' }) // only now: an earlier install's code is gone
        this.installed = true
      })
    } catch (e) {
      // Not stored: the next `get` reads what is, unless that may be an earlier install's code.
      if (this.code === code) this.code = this.installed ? undefined : null
      throw e
    }
  }

  private async readCode(): Promise<string | null> {
    if (this.code !== undefined) return this.code
    const stored = await this.secure.getItem(SYNC_CODE)
    // "None" is not kept: iOS also says so when the Keychain could not be read.
    if (this.code === undefined && stored) this.code = stored // unless set meanwhile
    return this.code ?? null
  }

  private async loadPrefs(): Promise<void> {
    const { keys } = await this.prefs.keys()
    this.installed = keys.includes(INSTALLED)
    await Promise.all(keys.filter((key) => key !== SYNC_CODE && key !== INSTALLED).map(async (key) => {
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
