import { CaptureSheet } from './CaptureSheet'
import { CardMenu } from './CardMenu'
import { EditSheet } from './EditSheet'
import { ItemSheet } from './ItemSheet'
import type { Sheet } from './mobileContext'
import { PickerSheet } from './PickerSheet'
import { ScheduleSheet } from './ScheduleSheet'

/** The open sheet. */
export function Sheets({ sheet }: { sheet: Sheet }) {
  switch (sheet?.kind) {
    case undefined: return null
    case 'menu': return <CardMenu taskRef={sheet.ref} />
    case 'schedule': return <ScheduleSheet taskRef={sheet.ref} />
    case 'edit': return <EditSheet taskRef={sheet.ref} />
    case 'capture': return <CaptureSheet />
    case 'item': return <ItemSheet date={sheet.date} onAdded={sheet.onAdded} />
    case 'picker': return <PickerSheet inboxId={sheet.inboxId} />
  }
}
