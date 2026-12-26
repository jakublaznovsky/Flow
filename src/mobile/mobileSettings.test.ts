import { describe, expect, it } from 'vitest'
import { FakePrefs, FakeSecure } from './fakes'
import { MobileSettings } from './mobileSettings'

/** The Preferences of an app that has been opened before. */
async function installed(): Promise<FakePrefs> {
  const prefs = new FakePrefs()
  await MobileSettings.open(prefs, new FakeSecure())
  return prefs
}

describe('MobileSettings', () => {
  it('keeps settings after reopening', async () => {
    const prefs = new FakePrefs()
    const secure = new FakeSecure()
    const s = await MobileSettings.open(prefs, secure)
    expect(await s.get('calendarView')).toBeUndefined()
    await s.set('calendarView', 'day')
    await s.set('hiddenColumns', ['done'])
    await s.set('doneBarOpen', false)
    const again = await MobileSettings.open(prefs, secure)
    expect(await again.get('calendarView')).toBe('day')
    expect(await again.get('hiddenColumns')).toEqual(['done'])
    expect(await again.get('doneBarOpen')).toBe(false)
  })

  it('get returns a new value before it is saved', async () => {
    const s = await MobileSettings.open(new FakePrefs(), new FakeSecure())
    const saved = s.set('theme', 'dark')
    expect(await s.get('theme')).toBe('dark')
    await saved
  })

  it('null or undefined removes a setting', async () => {
    const prefs = new FakePrefs()
    const s = await MobileSettings.open(prefs, new FakeSecure())
    const before = prefs.values.size
    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('a', null)
    await s.set('b', undefined)
    expect(await s.get('a')).toBeUndefined()
    expect(prefs.values.size).toBe(before)
  })

  it('a value that is not JSON is left out; the others load', async () => {
    const prefs = new FakePrefs()
    prefs.values.set('bad', '{')
    prefs.values.set('theme', '"dark"')
    const s = await MobileSettings.open(prefs, new FakeSecure())
    expect(await s.get('bad')).toBeUndefined()
    expect(await s.get('theme')).toBe('dark')
  })

  it('writes are saved in order: the last value wins, also after a failed one', async () => {
    const prefs = new FakePrefs()
    const set = prefs.set
    let delay = 20
    prefs.set = async (o) => {
      await new Promise((r) => { setTimeout(r, (delay -= 9)) }) // each call faster than the one before
      if (o.value === '2') throw new Error('disk full')
      await set(o)
    }
    const s = await MobileSettings.open(prefs, new FakeSecure())
    const [, second] = await Promise.allSettled([s.set('n', 1), s.set('n', 2), s.set('n', 3)])
    expect(second.status).toBe('rejected')
    expect(prefs.values.get('n')).toBe('3')
  })

  describe('syncCode', () => {
    it('lives in secure storage only', async () => {
      const prefs = new FakePrefs()
      const secure = new FakeSecure()
      const s = await MobileSettings.open(prefs, secure)
      await s.set('syncCode', 'flow1.a.b')
      expect([...secure.values.values()]).toEqual(['flow1.a.b'])
      expect(prefs.values.has('syncCode')).toBe(false)
      expect(await s.get('syncCode')).toBe('flow1.a.b')
      expect(await (await MobileSettings.open(prefs, secure)).get('syncCode')).toBe('flow1.a.b')
    })

    it('is never read from Preferences', async () => {
      const prefs = new FakePrefs()
      prefs.values.set('syncCode', '"flow1.x.y"')
      const s = await MobileSettings.open(prefs, new FakeSecure())
      expect(await s.get('syncCode')).toBeUndefined()
    })

    it('null removes it', async () => {
      const secure = new FakeSecure()
      const s = await MobileSettings.open(new FakePrefs(), secure)
      await s.set('syncCode', 'flow1.a.b')
      await s.set('syncCode', null)
      expect(secure.values.size).toBe(0)
      expect(await s.get('syncCode')).toBeUndefined()
    })

    it('unreadable: the settings still open, get rejects (not "no code") and tries again', async () => {
      const prefs = await installed()
      prefs.values.set('theme', '"dark"')
      const secure = new FakeSecure()
      secure.values.set('syncCode', 'flow1.a.b')
      const getItem = secure.getItem
      secure.getItem = async () => { throw new Error('keystore busy') }
      const s = await MobileSettings.open(prefs, secure)
      expect(await s.get('theme')).toBe('dark')
      await expect(s.get('syncCode')).rejects.toThrow('keystore busy')
      secure.getItem = getItem
      expect(await s.get('syncCode')).toBe('flow1.a.b')
    })

    it('a failed save rejects and get returns the stored code', async () => {
      const secure = new FakeSecure()
      const s = await MobileSettings.open(new FakePrefs(), secure)
      await s.set('syncCode', 'flow1.a.b')
      secure.setItem = async () => { throw new Error('keystore busy') }
      await expect(s.set('syncCode', 'flow1.c.d')).rejects.toThrow('keystore busy')
      expect(await s.get('syncCode')).toBe('flow1.a.b')
    })

    it('stored as "none" (iOS says so for a failed read too): each get looks again', async () => {
      const secure = new FakeSecure()
      const s = await MobileSettings.open(await installed(), secure)
      expect(await s.get('syncCode')).toBeUndefined()
      secure.values.set('syncCode', 'flow1.a.b')
      expect(await s.get('syncCode')).toBe('flow1.a.b')
    })

    it('removed by set: get does not look again', async () => {
      const secure = new FakeSecure()
      const s = await MobileSettings.open(await installed(), secure)
      await s.set('syncCode', null)
      secure.getItem = async () => { throw new Error('read') }
      expect(await s.get('syncCode')).toBeUndefined()
    })
  })

  describe('first open after an install (the iOS Keychain outlives the app)', () => {
    function left(): FakeSecure {
      const secure = new FakeSecure()
      secure.values.set('syncCode', 'flow1.old.b')
      return secure
    }

    it('removes a code left by an earlier install, once', async () => {
      const prefs = new FakePrefs()
      const secure = left()
      const s = await MobileSettings.open(prefs, secure)
      expect(await s.get('syncCode')).toBeUndefined()
      expect(secure.values.size).toBe(0)
      expect(prefs.values.size).toBe(1)
      for (const key of prefs.values.keys()) {
        expect(await s.get(key)).toBeUndefined() // the marker is not a setting
        expect(await (await MobileSettings.open(prefs, secure)).get(key)).toBeUndefined()
      }
      await s.set('syncCode', 'flow1.new.b')
      expect(await (await MobileSettings.open(prefs, secure)).get('syncCode')).toBe('flow1.new.b')
    })

    it('a failed removal: the old code is not returned, and the next open tries again', async () => {
      const prefs = new FakePrefs()
      const secure = left()
      const removeItem = secure.removeItem
      secure.removeItem = async () => { throw new Error('keystore busy') }
      const s = await MobileSettings.open(prefs, secure)
      expect(await s.get('syncCode')).toBeUndefined()
      expect(prefs.values.size).toBe(0)
      secure.removeItem = removeItem
      expect(await (await MobileSettings.open(prefs, secure)).get('syncCode')).toBeUndefined()
      expect(secure.values.size).toBe(0)
    })

    it('a code set after a failed removal is kept by the next open', async () => {
      const prefs = new FakePrefs()
      const secure = left()
      const removeItem = secure.removeItem
      secure.removeItem = async () => { throw new Error('keystore busy') }
      const s = await MobileSettings.open(prefs, secure)
      await s.set('syncCode', 'flow1.new.b')
      secure.removeItem = removeItem
      expect(await (await MobileSettings.open(prefs, secure)).get('syncCode')).toBe('flow1.new.b')
    })

    it('a code that fails to save after a failed removal does not bring the old one back', async () => {
      const secure = left()
      secure.removeItem = async () => { throw new Error('keystore busy') }
      secure.setItem = async () => { throw new Error('keystore busy') }
      const s = await MobileSettings.open(new FakePrefs(), secure)
      await expect(s.set('syncCode', 'flow1.new.b')).rejects.toThrow('keystore busy')
      expect(await s.get('syncCode')).toBeUndefined()
    })

    it('Preferences that cannot be listed reject and are not taken for a new install', async () => {
      const prefs = new FakePrefs()
      prefs.keys = async () => { throw new Error('no preferences') }
      const secure = left()
      await expect(MobileSettings.open(prefs, secure)).rejects.toThrow('no preferences')
      expect(secure.values.get('syncCode')).toBe('flow1.old.b')
      expect(prefs.values.size).toBe(0)
    })
  })
})
