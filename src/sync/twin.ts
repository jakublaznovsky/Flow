import * as Automerge from '@automerge/automerge'
import { sha256 } from '@noble/hashes/sha2.js'
import { Scalar } from 'yaml'
import { classify } from '../storage/flowRepo'
import { joinFrontmatter, splitFrontmatter } from '../storage/frontmatter'

/**
 * The twin of one synced file: its YAML frontmatter as JSON values, its Markdown body (Automerge
 * text) and the file kind (`day`, `project`, …, set in genesis from the path; never rendered).
 */
export type Twin = { frontmatter: Record<string, unknown>; body: string; kind?: string }

type Obj = Record<string, unknown>
/** A map or list inside the document (an Automerge proxy) or a plain value being built. */
type Container = Obj | unknown[]

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** The document key of a synced file (the space's index document uses `'index'`). */
export function docIdFor(path: string): string {
  return 'f:' + path
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
/** A valid Automerge actor id (16 bytes, hex) derived from `seed`. */
const actorFor = (seed: string) => toHex(sha256(new TextEncoder().encode(seed)).slice(0, 16))

/**
 * The lists every file of a kind has, created once in genesis. Two devices that create the same path
 * offline then insert into the same list objects (a list created on each side would hide the other).
 */
const SKELETONS: Record<string, string[]> = {
  day: ['planned', 'done', 'focus'],
  project: ['tasks'],
  inbox: ['items'],
  calendar: ['items'],
}
/** The kind's top-level lists: they exist from genesis on; a file without one means "empty", never "delete". */
const listsOf = (kind: unknown): string[] => (typeof kind === 'string' && SKELETONS[kind]) || []

/**
 * The first change of a document: identical bytes on every device for the same inputs, so two
 * devices that create the same path offline share history and merge. It holds the file kind's
 * lists (from the path in `docKey`, `'f:' + path`). The fixed actor is used only for this change;
 * `Automerge.load` gives each device its own actor for every later change.
 */
export function genesis(spaceId: string, docKey: string): Uint8Array {
  const kind = docKey.startsWith('f:') ? classify(docKey.slice(2))?.kind : undefined
  const doc = Automerge.change(Automerge.init<Twin>({ actor: actorFor(spaceId + '\0' + docKey) }), { time: 0 }, (d) => {
    if (kind) d.kind = kind
    d.frontmatter = {}
    for (const k of listsOf(kind)) d.frontmatter[k] = []
    d.body = ''
  })
  return Automerge.save(doc)
}

/**
 * The first change of a space's index document (`{ schema: 1, files: {} }`), deterministic like
 * `genesis`: every device's index shares the `files` map, so entries added on two devices offline
 * both survive (a `files` map created on each side would hide one side's paths).
 */
export function indexGenesis(spaceId: string): Uint8Array {
  const init = Automerge.init<{ schema: number; files: Record<string, unknown> }>({ actor: actorFor(spaceId + '\0index') })
  return Automerge.save(Automerge.change(init, { time: 0 }, (d) => {
    d.schema = 1
    d.files = {}
  }))
}

// --- Rendering ---------------------------------------------------------------------------------

/**
 * Automerge keeps map keys sorted, so key order is rebuilt here: Flow's known keys in the order its
 * serializers write them (one ranking fits every file type), then any other keys A–Z.
 */
const KEY_ORDER = ['id', 'ref', 'week', 'focus_project', 'intention', 'title', 'text', 'status', 'color', 'goal',
  'first_step', 'created', 'date', 'planned', 'done', 'focus', 'scheduled', 'time', 'steps', 'project', 'minutes',
  'tasks', 'items']
const RANK = new Map(KEY_ORDER.map((k, i) => [k, i]))
const rank = (k: string) => RANK.get(k) ?? KEY_ORDER.length

function sortKeys(o: Obj): string[] {
  return Object.keys(o).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
}

const quoted = (s: string): Scalar => {
  const node = new Scalar(s)
  node.type = 'QUOTE_DOUBLE'
  return node
}

/**
 * Indexes of later exact copies in a list of id'd maps: an item whose id AND content equal an
 * earlier item's (the same reorder made on two devices leaves the moved item twice; position order
 * is the same on every device, so all drop the same copy). Items that share an id but differ are
 * kept: a file may repeat an id, and Flow's parsers give the later one a fresh id.
 */
function duplicateIndexes(list: unknown[]): number[] {
  if (!list.every((x) => isObj(x) && typeof x.id === 'string' && x.id !== '')) return []
  const seen = new Map<string, Set<string>>()
  const extra: number[] = []
  list.forEach((x, i) => {
    const id = (x as Obj).id as string
    const key = canon(x)
    const copies = seen.get(id) ?? new Set<string>()
    if (copies.has(key)) extra.push(i)
    else seen.set(id, copies.add(key))
  })
  return extra
}

function dedupeById<T>(list: T[]): T[] {
  const extra = new Set(duplicateIndexes(list))
  return extra.size === 0 ? list : list.filter((_, i) => !extra.has(i))
}

/** The document's frontmatter as plain values, duplicate ids removed (what applyText and rendering see). */
function view(v: unknown): unknown {
  if (Array.isArray(v)) return dedupeById(v).map(view)
  if (!isObj(v)) return v
  const out: Obj = {}
  for (const k of Object.keys(v)) out[k] = view(v[k])
  return out
}

/**
 * The frontmatter as Flow writes it: key order, `time` values and a calendar file's `week`
 * double-quoted, and the empty lists Flow omits left out (a day's `focus`, a task's `steps`).
 */
function render(frontmatter: Obj, kind: unknown): Obj {
  const walk = (v: unknown, inTasks: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, false))
    if (!isObj(v)) return v
    const out: Obj = {}
    for (const k of sortKeys(v)) {
      const x = v[k]
      if (inTasks && k === 'steps' && Array.isArray(x) && x.length === 0) continue
      out[k] = k === 'time' && typeof x === 'string' ? quoted(x) : walk(x, false)
    }
    return out
  }
  const out: Obj = {}
  for (const k of sortKeys(frontmatter)) {
    const x = frontmatter[k]
    if (kind === 'day' && k === 'focus' && Array.isArray(x) && x.length === 0) continue
    out[k] = kind === 'project' && k === 'tasks' && Array.isArray(x) ? x.map((t) => walk(t, true)) : walk(x, false)
  }
  // A calendar week file quotes its week; a review's week stays plain.
  if (kind === 'calendar' && typeof frontmatter.week === 'string') out.week = quoted(frontmatter.week)
  return out
}

/** The file text of a twin. Empty frontmatter renders as the bare body (as Flow writes `notes.md`). */
export function twinToText(doc: Automerge.Doc<Twin>): string {
  const { frontmatter, body, kind } = Automerge.toJS(doc)
  const fm = isObj(frontmatter) ? (view(frontmatter) as Obj) : {}
  const text = typeof body === 'string' ? body : ''
  if (Object.keys(fm).length === 0 && !/^(?:﻿)?(?:[ \t\r]*\n)*---[ \t\r]*(?:\n|$)/.test(text)) return text
  return joinFrontmatter(render(fm, kind), text)
}

// --- Minimal diff --------------------------------------------------------------------------------

/** A canonical string per value (sorted keys), for equality and list alignment. Works on proxies. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
const same = (a: unknown, b: unknown) => canon(a) === canon(b)

/** A plain deep copy (also of a document proxy, which cannot be assigned elsewhere in the document). */
function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain)
  if (isObj(v)) {
    const out: Obj = {}
    for (const k of Object.keys(v)) out[k] = plain(v[k])
    return out
  }
  return v
}

/**
 * For each item of `a`, the index of the same item in `b` (longest common subsequence), or -1.
 * Lists are small (a file's tasks, a day's entries, a body's lines); a huge middle is left unmatched.
 */
function align(a: string[], b: string[]): number[] {
  const map = new Array<number>(a.length).fill(-1)
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) { map[p] = p; p++ }
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) {
    map[a.length - 1 - s] = b.length - 1 - s
    s++
  }
  const n = a.length - p - s
  const m = b.length - p - s
  if (n === 0 || m === 0 || n * m > 4_000_000) return map
  const w = m + 1
  const lcs = new Uint32Array((n + 1) * w) // lcs[i*w+j] = LCS length of a[p+i..] and b[p+j..]
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[p + i] === b[p + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[p + i] === b[p + j]) { map[p + i] = p + j; i++; j++ }
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) i++
    else j++
  }
  return map
}

/** Lengths of the common prefix and (non-overlapping) common suffix of two key lists. */
function trim(a: string[], b: string[]): [number, number] {
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  return [p, s]
}

const at = (c: Container, k: string | number): unknown => (c as Record<string | number, unknown>)[k]
const put = (c: Container, k: string | number, v: unknown) => { (c as Record<string | number, unknown>)[k] = v }

/** Make `parent[key]` (currently `base` as last seen) become `after`, recursing where both sides allow. */
function setOrRecurse(parent: Container, key: string | number, base: unknown, after: unknown): void {
  const cur = at(parent, key)
  if (isObj(base) && isObj(after) && isObj(cur)) diffMap(cur, base, after)
  else if (Array.isArray(base) && Array.isArray(after) && Array.isArray(cur)) diffList(cur, base, after)
  else put(parent, key, plain(after))
}

/** Maps: set only keys whose values changed (recursing), delete removed keys. */
function diffMap(obj: Obj, base: Obj, after: Obj): void {
  for (const k of Object.keys(after)) {
    if (hasOwn(base, k) && same(base[k], after[k])) continue
    if (!hasOwn(obj, k)) obj[k] = plain(after[k])
    else if (hasOwn(base, k)) setOrRecurse(obj, k, base[k], after[k])
    // New here, but the document already has the key (a genesis list, or added elsewhere): merge into it.
    else setOrRecurse(obj, k, Array.isArray(after[k]) ? [] : isObj(after[k]) ? {} : undefined, after[k])
  }
  for (const k of Object.keys(base)) if (!hasOwn(after, k) && hasOwn(obj, k)) delete obj[k]
}

/** Every item a map with a non-empty text `id`, ids unique. */
function isIdList(list: unknown[]): list is (Obj & { id: string })[] {
  const ids = new Set<string>()
  for (const x of list) {
    if (!isObj(x) || typeof x.id !== 'string' || x.id === '' || ids.has(x.id)) return false
    ids.add(x.id)
  }
  return true
}

function diffList(list: unknown[], base: unknown[], after: unknown[]): void {
  if (same(base, after)) return
  if (isIdList(base) && isIdList(after)) diffIdList(list, base, after)
  else diffPositional(list, base, after)
}

/** Lists of items with an `id`: match by id; delete, insert and move by id; recurse into matched items. */
function diffIdList(list: unknown[], base: (Obj & { id: string })[], after: (Obj & { id: string })[]): void {
  const baseById = new Map(base.map((x) => [x.id, x]))
  const afterById = new Map(after.map((x) => [x.id, x]))
  const indexOf = (id: string) => list.findIndex((x) => isObj(x) && x.id === id)
  removeDuplicateIds(list)

  for (const b of base) {
    if (afterById.has(b.id)) continue
    const i = indexOf(b.id)
    if (i >= 0) list.splice(i, 1)
  }

  // Items whose order changed (not in the longest run kept in order) are taken out and put back.
  const keptBase = base.filter((x) => afterById.has(x.id)).map((x) => x.id)
  const keptAfter = after.filter((x) => baseById.has(x.id)).map((x) => x.id)
  const keptMap = align(keptBase, keptAfter)
  const inOrder = new Set(keptBase.filter((_, i) => keptMap[i] >= 0))
  const moved = new Map<string, unknown>()
  for (const id of keptAfter) {
    if (inOrder.has(id)) continue
    const b = baseById.get(id)!
    const t = afterById.get(id)!
    const i = indexOf(id)
    if (i >= 0) {
      const holder: Obj = { v: plain(list[i]) }
      if (!same(b, t)) setOrRecurse(holder, 'v', b, t)
      list.splice(i, 1)
      moved.set(id, holder.v)
    } else if (!same(b, t)) {
      moved.set(id, plain(t)) // deleted elsewhere but edited here: the edit wins
    }
  }

  let prev = -1 // index in `list` of the last placed target item
  for (const t of after) {
    const b = baseById.get(t.id)
    if (moved.has(t.id)) {
      list.splice(++prev, 0, moved.get(t.id))
      continue
    }
    const i = indexOf(t.id)
    if (i >= 0) {
      if (!b) setOrRecurse(list, i, plain(list[i]), t)
      else if (!same(b, t)) setOrRecurse(list, i, b, t)
      prev = i
    } else if (!b || !same(b, t)) {
      list.splice(++prev, 0, plain(t)) // new here, or deleted elsewhere but edited here (the edit wins)
    }
  }
}

/** Delete later exact copies from a document list (see `duplicateIndexes`). */
function removeDuplicateIds(list: unknown[]): void {
  for (const i of duplicateIndexes(list).reverse()) list.splice(i, 1)
}

/** Every id'd list in the document, recursively, loses its duplicate ids. */
function removeAllDuplicateIds(v: unknown): void {
  if (Array.isArray(v)) {
    removeDuplicateIds(v)
    for (const x of v) removeAllDuplicateIds(x)
  } else if (isObj(v)) for (const k of Object.keys(v)) removeAllDuplicateIds(v[k])
}

type Op = { at: number; kind: 'mod'; base: unknown; after: unknown } | { at: number; kind: 'del' } | { at: number; kind: 'ins'; values: unknown[] }

/**
 * Lists without ids: common prefix and suffix are kept; the rest is matched by position (recursing
 * into each pair), extra items become inserts or deletes. Positions are mapped onto the document's
 * current list, so entries added elsewhere since `base` survive.
 */
function diffPositional(list: unknown[], base: unknown[], after: unknown[]): void {
  const kb = base.map(canon)
  const ka = after.map(canon)
  const kc = list.map(canon)
  const [p, s] = trim(kb, ka)
  const map = align(kb, kc)
  const docIndex = (i: number): number => {
    if (map[i] >= 0) return map[i]
    let a = i - 1
    while (a >= 0 && map[a] < 0) a--
    let b = i + 1
    while (b < kb.length && map[b] < 0) b++
    const ca = a >= 0 ? map[a] : -1
    const cb = b < kb.length ? map[b] : kc.length
    return cb - ca === b - a ? ca + (i - a) : -1 // same-sized gap: still matched by position
  }

  const nBase = kb.length - s - p
  const nAfter = ka.length - s - p
  const pairs = Math.min(nBase, nAfter)
  const ops: Op[] = []
  const inserts: unknown[] = []
  for (let x = 0; x < pairs; x++) {
    const d = docIndex(p + x)
    if (d >= 0) ops.push({ at: d, kind: 'mod', base: base[p + x], after: after[p + x] })
    else inserts.push(after[p + x])
  }
  for (let x = pairs; x < nBase; x++) {
    const d = docIndex(p + x)
    if (d >= 0) ops.push({ at: d, kind: 'del' })
  }
  inserts.push(...after.slice(p + pairs, p + nAfter))
  if (inserts.length > 0) {
    let pos = kc.length
    let found = false
    for (let i = p + pairs - 1; i >= 0 && !found; i--) {
      const d = docIndex(i)
      if (d >= 0) { pos = d + 1; found = true }
    }
    for (let i = p + pairs; i < kb.length && !found; i++) {
      const d = docIndex(i)
      if (d >= 0) { pos = d; found = true }
    }
    ops.push({ at: pos, kind: 'ins', values: inserts })
  }

  // From the end, so earlier indexes stay valid; at one index, change/delete before inserting.
  ops.sort((x, y) => y.at - x.at || (x.kind === 'ins' ? 1 : 0) - (y.kind === 'ins' ? 1 : 0))
  for (const op of ops) {
    if (op.kind === 'mod') {
      if (!same(op.base, op.after)) setOrRecurse(list, op.at, op.base, op.after)
    } else if (op.kind === 'del') list.splice(op.at, 1)
    else list.splice(op.at, 0, ...op.values.map(plain))
  }
}

const lines = (t: string): string[] => (t === '' ? [] : t.split(/(?<=\n)/))

/**
 * Body: Automerge text diff. When the document's body is no longer `base` (merged edits this side
 * has not seen), each changed hunk (base lines → after lines) is mapped onto the current body by
 * the base lines it replaces, and only those lines are replaced, so edits elsewhere (even on the
 * next line) survive. A hunk whose base lines are all gone or changed there is inserted (the edit wins).
 * Known v1 limit: a hunk replaces everything between its first and last mapped lines, so a line
 * another device inserted inside that span (unseen here) is lost.
 */
function diffBody(d: Twin, base: string, current: string, after: string): void {
  if (base === after) return
  if (base === current) {
    Automerge.updateText(d, ['body'], after)
    return
  }
  const lb = lines(base)
  const la = lines(after)
  const lc = lines(current)
  const toAfter = align(lb, la)
  const toCur = align(lb, lc)
  /** Where in the current lines a base line sits, for inserting before base line `i`. */
  const insertAt = (i: number): number => {
    for (let j = i - 1; j >= 0; j--) if (toCur[j] >= 0) return toCur[j] + 1
    for (let j = i; j < lb.length; j++) if (toCur[j] >= 0) return toCur[j]
    return lc.length
  }
  const edits: { from: number; to: number; text: string }[] = [] // in current lines
  for (let i = 0, j = 0; i < lb.length || j < la.length;) {
    if (i < lb.length && toAfter[i] === j) { i++; j++; continue }
    const bFrom = i
    while (i < lb.length && toAfter[i] < 0) i++
    const aTo = i < lb.length ? toAfter[i] : la.length
    const text = la.slice(j, aTo).join('')
    const mapped = toCur.slice(bFrom, i).filter((c) => c >= 0)
    if (mapped.length > 0) edits.push({ from: mapped[0], to: mapped[mapped.length - 1] + 1, text })
    else edits.push({ from: insertAt(bFrom), to: insertAt(bFrom), text })
    j = aTo
  }
  const starts = [0]
  for (const l of lc) starts.push(starts[starts.length - 1] + l.length)
  // From the end, so earlier offsets stay valid; at one position the later hunk goes first.
  for (const e of edits.reverse()) {
    const oldText = lc.slice(e.from, e.to).join('')
    let pre = 0
    while (pre < oldText.length && pre < e.text.length && oldText[pre] === e.text[pre]) pre++
    let suf = 0
    while (suf < oldText.length - pre && suf < e.text.length - pre && oldText[oldText.length - 1 - suf] === e.text[e.text.length - 1 - suf]) suf++
    if (pre === oldText.length && pre === e.text.length) continue
    Automerge.splice(d, ['body'], starts[e.from] + pre, oldText.length - pre - suf, e.text.slice(pre, e.text.length - suf))
  }
}

/**
 * The shape the diff works on: a known list the document holds (from genesis) stays a list, empty
 * when the text lacks it; every task has a `steps` list from its creation, so two devices adding a
 * first step share it. Rendering leaves the empty ones out again where Flow does.
 */
function normalize(data: Obj, docFm: Obj, kind: unknown): Obj {
  const out: Obj = { ...data }
  for (const k of listsOf(kind)) if (!hasOwn(out, k) && Array.isArray(docFm[k])) out[k] = []
  if (kind === 'project' && Array.isArray(out.tasks)) {
    out.tasks = out.tasks.map((t) => (isObj(t) && !hasOwn(t, 'steps') ? { ...t, steps: [] } : t))
  }
  return out
}

/** Automerge stores integral numbers as 64-bit integers; one beyond the safe range would change. */
function checkNumbers(v: unknown, where: string): void {
  if (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)) {
    throw new Error(`${where || 'a value'} is an integer too large to sync exactly`)
  }
  if (Array.isArray(v)) v.forEach((x, i) => checkNumbers(x, `${where}[${i}]`))
  else if (isObj(v)) for (const k of Object.keys(v)) checkNumbers(v[k], where ? `${where}.${k}` : k)
}

/**
 * Apply the change from `before` to `after` (file texts) to `doc` as a minimal diff, so concurrent
 * edits merge. `before === null` diffs against the document's current content. Both texts must
 * have valid frontmatter (callers only pass text that Flow's strict parser accepted).
 */
export function applyText(doc: Automerge.Doc<Twin>, before: string | null, after: string): Automerge.Doc<Twin> {
  const parsed = splitFrontmatter(after)
  checkNumbers(parsed.data, '')
  const cur = Automerge.toJS(doc)
  const curFm = isObj(cur.frontmatter) ? (view(cur.frontmatter) as Obj) : {}
  const curBody = typeof cur.body === 'string' ? cur.body : ''
  const next = { data: normalize(parsed.data, curFm, cur.kind), body: parsed.body }
  const raw = before === null ? { data: curFm, body: curBody } : splitFrontmatter(before)
  const base = { data: normalize(raw.data, curFm, cur.kind), body: raw.body }
  if (base.body === next.body && same(base.data, next.data)) return doc
  return Automerge.change(doc, (d) => {
    if (!isObj(d.frontmatter)) d.frontmatter = plain(next.data) as Obj
    else {
      removeAllDuplicateIds(d.frontmatter)
      diffMap(d.frontmatter, base.data, next.data)
    }
    if (typeof d.body !== 'string') d.body = next.body
    else diffBody(d, base.body, curBody, next.body)
  })
}
