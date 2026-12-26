import { useState } from 'react'
import { useBack } from './useBackStack'
import { CodeForm } from './Welcome'

/**
 * Something of this phone could not be read (logged): nothing is shown as missing, and nothing is
 * lost. `onJoin`: also offer to enter a code, which merges with what is on the phone.
 */
export function OpenFailed({ onRetry, onJoin }: { onRetry(): void; onJoin?(code: string): void }) {
  const [entering, setEntering] = useState(false)
  useBack(entering, () => setEntering(false))
  return (
    <div className="m-app m-welcome">
      <h1>Flow</h1>
      <div className="m-welcome-actions">
        <button type="button" className="m-hit m-btn" onClick={onRetry}>Try again</button>
        {onJoin && <button type="button" className="m-hit m-btn" aria-expanded={entering} onClick={() => setEntering(!entering)}>Enter code</button>}
        {onJoin && entering && <CodeForm onJoin={onJoin} />}
      </div>
    </div>
  )
}
