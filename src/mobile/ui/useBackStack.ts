import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MobileHost } from '../host'

export interface BackStack {
  /** `close` is what back does next. Returns the way to take it off again. */
  push(close: () => void): () => void
}

/** What is open, newest last: the phone's back button, or Escape, closes the newest. With nothing open the phone handles back. */
export function useBackStack(onBack: MobileHost['onBack']): BackStack {
  const [stack] = useState(() => {
    const open: { close: () => void }[] = []
    return {
      push: (close: () => void) => {
        const entry = { close }
        open.push(entry)
        return () => {
          const i = open.indexOf(entry)
          if (i >= 0) open.splice(i, 1)
        }
      },
      back: (): boolean => {
        const top = open.at(-1) // off the stack once it has closed
        top?.close()
        return top !== undefined
      },
    }
  })
  useEffect(() => onBack(stack.back), [onBack, stack])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && stack.back()) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stack])
  return stack
}

export const BackContext = createContext<BackStack | null>(null)

/** While `open`, back (or Escape) calls `close`. */
export function useBack(open: boolean, close: () => void): void {
  const stack = useContext(BackContext)
  const latest = useRef(close)
  useLayoutEffect(() => { latest.current = close })
  useEffect(() => (open ? stack?.push(() => latest.current()) : undefined), [open, stack])
}
