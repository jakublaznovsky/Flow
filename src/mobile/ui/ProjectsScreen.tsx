import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { createProject, updateProject } from '../../model/projects'
import type { Project, ProjectStatus } from '../../model/types'
import DeleteDialog from '../../ui/DeleteDialog'
import { useEnter } from '../../ui/useEnter'
import { BottomSheet } from './BottomSheet'
import { dropSecondTap, markTap } from './doubleTap'
import { MoreIcon } from './icons'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'
import { useBack } from './useBackStack'

const GROUPS: { status: ProjectStatus; title: string }[] = [
  { status: 'active', title: 'Active' },
  { status: 'paused', title: 'Paused' },
  { status: 'done', title: 'Done' },
  { status: 'archived', title: 'Archived' },
]

/** What is open for one project. The name being typed is kept here: a change from another device may move the project to another group. */
type Open = { slug: string } & ({ what: 'menu' | 'delete' } | { what: 'rename'; from: string; text: string })

/** All projects by status, a field for a new one, and each one's "⋯" menu. */
export function ProjectsScreen() {
  const { flow, host, closeScreen } = useMobile()
  const [open, setOpen] = useState<Open | null>(null)
  const close = () => setOpen(null)
  const projects = Object.values(flow.data.projects)
  const project = open && flow.data.projects[open.slug]
  if (open && !project) setOpen(null) // deleted on another device

  const rename = () => {
    close()
    if (open?.what === 'rename' && open.text !== open.from) flow.apply((d) => updateProject(d, open.slug, { title: open.text }))
  }
  return (
    <>
      <Screen title="Projects" onBack={closeScreen}>
        <NewProject />
        {GROUPS.map(({ status, title }) => {
          const group = projects.filter((p) => p.status === status)
          return group.length > 0 && (
            <section key={status} className="m-projects">
              <h2>{title}</h2>
              <ul role="list" className="m-list">
                {group.map((p) => (
                  <ProjectRow
                    key={p.slug} project={p} open={open?.slug === p.slug ? open : null} idle={!open}
                    onMenu={() => setOpen({ what: 'menu', slug: p.slug })}
                    onText={(text) => setOpen((o) => (o?.what === 'rename' ? { ...o, text } : o))} onRename={rename} onCancel={close}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </Screen>
      {project && open.what === 'menu' && (
        <ProjectMenu
          project={project} onClose={close}
          onStatus={(status) => { close(); flow.apply((d) => updateProject(d, project.slug, { status })) }}
          // flushSync: as for the capture field, so iOS shows the keyboard.
          onRename={() => flushSync(() => setOpen({ what: 'rename', slug: project.slug, from: project.title, text: project.title }))}
          onDelete={() => { markTap(host); setOpen({ what: 'delete', slug: project.slug }) }}
        />
      )}
      {project && open.what === 'delete' && (
        <ConfirmDelete project={project} onCancel={close} onConfirm={() => { close(); void flow.removeProject(project.slug) }} />
      )}
    </>
  )
}

function NewProject() {
  const { flow } = useMobile()
  const [title, setTitle] = useState('')
  const field = useRef<HTMLInputElement>(null)
  /** Set until something is typed again: a second quick Enter can come before the field is empty. */
  const created = useRef(false)
  useEnter(field, () => {
    if (created.current) return
    let slug = ''
    flow.apply((d) => {
      const c = createProject(d, title, flow.today)
      slug = c.slug
      return c
    })
    if (!slug) return
    created.current = true
    flow.remember(slug)
    setTitle('')
  })
  return (
    <input
      ref={field} className="m-field" aria-label="New project" placeholder="New project" autoComplete="off" enterKeyHint="done"
      value={title} onChange={(e) => { created.current = false; setTitle(e.target.value) }}
    />
  )
}

function ProjectRow({ project, open, idle, onMenu, onText, onRename, onCancel }: {
  project: Project
  open: Open | null
  /** Nothing is open for any project. */
  idle: boolean
  onMenu(): void
  onText(text: string): void
  onRename(): void
  onCancel(): void
}) {
  const more = useRef<HTMLButtonElement>(null)
  // The menu gives the focus back by itself; a rename or the dialog that came after it does not.
  const away = open !== null && open.what !== 'menu'
  const was = useRef(false)
  useEffect(() => {
    if (was.current && idle) more.current?.focus({ preventScroll: true })
    was.current = away
  }, [away, idle])
  return (
    <li>
      <span className="m-dot" aria-hidden="true" style={{ background: project.color }} />
      {open?.what === 'rename'
        ? <RenameField label={`New name for ${project.title}`} text={open.text} onText={onText} onEnter={onRename} onCancel={onCancel} />
        : <span className="m-project-title">{project.title}</span>}
      <button ref={more} type="button" className="m-hit m-icon" aria-label={`Project menu for ${project.title}`} aria-haspopup="dialog" onClick={onMenu}><MoreIcon /></button>
    </li>
  )
}

function RenameField({ label, text, onText, onEnter, onCancel }: { label: string; text: string; onText(text: string): void; onEnter(): void; onCancel(): void }) {
  const field = useRef<HTMLInputElement>(null)
  useEnter(field, onEnter)
  useBack(true, onCancel)
  return <input ref={field} className="m-field" aria-label={label} autoFocus autoComplete="off" enterKeyHint="done" value={text} onChange={(e) => onText(e.target.value)} />
}

function ProjectMenu({ project, onStatus, onRename, onDelete, onClose }: {
  project: Project
  onStatus(status: ProjectStatus): void
  onRename(): void
  onDelete(): void
  onClose(): void
}) {
  const { status } = project
  return (
    <BottomSheet title={project.title} onClose={onClose}>
      <div className="m-menu">
        <button type="button" className="m-hit" onClick={onRename}>Rename</button>
        {status === 'active'
          ? <button type="button" className="m-hit" onClick={() => onStatus('paused')}>Pause</button>
          : <button type="button" className="m-hit" onClick={() => onStatus('active')}>Resume</button>}
        {status !== 'archived' && <button type="button" className="m-hit" onClick={() => onStatus('archived')}>Archive</button>}
        <button type="button" className="m-hit is-danger" onClick={onDelete}>Delete</button>
      </div>
    </BottomSheet>
  )
}

/** The desktop's dialog. A tap outside cancels on its click, not on the press: the click would reach what is behind. The second tap of a double tap on the menu's Delete is dropped. */
function ConfirmDelete({ project, onConfirm, onCancel }: { project: Project; onConfirm(): void; onCancel(): void }) {
  const { host } = useMobile()
  useBack(true, onCancel)
  const onBackdrop = (e: MouseEvent) => (e.target as Element).classList.contains('modal-backdrop')
  return (
    <div
      onMouseDownCapture={(e) => { if (onBackdrop(e)) e.stopPropagation() }}
      onClickCapture={dropSecondTap(host)} onClick={(e) => { if (onBackdrop(e)) onCancel() }}
    >
      <DeleteDialog
        project={project} after="It disappears from every device that syncs. A computer that syncs keeps a copy in its deleted folder."
        onConfirm={onConfirm} onCancel={onCancel}
      />
    </div>
  )
}
