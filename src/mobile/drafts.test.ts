import { describe, expect, it, vi } from 'vitest'
import { draftOf, dropDrafts, keepDraft, restoreDrafts, storeDrafts } from './drafts'
import { fakeHost } from './ui/fakeHost'

const LOG = 'flow-issues.log'
const times = { start: '09:00', end: '10:00', length: 60 }

/** The same phone after a restart: only its settings are left. */
const restarted = (settings: ReturnType<typeof fakeHost>['settings']) => {
  const phone = fakeHost()
  phone.host.settings = settings
  return phone
}

describe('drafts', () => {
  it('stored on pause, there again after a restart', async () => {
    const { host, settings } = fakeHost()
    keepDraft(host, 'capture', 'half a tho')
    keepDraft(host, 'item', { title: 'Swim', times })
    expect(await settings.get('drafts')).toBeUndefined()
    await storeDrafts(host)
    const next = restarted(settings)
    expect(draftOf(next.host, 'capture')).toBeUndefined()
    await restoreDrafts(next.host)
    expect(draftOf(next.host, 'capture')).toBe('half a tho')
    expect(draftOf(next.host, 'item')).toEqual({ title: 'Swim', times })
  })

  it('a saved one is also removed from the settings, at once', async () => {
    const { host, settings } = fakeHost()
    keepDraft(host, 'capture', 'a')
    keepDraft(host, 'item', { title: 'Swim' })
    await storeDrafts(host)
    keepDraft(host, 'capture', undefined)
    expect(await settings.get('drafts')).toEqual({ item: { title: 'Swim' } })
    keepDraft(host, 'item', undefined)
    expect(await settings.get('drafts')).toBeNull()
  })

  it('writes only what changed', async () => {
    const { host, settings } = fakeHost()
    const set = vi.spyOn(settings, 'set')
    await storeDrafts(host)
    expect(set).not.toHaveBeenCalled()
    keepDraft(host, 'capture', 'a')
    await storeDrafts(host)
    await storeDrafts(host)
    expect(set).toHaveBeenCalledTimes(1)
    await dropDrafts(host)
    expect(set).toHaveBeenLastCalledWith('drafts', null)
    expect(draftOf(host, 'capture')).toBeUndefined()
  })

  it('failures are only logged, and a failed save is tried again', async () => {
    const { host, settings, local } = fakeHost()
    const set = vi.spyOn(settings, 'set').mockRejectedValueOnce(new Error('disk full'))
    vi.spyOn(settings, 'get').mockRejectedValueOnce(new Error('locked'))
    await restoreDrafts(host)
    keepDraft(host, 'capture', 'a')
    await storeDrafts(host)
    expect(local.files[LOG]).toMatch(/could not be read: locked\n.*could not be saved: disk full\n$/)
    await storeDrafts(host)
    expect(set).toHaveBeenCalledTimes(2)
    expect(await settings.get('drafts')).toEqual({ capture: 'a' })
  })

  it.each([['text', 'x'], ['a list', []], ['wrong types', { capture: 1, item: { title: 2 } }], ['a wrong time', { item: { title: 'Swim', times: { start: 9 } } }]])('ignores %s in the settings', async (_, found) => {
    const { host, settings, local } = fakeHost()
    await settings.set('drafts', found)
    await restoreDrafts(host)
    expect(draftOf(host, 'capture')).toBeUndefined()
    expect(draftOf(host, 'item')?.times).toBeUndefined()
    expect(local.files[LOG]).toBeUndefined()
  })
})
