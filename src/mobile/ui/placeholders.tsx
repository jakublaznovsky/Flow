import { BottomSheet } from './BottomSheet'
import { useMobile, type SettingsScreen, type Sheet } from './mobileContext'
import { Screen } from './Screen'

/** Screens and sheets still to come: only their frame. */
export const BoardTab = () => <Screen title="Board" />
export const CalendarTab = () => <Screen title="Calendar" />
export const ParkingTab = () => <Screen title="Parking" />

const SCREEN: Record<SettingsScreen, string> = { settings: 'Settings', projects: 'Projects', issues: 'Issue log' }

export function SettingsScreens({ screen }: { screen: SettingsScreen }) {
  return <Screen title={SCREEN[screen]} onBack={useMobile().closeScreen} />
}

const SHEET: Record<NonNullable<Sheet>['kind'], string> = { capture: 'Capture', menu: 'Card', schedule: 'Schedule', edit: 'Edit', picker: 'Move to project' }

export function Sheets({ sheet }: { sheet: Sheet }) {
  const { closeSheet } = useMobile()
  return sheet && <BottomSheet title={SHEET[sheet.kind]} onClose={closeSheet} />
}
