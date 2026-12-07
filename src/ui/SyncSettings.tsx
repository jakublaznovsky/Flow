import { useEffect, useState } from 'react'
import type { SyncStatus } from '../sync/connection'

export interface SyncSettingsProps {
  state: 'off' | SyncStatus
  code?: string
  /** True while starting, joining, making a new code or stopping (the buttons wait). */
  busy?: boolean
  onStart(): void
  onJoin(code: string): void
  onRotate(): void
  onStop(): void
}

/** The one status line (spec §8, plan Global Constraints): never more than "Offline" or "Not syncing". */
export const SYNC_STATUS_TEXT: Record<SyncStatus, string> = {
  synced: 'Synced',
  syncing: 'Syncing…',
  offline: 'Offline — changes will sync later',
  denied: 'Not syncing',
  outdated: 'Not syncing — update Flow',
}

/** The code as a QR code, drawn here (the library is loaded with the code; no network). */
function QrCode({ text }: { text: string }) {
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    void import('uqr').then(({ encode }) => {
      if (cancelled) return
      const { size, data } = encode(text, { border: 4 })
      let path = ''
      data.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x} ${y}h1v1h-1z` }))
      setQr({ size, path })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [text])
  if (!qr) return null
  return (
    <svg className="sync-qr" role="img" aria-label="Pairing code as a QR code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  )
}

/**
 * Settings → Sync. Off: one line and Start syncing / Join with a code (one field). On: one muted
 * status line, Show code (text, Copy, QR code), New code, Stop syncing on this device; while the
 * server refuses the code ("Not syncing"), Join with a code too (a new code rejoins). Problems
 * never show here; they go to flow-issues.log.
 */
export default function SyncSettings({ state, code, busy = false, onStart, onJoin, onRotate, onStop }: SyncSettingsProps) {
  const [joining, setJoining] = useState(false)
  const [draft, setDraft] = useState('')
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => { setCopied(false) }, [code])
  const canJoin = state === 'off' || state === 'denied'
  useEffect(() => { if (!canJoin) { setJoining(false); setDraft('') } }, [canJoin])

  // Off, and also "Not syncing" (the code was replaced on another device): a field for a code.
  const join = !joining && <button type="button" className="btn" disabled={busy} onClick={() => setJoining(true)}>Join with a code</button>
  const joinForm = joining && (
    <form
      className="settings-field settings-sync-join"
      onSubmit={(e) => { e.preventDefault(); if (draft.trim()) onJoin(draft.trim()) }}
    >
      <label htmlFor="settings-sync-code">Pairing code</label>
      <div className="settings-row">
        <input
          id="settings-sync-code"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn primary" disabled={busy || !draft.trim()}>Join</button>
      </div>
    </form>
  )

  if (state === 'off') {
    return (
      <div className="settings-sync">
        <p className="settings-status">Sync this Flow folder with your other devices</p>
        <div className="settings-row settings-sync-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={onStart}>Start syncing</button>
          {join}
        </div>
        {joinForm}
      </div>
    )
  }

  return (
    <div className="settings-sync">
      <p className="settings-status settings-sync-status">{SYNC_STATUS_TEXT[state]}</p>
      <div className="settings-row settings-sync-actions">
        <button type="button" className="btn" aria-expanded={shown} onClick={() => setShown((s) => !s)}>Show code</button>
        <button type="button" className="btn" disabled={busy} onClick={onRotate}>New code</button>
        <button type="button" className="btn" disabled={busy} onClick={onStop}>Stop syncing on this device</button>
        {state === 'denied' && join}
      </div>
      {state === 'denied' && joinForm}
      {shown && code && (
        <div className="settings-sync-code" aria-label="Add a device" role="group">
          <p className="settings-status">Add a device</p>
          <div className="settings-row">
            <code className="settings-sync-text">{code}</code>
            <button
              type="button"
              className="btn"
              onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => {}) }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <QrCode text={code} />
        </div>
      )}
    </div>
  )
}
