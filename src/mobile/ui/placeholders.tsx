import { useMobile, type SettingsScreen } from './mobileContext'
import { Screen } from './Screen'

/** Screens still to come: only their header. */
export const BoardTab = () => <Screen title="Board" />
export const CalendarTab = () => <Screen title="Calendar" />
export const ParkingTab = () => <Screen title="Parking" />

const SCREEN: Record<SettingsScreen, string> = { settings: 'Settings', projects: 'Projects', issues: 'Issue log' }

export function SettingsScreens({ screen }: { screen: SettingsScreen }) {
  return <Screen title={SCREEN[screen]} onBack={useMobile().closeScreen} />
}
