import * as Automerge from '@automerge/automerge'
import { describe, expect, it } from 'vitest'
import { parseCalendarWeek, parseDay, parseInbox, parseNotes, parseProject, parseReview, serializeCalendarWeek, serializeDay, serializeInbox, serializeNotes, serializeProject, serializeReview } from '../storage/files'
import { applyText, docIdFor, genesis, twinToText, type Twin } from './twin'
import { isSyncedPath, parseForPath } from './paths'

const today = '2026-12-07'

// Each fixture is exactly what Flow itself writes (checked below), including unknown fields.
const PROJECT = `---
title: Flow app
status: active
color: "#4f8cff"
goal: Sync between devices
created: 2026-11-03
tasks:
  - id: t1
    title: Design the twin
    status: today
    created: 2026-11-03
    planned: 2026-12-07
    time: "09:00-10:30"
    steps:
      - text: Read the spec
        done: true
      - text: Write the tests
        done: false
        note: kept
      - text: Implement
        done: false
    estimate: 3
  - id: t2-k3f9
    title: Server
    status: todo
    first_step: Pick a host
    created: 2026-11-04
    scheduled: 2026-12-09
mood: calm
---
Free notes about the project.

## Decisions
- 2026-11-03: Build with Tauri, data as Markdown files.
`

const INBOX = `---
items:
  - id: i1
    text: Look into Spanish podcasts
    created: 2026-11-03
  - id: i2-ab12
    text: Call the dentist
    created: 2026-12-06
    source: phone
---
`

const DAY = `---
date: 2026-12-07
planned:
  - flow-app/t1
  - flow-app/t2-k3f9
done:
  - ref: flow-app/t0
    title: Old task
    project: Flow app
focus:
  - ref: flow-app/t1
    title: Design the twin
    project: Flow app
    minutes: 25
weather: rain
---
A note for today.
`

const NOTES = `# Notes

Plain Markdown, no frontmatter.
`

const REVIEW = `---
week: 2026-W49
focus_project: flow-app
intention: Ship sync
---
It went well.
`

const CALENDAR = `---
week: "2026-W50"
items:
  - id: c1
    title: Swim
    date: 2026-12-10
    time: "18:00-19:30"
  - id: c2-zz00
    title: Dentist
    date: 2026-12-11
    time: "08:15-09:00"
    place: town
---
`

const FIXTURES: [string, string][] = [
  ['projects/flow-app.md', PROJECT],
  ['inbox.md', INBOX],
  ['days/2026-12-07.md', DAY],
  ['notes.md', NOTES],
  ['reviews/2026-W49.md', REVIEW],
  ['calendar/2026-W50.md', CALENDAR],
]

const fresh = (path: string): Automerge.Doc<Twin> => Automerge.load<Twin>(genesis('s1', docIdFor(path)))
const fromText = (path: string, text: string) => applyText(fresh(path), null, text)

/** Two devices that share `text`, then edit independently; returns the merged text. */
function concurrent(path: string, text: string, editA: (t: string) => string, editB: (t: string) => string): string {
  const base = fromText(path, text)
  const a = applyText(Automerge.clone(base), text, editA(text))
  const b = applyText(Automerge.clone(base), text, editB(text))
  const merged = Automerge.merge(Automerge.clone(a), b)
  return twinToText(merged)
}

const replaceOnce = (from: string, to: string) => (t: string) => {
  if (!t.includes(from)) throw new Error(`fixture lacks ${from}`)
  return t.replace(from, to)
}

describe('fixtures are canonical Flow text', () => {
  it('serializers reproduce each fixture', () => {
    expect(serializeProject(parseProject('flow-app', PROJECT, today))).toBe(PROJECT)
    expect(serializeInbox(parseInbox(INBOX, today))).toBe(INBOX)
    expect(serializeDay(parseDay('2026-12-07', DAY))).toBe(DAY)
    expect(serializeNotes(parseNotes(NOTES))).toBe(NOTES)
    expect(serializeReview(parseReview('2026-W49', REVIEW))).toBe(REVIEW)
    expect(serializeCalendarWeek(parseCalendarWeek('2026-W50', CALENDAR))).toBe(CALENDAR)
  })
})

describe('twin round trip', () => {
  it.each(FIXTURES)('%s', (path, text) => {
    expect(twinToText(fromText(path, text))).toBe(text)
  })

  it('survives save and load', () => {
    const doc = Automerge.load<Twin>(Automerge.save(fromText('projects/flow-app.md', PROJECT)))
    expect(twinToText(doc)).toBe(PROJECT)
  })

  it('genesis renders as an empty file', () => {
    expect(fresh('notes.md').body).toBe('')
    expect(fresh('notes.md').frontmatter).toEqual({})
  })

  it('a second apply with no change adds no change', () => {
    const doc = fromText('inbox.md', INBOX)
    const again = applyText(doc, INBOX, INBOX)
    expect(Automerge.getHeads(again)).toEqual(Automerge.getHeads(doc))
  })

  it('a removed key is deleted', () => {
    const doc = applyText(fromText('days/2026-12-07.md', DAY), DAY, DAY.replace('weather: rain\n', ''))
    expect(twinToText(doc)).toBe(DAY.replace('weather: rain\n', ''))
  })
})

describe('genesis', () => {
  it('is byte-identical for the same space and path', () => {
    expect(genesis('s1', 'f:inbox.md')).toEqual(genesis('s1', 'f:inbox.md'))
  })
  it('differs for another path or space', () => {
    expect(genesis('s1', 'f:inbox.md')).not.toEqual(genesis('s1', 'f:notes.md'))
    expect(genesis('s1', 'f:inbox.md')).not.toEqual(genesis('s2', 'f:inbox.md'))
  })
  it('loads as an empty twin', () => {
    const doc = Automerge.load<Twin>(genesis('s1', 'index'))
    expect(Automerge.toJS(doc)).toEqual({ frontmatter: {}, body: '' })
  })
  it('docIdFor prefixes the path', () => {
    expect(docIdFor('days/2026-12-07.md')).toBe('f:days/2026-12-07.md')
  })
})

describe('concurrent edits merge', () => {
  it('rename a task on A, tick step 2 on B → both', () => {
    const out = concurrent('projects/flow-app.md', PROJECT,
      replaceOnce('title: Design the twin', 'title: Design the file twin'),
      replaceOnce('      - text: Write the tests\n        done: false', '      - text: Write the tests\n        done: true'))
    const p = parseProject('flow-app', out, today)
    expect(p.tasks[0].title).toBe('Design the file twin')
    expect(p.tasks[0].steps?.[1]).toMatchObject({ text: 'Write the tests', done: true, extra: { note: 'kept' } })
    expect(p.tasks[0].steps?.[2].done).toBe(false)
  })

  it('add a task on both sides (different ids) → both tasks', () => {
    const add = (id: string, title: string) => replaceOnce('mood: calm\n',
      `  - id: ${id}\n    title: ${title}\n    status: todo\n    created: 2026-12-07\nmood: calm\n`)
    const out = concurrent('projects/flow-app.md', PROJECT, add('t3-aaaa', 'From A'), add('t3-bbbb', 'From B'))
    const p = parseProject('flow-app', out, today)
    expect(p.tasks.map((t) => t.id).sort()).toEqual(['t1', 't2-k3f9', 't3-aaaa', 't3-bbbb'])
    expect(p.tasks.slice(0, 2).map((t) => t.id)).toEqual(['t1', 't2-k3f9'])
  })

  it('append different done entries to the same day on both → both entries', () => {
    const add = (ref: string) => replaceOnce('focus:\n',
      `  - ref: ${ref}\n    title: ${ref}\n    project: Flow app\nfocus:\n`)
    const out = concurrent('days/2026-12-07.md', DAY, add('flow-app/t1'), add('flow-app/t2-k3f9'))
    const d = parseDay('2026-12-07', out)
    expect(d.done.map((e) => e.ref).sort()).toEqual(['flow-app/t0', 'flow-app/t1', 'flow-app/t2-k3f9'])
    expect(d.done[0].ref).toBe('flow-app/t0')
  })

  it('edit different paragraphs of a body on both → both edits', () => {
    const out = concurrent('projects/flow-app.md', PROJECT,
      replaceOnce('Free notes about the project.', 'Free notes about the sync project.'),
      replaceOnce('data as Markdown files.', 'data as Markdown files (YAML frontmatter).'))
    const p = parseProject('flow-app', out, today)
    expect(p.body).toContain('Free notes about the sync project.')
    expect(p.body).toContain('data as Markdown files (YAML frontmatter).')
  })

  it('unknown field set on A, title changed on B → both', () => {
    const out = concurrent('projects/flow-app.md', PROJECT,
      replaceOnce('mood: calm', 'mood: bold'),
      replaceOnce('title: Flow app', 'title: Flow'))
    const p = parseProject('flow-app', out, today)
    expect(p.title).toBe('Flow')
    expect(p.extra.mood).toBe('bold')
  })

  it('two devices that each create the same day from genesis and plan a ref → both refs', () => {
    const path = 'days/2026-12-07.md'
    const dayWith = (ref: string) => `---\ndate: 2026-12-07\nplanned:\n  - ${ref}\ndone: []\n---\n`
    const a = applyText(fresh(path), null, dayWith('flow-app/t1'))
    const b = applyText(fresh(path), null, dayWith('flow-app/t2-k3f9'))
    const d = parseDay('2026-12-07', twinToText(Automerge.merge(Automerge.clone(a), b)))
    expect([...d.planned].sort()).toEqual(['flow-app/t1', 'flow-app/t2-k3f9'])
  })

  it('both add the first focus entry of a shared day → both entries', () => {
    const noFocus = DAY.replace(/focus:\n(?: {2,}.*\n)+/, '')
    const add = (ref: string) => replaceOnce('weather: rain\n',
      `focus:\n  - ref: ${ref}\n    title: x\n    project: Flow app\n    minutes: 5\nweather: rain\n`)
    const d = parseDay('2026-12-07', concurrent('days/2026-12-07.md', noFocus, add('a/t1'), add('b/t2')))
    expect(d.focus.map((f) => f.ref).sort()).toEqual(['a/t1', 'b/t2'])
  })

  it('remove a planned ref on A, append one on B → both', () => {
    const out = concurrent('days/2026-12-07.md', DAY,
      replaceOnce('  - flow-app/t1\n', ''),
      replaceOnce('  - flow-app/t2-k3f9\n', '  - flow-app/t2-k3f9\n  - other/t9\n'))
    expect(parseDay('2026-12-07', out).planned).toEqual(['flow-app/t2-k3f9', 'other/t9'])
  })
})

describe('diffing against the last seen text', () => {
  it('keeps a remote change the local save never saw', () => {
    const path = 'days/2026-12-07.md'
    const base = fromText(path, DAY)
    // A remote device adds a planned ref; this device still saves from the old text.
    const remote = applyText(Automerge.clone(base), DAY, DAY.replace('  - flow-app/t2-k3f9\n', '  - flow-app/t2-k3f9\n  - other/t9\n'))
    const local = Automerge.merge(Automerge.clone(base), remote)
    const saved = applyText(local, DAY, DAY.replace('weather: rain', 'weather: sun'))
    const d = parseDay('2026-12-07', twinToText(saved))
    expect(d.planned).toEqual(['flow-app/t1', 'flow-app/t2-k3f9', 'other/t9'])
    expect(d.extra.weather).toBe('sun')
  })

  it('keeps a remote body edit in another paragraph', () => {
    const path = 'projects/flow-app.md'
    const base = fromText(path, PROJECT)
    const remote = applyText(Automerge.clone(base), PROJECT, PROJECT.replace('Free notes', 'Loose notes'))
    const local = Automerge.merge(Automerge.clone(base), remote)
    const saved = applyText(local, PROJECT, PROJECT.replace('Markdown files.', 'Markdown files!'))
    const body = parseProject('flow-app', twinToText(saved), today).body
    expect(body).toContain('Loose notes')
    expect(body).toContain('Markdown files!')
  })

  it('moves a task by id without losing a remote edit to another task', () => {
    const path = 'projects/flow-app.md'
    const base = fromText(path, PROJECT)
    const remote = applyText(Automerge.clone(base), PROJECT, PROJECT.replace('title: Server', 'title: Server (Cloudflare)'))
    const local = Automerge.merge(Automerge.clone(base), remote)
    const p = parseProject('flow-app', PROJECT, today)
    const swapped = serializeProject({ ...p, tasks: [p.tasks[1], p.tasks[0]] })
    const saved = parseProject('flow-app', twinToText(applyText(local, PROJECT, swapped)), today)
    expect(saved.tasks.map((t) => t.id)).toEqual(['t2-k3f9', 't1'])
    expect(saved.tasks[0].title).toBe('Server (Cloudflare)')
    expect(saved.tasks[1].steps).toHaveLength(3)
  })
})

describe('paths', () => {
  it('knows the synced paths', () => {
    for (const [path] of FIXTURES) expect(isSyncedPath(path)).toBe(true)
    for (const path of ['flow-issues.log', 'README.md', 'deleted/x-2026-12-07.md', 'before-sync-1/inbox.md',
      'projects/a/b.md', 'days/today.md', 'calendar/2026-50.md', 'reviews/x.md', 'other.md']) {
      expect(isSyncedPath(path)).toBe(false)
    }
  })
  it('parseForPath throws exactly when the strict parser does', () => {
    for (const [path, text] of FIXTURES) expect(() => parseForPath(path, text, today)).not.toThrow()
    expect(() => parseForPath('projects/x.md', '---\nstatus: active\n---\n', today)).toThrow('missing title')
    expect(() => parseForPath('calendar/2026-W50.md', '---\nitems:\n  - id: c1\n    title: X\n    date: 2026-12-10\n    time: soon\n---\n', today)).toThrow()
    expect(() => parseForPath('days/2026-12-07.md', '---\nfocus:\n  - ref: a\n    minutes: -1\n---\n', today)).toThrow()
    expect(() => parseForPath('README.md', '# hi', today)).toThrow()
  })
})
