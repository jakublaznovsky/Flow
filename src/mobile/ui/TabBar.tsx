import { BoardIcon, CalendarIcon, ParkingIcon, PlusIcon, TodayIcon } from './icons'
import type { Tab } from './mobileContext'

const TABS: { tab: Tab; label: string; Icon: () => React.ReactNode }[] = [
  { tab: 'today', label: 'Today', Icon: TodayIcon },
  { tab: 'board', label: 'Board', Icon: BoardIcon },
  { tab: 'calendar', label: 'Calendar', Icon: CalendarIcon },
  { tab: 'parking', label: 'Parking', Icon: ParkingIcon },
]

export function TabBar({ tab, onTab, onCapture }: { tab: Tab; onTab(t: Tab): void; onCapture(): void }) {
  const items = TABS.map(({ tab: t, label, Icon }) => (
    <button key={t} type="button" className="m-hit m-tab" aria-current={t === tab ? 'page' : undefined} onClick={() => onTab(t)}>
      <Icon />
      {label}
    </button>
  ))
  items.splice(2, 0, (
    <button key="capture" type="button" className="m-hit m-tab" aria-label="Capture" onClick={onCapture}>
      <span className="m-plus"><PlusIcon /></span>
    </button>
  ))
  return <nav className="m-tabs" aria-label="Tabs">{items}</nav>
}
