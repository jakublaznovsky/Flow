import { useId } from 'react'
import { boardColumns } from '../../model/board'
import { deleteInboxItem } from '../../model/inbox'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'
import { useDelete } from './useDelete'

function Parked({ id, text }: { id: string; text: string }) {
  const { openSheet } = useMobile()
  const remove = useDelete()
  const textId = useId()
  return (
    <li className="m-parked">
      <p id={textId}>{text}</p>
      <div>
        <button type="button" className="m-hit" aria-describedby={textId} onClick={() => openSheet({ kind: 'picker', inboxId: id })}>Move to project…</button>
        <button type="button" className="m-hit is-danger" aria-describedby={textId} onClick={() => remove((d) => deleteInboxItem(d, id))}>Delete</button>
      </div>
    </li>
  )
}

/** The Parking lot, in the order of the desktop's column. */
export function ParkingTab() {
  const { data, today, order } = useMobile().flow
  const items = boardColumns(data, today, null, order).inbox
  return (
    <Screen title="Parking">
      {items.length > 0
        ? <ul role="list" className="m-list">{items.map((c) => <Parked key={c.key} id={c.key.slice('inbox/'.length)} text={c.title} />)}</ul>
        : <p className="m-empty">Nothing parked</p>}
    </Screen>
  )
}
