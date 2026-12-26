import { useRef, useState } from 'react'
import { logIssue, reasonOf } from '../../storage/flowRepo'
import QrCode from '../../ui/QrCode'
import { SYNC_STATUS_TEXT } from '../../ui/SyncSettings'
import { useCopyText } from '../../ui/useCopyText'
import { applyTheme, currentTheme, type Theme } from '../theme'
import { isSecondTap, markTap } from './doubleTap'
import { NextIcon } from './icons'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'
import { Segments } from './Segments'
import { useBack } from './useBackStack'
import { CodeForm } from './Welcome'

const THEMES: { id: Theme; title: string }[] = [
  { id: 'system', title: 'System' },
  { id: 'light', title: 'Light' },
  { id: 'dark', title: 'Dark' },
]

/** Settings, in place of a tab. */
export function MobileSettings() {
  const { openScreen, closeScreen } = useMobile()
  return (
    <Screen title="Settings" onBack={closeScreen}>
      <Sync />
      <h2 className="m-link"><button type="button" className="m-hit" onClick={() => openScreen('projects')}>Projects<NextIcon /></button></h2>
      <ThemeChoice />
      <h2 className="m-link"><button type="button" className="m-hit" onClick={() => openScreen('issues')}>Issue log<NextIcon /></button></h2>
      <p className="m-muted m-version">Flow {__APP_VERSION__}</p>
    </Screen>
  )
}

/**
 * The code is a secret: on the page only while asked for, and never again after the screen was left.
 * Stop syncing forgets the only key to the data, so its first tap shows the code and the button that does it.
 */
function Sync() {
  const { status, session, host, stopSyncing, joinWithCode } = useMobile()
  const [shown, setShown] = useState<'code' | 'stop' | null>(null)
  const [entering, setEntering] = useState(false)
  const denied = status === 'denied'
  if (entering && !denied) setEntering(false)
  useBack(entering, () => setEntering(false))
  const toggle = (what: 'code' | 'stop') => setShown(shown === what ? null : what)
  const onStop = () => {
    if (isSecondTap(host)) return
    markTap(host)
    toggle('stop')
  }
  const onReallyStop = () => {
    if (isSecondTap(host)) return
    markTap(host)
    void stopSyncing()
  }
  return (
    <section className="m-setting">
      <h2>Sync</h2>
      <p className="m-muted">{SYNC_STATUS_TEXT[status]}</p>
      {denied && <button type="button" className="m-hit m-btn" aria-expanded={entering} onClick={() => setEntering(!entering)}>Enter code</button>}
      {entering && <CodeForm onJoin={(code) => void joinWithCode(code)} />}
      <button type="button" className="m-hit m-btn" aria-expanded={shown === 'code'} onClick={() => toggle('code')}>Show code</button>
      {shown === 'code' && <Code code={session.code} />}
      <button type="button" className="m-hit m-btn" aria-expanded={shown === 'stop'} onClick={onStop}>Stop syncing on this device</button>
      {shown === 'stop' && <Code code={session.code} />}
      <p className="m-muted m-hint">Your notes and tasks stay on this phone, and you need the code to see them again.</p>
      {shown === 'stop' && <button type="button" className="m-hit m-btn" onClick={onReallyStop}>Stop syncing</button>}
    </section>
  )
}

function Code({ code }: { code: string }) {
  const text = useRef<HTMLElement>(null)
  const { copied, copy } = useCopyText(() => code)
  // No clipboard: the code is selected, for the phone's own Copy.
  const onCopy = async () => {
    if (!(await copy()) && text.current) getSelection()?.selectAllChildren(text.current)
  }
  return (
    <div className="m-show-code">
      <code ref={text}>{code}</code>
      <button type="button" className="m-hit m-btn" onClick={() => void onCopy()}>{copied ? 'Copied' : 'Copy'}</button>
      <QrCode text={code} />
    </div>
  )
}

function ThemeChoice() {
  const { settings, host } = useMobile()
  const [theme, setTheme] = useState(currentTheme)
  const choose = (next: Theme) => {
    const stored = next === 'system' ? null : next
    applyTheme(stored)
    host.showTheme(next)
    setTheme(next)
    settings.set('theme', stored).catch((e) => {
      void logIssue(host.deps.local, 'theme', `could not be saved: ${reasonOf(e)}`)
    })
  }
  return (
    <section className="m-setting">
      <h2>Theme</h2>
      <Segments label="Theme" options={THEMES} value={theme} onChange={choose} />
    </section>
  )
}
