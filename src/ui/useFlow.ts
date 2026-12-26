import { useCallback, useEffect, useRef, useState } from 'react'
import type { Change, FlowData, ISODate } from '../model/types'
import type { ColumnOrder } from '../model/board'
import { localDate } from '../model/dates'
import { promoteScheduled } from '../model/schedule'
import type { FileStore } from '../storage/fileStore'
import { ensureFolder, loadFlow, logIssue, moveToDeleted, reloadPaths, saveFlow } from '../storage/flowRepo'
import { deleteProject } from '../model/projects'
import { dedupeCalendarIds } from '../model/calendar'
import type { Settings } from './settings'

/** Copy one reloaded path from `from` into `into` (a fresh copy of the current data). */
function mergePath(into: FlowData, from: FlowData, path: string): FlowData {
  const out: FlowData = { ...into, projects: { ...into.projects }, days: { ...into.days }, reviews: { ...into.reviews }, calendar: { ...into.calendar }, skipped: into.skipped.filter((s) => s !== path) }
  if (from.skipped.includes(path)) out.skipped.push(path)
  const proj = /^projects\/(.+)\.md$/.exec(path)?.[1]
  const day = /^days\/(.+)\.md$/.exec(path)?.[1]
  const review = /^reviews\/(.+)\.md$/.exec(path)?.[1]
  const week = /^calendar\/(.+)\.md$/.exec(path)?.[1]
  if (path === 'inbox.md') out.inbox = from.inbox
  else if (path === 'notes.md') out.notes = from.notes
  else if (proj) { if (from.projects[proj]) out.projects[proj] = from.projects[proj]; else delete out.projects[proj] }
  else if (review) { if (from.reviews[review]) out.reviews[review] = from.reviews[review]; else delete out.reviews[review] }
  else if (week) { if (from.calendar[week]) out.calendar[week] = from.calendar[week]; else delete out.calendar[week] }
  else if (day) { if (from.days[day]) out.days[day] = from.days[day]; else delete out.days[day] }
  return out
}

export function useFlow(store: FileStore, settings: Settings, now: () => Date = () => new Date()) {
  const nowRef = useRef(now)
  nowRef.current = now
  const dataRef = useRef<FlowData | null>(null)
  const applyLog = useRef<{ n: number; paths: string[] }[]>([])
  const applyCount = useRef(0)
  const todayRef = useRef<ISODate>(localDate(now()))
  // Paths still to be written (failed writes stay here until a later save succeeds).
  const pending = useRef(new Set<string>())
  // All saves run one after another so two writes to the same file never overlap.
  const saving = useRef<Promise<void>>(Promise.resolve())
  // The current store's first load, with the replay of the changes queued before it.
  const loading = useRef<Promise<void>>(Promise.resolve())
  // The text each file had when its data came from the folder (or was last written): the `base` of
  // its next save, so a store that merges (sync) keeps changes the data has not seen yet.
  const texts = useRef(new Map<string, string>())
  // Changes made while there is no data for the current store (before its first load, or after the
  // store was switched and before it has loaded): replayed in order on the loaded data.
  const queued = useRef<((d: FlowData) => Change)[]>([])
  const applyRef = useRef<(fn: (d: FlowData) => Change) => void>(() => {})
  const [data, setData] = useState<FlowData | null>(null)
  const [today, setToday] = useState<ISODate>(todayRef.current)
  const [filter, setFilter] = useState<string | null>(null)
  const [order, setOrderState] = useState<ColumnOrder>({})
  const [lastProject, setLastProject] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let unwatch: (() => void) | undefined
    // A new store (sync switched it): the data read from the previous one must never be saved here.
    dataRef.current = null
    texts.current = new Map()
    if (pending.current.size > 0) {
      // Changes the previous store never saved (a failed or still queued write) are dropped: say which files, never their content.
      void logIssue(store, 'sync', `not saved before the store switch: ${[...pending.current].sort().join(', ')}`)
      pending.current.clear()
    }
    loading.current = (async () => {
      await ensureFolder(store)
      const read = new Map<string, string>()
      const loaded = await loadFlow(store, todayRef.current, read)
      const savedOrder = await settings.get<ColumnOrder>('columnOrder')
      const savedLast = await settings.get<string>('lastProject')
      if (cancelled) return
      texts.current = read
      dataRef.current = loaded
      setData(loaded)
      if (savedOrder) setOrderState(savedOrder)
      if (savedLast) setLastProject(savedLast)
      for (const fn of queued.current.splice(0)) applyRef.current(fn)
      const un = await store.watch((paths) => {
        const cur = dataRef.current
        if (!cur) return
        const start = applyCount.current
        const read = new Map<string, string>()
        void reloadPaths(store, cur, paths, todayRef.current, read).then((next) => {
          if (cancelled) return
          // Keep local changes made while the reload was in flight: merge only the
          // reloaded paths, skipping those a local apply touched since (they are newer).
          const dirty = new Set(applyLog.current.filter((e) => e.n > start).flatMap((e) => e.paths))
          let merged = dataRef.current ?? next
          for (const path of paths) {
            if (dirty.has(path)) continue
            merged = mergePath(merged, next, path)
            const text = read.get(path)
            if (text === undefined) texts.current.delete(path)
            else texts.current.set(path, text)
          }
          // Items added locally while the reload was in flight may share an id with a reloaded
          // week: the reloaded weeks' items yield (in memory only).
          const reloadedWeeks = paths.filter((p) => !dirty.has(p)).map((p) => /^calendar\/(.+)\.md$/.exec(p)?.[1]).filter((w): w is string => w !== undefined)
          merged = dedupeCalendarIds(merged, reloadedWeeks)
          dataRef.current = merged
          setData(merged)
        })
      })
      if (cancelled) un()
      else unwatch = un
    })()
    return () => {
      cancelled = true
      unwatch?.()
    }
  }, [store, settings])

  /** Read the date from the clock now (it is also read every minute). */
  const refreshToday = useCallback(() => {
    const t = localDate(nowRef.current())
    todayRef.current = t
    setToday(t)
  }, [])

  useEffect(() => {
    const id = setInterval(refreshToday, 60_000)
    return () => clearInterval(id)
  }, [refreshToday])

  const setOrder = useCallback((o: ColumnOrder) => {
    setOrderState(o)
    void settings.set('columnOrder', o)
  }, [settings])

  const remember = useCallback((slug: string) => {
    setLastProject(slug)
    void settings.set('lastProject', slug)
  }, [settings])

  const apply = useCallback((fn: (d: FlowData) => Change) => {
    const cur = dataRef.current
    if (!cur) {
      queued.current.push(fn)
      return
    }
    const change = fn(cur)
    if (change.changed.length === 0) return
    applyLog.current.push({ n: ++applyCount.current, paths: change.changed })
    if (applyLog.current.length > 50) applyLog.current.shift()
    dataRef.current = change.data
    setData(change.data)
    for (const path of change.changed) pending.current.add(path)
    saving.current = saving.current.then(async () => {
      const latest = dataRef.current
      if (!latest || pending.current.size === 0) return
      const paths = [...pending.current]
      pending.current.clear()
      const failed = await saveFlow(store, latest, paths, texts.current).catch(() => paths)
      for (const path of failed) pending.current.add(path)
    })
  }, [store])
  applyRef.current = apply

  /** The current store's first load; rejects when it failed (then `data` stays null). */
  const loaded = useCallback((): Promise<void> => loading.current, [])

  /** Resolves once everything applied so far has been written or has failed to (logged). Never rejects; also works after an unmount. */
  const saved = useCallback(async (): Promise<void> => {
    await loading.current.catch(() => {})
    await saving.current
  }, [])

  /**
   * Delete a project: after earlier saves, its file moves to deleted/ (copy, then remove); only
   * then does it leave the data. A failed move is logged and the project stays. Clears the focus
   * filter and the remembered last project when they point at it. Resolves to true on success.
   */
  const removeProject = useCallback((slug: string): Promise<boolean> => {
    const run = saving.current.then(async () => {
      const cur = dataRef.current
      const path = cur ? deleteProject(cur, slug).path : undefined
      if (!path) return false
      if ((await moveToDeleted(store, path, todayRef.current)) === null) return false
      const latest = dataRef.current!
      const next = deleteProject(latest, slug).data
      pending.current.delete(path)
      texts.current.delete(path)
      applyLog.current.push({ n: ++applyCount.current, paths: [path] })
      if (applyLog.current.length > 50) applyLog.current.shift()
      dataRef.current = next
      setData(next)
      setFilter((f) => (f === slug ? null : f))
      setLastProject((l) => (l === slug ? null : l))
      try {
        if ((await settings.get<string>('lastProject')) === slug) await settings.set('lastProject', null)
      } catch {
        // The move succeeded; a settings hiccup only leaves a stale default project behind.
      }
      return true
    })
    saving.current = run.then(() => undefined, () => undefined)
    return run.catch(() => false)
  }, [store, settings])

  // Tasks planned for a day show up in Today by themselves: after load, when the date changes, and
  // whenever the data changes (external edits, a project made active again). Loop-safe: when
  // nothing is due the Change is empty and apply returns without setting state.
  useEffect(() => {
    if (data) apply((d) => promoteScheduled(d, today))
  }, [data, today, apply])

  return { data, today, filter, setFilter, order, setOrder, lastProject, remember, apply, removeProject, refreshToday, loaded, saved }
}
