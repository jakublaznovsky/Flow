# Calendar views (Day / Week / Month) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Week tab becomes "Calendar" with Day / Week / Month views, a 00:00–24:00 grid with off-screen hints, a tighter header with bigger arrows and an optional ISO week number, edge-drag paging, and the app version in Settings.

**Architecture:** Pure period math and month-cell logic in `src/model/period.ts`; generalised `periodPlan` in `schedule.ts`; WeekView.tsx stays the calendar shell (header, switcher, dnd-kit context, tray) and renders `DayColumn`s (Day/Week) or the new `MonthView.tsx`; pure hint/edge helpers in `src/ui/offscreen.ts` and `src/ui/edgePage.ts`.

**Tech Stack:** React 19, TypeScript, @dnd-kit/core, Vitest + RTL (jsdom), Playwright smoke (`scripts/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-calendar-views-design.md` (binding). CLAUDE.md rules apply.

## Global Constraints

- Grid 00:00–24:00 in Day and Week (`GRID_START = 0`, `GRID_END = 1440`); snap 15 min; min block 15; default block 60. First open scrolls to the current hour (current period) or 07:00 (`DEFAULT_SCROLL_MIN = 420`).
- `time: "HH:MM-HH:MM"` strict, 00:00 ≤ start < end ≤ 24:00, 15-min multiples.
- No time text anywhere in the DOM except aria-labels.
- Local app settings only (never the Flow folder): `calendarView` ('day'|'week'|'month', default 'week'), `showWeekNumber` (boolean, default false), `weekTrayOpen` (unchanged).
- Tab label "Calendar", view region aria-label "Calendar", header group "Calendar navigation", shortcut `w`.
- Titles: Day `Monday 7 Dec 2026`; Week `Week of 7 Dec – 13 Dec 2026` (year on both sides only across years, as today); Month `December 2026`. Week number text `Week 50` (ISO).
- Centre button: `Today` / `This week` / `This month`. Arrows aria-label `Previous day|week|month`, `Next day|week|month`; ~36×36 px hit area, ~20 px icon.
- Edge paging: band 40 px at the calendar area's left/right edge, 700 ms hold, repeats every 700 ms while held.
- Version line in Settings: `Flow 0.4.0` from `__APP_VERSION__` (Vite `define` from package.json).
- Version 0.4.0 in package.json, package-lock.json (root entries), tauri.conf.json, Cargo.toml, Cargo.lock; Cargo `features = []` kept.

## Review Focus

1. Paging while a dnd-kit drag is in progress unmounts the dragged card's source column — the drag must continue (overlay keeps following) and the drop must land in the new period; Task 5 adds a jsdom test of the pager hook and the smoke test drags a card to next week's Monday.
2. Month grids at year edges and for months starting on Monday/Sunday (Jan 2027 starts Fri, Feb 2027 starts Mon, Nov 2026 starts Sun) — Task 1 tests `monthGridDates`.
3. ISO week numbers at year edges (2026-12-28 → 53, 2027-01-04 → 1, 2027-01-03 → 53) — Task 1 tests `weekNumber`.
4. A block at 00:00 and one ending 24:00 must parse, render and resize without clamping to 07:00; old files with 07:00+ still parse — Task 3 tests.
5. Off-screen hints with a partly visible block (no arrow) and after scrolling (arrow toggles live) — Task 3 tests `hiddenBlocks` with boundary values.

---

### Task 1: Period math and plans (model)

**Files:**
- Create: `src/model/period.ts`, `src/model/period.test.ts`
- Modify: `src/model/schedule.ts` (add `periodPlan`, make `weekPlan` delegate), `src/model/schedule.test.ts`

**Interfaces:**
- Produces (`period.ts`):
  - `type CalendarView = 'day' | 'week' | 'month'`
  - `periodStart(view: CalendarView, today: ISODate, offset: number): ISODate` — day: today+offset; week: weekStart(today)+7·offset; month: 1st of (today's month + offset).
  - `periodDates(view: CalendarView, start: ISODate): ISODate[]` — day: [start]; week: 7 days; month: `monthGridDates(start)`.
  - `monthGridDates(first: ISODate): ISODate[]` — 42 dates from `weekStart(first)`.
  - `periodTitle(view: CalendarView, start: ISODate): string` — formats in Global Constraints (week keeps today's `weekTitle` output exactly).
  - `titleSizer(view: CalendarView): string` — the longest real title for that view: day `'Wednesday 28 Sep 2026'`, week `'Week of 28 Sep 2026 – 28 Sep 2027'`, month `'September 2026'` (rendered with tabular digits; exact strings are acceptable as long as no real title is wider — test asserts length ≥ every title over 2026–2027).
  - `offsetForMonth(view: CalendarView, today: ISODate, first: ISODate): number` — day: days from today to `first`; week: weeks between weekStarts; month: months between.
  - `weekNumber(date: ISODate): number` — from existing `isoWeek`.
  - `centreLabel(view)`: `'Today' | 'This week' | 'This month'`; `unitName(view)`: `'day' | 'week' | 'month'`.
- Produces (`schedule.ts`): `periodPlan(d: FlowData, dates: ISODate[], filter: string | null, today?: ISODate): { days: WeekDay[]; unscheduled: Card[] }`; `weekPlan` = `periodPlan` of 7 dates (unchanged behaviour).
- Produces (`period.ts`): `monthCell(day: WeekDay, items: CalendarItem[], limit: number): { shown: MonthEntry[]; more: number }` with `type MonthEntry = { kind: 'task' | 'today' | 'done' | 'item'; id: string; title: string; color?: string; start?: number }` — order: untimed first (scheduled, inToday, done, in that order), then timed tasks/items by start minute; `start` only for ordering.

- [ ] **Step 1: Write failing tests** in `period.test.ts`: `periodStart` for each view with offsets −1/0/+1 (today 2026-12-06 Sun → week start 2026-11-30, month 2026-12-01, next month 2027-01-01); `monthGridDates('2026-11-01')[0] === '2026-10-26'` and length 42, `monthGridDates('2027-02-01')[0] === '2027-02-01'`, `monthGridDates('2027-01-01')[0] === '2026-12-28'`; `periodTitle('day','2026-12-07') === 'Monday 7 Dec 2026'`, `periodTitle('month','2026-12-01') === 'December 2026'`, week title equals the current `weekTitle` output for `2026-12-28` (`'Week of 28 Dec 2026 – 3 Jan 2027'`); `weekNumber('2026-12-28') === 53`, `weekNumber('2027-01-03') === 53`, `weekNumber('2027-01-04') === 1`; `offsetForMonth('month','2026-12-06','2027-03-01') === 3`, `offsetForMonth('week','2026-12-06','2027-01-01') === 4`, `offsetForMonth('day','2026-12-06','2026-12-01') === -5`; sizer length ≥ every title for every period start across 2026–2027 (all three views); `monthCell` ordering (untimed before timed, timed by start) and `more` with `limit` 3 and 5 entries → 3 shown, more 2.
- [ ] **Step 2:** `periodPlan` test in `schedule.test.ts`: 42 dates give 42 `days` with tasks on their `scheduled` dates and In-Today tasks only on `today`; `weekPlan` output unchanged (existing tests stay green).
- [ ] **Step 3:** Run `npm test -- src/model/period.test.ts src/model/schedule.test.ts` → FAIL (module missing).
- [ ] **Step 4:** Implement `period.ts` and `periodPlan`. Move `weekTitle` from WeekView.tsx into `periodTitle` (WeekView imports it in Task 2).
- [ ] **Step 5:** Run the two files → PASS; `npm run typecheck` clean.
- [ ] **Step 6:** Commit `feat(model): calendar period math, month cells, periodPlan`.

### Task 2: Calendar shell — tab, header, view switcher, week number, version, Day view

**Files:**
- Modify: `src/ui/Sidebar.tsx` (label "Calendar"), `src/ui/Board.tsx` (stored `calendarView`, `showWeekNumber`; pass to WeekView and SettingsPanel), `src/ui/WeekView.tsx` (header, switcher, period via Task 1, render 1 or 7 `DayColumn`s; Month placeholder renders nothing until Task 4), `src/ui/SettingsPanel.tsx` (checkbox + version line), `src/ui/board.css`, `vite.config.ts` (`define: { __APP_VERSION__: JSON.stringify(pkg.version) }`, also applied to tests), `src/vite-env.d.ts` (declare `const __APP_VERSION__: string`)
- Create: `src/ui/useStoredChoice.ts` — `useStoredChoice<T extends string>(settings: Settings, key: string, allowed: readonly T[], initial: T): [T, (v: T) => void]` (same semantics as `useStoredFlag`, ignores stored values not in `allowed`).
- Test: `src/ui/WeekView.test.tsx`, `src/ui/calendarShell.test.tsx` (new), `src/ui/SettingsPanel.test.tsx`, `src/ui/useStoredChoice.test.tsx`

**Interfaces:**
- Consumes: Task 1 `period.ts`, `periodPlan`.
- Produces: WeekView props `view: CalendarView`, `onView: (v: CalendarView) => void`, `showWeekNumber: boolean`; internal state `offset` per view (reset to 0 when the view changes, keeping the anchor date: switching Week→Day shows the shown week's day that contains today if in range, else its Monday; Day→Week shows the week of the shown day; →Month the month of the shown day — implement as "anchor date" = first date of the current period, then `offset` = `offsetForMonth`-style distance from today for the new view). SettingsPanel props `showWeekNumber: boolean`, `onShowWeekNumber: (on: boolean) => void`.
- Produces for later tasks: `const [view, setView]`, `goTo(view: CalendarView, date: ISODate)` helper inside WeekView (used by Month "+N more" in Task 4), `page(delta: number)` (used by edge paging in Task 5).

- [ ] **Step 1: Failing tests** (`calendarShell.test.tsx`, RTL with `App` + `MemoryFileStore` as in WeekView.test.tsx): sidebar button "Calendar"; region "Calendar"; header group "Calendar navigation" children in order title → (week number) → Previous → centre → Next → radiogroup "Calendar view"; radio "Day" shows one `section.week-col` and title `Sunday 6 Dec 2026`-style text, centre button "Today", arrows "Previous day"/"Next day" change the title by one day; radio "Month" centre "This month"; choice persisted (`settings.get('calendarView') === 'day'`, never in `store.files`); after remount with stored 'day' it opens in Day; week number hidden by default, `Week 49` visible after `settings.set('showWeekNumber', true)` before mount (2026-12-06 → ISO week 49); Settings checkbox "Show week number" toggles it; Settings shows text `Flow 0.4.0`-pattern `/^Flow \d+\.\d+\.\d+$/`; the title button still opens the month picker and choosing a month in Day shows its 1st.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Header CSS: `.week-nav .icon-btn` 36×36, chevron SVG 20 px (replace the `‹ ›` glyphs with SVG chevrons); remove the big gap — sizer from `titleSizer(view)`; week number `.week-num` muted (`--text-muted`) between title and nav. Switcher `.view-switch` segmented, radios as buttons with `role="radio"` and `aria-checked`, arrow keys move between them.
- [ ] **Step 4:** Run touched files 5× → PASS; full `npm test`, typecheck, build (no warnings).
- [ ] **Step 5:** Commit `feat(calendar): Calendar tab, Day view, header, week number, version`.

### Task 3: Full-day grid and off-screen hints

**Files:**
- Modify: `src/model/timeblock.ts` (`GRID_START = 0`, messages "00:00 and 24:00", export `DEFAULT_SCROLL_MIN = 420`), `src/storage/files.ts` (comment), `src/storage/flowRepo.ts` README_TEXT ("from 00:00 to 24:00"), `src/ui/TimeGrid.tsx` (axis 0…24, comment), `src/ui/WeekView.tsx` (first-open scroll uses `DEFAULT_SCROLL_MIN` for other periods), `src/ui/board.css`
- Create: `src/ui/offscreen.ts` — `hiddenBlocks(blocks: TimeBlock[], viewTop: number, viewBottom: number, pxPerHour: number): { above: TimeBlock | null; below: TimeBlock | null }` (above = the hidden block nearest the view among those with `y(end) <= viewTop`; below = nearest with `y(start) >= viewBottom`; y relative to the grid's 00:00), and `OffscreenHints` component per day column rendering up/down buttons (aria-label `Earlier items on <Weekday>` / `Later items on <Weekday>`) positioned at the top/bottom edge of the visible grid area (sticky below the strips / at the scroller bottom); click scrolls the scroller so that block's start (above) or end (below) is visible with 1 hour of context.
- Test: `src/model/timeblock.test.ts`, `src/storage/files.test.ts`, `src/ui/offscreen.test.ts`, `src/ui/weekCalendar.test.tsx`

**Interfaces:**
- Consumes: scroller ref and per-column blocks from WeekView (`dayBlocks`).
- Produces: `GRID_START = 0`, `DEFAULT_SCROLL_MIN = 420`, `hiddenBlocks`, `OffscreenHints`.

- [ ] **Step 1: Failing tests:** `parseTime('00:00-01:00')` ok, `'23:45-24:00'` ok, `'00:00-24:00'` ok, `'24:00-24:00'` throws; `clampBlock({start:-15,end:30})` → `{0,30}`; a project file with `time: "05:00-06:00"` parses; `hiddenBlocks` with view 8:00–16:00 (px for HOUR_PX 48): block 6–7 → above, 7:30–8:15 → not hidden (partly visible), 16:00–17:00 → below (starts exactly at the bottom), 15:45–16:30 → not hidden; nearest-of-several picks 6–7 over 2–3 for above. jsdom: rendering a week with an item at 05:00 and scroller `scrollTop` set to 08:00 → button "Earlier items on Thursday" present; set `scrollTop` to show 05:00 and fire `scroll` → button gone; clicking the button changes `scrollTop`. Axis shows 0 … 24.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; hints recompute on the scroller's `scroll` event and on resize (rAF-throttled); no time text.
- [ ] **Step 4:** Run touched files 5× → PASS; full suite, typecheck, build.
- [ ] **Step 5:** Commit `feat(calendar): 00:00–24:00 grid and off-screen hints`.

### Task 4: Month view

**Files:**
- Create: `src/ui/MonthView.tsx`, `src/ui/monthView.test.tsx`
- Modify: `src/ui/WeekView.tsx` (render MonthView inside the same DndContext when `view === 'month'`; onDragEnd routes month targets), `src/ui/calendarDrop.ts` (add `dropOnDay(d, drag: DragItem-like {kind, ref|id}, date, today): Change` — tasks/done → `dropTask(... {kind:'strip', date})`; items → `dropItem(d, id, date, itsCurrentBlock)`), `src/ui/WeekStrip.tsx` (export a draggable item face if needed; `DragItem` gains `kind: 'item'` with `id`, `time`), `src/ui/board.css`
- Test: `src/ui/monthView.test.tsx`, `src/ui/calendarDrop.test.ts`

**Interfaces:**
- Consumes: Task 1 `periodDates('month')`, `monthCell`, `weekNumber`; Task 2 `goTo(view, date)`, `showWeekNumber`.
- Produces: `MonthView({ days: WeekDay[]; month: ISODate; today: ISODate; itemsOn: (date) => CalendarItem[]; showWeekNumber: boolean; onOpenDay: (date: ISODate) => void; over: ISODate | null })`; each cell `section` aria-label like `Thu 10 Dec`, `data-month-date` attribute (hit-testing), class `is-outside` / `is-today` / `is-past`; day number button aria-label `Open Thursday 10 December`; overflow button `+N more`; week-number column cells muted.
- Cell limit: `limit` = 4 entries (fixed; CSS keeps cells equal height).

- [ ] **Step 1: Failing tests:** `dropOnDay` — future date schedules a task and removes its time; past date completes it; an item keeps `time` and moves files across weeks (2026-12-31 → 2027-01-04); skipped target file → no change. jsdom: month of 2026-12 shows 42 cells starting `Mon 30 Nov`, outside days have `is-outside`, entries show titles only, no time text (walk the DOM as in weekCalendar.test.tsx), 6 entries in a day → 4 shown + `+2 more`, clicking `+2 more` switches to Day for that date (radio "Day" checked, title for that day), week number column visible only with the setting on.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Drags use dnd-kit like the strip (PointerSensor distance 5); hit-test via `elementsFromPoint` → `[data-month-date]` or the tray; `DragOverlay` shows the entry face. One `flow.apply` per drop.
- [ ] **Step 4:** Run touched files 5× → PASS; full suite, typecheck, build.
- [ ] **Step 5:** Commit `feat(calendar): month view with drag and drop`.

### Task 5: Edge-drag paging

**Files:**
- Create: `src/ui/edgePage.ts`, `src/ui/edgePage.test.ts`
- Modify: `src/ui/WeekView.tsx` (feed pointer positions from dnd-kit drags and from grid gestures `g` into the pager; render the active band), `src/ui/TimeGrid.tsx` (expose the gesture's pointer to the pager, e.g. an `onPointer?: (x, y) => void` option on `useGridGestures`), `src/ui/board.css`

**Interfaces:**
- Produces: `edgeSide(x: number, rect: { left: number; right: number }, band = 40): -1 | 0 | 1`; `useEdgePaging({ area: RefObject<HTMLElement | null>, onPage: (dir: -1 | 1) => void, hold = 700 }) → { update(x: number, y: number): void; stop(): void; side: -1 | 0 | 1 }` — starts a timer on entering a band, fires `onPage(dir)` after `hold`, then every `hold` while still in the band; leaving the band or `stop()` clears it; `side` drives the band highlight (`.cal-edge.is-prev|is-next`).
- Consumes: Task 2 `page(delta)`.

- [ ] **Step 1: Failing tests** (fake timers): `edgeSide` at x = left+39 → -1, left+40 → 0, right-39 → 1; holding in the right band 699 ms → no page, 700 ms → `onPage(1)`, 1400 ms → second call; leaving at 500 ms then re-entering restarts the 700 ms; `stop()` clears. jsdom integration: with a fake `getBoundingClientRect` on the calendar area, a grid block drag (pointer gestures as in weekCalendar.test.tsx `gesture()`) held at the right edge for 700 ms switches the title to the next week, and releasing over Monday's grid moves the item to next Monday's file (`calendar/2026-W50.md` for an item from W49).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; paging never applies data by itself; Escape during the drag keeps the paged period.
- [ ] **Step 4:** Run touched files 5× → PASS; full suite, typecheck, build.
- [ ] **Step 5:** Commit `feat(calendar): page to the next/previous period by dragging to an edge`.

### Task 6: Smoke, screenshots, docs, version

**Files:**
- Modify: `scripts/smoke.mjs`, `docs/screenshot-week.png` (regenerated), create `docs/screenshot-month.png`, `README.md`, `CLAUDE.md`, `src/main.tsx` (seed: an item before 07:00 this week so the hint shows), version files (Global Constraints).

- [ ] **Step 1:** Update smoke for the renamed tab/region/header; add steps: switch Day/Week/Month, arrows page each view, a task dragged to another day in Month, an edge-drag of a task (strip card) to next week's Monday held 0.8 s at the right edge, week number toggle in Settings shows `Week NN`, the "Earlier items" hint appears and disappears on scroll, no time text in visible text. Run with `npm run dev` on 1420; all steps OK (also with `FLOW_NOW=2026-12-10T10:00`).
- [ ] **Step 2:** Screenshots: `docs/screenshot-week.png` (Week, 1280×800, light) and `docs/screenshot-month.png`; check dark and 1920×1080 by eye, fix CSS issues found.
- [ ] **Step 3:** README (Calendar section: views, hints, edge-drag, week number, version line), CLAUDE.md (structure + a "Calendar views (v0.4.0)" rule block replacing the 07:00 wording; smoke line), version 0.4.0 everywhere.
- [ ] **Step 4:** `npm test`, typecheck, build clean; smoke OK.
- [ ] **Step 5:** Commit `v0.4.0: calendar views — smoke, docs, version`.
