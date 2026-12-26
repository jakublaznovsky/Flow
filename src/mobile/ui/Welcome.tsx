import { useId, useState, type ReactNode } from 'react'
import { decodeCode } from '../../sync/pairing'
import { SYNC_STATUS_TEXT } from '../../ui/SyncSettings'
import type { SyncStatus } from '../../sync/connection'
import type { MobileHost } from '../host'
import { dropSecondTap } from './doubleTap'
import { useBack } from './useBackStack'

/** First run, or after syncing was stopped. A build without a sync server shows only the title. */
export function Welcome({ host, children }: { host: MobileHost; children?: ReactNode }) {
  return (
    // Shown at once by Stop syncing, under the finger that tapped it.
    <div className="m-app m-welcome" onClickCapture={dropSecondTap(host)}>
      <h1>Flow syncs with your computer.</h1>
      {children}
    </div>
  )
}

/** The ways to get a space. `note`: how the last try ended. */
export function WelcomeActions({ note, scan, onJoin, onStart }: {
  note: SyncStatus | null
  scan?: () => Promise<string | null>
  onJoin(code: string): void
  onStart(): void
}) {
  const [entering, setEntering] = useState(false)
  const [scanning, setScanning] = useState(false)
  useBack(entering, () => setEntering(false))

  const onScan = async () => {
    setScanning(true)
    const code = await scan!()
    setScanning(false)
    if (code !== null) onJoin(code)
  }

  return (
    <div className="m-welcome-actions">
      {note && <p className="m-muted" role="status">{SYNC_STATUS_TEXT[note]}</p>}
      {scan && <button type="button" className="m-hit m-btn is-primary" disabled={scanning} onClick={() => void onScan()}>Scan code</button>}
      <button type="button" className={`m-hit m-btn${scan || entering ? '' : ' is-primary'}`} disabled={scanning} aria-expanded={entering} onClick={() => setEntering((e) => !e)}>Enter code</button>
      {entering && <CodeForm onJoin={onJoin} disabled={scanning} />}
      <button type="button" className="m-hit m-btn" disabled={scanning} onClick={onStart}>Start a new Flow</button>
    </div>
  )
}

/** A field for a pairing code; Join waits until it holds one. */
export function CodeForm({ onJoin, disabled = false }: { onJoin(code: string): void; disabled?: boolean }) {
  const [text, setText] = useState('')
  const id = useId()
  const valid = !disabled && decodeCode(text) !== null
  return (
    <form className="m-code" onSubmit={(e) => { e.preventDefault(); if (valid) onJoin(text.trim()) }}>
      <label htmlFor={id}>Pairing code</label>
      <input
        id={id} className="m-field" value={text} onChange={(e) => setText(e.target.value)} autoFocus
        autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
      />
      <button type="submit" className="m-hit m-btn is-primary" disabled={!valid}>Join</button>
    </form>
  )
}

/** While the space arrives: one muted status line and a way out. */
export function Joining({ status, onCancel }: { status: SyncStatus; onCancel(): void }) {
  return (
    <div className="m-welcome-actions">
      <p className="m-muted" role="status">{SYNC_STATUS_TEXT[status]}</p>
      <button type="button" className="m-hit m-btn" onClick={onCancel}>Cancel</button>
    </div>
  )
}
