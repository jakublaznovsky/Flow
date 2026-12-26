import { useCallback } from 'react'
import type { Change, FlowData } from '../../model/types'
import type { MobileHost } from '../host'
import { useMobile } from './mobileContext'

const DOUBLE_TAP = 400
const lastTap = new WeakMap<MobileHost, number>()

/**
 * Applies a list's Delete, which has no undo. The next line moves up under the finger, so a tap
 * within 400 ms of the last one is taken for a double tap and does nothing.
 */
export function useDelete(): (change: (d: FlowData) => Change) => void {
  const { flow: { apply }, host } = useMobile()
  return useCallback((change) => {
    const now = performance.now()
    const again = now - (lastTap.get(host) ?? -Infinity) < DOUBLE_TAP
    lastTap.set(host, now)
    if (!again) apply(change)
  }, [apply, host])
}
