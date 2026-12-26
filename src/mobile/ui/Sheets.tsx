import { BottomSheet } from './BottomSheet'
import { CardMenu } from './CardMenu'
import { EditSheet } from './EditSheet'
import { useMobile, type Sheet } from './mobileContext'
import { ScheduleSheet } from './ScheduleSheet'

/** The open sheet. Capture and the project picker are still to come: only their frame. */
export function Sheets({ sheet }: { sheet: Sheet }) {
  const { closeSheet } = useMobile()
  switch (sheet?.kind) {
    case undefined: return null
    case 'menu': return <CardMenu taskRef={sheet.ref} />
    case 'schedule': return <ScheduleSheet taskRef={sheet.ref} />
    case 'edit': return <EditSheet taskRef={sheet.ref} />
    case 'capture': return <BottomSheet title="Capture" onClose={closeSheet} />
    case 'picker': return <BottomSheet title="Move to project" onClose={closeSheet} />
  }
}
