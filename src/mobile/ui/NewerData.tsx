import { SYNC_STATUS_TEXT } from '../../ui/SyncSettings'

/** In place of the tabs while the data was written by a newer Flow: this one could not keep a change to it. */
export function NewerData() {
  return (
    <div className="m-app m-welcome">
      <h1>Flow</h1>
      <p role="status">{SYNC_STATUS_TEXT.outdated}</p>
      <p className="m-muted">Your data was changed by a newer version. Update the app on this phone to see it.</p>
    </div>
  )
}
