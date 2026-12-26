import { useEffect, useState, type ReactNode } from 'react'
import { useFlow } from '../../ui/useFlow'
import type { MobileHost } from '../host'
import type { MobileSession } from '../session'
import type { SessionControl } from '../sessionControl'
import { MobileContext, type MobileCtx, type SettingsScreen, type Sheet, type Tab } from './mobileContext'
import { BoardTab, CalendarTab, ParkingTab, SettingsScreens, Sheets } from './placeholders'
import { TabBar } from './TabBar'
import { TodayTab } from './TodayTab'
import { useBack } from './useBackStack'
import { useSyncStatus } from './useSyncStatus'

const TAB = { today: TodayTab, board: BoardTab, calendar: CalendarTab, parking: ParkingTab }

/** The app on one session: a tab or a Settings screen, the tab bar, and at most one sheet. */
export function Shell({ host, control, session, opening }: { host: MobileHost; control: SessionControl; session: MobileSession; opening: ReactNode }) {
  const flow = useFlow(session.store, host.settings, host.now)
  const status = useSyncStatus(session)
  const [tab, setTab] = useState<Tab>('today')
  const [screen, setScreen] = useState<SettingsScreen | null>(null)
  const [sheet, setSheet] = useState<Sheet>(null)
  const { saved, refreshToday, data } = flow

  // Kept after the unmount: the last edits are written before the session stops.
  useEffect(() => { control.saved = saved }, [control, saved])
  useEffect(() => host.onResume(refreshToday), [host, refreshToday])

  const closeScreen = () => setScreen((s) => (s === 'settings' ? null : s && 'settings'))
  useBack(screen !== null, closeScreen)
  useBack(screen !== null && screen !== 'settings', closeScreen)

  if (!data) return opening
  const ctx: MobileCtx = {
    flow: { ...flow, data },
    settings: host.settings,
    host,
    session,
    status,
    openSheet: setSheet,
    closeSheet: () => setSheet(null),
    openScreen: setScreen,
    closeScreen,
    stopSyncing: () => control.leave(),
    joinWithCode: (code) => control.join(code),
  }
  const TabScreen = TAB[tab]
  return (
    <MobileContext value={ctx}>
      <div className="m-app">
        <div className="m-screen" key={screen ?? tab}>
          {screen ? <SettingsScreens screen={screen} /> : <TabScreen />}
        </div>
        <TabBar tab={tab} onTab={(t) => { setScreen(null); setTab(t) }} onCapture={() => setSheet({ kind: 'capture' })} />
        <Sheets key={sheet?.kind} sheet={sheet} />
      </div>
    </MobileContext>
  )
}
