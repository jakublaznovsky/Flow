import { useEffect, useState, useSyncExternalStore } from 'react'
import type { MobileHost } from '../host'
import { SessionControl } from '../sessionControl'
import './mobile.css'
import { NewerData } from './NewerData'
import { OpenFailed } from './OpenFailed'
import { Shell } from './Shell'
import { BackContext, useBackStack } from './useBackStack'
import { useReadOnly, useSyncStatus } from './useSyncStatus'
import { Joining, Welcome, WelcomeActions } from './Welcome'

/** The phone app: the welcome while it is not paired, else the tabs (or, on data of a newer Flow, a line about it). */
export function MobileApp({ host }: { host: MobileHost }) {
  const [control] = useState(() => new SessionControl(host))
  const phase = useSyncExternalStore(control.subscribe, () => control.phase)
  const joining = useSyncStatus(phase.at === 'joining' ? phase.session : null)
  const readOnly = useReadOnly(phase.at === 'open' ? phase.session : null)
  const back = useBackStack(host.onBack)
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    control.start()
    const offs = [host.onPause(() => void control.pause()), host.onResume(() => control.resume())]
    return () => { for (const off of offs) off() }
  }, [control, host])

  /** A scan may end after a resume has opened the stored code's space: then its code must not replace that one. */
  const fromWelcome = (act: () => Promise<boolean>) => { if (control.phase.at === 'welcome') void act() }

  const screen = () => {
    switch (phase.at) {
      case 'opening': return <Opening />
      case 'failed': return <OpenFailed onRetry={() => control.retry()} onJoin={(code) => void control.join(code)} />
      case 'welcome': return (
        <Welcome host={host}>
          {host.deps.baseUrl && (
            <WelcomeActions note={phase.note} scan={host.scan} onJoin={(code) => fromWelcome(() => control.join(code))} onStart={() => fromWelcome(() => control.startNew())} />
          )}
        </Welcome>
      )
      case 'joining': return <Welcome host={host}><Joining status={joining} onCancel={() => void control.leave()} /></Welcome>
      case 'open': return readOnly ? <NewerData /> : <Shell key={reloads} host={host} control={control} session={phase.session} opening={<Opening />} onReload={() => setReloads((n) => n + 1)} />
    }
  }
  return <BackContext value={back}>{screen()}</BackContext>
}

function Opening() {
  return <div className="m-app m-welcome"><h1>Flow</h1></div>
}
