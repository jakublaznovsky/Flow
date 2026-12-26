import { describe, expect, it } from 'vitest'
import { emptyFlow, type FlowData } from './types'
import { mergeNote, setDayNote } from './notes-day'

const withDay = (body: string): FlowData => ({
  ...emptyFlow(),
  days: { '2026-11-04': { date: '2026-11-04', planned: ['a/t1'], done: [], focus: [], body, extra: { mood: 'ok' } } },
})

describe('setDayNote', () => {
  it('creates the day file for a non-empty note', () => {
    const c = setDayNote(emptyFlow(), '2026-11-04', 'Good day')
    expect(c.changed).toEqual(['days/2026-11-04.md'])
    expect(c.data.days['2026-11-04'].body).toBe('Good day')
  })
  it('does nothing for an empty note when there is no day file', () => {
    expect(setDayNote(emptyFlow(), '2026-11-04', '').changed).toEqual([])
    expect(setDayNote(emptyFlow(), '2026-11-04', '').data.days).toEqual({})
  })
  it('does nothing when unchanged', () => {
    expect(setDayNote(withDay('same'), '2026-11-04', 'same').changed).toEqual([])
  })
  it('updates an existing day, keeping its other fields', () => {
    const c = setDayNote(withDay('old'), '2026-11-04', 'new')
    expect(c.changed).toEqual(['days/2026-11-04.md'])
    expect(c.data.days['2026-11-04']).toMatchObject({ body: 'new', planned: ['a/t1'], extra: { mood: 'ok' } })
  })
  it('clears the note on an existing day', () => {
    const c = setDayNote(withDay('old'), '2026-11-04', '')
    expect(c.changed).toEqual(['days/2026-11-04.md'])
    expect(c.data.days['2026-11-04'].body).toBe('')
  })
})

describe('mergeNote', () => {
  it.each([
    // base, typed here, arrived meanwhile, both
    ['', 'abc', '', 'abc'],
    ['old', 'old', 'theirs', 'theirs'],
    ['old', 'old', 'old', 'old'],
    ['', 'abc', 'xyz', 'abc\nxyz'],
    ['abc', 'abcd', 'abc\nxyz', 'abcd\nxyz'], // typing on after such a merge
    ['one\ntwo\n', 'one\ntwo\nmine\n', 'theirs\none\ntwo\n', 'theirs\none\ntwo\nmine\n'],
    ['one two', 'ONE two', 'one TWO', 'ONE TWO'],
    ['one two', 'two', 'one two three', 'two three'],
    ['a cat b', 'a dog b', 'a fox b', 'a dog b\na fox b'], // the same place: both lines, once
    ['x\na cat b\ny', 'x\na dog b\ny', 'x\na fox b\ny', 'x\na dog b\na fox b\ny'],
    ['a cat b', '', 'a cat b c', 'a cat b c'], // cleared here, changed there: the change stays
    ['a cat b', 'a cat b c', '', 'a cat b c'],
    ['a cat b', '', 'a cat b', ''],
    ['', 'abc', 'abc', 'abc'],
    ['abcd', 'abc', 'abcd\nxyz', 'abc\nxyz'], // deleting a letter after a merge
    ['abc', 'abc\nmine', 'abc!', 'abc!\nmine'],
    ['a\nb\nc', 'a\nb1\nc', 'A\nb\nc', 'A\nb1\nc'],
    ['a\nb1\nc', 'a\nb12\nc', 'A\nb1\nc\nd', 'A\nb12\nc\nd'],
    ['Top line\nmiddle line\nbottom line\nend', 'Top line\nmiddle line typed\nbottom line\nend', 'Top line edited\nmiddle line\nbottom line edited\nend',
      'Top line edited\nmiddle line typed\nbottom line edited\nend'],
    ['x', 'same', 'same', 'same'],
    ['😀', '😁', '😂', '😁\n😂'],
  ])('%j: %j here and %j there', (base, mine, theirs, both) => {
    expect(mergeNote(base, mine, theirs)).toBe(both)
  })

  /** A field that keeps its own text: each save's base is what it held at the save before. */
  const field = (start: string) => {
    let held = start
    return (mine: string, stored: string) => {
      const merged = mergeNote(held, mine, stored)
      held = mine
      return merged
    }
  }

  it('saves between edits elsewhere: every edit is there once', () => {
    const save = field('one\ntwo\nthree')
    let note = save('one\ntwo a\nthree', 'one\ntwo\nthree')
    note = save('one\ntwo a b\nthree', note.replace('one', 'zero\none'))
    expect(note).toBe('zero\none\ntwo a b\nthree')
    note = save('one\ntwo a b c\nthree', `${note} more\nfour`)
    expect(note).toBe('zero\none\ntwo a b c\nthree more\nfour')
  })

  it('typing on in a line that conflicts never repeats it again', () => {
    const save = field('a cat b')
    let note = save('a dog b', 'a fox b')
    note = save('a dogs b', note)
    note = save('a dogs bb', note)
    expect(note).toBe('a dogs bb\na fox b')
    expect(save('a dogs bb', note)).toBe(note)
  })
})
