import { useLayoutEffect, type RefObject } from 'react'

/**
 * Calls `onEnter` for Enter in a text field, never for the Enter that ends an IME composition.
 * A keydown with code 229 can be either: Safari sends it for the Enter that ended a composition,
 * some Android keyboards for every key. Only a real Enter goes on to insert a line break, so
 * `beforeinput` decides then (a native listener: React's onBeforeInput has no `inputType`).
 */
export function useEnter(field: RefObject<HTMLElement | null>, onEnter: () => void): void {
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    const run = (e: Event) => { e.preventDefault(); onEnter() }
    const keydown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) run(e)
    }
    const beforeinput = (e: InputEvent) => {
      const lineBreak = e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph'
        || (e.inputType === 'insertText' && e.data === '\n') // text with a line break in it is dictated, not Enter
      if (lineBreak && !e.isComposing) run(e)
    }
    el.addEventListener('keydown', keydown)
    el.addEventListener('beforeinput', beforeinput)
    return () => {
      el.removeEventListener('keydown', keydown)
      el.removeEventListener('beforeinput', beforeinput)
    }
  })
}
