import { describe, it, expect, afterEach } from 'vitest'
import { slugify, uniqueSlug, nextTaskId, nextTaskIdFor, nextInboxId, nextInboxIdFor, nextCalendarItemId, configureIdSuffix, randomIdSuffix, PROJECT_COLORS, pickColor } from './ids'
import { emptyFlow } from './types'

describe('slugify', () => {
  it('lowercases and hyphenates words', () => {
    expect(slugify('Flow app')).toBe('flow-app')
  })

  it('strips diacritics', () => {
    expect(slugify('Učit se španělsky')).toBe('ucit-se-spanelsky')
  })

  it('collapses separators and trims hyphens', () => {
    expect(slugify('  A -- B!! ')).toBe('a-b')
  })

  it('falls back to "project" when nothing remains', () => {
    expect(slugify('🚀')).toBe('project')
  })
})

describe('uniqueSlug', () => {
  it('appends -2 when the base is taken', () => {
    expect(uniqueSlug('Work', ['work'])).toBe('work-2')
  })

  it('increments past taken suffixes', () => {
    expect(uniqueSlug('Work', ['work', 'work-2'])).toBe('work-3')
  })
})

describe('nextTaskId', () => {
  it('starts at t1', () => {
    expect(nextTaskId([])).toBe('t1')
  })

  it('uses max numeric suffix + 1, ignoring non-numeric ids', () => {
    expect(nextTaskId([{ id: 't1' }, { id: 't7' }, { id: 'x' }])).toBe('t8')
  })
})

describe('nextTaskIdFor', () => {
  it('counts ids referenced from days so deleted ids are never reused', () => {
    const d = emptyFlow()
    d.projects.a = { slug: 'a', title: 'A', status: 'active', color: '#000', created: '2026-11-01',
      tasks: [{ id: 't2', title: 'x', status: 'todo', created: '2026-11-01', extra: {} }], body: '', extra: {} }
    d.days['2026-11-01'] = { date: '2026-11-01', planned: ['a/t4', 'b/t9'], done: [], focus: [], body: '', extra: {} }
    d.days['2026-11-02'] = { date: '2026-11-02', planned: [], focus: [], body: '', extra: {},
      done: [{ ref: 'a/t6', title: 'gone', project: 'A', extra: {} }, { ref: 'ab/t20', title: 'other', project: 'AB', extra: {} }] }
    expect(nextTaskIdFor(d, 'a')).toBe('t7')
    expect(nextTaskIdFor(d, 'b')).toBe('t10')
    expect(nextTaskIdFor(d, 'none')).toBe('t1')
  })
  it('ignores project-less done entries (inbox/<id>), even for a project slugged "inbox"', () => {
    const d = emptyFlow()
    d.projects.inbox = { slug: 'inbox', title: 'Inbox', status: 'active', color: '#000', created: '2026-11-01',
      tasks: [{ id: 't1', title: 'x', status: 'todo', created: '2026-11-01', extra: {} }], body: '', extra: {} }
    d.days['2026-11-02'] = { date: '2026-11-02', planned: [], focus: [], body: '', extra: {},
      done: [{ ref: 'inbox/t9', title: 'gym', project: '', extra: {} }] }
    expect(nextTaskIdFor(d, 'inbox')).toBe('t2')
  })
})

describe('nextInboxId', () => {
  it('uses max numeric suffix + 1', () => {
    expect(nextInboxId([{ id: 'i2' }])).toBe('i3')
  })
})

describe('project colors', () => {
  it('has 8 hex colors', () => {
    expect(PROJECT_COLORS).toHaveLength(8)
    for (const c of PROJECT_COLORS) expect(c).toMatch(/^#[0-9a-fA-F]{6}$/)
  })

  it('picks colors cyclically', () => {
    expect(pickColor(0)).toBe(PROJECT_COLORS[0])
    expect(pickColor(8)).toBe(PROJECT_COLORS[0])
    expect(pickColor(9)).toBe(PROJECT_COLORS[1])
  })
})

describe('collision-free id suffix', () => {
  afterEach(() => configureIdSuffix(null))

  it('randomIdSuffix is 4 chars of [0-9a-z]', () => {
    for (let i = 0; i < 50; i++) expect(randomIdSuffix()).toMatch(/^[0-9a-z]{4}$/)
  })
  it('unconfigured ids stay plain and ignore suffixed ones when counting', () => {
    expect(nextTaskId([{ id: 't3' }, { id: 't7-k3f9' }])).toBe('t8')
  })
  it('configured ids carry the suffix', () => {
    configureIdSuffix(() => 'ab12')
    expect(nextTaskId([{ id: 't3' }, { id: 't7-k3f9' }])).toBe('t8-ab12')
    expect(nextInboxId([{ id: 'i2-0a9b' }])).toBe('i3-ab12')
    expect(nextCalendarItemId([{ id: 'c3-xx11' }])).toBe('c4-ab12')
  })
  it('nextTaskIdFor counts suffixed refs in day lists', () => {
    configureIdSuffix(() => 'ab12')
    const d = emptyFlow()
    d.days['2026-11-04'] = { date: '2026-11-04', planned: ['p/t9-zz00'], done: [{ ref: 'p/t2', title: 'x', project: 'P', extra: {} }], focus: [], body: '', extra: {} } as never
    expect(nextTaskIdFor(d, 'p')).toBe('t10-ab12')
  })
  it('nextInboxIdFor counts suffixed loose done refs', () => {
    configureIdSuffix(() => 'ab12')
    const d = emptyFlow()
    d.days['2026-11-04'] = { date: '2026-11-04', planned: [], focus: [], body: '', extra: {},
      done: [{ ref: 'inbox/i7-zz00', title: 'gym', project: '', extra: {} }] }
    expect(nextInboxIdFor(d)).toBe('i8-ab12')
  })
})

describe('nextInboxIdFor', () => {
  it('counts inbox/iN refs in every day\'s done list, so a done item\'s id is never reused', () => {
    const d = emptyFlow()
    d.inbox.items = [{ id: 'i2', text: 'a', created: '2026-11-01', extra: {} }]
    expect(nextInboxIdFor(d)).toBe('i3')
    d.days['2026-11-01'] = { date: '2026-11-01', planned: ['inbox/i9'], focus: [], body: '', extra: {},
      done: [{ ref: 'inbox/i5', title: 'gym', project: '', extra: {} }, { ref: 'inbox/t8', title: 'p', project: 'Inbox', extra: {} }] }
    expect(nextInboxIdFor(d)).toBe('i6')
  })
})
