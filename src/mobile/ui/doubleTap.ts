import type { MobileHost } from '../host'

const DOUBLE_TAP = 400
const lastTap = new WeakMap<MobileHost, number>()

/** Remember a tap after which something else is under the finger. */
export function markTap(host: MobileHost): void {
  lastTap.set(host, performance.now())
}

/** Within 400 ms of the last `markTap`: the second tap of a double tap, meant for what was there before. */
export function isSecondTap(host: MobileHost): boolean {
  return performance.now() - (lastTap.get(host) ?? -Infinity) < DOUBLE_TAP
}

/** For `onClickCapture`: a second tap reaches nothing inside. */
export function dropSecondTap(host: MobileHost) {
  return (e: { preventDefault(): void; stopPropagation(): void }) => {
    if (!isSecondTap(host)) return
    e.preventDefault()
    e.stopPropagation()
  }
}
