import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CloseIcon } from './icons'
import { useBack } from './useBackStack'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'

/** Where focus returns to for each open sheet, best first. */
const openers = new WeakMap<Element, Element[]>()

/**
 * A dialog at the bottom of the screen, above the on-screen keyboard. Its Close button, a tap
 * outside it, back and Escape call `onClose`. Focus moves in (to an `autoFocus` field, else the
 * sheet) and goes back to where it was, also when one sheet replaced another.
 */
export function BottomSheet({ title, onClose, children }: { title: string; onClose(): void; children?: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const inside = useRef<Element | null>(null)
  const titleId = useId()
  // Read before an `autoFocus` field takes the focus.
  const [opener] = useState(() => document.activeElement)
  useBack(true, onClose)

  useLayoutEffect(() => {
    const el = panel.current!
    const sheet = opener?.closest('.m-sheet')
    const back = [opener, ...(sheet ? openers.get(sheet) ?? [] : [])].filter((e) => e !== null)
    openers.set(el, back)
    // StrictMode runs this twice: the second time, the field focused the first time gets it back.
    if (!el.contains(document.activeElement)) focus(inside.current ?? el)
    inside.current = document.activeElement
    return () => focus(back.find((e) => e.isConnected))
  }, [opener])

  useLayoutEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const el = root.current!
    const place = () => {
      const covered = view.scale > 1 ? 0 : window.innerHeight - view.height - view.offsetTop // zoomed in is no keyboard
      el.style.setProperty('--m-keyboard', `${Math.max(0, Math.round(covered))}px`)
    }
    place()
    view.addEventListener('resize', place)
    view.addEventListener('scroll', place)
    return () => {
      view.removeEventListener('resize', place)
      view.removeEventListener('scroll', place)
    }
  }, [])

  const keepFocus = (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return
    const items = [...panel.current!.querySelectorAll(FOCUSABLE)]
    const at = document.activeElement
    const leaving = e.shiftKey ? at === items[0] || at === panel.current : at === items.at(-1)
    if (!leaving) return
    e.preventDefault()
    focus(e.shiftKey ? items.at(-1) : items[0])
  }

  return (
    <div className="m-sheet-root" ref={root}>
      <div className="m-sheet-backdrop" data-testid="sheet-backdrop" onClick={onClose} />
      <section className="m-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel} onKeyDown={keepFocus}>
        <header className="m-sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="m-hit m-icon" aria-label="Close" onClick={onClose}><CloseIcon /></button>
        </header>
        <div className="m-sheet-body">{children}</div>
      </section>
    </div>
  )
}

function focus(el: Element | null | undefined): void {
  if (el instanceof HTMLElement) el.focus({ preventScroll: true })
}
