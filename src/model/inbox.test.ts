import { describe, it, expect } from 'vitest'
import { addInboxItem, completeInboxItem, deleteInboxItem, editInboxItem, parkTask, promoteInboxItem, promoteToProject, reopenLooseDone } from './inbox'
import { configureIdSuffix } from './ids'
import { emptyFlow, type FlowData } from './types'

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    Object.values(o as object).forEach(deepFreeze)
  }
  return o
}

function sample(): FlowData {
  const d = emptyFlow()
  d.projects['flow-app'] = {
    slug: 'flow-app', title: 'Flow app', status: 'active', color: '#0091ff', created: '2026-11-01',
    tasks: [], body: '', extra: {},
  }
  d.inbox.items = [
    { id: 'i1', text: 'Call dentist', created: '2026-11-01', extra: {} },
    { id: 'i2', text: 'Buy milk', created: '2026-11-02', extra: {} },
  ]
  return deepFreeze(d)
}
const T = '2026-11-04'

describe('addInboxItem', () => {
  it('adds a trimmed item with the next id', () => {
    const r = addInboxItem(sample(), '  Idea  ', T)
    expect(r.data.inbox.items.at(-1)).toEqual({ id: 'i3', text: 'Idea', created: T, extra: {} })
    expect(r.changed).toEqual(['inbox.md'])
  })
  it('ignores blank text', () => {
    const d = sample()
    const r = addInboxItem(d, '   ', T)
    expect(r.data).toBe(d)
    expect(r.changed).toEqual([])
  })
})

describe('deleteInboxItem', () => {
  it('removes the item', () => {
    const r = deleteInboxItem(sample(), 'i1')
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i2'])
    expect(r.changed).toEqual(['inbox.md'])
  })
  it('unknown id is a no-op', () => {
    const d = sample()
    const r = deleteInboxItem(d, 'zz')
    expect(r.data).toBe(d)
    expect(r.changed).toEqual([])
  })
})

describe('promoteInboxItem', () => {
  it('moves the item into a todo task', () => {
    const r = promoteInboxItem(sample(), 'i1', 'flow-app', 'todo', T)
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i2'])
    expect(r.data.projects['flow-app'].tasks[0]).toMatchObject({ id: 't1', title: 'Call dentist', status: 'todo' })
    expect(r.changed).toEqual(['inbox.md', 'projects/flow-app.md'])
  })
  it('to today also touches the day file', () => {
    const r = promoteInboxItem(sample(), 'i2', 'flow-app', 'today', T)
    expect(r.data.days[T].planned).toEqual(['flow-app/t1'])
    expect(r.changed).toEqual(['inbox.md', 'projects/flow-app.md', `days/${T}.md`])
  })
  it('unknown item or slug is a no-op', () => {
    const d = sample()
    expect(promoteInboxItem(d, 'zz', 'flow-app', 'todo', T)).toEqual({ data: d, changed: [] })
    expect(promoteInboxItem(d, 'i1', 'nope', 'todo', T)).toEqual({ data: d, changed: [] })
  })
  it('to done adds the task and completes it today in one change', () => {
    const r = promoteInboxItem(sample(), 'i1', 'flow-app', 'done', T)
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i2'])
    const task = r.data.projects['flow-app'].tasks[0]
    expect(task).toMatchObject({ id: 't1', title: 'Call dentist', status: 'done', done: T })
    expect(r.data.days[T].done).toEqual([{ ref: 'flow-app/t1', title: 'Call dentist', project: 'Flow app', extra: {} }])
    expect(r.data.days[T].planned).toEqual([])
    expect(r.changed).toEqual(['inbox.md', 'projects/flow-app.md', `days/${T}.md`])
  })
  it('does nothing when a file it would write failed to parse', () => {
    for (const [to, path] of [
      ['todo', 'inbox.md'], ['todo', 'projects/flow-app.md'], ['today', `days/${T}.md`], ['done', 'inbox.md'],
      ['done', 'projects/flow-app.md'], ['done', `days/${T}.md`],
    ] as const) {
      const d = deepFreeze({ ...structuredClone(sample()), skipped: [path] })
      expect(promoteInboxItem(d, 'i1', 'flow-app', to, T)).toEqual({ data: d, changed: [] })
    }
  })
  it('a skipped day file does not block a To do promotion', () => {
    const d = deepFreeze({ ...structuredClone(sample()), skipped: [`days/${T}.md`] })
    expect(promoteInboxItem(d, 'i1', 'flow-app', 'todo', T).changed).toEqual(['inbox.md', 'projects/flow-app.md'])
  })
})

describe('promoteToProject', () => {
  it('tomorrow: a To do task planned for the next day, in one change', () => {
    const r = promoteToProject(sample(), 'i1', { slug: 'flow-app' }, 'tomorrow', T)
    expect(r.data.projects['flow-app'].tasks).toEqual([{ id: 't1', title: 'Call dentist', status: 'todo', created: T, scheduled: '2026-11-05', extra: {} }])
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i2'])
    expect([...r.changed].sort()).toEqual(['inbox.md', 'projects/flow-app.md'])
    expect(r.added).toEqual({ slug: 'flow-app', ref: 'flow-app/t1' })
  })
  it('creates the project in the same change', () => {
    const r = promoteToProject(sample(), 'i1', { create: 'Home' }, 'todo', T)
    expect(r.data.projects.home.tasks.map((t) => t.title)).toEqual(['Call dentist'])
    expect(r.added).toEqual({ slug: 'home', ref: 'home/t1' })
  })
  it('creates no project when the item cannot be promoted', () => {
    const d = deepFreeze({ ...structuredClone(sample()), skipped: ['inbox.md'] })
    expect(promoteToProject(d, 'i1', { create: 'Home' }, 'todo', T)).toEqual({ data: d, changed: [] })
    expect(promoteToProject(sample(), 'zz', { create: 'Home' }, 'todo', T).changed).toEqual([])
    expect(promoteToProject(sample(), 'i1', { create: '  ' }, 'todo', T).changed).toEqual([])
  })
  it('done and tomorrow work while syncing (every new id gets its own random suffix)', () => {
    let n = 0
    configureIdSuffix(() => `000${n++}`)
    try {
      const done = promoteToProject(sample(), 'i1', { slug: 'flow-app' }, 'done', T)
      const [task] = done.data.projects['flow-app'].tasks
      expect(task).toMatchObject({ title: 'Call dentist', status: 'done', done: T })
      expect(done.data.days[T].done.map((e) => e.ref)).toEqual([`flow-app/${task.id}`])
      const tomorrow = promoteToProject(sample(), 'i1', { slug: 'flow-app' }, 'tomorrow', T)
      expect(tomorrow.data.projects['flow-app'].tasks[0].scheduled).toBe('2026-11-05')
    } finally {
      configureIdSuffix(null)
    }
  })
})

describe('editInboxItem', () => {
  it('changes the trimmed text and writes inbox.md', () => {
    const r = editInboxItem(sample(), 'i1', '  Call the dentist  ')
    expect(r.data.inbox.items.find((i) => i.id === 'i1')?.text).toBe('Call the dentist')
    expect(r.changed).toEqual(['inbox.md'])
  })
  it('blank text, same text and unknown id are no-ops', () => {
    const d = sample()
    expect(editInboxItem(d, 'i1', '   ')).toEqual({ data: d, changed: [] })
    expect(editInboxItem(d, 'i1', 'Call dentist')).toEqual({ data: d, changed: [] })
    expect(editInboxItem(d, 'i9', 'x')).toEqual({ data: d, changed: [] })
  })
})

describe('parkTask', () => {
  const withTasks = (): FlowData => {
    const d = structuredClone(sample())
    d.projects['flow-app'].tasks = [
      { id: 't1', title: 'Plain', status: 'todo', created: '2026-11-01', extra: {} },
      {
        id: 't2', title: 'Rich', status: 'todo', created: '2026-11-01', firstStep: 'open doc', scheduled: '2026-11-09',
        steps: [{ text: 'a', done: true, extra: {} }, { text: 'b', done: false, extra: {} }], extra: { keep: 1 },
      },
      { id: 't3', title: 'Finished', status: 'done', created: '2026-11-01', planned: '2026-11-03', done: '2026-11-04', extra: {} },
      { id: 't4', title: 'Now', status: 'today', created: '2026-11-01', planned: '2026-11-04', extra: {} },
    ]
    d.days['2026-11-04'] = {
      date: '2026-11-04', planned: ['flow-app/t4'], done: [{ ref: 'flow-app/t3', title: 'Finished', project: 'Flow app', extra: {} }],
      focus: [], body: '', extra: {},
    }
    return deepFreeze(d)
  }
  it('moves a plain task into the Parking lot as its title', () => {
    const r = parkTask(withTasks(), 'flow-app/t1', T)
    expect(r.data.projects['flow-app'].tasks.map((t) => t.id)).toEqual(['t2', 't3', 't4'])
    expect(r.data.inbox.items.at(-1)).toEqual({ id: 'i3', text: 'Plain', created: T, extra: {} })
    expect(r.itemId).toBe('i3')
    expect(r.changed).toEqual(['projects/flow-app.md', 'inbox.md'])
  })
  it('keeps first step, steps (✓ for done) and the planned day in one line', () => {
    const r = parkTask(withTasks(), 'flow-app/t2', T)
    expect(r.data.inbox.items.at(-1)!.text).toBe('Rich — first step: open doc; steps: a ✓, b; planned: 2026-11-09')
  })
  it('works for Today and Done tasks and leaves day files alone', () => {
    const d = withTasks()
    const today = parkTask(d, 'flow-app/t4', T)
    expect(today.data.inbox.items.at(-1)!.text).toBe('Now — planned: 2026-11-04')
    const done = parkTask(today.data, 'flow-app/t3', T)
    expect(done.data.inbox.items.at(-1)!.text).toBe('Finished — planned: 2026-11-03')
    expect(done.data.days).toEqual(d.days)
    expect(done.changed).toEqual(['projects/flow-app.md', 'inbox.md'])
  })
  it('drops the task time: not in the text, not in the item', () => {
    const d = structuredClone(withTasks())
    d.projects['flow-app'].tasks[1].time = '09:00-10:30'
    const r = parkTask(deepFreeze(d), 'flow-app/t2', T)
    const item = r.data.inbox.items.at(-1)!
    expect(item.text).toBe('Rich — first step: open doc; steps: a ✓, b; planned: 2026-11-09')
    expect(item.extra).toEqual({ keep: 1 })
    expect(JSON.stringify(r.data)).not.toContain('09:00-10:30')
  })
  it('is a no-op for an unknown ref', () => {
    const d = withTasks()
    const r = parkTask(d, 'flow-app/t9', T)
    expect(r.data).toBe(d)
    expect(r.changed).toEqual([])
    expect(r.itemId).toBeUndefined()
  })
})

describe('parkTask safety', () => {
  const base = (): FlowData => {
    const d = structuredClone(sample())
    d.projects['flow-app'].tasks = [{ id: 't1', title: 'Plain', status: 'todo', created: '2026-11-01', extra: { energy: 'low' } }]
    return d
  }
  it('does nothing when inbox.md or the project file failed to parse (the task is never lost)', () => {
    for (const path of ['inbox.md', 'projects/flow-app.md']) {
      const d = deepFreeze({ ...base(), skipped: [path] })
      const r = parkTask(d, 'flow-app/t1', T)
      expect(r.data).toBe(d)
      expect(r.changed).toEqual([])
    }
  })
  it("keeps the task's unknown fields on the inbox item", () => {
    const r = parkTask(deepFreeze(base()), 'flow-app/t1', T)
    expect(r.data.inbox.items.at(-1)!.extra).toEqual({ energy: 'low' })
  })
})

describe('completeInboxItem (done without a project)', () => {
  const withExtra = (): FlowData => {
    const d = structuredClone(sample())
    d.inbox.items[0].extra = { energy: 'low' }
    d.days[T] = { date: T, planned: ['flow-app/t1'], done: [{ ref: 'flow-app/t1', title: 'A', project: 'Flow app', extra: {} }], focus: [], body: 'note', extra: {} }
    return deepFreeze(d)
  }
  it('moves the item to today\'s done list as inbox/<id> with no project, in one change', () => {
    const r = completeInboxItem(withExtra(), 'i1', T)
    expect(r.changed).toEqual(['inbox.md', `days/${T}.md`])
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i2'])
    expect(r.data.days[T].done).toEqual([
      { ref: 'flow-app/t1', title: 'A', project: 'Flow app', extra: {} },
      { ref: 'inbox/i1', title: 'Call dentist', project: '', extra: { energy: 'low', created: '2026-11-01' } },
    ])
    expect(r.data.days[T].planned).toEqual(['flow-app/t1'])
    expect(r.data.days[T].body).toBe('note')
  })
  it('creates today\'s day file when there is none', () => {
    const r = completeInboxItem(sample(), 'i2', T)
    expect(r.data.days[T]).toEqual({ date: T, planned: [], done: [{ ref: 'inbox/i2', title: 'Buy milk', project: '', extra: { created: '2026-11-02' } }], focus: [], body: '', extra: {} })
  })
  it('item extra never overwrites the entry\'s ref, title or project', () => {
    const d = structuredClone(sample())
    d.inbox.items[0].extra = { ref: 'x/t1', title: 'Wrong', project: 'Evil', created: '1999-01-01', energy: 'low' }
    const e = completeInboxItem(deepFreeze(d), 'i1', T).data.days[T].done[0]
    expect(e).toEqual({ ref: 'inbox/i1', title: 'Call dentist', project: '', extra: { energy: 'low', created: '2026-11-01' } })
  })
  it('does nothing for an unknown item, or when inbox.md or the day file failed to parse', () => {
    const d = sample()
    expect(completeInboxItem(d, 'i9', T)).toEqual({ data: d, changed: [] })
    for (const path of ['inbox.md', `days/${T}.md`]) {
      const s = deepFreeze({ ...sample(), skipped: [path] })
      const r = completeInboxItem(s, 'i1', T)
      expect(r.data).toBe(s)
      expect(r.changed).toEqual([])
    }
  })
})

describe('reopenLooseDone', () => {
  const done = (): FlowData => completeInboxItem(sample(), 'i1', T).data
  it('puts the text back in the Parking lot as a new item and removes the entry, in one change', () => {
    const d = structuredClone(done())
    d.days[T].done[0].extra = { energy: 'low' }
    const r = reopenLooseDone(deepFreeze(d), 'inbox/i1', T)
    expect(r.changed).toEqual(['inbox.md', `days/${T}.md`])
    expect(r.data.inbox.items.at(-1)).toEqual({ id: 'i3', text: 'Call dentist', created: T, extra: { energy: 'low' } })
    expect(r.data.inbox.items.at(-1)!.extra).not.toHaveProperty('created')
    expect(r.data.days[T].done).toEqual([])
  })
  it('picks the nth of entries sharing a ref (hand-edited files)', () => {
    const d = structuredClone(sample())
    d.days[T] = { date: T, planned: [], focus: [], body: '', extra: {}, done: [
      { ref: 'inbox/i7', title: 'First', project: '', extra: {} },
      { ref: 'inbox/i7', title: 'Second', project: '', extra: {} },
    ] }
    const r = reopenLooseDone(d, 'inbox/i7', T, 1)
    expect(r.data.inbox.items.at(-1)!.text).toBe('Second')
    expect(r.data.days[T].done.map((e) => e.title)).toEqual(['First'])
  })
  it('restores the item\'s created date (today when missing) without keeping it in extra', () => {
    const d = completeInboxItem(sample(), 'i2', T).data
    const r = reopenLooseDone(d, 'inbox/i2', T)
    expect(r.data.inbox.items.at(-1)).toEqual({ id: 'i3', text: 'Buy milk', created: '2026-11-02', extra: {} })
    const bare = structuredClone(d)
    bare.days[T].done[0].extra = {}
    expect(reopenLooseDone(bare, 'inbox/i2', T).data.inbox.items.at(-1)!.created).toBe(T)
  })
  it('a done item\'s id is never reused by later items', () => {
    let d = completeInboxItem(sample(), 'i2', T).data
    d = addInboxItem(d, 'Next', T).data
    expect(d.inbox.items.map((i) => i.id)).toEqual(['i1', 'i3'])
    const r = reopenLooseDone(d, 'inbox/i2', T)
    expect(r.data.inbox.items.map((i) => i.id)).toEqual(['i1', 'i3', 'i4'])
  })
  it('never touches a project entry, and does nothing when a file failed to parse', () => {
    const d = structuredClone(done())
    d.days[T].done.push({ ref: 'flow-app/t1', title: 'A', project: 'Flow app', extra: {} })
    expect(reopenLooseDone(d, 'flow-app/t1', T).changed).toEqual([])
    for (const path of ['inbox.md', `days/${T}.md`]) {
      const s = deepFreeze({ ...done(), skipped: [path] })
      const r = reopenLooseDone(s, 'inbox/i1', T)
      expect(r.data).toBe(s)
      expect(r.changed).toEqual([])
    }
  })
})
