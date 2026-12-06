import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MemorySettings } from './settings'
import { useStoredChoice } from './useStoredChoice'

const VIEWS = ['day', 'week', 'month'] as const

describe('useStoredChoice', () => {
  it('starts at the initial value and loads a stored allowed value', async () => {
    const settings = new MemorySettings()
    await settings.set('calendarView', 'month')
    const { result } = renderHook(() => useStoredChoice(settings, 'calendarView', VIEWS, 'week'))
    expect(result.current[0]).toBe('week')
    await waitFor(() => expect(result.current[0]).toBe('month'))
  })

  it('ignores a stored value that is not allowed', async () => {
    const settings = new MemorySettings()
    await settings.set('calendarView', 'year')
    const { result } = renderHook(() => useStoredChoice(settings, 'calendarView', VIEWS, 'week'))
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    expect(result.current[0]).toBe('week')
  })

  it('setting a value stores it; a late load never overrides the owner\'s choice', async () => {
    const settings = new MemorySettings()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const realGet = settings.get.bind(settings)
    settings.get = async <T,>(key: string) => { await gate; return realGet<T>(key) }
    await settings.set('calendarView', 'month')
    const { result } = renderHook(() => useStoredChoice(settings, 'calendarView', VIEWS, 'week'))
    act(() => result.current[1]('day'))
    expect(result.current[0]).toBe('day')
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 10)) })
    expect(result.current[0]).toBe('day')
    expect(await realGet('calendarView')).toBe('day')
  })
})
