import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addCalendarItem, dedupeCalendarIds } from './calendar'
import { configureIdSuffix } from './ids'
import { addInboxItem, completeInboxItem, parkTask, promoteInboxItem, reopenLooseDone } from './inbox'
import { planSuggestions } from './plan'
import { addTask } from './tasks'
import { emptyFlow, type FlowData } from './types'

// While syncing every id asked for gets its own random suffix: an id must be read back, never asked for twice.
let n = 0
beforeEach(() => { n = 0; configureIdSuffix(() => String(n++).padStart(4, '0')) })
afterEach(() => configureIdSuffix(null))

const T = '2026-11-04'
function sample(): FlowData {
  const d = emptyFlow()
  d.projects.home = {
    slug: 'home', title: 'Home', status: 'active', color: '#111', created: T, body: '', extra: {},
    tasks: [{ id: 't1', title: 'Paint', status: 'todo', created: T, extra: { energy: 'low' } }],
  }
  d.inbox.items = [{ id: 'i1', text: 'Call dentist', created: '2026-11-01', extra: { mood: 'calm' } }]
  return d
}

describe('with id suffixes on', () => {
  it('addTask and addInboxItem say which id they gave', () => {
    const task = addTask(sample(), 'home', 'New', 'today', T)
    expect(task.ref).toBe(`home/${task.data.projects.home.tasks[1].id}`)
    expect(task.data.days[T].planned).toEqual([task.ref])
    const item = addInboxItem(sample(), 'New', T)
    expect(item.id).toBe(item.data.inbox.items[1].id)
    expect(addTask(sample(), 'home', ' ', 'todo', T).ref).toBeUndefined()
    expect(addInboxItem(sample(), ' ', T).id).toBeUndefined()
  })

  it('promoteInboxItem says which task it made', () => {
    for (const to of ['todo', 'today', 'done'] as const) {
      const r = promoteInboxItem(sample(), 'i1', 'home', to, T)
      const task = r.data.projects.home.tasks[1]
      expect(task.status).toBe(to)
      expect(r.ref).toBe(`home/${task.id}`)
    }
  })

  it('parkTask keeps the unknown fields and names the new item', () => {
    const r = parkTask(sample(), 'home/t1', T)
    expect(r.data.inbox.items[1]).toMatchObject({ id: r.itemId, text: 'Paint', extra: { energy: 'low' } })
  })

  it('reopenLooseDone keeps the unknown fields and the created date', () => {
    const done = completeInboxItem(sample(), 'i1', T).data
    const [item] = reopenLooseDone(done, 'inbox/i1', T).data.inbox.items
    expect(item).toMatchObject({ text: 'Call dentist', created: '2026-11-01', extra: { mood: 'calm' } })
  })

  it('planSuggestions keeps the first step and the date', () => {
    const r = planSuggestions(sample(), [{ title: 'Buy brushes', project: 'Home', first_step: 'Measure' }], T)
    expect(r.data.projects.home.tasks[1]).toMatchObject({ scheduled: '2026-11-05', steps: [{ text: 'Measure', done: false }] })
  })

  it.each(['c1', 'cNaN'])('dedupeCalendarIds gives every repeated %s its own valid id', (id) => {
    let d = emptyFlow()
    for (const title of ['One', 'Two', 'Three']) d = addCalendarItem(d, { title, date: T, time: '09:00-10:00' }).data
    const [week] = Object.values(d.calendar)
    for (const item of week.items) item.id = id
    const ids = dedupeCalendarIds(d).calendar[week.week].items.map((i) => i.id)
    expect(ids[0]).toBe(id)
    expect(new Set(ids).size).toBe(3)
    for (const fresh of ids.slice(1)) expect(fresh).toMatch(/^c\d+-[0-9a-z]{4}$/)
  })
})
