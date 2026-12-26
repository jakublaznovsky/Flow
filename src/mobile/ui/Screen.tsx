import type { ReactNode } from 'react'
import { BackIcon } from './icons'

/** A tab or a Settings screen: its header stays, its content scrolls. `action`: a button at the header's right. */
export function Screen({ title, onBack, action, children }: { title: ReactNode; onBack?(): void; action?: ReactNode; children?: ReactNode }) {
  return (
    <>
      <header className="m-head">
        {onBack && <button type="button" className="m-hit m-icon" aria-label="Back" onClick={onBack}><BackIcon /></button>}
        <h1>{title}</h1>
        {action}
      </header>
      <main className="m-scroll">{children}</main>
    </>
  )
}
