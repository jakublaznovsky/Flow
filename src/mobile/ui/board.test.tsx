import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import { seedFiles } from '../../devSeed'
import type { MemoryFileStore } from '../../storage/fileStore'
import { CODE, fakeHost } from './fakeHost'
import { MobileApp } from './MobileApp'

// jsdom has no PointerEvent; a MouseEvent subclass carries clientX/clientY and isPrimary.
beforeAll(() => {
  if (!('PointerEvent' in window)) {
    class PointerEventShim extends MouseEvent {
      pointerId: number
      isPrimary: boolean
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.isPrimary = init.isPrimary ?? true
      }
    }
    Object.assign(window, { PointerEvent: PointerEventShim })
  }
})

const TODAY = '2026-12-07'
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
const segment = (name: string) => screen.getByRole('radio', { name })

async function openBoard(settings: Record<string, unknown> = {}) {
  const phone = fakeHost({ files: seedFiles(TODAY), code: CODE })
  for (const [k, v] of Object.entries(settings)) await phone.settings.set(k, v)
  render(<MobileApp host={phone.host} />)
  await screen.findByRole('heading', { level: 1, name: 'Today' })
  await settle()
  await userEvent.click(screen.getByRole('button', { name: 'Board' }))
  await screen.findByRole('heading', { level: 1, name: 'Board' })
  await settle()
  return phone
}
const area = () => document.querySelector('.m-board-cols') as HTMLElement
const swipe = (dx: number, dy: number, target: Element = area()) => {
  fireEvent.pointerDown(target, { clientX: 200, clientY: 300, pointerType: 'touch', isPrimary: true })
  fireEvent.pointerMove(target, { clientX: 200 + dx, clientY: 300 + dy, pointerType: 'touch', isPrimary: true })
  fireEvent.pointerUp(target, { clientX: 200 + dx, clientY: 300 + dy, pointerType: 'touch', isPrimary: true })
}

describe('board tab', () => {
  it('shows To do first and Tomorrow on its segment', async () => {
    await openBoard()
    expect(segment('To do')).toBeChecked()
    expect(screen.getByText('Try the weekly review')).toBeInTheDocument()
    expect(screen.queryByText('Write the README')).toBeNull()
    await userEvent.click(segment('Tomorrow'))
    expect(screen.getByText('Write the README')).toBeInTheDocument()
    expect(screen.queryByText('Try the weekly review')).toBeNull()
  })

  it('a project chip shows only that project', async () => {
    await openBoard()
    expect(screen.getByText('Try the weekly review')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Spanish/ }))
    expect(screen.getByRole('button', { name: /Spanish/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Try the weekly review')).toBeNull()
    expect(within(area()).getAllByRole('listitem').length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: 'All projects' }))
    expect(screen.getByText('Try the weekly review')).toBeInTheDocument()
  })

  it('an empty column says so', async () => {
    await openBoard()
    await userEvent.click(screen.getByRole('button', { name: /Spanish/ }))
    await userEvent.click(segment('Tomorrow'))
    expect(screen.getByText('Nothing here.')).toBeInTheDocument()
  })

  it('a horizontal swipe changes the column; at the ends it does nothing', async () => {
    await openBoard()
    swipe(-100, 10)
    expect(segment('Today')).toBeChecked()
    swipe(-100, 10)
    expect(segment('Tomorrow')).toBeChecked()
    swipe(-100, 10)
    expect(segment('Tomorrow')).toBeChecked()
    swipe(100, 0)
    expect(segment('Today')).toBeChecked()
    swipe(100, 0)
    swipe(100, 0)
    expect(segment('To do')).toBeChecked()
  })

  it('anything else leaves the column: vertical, short, diagonal, a second finger, an input, the chips', async () => {
    await openBoard()
    swipe(10, 150)
    swipe(-50, 0)
    swipe(-100, 80)
    fireEvent.pointerDown(area(), { clientX: 200, clientY: 300, isPrimary: false })
    fireEvent.pointerUp(area(), { clientX: 100, clientY: 300, isPrimary: false })
    swipe(-100, 0, screen.getAllByRole('textbox', { name: 'Add step' })[0])
    swipe(-100, 0, screen.getByRole('button', { name: 'All projects' }))
    expect(segment('To do')).toBeChecked()
  })

  it('the click that ends a swipe does not tick or open a card control', async () => {
    await openBoard()
    swipe(-100, 0, screen.getAllByRole('checkbox')[0])
    expect(segment('Today')).toBeChecked()
    const check = screen.getAllByRole('checkbox')[0] as HTMLInputElement
    const was = check.checked
    fireEvent.click(check)
    expect(check.checked).toBe(was)
    swipe(100, 0)
    fireEvent.click(screen.getAllByRole('button', { name: /More actions/ })[0])
    expect(screen.queryByRole('dialog')).toBeNull()
    // only that one click was swallowed
    await userEvent.click(screen.getAllByRole('button', { name: /More actions/ })[0])
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('the radios move with the arrow keys, wrapping', async () => {
    await openBoard()
    segment('To do').focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(segment('Today')).toBeChecked()
    expect(segment('Today')).toHaveFocus()
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(segment('Tomorrow')).toBeChecked()
  })

  it('keeps the column when you switch tabs and back', async () => {
    await openBoard()
    await userEvent.click(segment('Tomorrow'))
    await userEvent.click(screen.getByRole('button', { name: 'Today' }))
    await userEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(segment('Tomorrow')).toBeChecked()
  })

  it('omits hidden columns; with all hidden it shows all three', async () => {
    await openBoard({ hiddenColumns: ['today'] })
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'Today' })).toBeNull())
    expect(screen.getAllByRole('radio')).toHaveLength(2)
    swipe(-100, 0)
    expect(segment('Tomorrow')).toBeChecked()
  })

  it('shows all three when every real column is hidden', async () => {
    await openBoard({ hiddenColumns: ['todo', 'today', 'tomorrow'] })
    expect(screen.getAllByRole('radio')).toHaveLength(3)
  })

  it('never changes the stored card order', async () => {
    const phone = await openBoard()
    swipe(-100, 0)
    expect(await phone.settings.get('columnOrder')).toBeUndefined()
  })

  it('clears the filter when its project is no longer active', async () => {
    const phone = fakeHost({ files: seedFiles(TODAY), code: CODE })
    render(<MobileApp host={phone.host} />)
    await screen.findByRole('heading', { level: 1, name: 'Today' })
    await settle()
    await userEvent.click(screen.getByRole('button', { name: 'Board' }))
    await userEvent.click(screen.getByRole('button', { name: /Spanish/ }))
    expect(screen.queryByText('Try the weekly review')).toBeNull()
    const path = 'projects/learn-spanish.md'
    const files = phone.sessions[0].files
    await act(async () => { await (phone.sessions[0].store as unknown as MemoryFileStore).externalWrite(path, files[path].replace(/status: active/, 'status: paused')) })
    await waitFor(() => expect(screen.getByText('Try the weekly review')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'All projects' })).toHaveAttribute('aria-pressed', 'true')
  })
})
