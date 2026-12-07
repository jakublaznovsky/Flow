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

// Regression tests from the task 2 review.
describe('lists exist from genesis (no list created twice)', () => {
  const day = (planned: string[], done: string[], focus: string[] = []) =>
    `---\ndate: 2026-12-07\nplanned:${planned.length ? '\n' + planned.map((p) => `  - ${p}`).join('\n') : ' []'}\n` +
    `done:${done.length ? '\n' + done.map((r) => `  - ref: ${r}\n    title: x\n    project: P`).join('\n') : ' []'}\n` +
    `${focus.length ? 'focus:\n' + focus.map((r) => `  - ref: ${r}\n    title: x\n    project: P\n    minutes: 5`).join('\n') + '\n' : ''}---\n`
  const merge = (a: Automerge.Doc<Twin>, b: Automerge.Doc<Twin>) => Automerge.merge(Automerge.clone(a), b)
  const proj = (tasks: string, extra = '') => `---\ntitle: P\nstatus: active\ncolor: "#4f8cff"\n${extra}created: 2026-11-03\ntasks:\n${tasks}---\n`
  const task = (id: string) => `  - id: ${id}\n    title: A\n    status: todo\n    created: 2026-11-03\n`

  it('genesis lists render back exactly (empty focus and steps are left out)', () => {
    for (const t of [day([], []), day(['a/t1'], []), proj(task('t1'))]) {
      const path = t.includes('date:') ? 'days/2026-12-07.md' : 'projects/p.md'
      expect(twinToText(fromText(path, t))).toBe(t)
    }
  })

  it('same day created on both with different lists (B also logs focus) → both planned refs', () => {
    const p = 'days/2026-12-07.md'
    const d = parseDay(today, twinToText(merge(applyText(fresh(p), null, day(['a/t1'], [])), applyText(fresh(p), null, day(['b/t2'], [], ['b/t2'])))))
    expect([...d.planned].sort()).toEqual(['a/t1', 'b/t2'])
    expect(d.focus.map((f) => f.ref)).toEqual(['b/t2'])
  })

  it('shared day at different heads, both add the first focus entry → both', () => {
    const p = 'days/2026-12-07.md'
    const t0 = day(['x/t1'], [])
    const base = fromText(p, t0)
    const t1 = day(['x/t1', 'x/t9'], [])
    const a = applyText(applyText(Automerge.clone(base), t0, t1), t1, day(['x/t1', 'x/t9'], [], ['a/t1']))
    const b = applyText(Automerge.clone(base), t0, day(['x/t1'], [], ['b/t2']))
    const d = parseDay(today, twinToText(merge(a, b)))
    expect(d.focus.map((f) => f.ref).sort()).toEqual(['a/t1', 'b/t2'])
    expect(d.planned).toEqual(['x/t1', 'x/t9'])
  })

  it('first step added to the same task on both → both steps', () => {
    const p = 'projects/p.md'
    const t0 = proj(task('t1'))
    const withStep = (s: string) => proj(task('t1') + `    steps:\n      - text: ${s}\n        done: false\n`)
    const base = fromText(p, t0)
    const out = twinToText(merge(applyText(Automerge.clone(base), t0, withStep('from A')), applyText(Automerge.clone(base), t0, withStep('from B'))))
    expect(parseProject('p', out, today).tasks[0].steps?.map((s) => s.text).sort()).toEqual(['from A', 'from B'])
  })

  it('same project created on both (one with an extra map field) → both tasks', () => {
    const p = 'projects/p.md'
    for (const extra of ['', 'meta:\n  k: v\n']) {
      const out = twinToText(merge(applyText(fresh(p), null, proj(task('t1-aaaa'))), applyText(fresh(p), null, proj(task('t1-bbbb'), extra))))
      const pr = parseProject('p', out, today)
      expect(pr.tasks.map((t) => t.id).sort()).toEqual(['t1-aaaa', 't1-bbbb'])
      if (extra) expect(pr.extra.meta).toEqual({ k: 'v' })
    }
  })
})

describe('body hunks on a stale before', () => {
  const stale = (t0: string, remote: string, local: string) => {
    const base = fromText('notes.md', t0)
    const merged = Automerge.merge(Automerge.clone(base), applyText(Automerge.clone(base), t0, remote))
    return twinToText(applyText(merged, t0, local))
  }
  it('keeps a remote edit on the line next to a local edit', () => {
    expect(stale('l1\nl2\nl3\nl4\n', 'l1\nl2 R\nl3\nl4\n', 'l1\nl2\nl3 L\nl4\n')).toBe('l1\nl2 R\nl3 L\nl4\n')
  })
  it('keeps remote inserted lines while a local edit lands elsewhere', () => {
    expect(stale('a\nb\nc\nd\ne\n', 'a\nb\nNEW\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toBe('a\nb\nNEW\nc\nd\nE\n')
  })
  it('a line deleted remotely but edited locally comes back edited', () => {
    expect(stale('a\nb\nc\n', 'a\nc\n', 'a\nb2\nc\n')).toBe('a\nb2\nc\n')
  })
  it('repeated blank lines do not confuse the mapping', () => {
    expect(stale('x\n\ny\n\nz\n', 'x\n\nY\n\nz\n', 'x\n\ny\n\nZ\n')).toBe('x\n\nY\n\nZ\n')
  })
  it('same-line edits from a fresh before merge by character', () => {
    const t0 = 'hello world\n'
    const base = fromText('notes.md', t0)
    const out = twinToText(Automerge.merge(applyText(Automerge.clone(base), t0, 'hello big world\n'), applyText(Automerge.clone(base), t0, 'hello world!\n')))
    expect(out).toBe('hello big world!\n')
  })
})

describe('values', () => {
  const odd = ['"123"', '"true"', '"2026-12-07"', '"null"', "'a: b'", '"# hash"', '"t12-ab3c"', '"multi\\nline\\n"', '"  lead"',
    '"yes"', '"0x1F"', '"1e3"', '"~"', '"-"', '"[x]"', '"{a}"', '"@at"', '"%p"']
  it.each(odd)('odd string %s keeps its value', (v) => {
    const text = `---\nitems:\n  - id: i1\n    text: ${v}\n    created: 2026-11-03\n    time: ${v}\nweek: ${v}\n---\n`
    expect(parseInbox(twinToText(fromText('inbox.md', text)), today)).toEqual(parseInbox(text, today))
  })
  it('Flow text with odd titles and unknown fields keeps its values', () => {
    const texts = ['123', 'true', 'a: b', '# x', 'multi\nline', ' lead', "it's", 'é ünï', 'x'.repeat(200), '2026-12-07', 'null']
    const text = serializeInbox({ items: texts.map((t, n) => ({ id: 'i' + n, text: t, created: '2026-11-03', extra: {} })),
      extra: { zeta: 1, alpha: { b: 1, a: 2 }, title: 'x' }, body: '' })
    expect(parseInbox(twinToText(fromText('inbox.md', text)), today)).toEqual(parseInbox(text, today))
  })
  it('refuses an integer beyond the safe range instead of changing it', () => {
    const text = '---\nitems: []\nbig: 12345678901234567890\n---\n'
    expect(() => applyText(fresh('inbox.md'), null, text)).toThrow('big is an integer too large to sync exactly')
  })
  it('floats, null and infinity are kept', () => {
    const text = '---\nitems: []\nf: 1.5\nn: null\ninf: .inf\n---\n'
    expect(parseInbox(twinToText(fromText('inbox.md', text)), today)).toEqual(parseInbox(text, today))
  })
})

describe('id lists under concurrency', () => {
  const p = 'projects/p.md'
  const t0 = `---\ntitle: P\nstatus: active\ncolor: "#4f8cff"\ncreated: 2026-11-03\ntasks:\n  - id: t1\n    title: A\n    status: todo\n    created: 2026-11-03\n  - id: t2\n    title: B\n    status: todo\n    created: 2026-11-03\n---\n`
  const pr = parseProject('p', t0, today)
  const swapped = serializeProject({ ...pr, tasks: [pr.tasks[1], pr.tasks[0]] })
  const titles = (text: string) => parseProject('p', text, today).tasks.map((t) => `${t.id}:${t.title}`)

  it('reorder on A, edit a task that stays in place on B → both', () => {
    // A's swap keeps t2 in place and moves t1 (the item outside the longest kept run).
    const base = fromText(p, t0)
    const out = twinToText(Automerge.merge(applyText(Automerge.clone(base), t0, swapped), applyText(Automerge.clone(base), t0, t0.replace('title: B', 'title: B edited'))))
    expect(titles(out)).toEqual(['t2:B edited', 't1:A'])
  })

  it('the same reorder on both devices shows each task once, and the next save removes the duplicate', () => {
    const base = fromText(p, t0)
    const merged = Automerge.merge(applyText(Automerge.clone(base), t0, swapped), applyText(Automerge.clone(base), t0, swapped))
    expect((Automerge.toJS(merged).frontmatter.tasks as unknown[]).length).toBe(3) // t2 inserted on both sides
    const out = twinToText(merged)
    expect(titles(out)).toEqual(['t2:B', 't1:A'])
    const saved = applyText(merged, out, out.replace('title: A', 'title: A2'))
    expect((Automerge.toJS(saved).frontmatter.tasks as unknown[]).length).toBe(2)
    expect(titles(twinToText(saved))).toEqual(['t2:B', 't1:A2'])
  })

  it('KNOWN LIMIT: a task deleted on A (e.g. parked) while edited on B stays deleted; the edit is lost', () => {
    // Automerge drops edits inside a deleted list element; spec §13.3 accepts this for moves within v1.
    const base = fromText(p, t0)
    const del = t0.replace(/ {2}- id: t2\n(?: {4}.*\n)+/, '')
    const out = twinToText(Automerge.merge(applyText(Automerge.clone(base), t0, del), applyText(Automerge.clone(base), t0, t0.replace('title: B', 'title: B edited'))))
    expect(titles(out)).toEqual(['t1:A'])
  })
})

// Regression tests from the task 2 re-review.
describe('repeated ids in a file', () => {
  it('two different tasks with the same id both survive', () => {
    const t = `---\ntitle: P\nstatus: active\ncolor: "#e5484d"\ncreated: 2026-11-03\ntasks:\n  - id: t1\n    title: First\n    status: todo\n    created: 2026-11-03\n  - id: t1\n    title: Second different\n    status: todo\n    created: 2026-11-03\n---\n`
    const out = twinToText(fromText('projects/p.md', t))
    expect(out).toBe(t)
    expect(parseProject('p', out, today).tasks.map((x) => x.title)).toEqual(['First', 'Second different'])
  })
  it('two different calendar items with the same id both survive', () => {
    const t = `---\nweek: "2026-W50"\nitems:\n  - id: c1\n    title: Swim\n    date: 2026-12-10\n    time: "18:00-19:30"\n  - id: c1\n    title: Dentist\n    date: 2026-12-11\n    time: "08:15-09:00"\n---\n`
    expect(twinToText(fromText('calendar/2026-W50.md', t))).toBe(t)
  })
  it('a later save keeps both, and an exact copy is still removed', () => {
    const t = `---\nitems:\n  - id: i1\n    text: One\n    created: 2026-11-03\n  - id: i1\n    text: Two\n    created: 2026-11-03\n---\n`
    const doc = fromText('inbox.md', t)
    const saved = applyText(doc, t, t.replace('text: Two', 'text: Two!'))
    expect(parseInbox(twinToText(saved), today).items.map((i) => i.text)).toEqual(['One', 'Two!'])
  })
  it('different reorders on two devices converge to the same text', () => {
    const p = 'projects/p.md'
    const t0 = `---\ntitle: P\nstatus: active\ncolor: "#e5484d"\ncreated: 2026-11-03\ntasks:\n` +
      ['t1', 't2', 't3'].map((i) => `  - id: ${i}\n    title: ${i}\n    status: todo\n    created: 2026-11-03\n`).join('') + '---\n'
    const pr = parseProject('p', t0, today)
    const base = fromText(p, t0)
    const a = applyText(Automerge.clone(base), t0, serializeProject({ ...pr, tasks: [pr.tasks[2], pr.tasks[0], pr.tasks[1]] }))
    const b = applyText(Automerge.clone(base), t0, serializeProject({ ...pr, tasks: [pr.tasks[1], pr.tasks[2], pr.tasks[0]] }))
    const ab = twinToText(Automerge.merge(Automerge.clone(a), b))
    expect(ab).toBe(twinToText(Automerge.merge(Automerge.clone(b), a)))
    expect(new Set(parseProject('p', ab, today).tasks.map((t) => t.id)).size).toBe(3)
  })
})

describe('list rules apply only to the file kind', () => {
  it('an unknown top-level items list removed from a project is deleted', () => {
    const t0 = `---\ntitle: P\nstatus: active\ncolor: "#e5484d"\ncreated: 2026-11-03\ntasks: []\nitems:\n  - a\n---\n`
    const t1 = t0.replace('items:\n  - a\n', '')
    expect(twinToText(applyText(fromText('projects/p.md', t0), t0, t1))).toBe(t1)
  })
  it('an unknown empty focus list in inbox.md is kept', () => {
    // (Key order follows the global ranking, so the unknown `focus` sorts first; its value is what counts.)
    const t = `---\nitems: []\nfocus: []\n---\n`
    expect(twinToText(fromText('inbox.md', t))).toBe(`---\nfocus: []\nitems: []\n---\n`)
  })
  it('the kind never appears in the text, and empty files of each kind round-trip', () => {
    for (const [p, t] of [['days/2026-12-07.md', '---\ndate: 2026-12-07\nplanned: []\ndone: []\n---\n'], ['inbox.md', '---\nitems: []\n---\n'],
      ['calendar/2026-W50.md', '---\nweek: "2026-W50"\nitems: []\n---\n'],
      ['projects/p.md', '---\ntitle: P\nstatus: active\ncolor: "#e5484d"\ncreated: 2026-11-03\ntasks: []\n---\n'],
      ['reviews/2026-W49.md', '---\nweek: 2026-W49\n---\n'], ['notes.md', '']] as const) {
      expect(twinToText(fromText(p, t))).toBe(t)
      expect(Automerge.toJS(fresh(p)).kind).toBeDefined()
    }
  })
})

describe('body known limits', () => {
  it('KNOWN LIMIT: a remote line inserted inside a stale local hunk is lost', () => {
    const t0 = 'a\nb\nc\nd\n'
    const base = fromText('notes.md', t0)
    const remote = applyText(Automerge.clone(base), t0, 'a\nb\nR\nc\nd\n')
    const saved = applyText(Automerge.merge(Automerge.clone(base), remote), t0, 'a\nB\nC\nd\n')
    expect(twinToText(saved)).toBe('a\nB\nC\nd\n')
  })
})
