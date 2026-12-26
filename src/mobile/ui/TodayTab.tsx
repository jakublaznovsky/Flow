import { boardColumns } from '../../model/board'
import { GearIcon } from './icons'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'

/** Placeholder: the titles of today's column. */
export function TodayTab() {
  const { flow, openScreen } = useMobile()
  const cards = boardColumns(flow.data, flow.today, null, flow.order).today
  return (
    <Screen title="Today" action={<button type="button" className="m-hit m-icon" aria-label="Settings" onClick={() => openScreen('settings')}><GearIcon /></button>}>
      <ul className="m-list">{cards.map((c) => <li key={c.key}>{c.title}</li>)}</ul>
    </Screen>
  )
}
