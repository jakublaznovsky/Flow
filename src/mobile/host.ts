import type { Settings } from '../ui/settings'
import type { MobileDeps } from './session'

/** What the phone app gets from where it runs: a device (`deviceHost`) or a browser in dev (`browserHost`). */
export interface MobileHost {
  settings: Settings
  deps: MobileDeps
  /** The sync session's code, which brings Automerge: loaded when first needed. */
  load: () => Promise<typeof import('./session')>
  /** The text of a QR code; null when cancelled or not possible (logged). Absent without a camera scanner. */
  scan?: () => Promise<string | null>
  /** Android's back button. The newest `cb` is asked first; true = handled. When none is, the app goes to the background. */
  onBack(cb: () => boolean): () => void
  onPause(cb: () => void): () => void
  onResume(cb: () => void): () => void
  now: () => Date
}
