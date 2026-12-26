import { useCallback } from 'react'
import type { Change, FlowData } from '../../model/types'
import { isSecondTap, markTap } from './doubleTap'
import { useMobile } from './mobileContext'

/**
 * Applies a list's Delete, which has no undo. The next line moves up under the finger, so a tap
 * within 400 ms of the last one is taken for a double tap and does nothing.
 */
export function useDelete(): (change: (d: FlowData) => Change) => void {
  const { flow: { apply }, host } = useMobile()
  return useCallback((change) => {
    const again = isSecondTap(host)
    markTap(host)
    if (!again) apply(change)
  }, [apply, host])
}
