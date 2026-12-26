import { useEffect, useState } from 'react'
import { logIssue } from '../../storage/flowRepo'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'

const LOG = 'flow-issues.log'
const MAX = 200

/** This phone's issue log as it was when opened: the newest lines first, as plain text. */
export function IssueLog() {
  const { host: { deps: { local } }, closeScreen } = useMobile()
  const [lines, setLines] = useState<string[] | null>(null)
  useEffect(() => {
    let gone = false
    local.read(LOG).then((text) => {
      if (!gone) setLines((text ?? '').split('\n').filter((l) => l.trim()).slice(-MAX).reverse())
    }, (e) => logIssue(local, LOG, `could not be read: ${e instanceof Error ? e.message : String(e)}`))
    return () => { gone = true }
  }, [local])
  return (
    <Screen title="Issue log" onBack={closeScreen}>
      {lines && (lines.length > 0
        ? <ul role="list" className="m-log">{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        : <p className="m-muted">No problems recorded.</p>)}
    </Screen>
  )
}
