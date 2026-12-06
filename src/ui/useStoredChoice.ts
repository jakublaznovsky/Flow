import { useCallback, useEffect, useRef, useState } from 'react'
import type { Settings } from './settings'

/**
 * One of a few string values kept in local app settings (never the Flow folder), e.g. the
 * calendar's view. Starts at `initial`; a stored value in `allowed` replaces it unless the owner
 * already chose one. Stored values not in `allowed` are ignored.
 */
export function useStoredChoice<T extends string>(
  settings: Settings, key: string, allowed: readonly T[], initial: T,
): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial)
  const chosen = useRef(false)
  const allowedRef = useRef(allowed)
  allowedRef.current = allowed
  useEffect(() => {
    let cancelled = false
    void settings.get<unknown>(key).then((v) => {
      if (!cancelled && !chosen.current && allowedRef.current.includes(v as T)) setValue(v as T)
    })
    return () => { cancelled = true }
  }, [settings, key])
  const choose = useCallback((v: T) => {
    chosen.current = true
    setValue(v)
    void settings.set(key, v)
  }, [settings, key])
  return [value, choose]
}
