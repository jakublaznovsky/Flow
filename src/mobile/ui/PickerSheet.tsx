import { useEffect, useState, type MouseEvent } from 'react'
import { completeInboxItem, promoteToProject, type PromoteTo } from '../../model/inbox'
import ProjectPicker from '../../ui/ProjectPicker'
import { BottomSheet } from './BottomSheet'
import { useMobile } from './mobileContext'

const TARGETS: { value: PromoteTo; label: string }[] = [
  { value: 'todo', label: 'To do' },
  { value: 'today', label: 'Today' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'done', label: 'Done' },
]

/** Promote a Parking lot item: where to, then which project. Closes once the item is gone or its text changed. */
export function PickerSheet({ inboxId }: { inboxId: string }) {
  const { flow, closeSheet } = useMobile()
  const { data, today } = flow
  const [to, setTo] = useState<PromoteTo>('todo')
  const now = data.inbox.items.find((i) => i.id === inboxId)?.text
  const [text] = useState(now)
  const gone = now === undefined || now !== text
  useEffect(() => { if (gone) closeSheet() }, [gone])
  if (gone) return null

  const promote = (target: { slug: string } | { create: string }) => {
    closeSheet()
    let slug: string | undefined
    flow.apply((d) => {
      const c = promoteToProject(d, inboxId, target, to, today)
      slug = c.added?.slug
      return c
    })
    if (slug) flow.remember(slug)
  }
  // As on the desktop, a tap outside keeps a project name being typed.
  const keepName = (e: MouseEvent<HTMLDivElement>) => {
    const onBackdrop = !(e.target as Element).closest('.m-sheet')
    if (onBackdrop && e.currentTarget.querySelector<HTMLInputElement>('.project-picker-new input')?.value.trim()) e.stopPropagation()
  }
  return (
    // `picker-wrap`: to the picker every tap is inside it, so only the sheet closes, on the click.
    // Closing on the pointer-down would hand the click to what is behind.
    <div className="picker-wrap" onClickCapture={keepName}>
      <BottomSheet title={to === 'done' ? 'Done in which project?' : 'Move to which project?'} onClose={closeSheet}>
        <div className="m-form">
          <p className="m-muted m-clamp">{text}</p>
          <ProjectPicker
            projects={Object.values(data.projects).filter((p) => p.status === 'active')}
            targets={TARGETS} target={to} onTarget={setTo}
            onChoose={(slug) => promote({ slug })} onCreate={(title) => promote({ create: title })} onCancel={closeSheet}
            onNoProject={to === 'done' ? () => { closeSheet(); flow.apply((d) => completeInboxItem(d, inboxId, today)) } : undefined}
          />
        </div>
      </BottomSheet>
    </div>
  )
}
