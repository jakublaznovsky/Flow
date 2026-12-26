import { useEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { mergeNote, setDayNote } from '../../model/notes-day'
import { dayPath } from '../../model/types'
import { logIssue, reasonOf } from '../../storage/flowRepo'
import { useFlow } from '../../ui/useFlow'
import { draftOf, keepDraft } from '../drafts'
import type { MobileHost } from '../host'
import type { MobileSession } from '../session'
import type { SessionControl } from '../sessionControl'
import { MobileContext, type MobileCtx, type SettingsScreen, type Sheet, type Tab } from './mobileContext'
import { OpenFailed } from './OpenFailed'
import { BoardTab } from './BoardTab'
import { CalendarTab } from './CalendarTab'
import { IssueLog } from './IssueLog'
import { MobileSettings } from './MobileSettings'
import { ParkingTab } from './ParkingTab'
import { ProjectsScreen } from './ProjectsScreen'
import { Sheets } from './Sheets'
import { TabBar } from './TabBar'
import { TodayTab } from './TodayTab'
import { useBack } from './useBackStack'
import { useSyncStatus } from './useSyncStatus'

const TAB = { today: TodayTab, board: BoardTab, calendar: CalendarTab, parking: ParkingTab }
const SCREEN = { settings: MobileSettings, projects: ProjectsScreen, issues: IssueLog }

/** The app on one session: a tab or a Settings screen, the tab bar, and at most one sheet. `onReload` mounts it anew. */
export function Shell({ host, control, session, opening, onReload }: { host: MobileHost; control: SessionControl; session: MobileSession; opening: ReactNode; onReload(): void }) {
  const flow = useFlow(session.store, host.settings, host.now)
  const status = useSyncStatus(session)
  const [tab, setTab] = useState<Tab>('today')
  const [screen, setScreen] = useState<SettingsScreen | null>(null)
  const [sheet, setSheet] = useState<Sheet>(null)
  const [failed, setFailed] = useState(false)
  const { loaded, saved, refreshToday, data, apply } = flow

  // Kept after the unmount: the last edits are written before the session stops.
  useEffect(() => { control.saved = saved }, [control, saved])
  useEffect(() => {
    let gone = false
    loaded().catch((e) => {
      if (gone) return
      void logIssue(host.deps.local, 'data', `could not be loaded: ${reasonOf(e)}`)
      setFailed(true)
    })
    return () => { gone = true }
  }, [host, loaded])
  useEffect(() => host.onResume(refreshToday), [host, refreshToday])

  // A note typed when an update of the app was needed (see DayNote): the space takes it again now.
  useEffect(() => {
    const note = draftOf(host, 'note')
    if (!note || !data || data.skipped.includes(dayPath(note.date))) return
    keepDraft(host, 'note', undefined)
    apply((d) => setDayNote(d, note.date, mergeNote(note.from, note.text, d.days[note.date]?.body ?? '')))
  }, [host, data, apply])

  const closeScreen = () => setScreen((s) => (s === 'settings' ? null : s && 'settings'))
  useBack(screen !== null, closeScreen)
  useBack(screen !== null && screen !== 'settings', closeScreen)

  if (!data) return failed ? <OpenFailed onRetry={onReload} onJoin={(code) => void control.join(code)} /> : opening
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
    beforePause: control.beforePause,
    stopSyncing: () => control.stop(),
    joinWithCode: (code) => control.join(code),
  }
  const Showing = screen ? SCREEN[screen] : TAB[tab]
  return (
    <MobileContext value={ctx}>
      <div className="m-app">
        <div className="m-screen" key={screen ?? tab}>
          <Showing />
        </div>
        {/* flushSync: the field gets the focus within the tap; only then does iOS show the keyboard. */}
        <TabBar tab={tab} onTab={(t) => { setScreen(null); setTab(t) }} onCapture={() => flushSync(() => setSheet({ kind: 'capture' }))} />
        <Sheets key={sheet?.kind} sheet={sheet} />
      </div>
    </MobileContext>
  )
}
