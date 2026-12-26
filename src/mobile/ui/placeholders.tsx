import { useMobile, type SettingsScreen } from './mobileContext'
import { Screen } from './Screen'

/** Screens still to come: only their header. */
export const CalendarTab = () => <Screen title="Calendar" />

const SCREEN: Record<SettingsScreen, string> = { settings: 'Settings', projects: 'Projects', issues: 'Issue log' }

export function SettingsScreens({ screen }: { screen: SettingsScreen }) {
  return <Screen title={SCREEN[screen]} onBack={useMobile().closeScreen} />
}
