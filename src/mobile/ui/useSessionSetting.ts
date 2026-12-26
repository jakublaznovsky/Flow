import { useCallback, useEffect, useRef, useState } from 'react'
import { logIssue } from '../../storage/flowRepo'
import { useMobile, type MobileCtx } from './mobileContext'

/** Values already read, per session: a tab opened again shows them at once. */
const known = new WeakMap<MobileCtx['session'], Map<string, unknown>>()

/**
 * A local setting, read once per session; null until then. `clean` makes the stored value usable
 * (undefined after a failed read). A failed read or write logs one line.
 */
export function useSessionSetting<T>(key: string, clean: (stored: unknown) => T): [T | null, (v: T) => void] {
  const { settings, session, host } = useMobile()
  const [values] = useState(() => {
    const map = known.get(session) ?? new Map<string, unknown>()
    known.set(session, map)
    return map
  })
  const [value, setValue] = useState<T | null>(values.has(key) ? (values.get(key) as T) : null)
  const cleanRef = useRef(clean)
  const failed = useCallback((what: string, e: unknown) => {
    void logIssue(host.deps.local, key, `could not be ${what}: ${e instanceof Error ? e.message : String(e)}`)
  }, [host, key])
  useEffect(() => {
    if (values.has(key)) return
    let gone = false
    settings.get<unknown>(key).catch((e) => failed('read', e)).then((stored) => {
      if (!values.has(key)) values.set(key, cleanRef.current(stored))
      if (!gone) setValue(values.get(key) as T)
    })
    return () => { gone = true }
  }, [settings, failed, values, key])
  const set = useCallback((v: T) => {
    values.set(key, v)
    setValue(v)
    settings.set(key, v).catch((e) => failed('saved', e))
  }, [settings, failed, values, key])
  return [value, set]
}
