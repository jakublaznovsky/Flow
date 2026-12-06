# Calendar views (Day / Week / Month) — Design Spec

Date: 2026-12-06 · Target version: 0.4.0 · Builds on v0.3.2 (see CLAUDE.md for current rules)

## 1. Goal

Turn the Week tab into a **Calendar** tab with Day, Week and Month views, a tighter header with
bigger arrows, an optional ISO week number, edge-drag paging to the next/previous period while
dragging, and the app version in Settings.

## 2. Tab and header

- Sidebar tab "Week" → **"Calendar"** (shortcut `w` unchanged; region/aria names follow).
- Header (still portalled into the top bar's `header-slot`, group "Calendar navigation"):
  `title button [· Week N] ‹ Today|This week|This month ›   [Day | Week | Month]`.
  - Arrows are bigger: ~36×36 px hit area, ~20 px chevron icon (aria-labels "Previous day/week/
    month", "Next …").
  - Arrows sit right after the title (and the week number when shown); nothing overlaps. The
    invisible sizer is the longest *real* title of the current view mode (not a fixed oversized
    string), so the arrows do not jump while paging and the gap is small.
  - The centre button reads "Today" (Day), "This week" (Week), "This month" (Month) and returns to
    the period containing today.
  - Titles: Day "Monday 7 Dec 2026"; Week "Week of 7 Dec – 13 Dec 2026" (cross-year as today);
    Month "December 2026". The title still opens `MonthPicker`; choosing a month shows, in Day the
    1st of that month, in Week the week containing the 1st, in Month that month.
  - View switcher: segmented control (radiogroup "Calendar view", radios Day/Week/Month), right of
    the nav. The chosen view is remembered in local app settings (`calendarView`: 'day' | 'week' |
    'month', default 'week'), never in the Flow folder.
- Keys: none new (no letter shortcuts for views).

## 3. Week number (Settings)

- Settings gets a checkbox **"Show week number"** (local app setting `showWeekNumber`, default off).
- When on: Day and Week show a muted "Week 50" (ISO 8601 week number of the shown day / the week's
  Monday) right after the title, before ‹. Month shows ISO week numbers in a narrow muted column on
  the left of each grid row.

## 4. Version in Settings

- Settings shows one muted line "Flow 0.4.0" (from `package.json` version, injected at build time
  via Vite `define` as `__APP_VERSION__`), at the bottom of the panel.

## 5. Full-day grid (Day and Week)

- The time grid now covers **00:00–24:00** (was 07:00–24:00) in Day and Week: axis 0…24, hour lines,
  `GRID_START = 0`. Task/item `time` validity widens to 00:00 ≤ start < end ≤ 24:00 (15-min
  multiples, strict as before); every existing file stays valid. Clamping, snapping, drops and
  resizing use the new bounds.
- On first open the grid scrolls to the current hour (this period) or to 07:00 (other periods).
- **Off-screen hints:** for each day column, when at least one block lies entirely above the
  visible part of the grid, a small up-arrow button sits at the top edge of that column's visible
  area; when one lies entirely below, a down-arrow at the bottom edge. They update live while
  scrolling (a partly visible block counts as visible, so its arrow disappears as soon as it scrolls
  into view and reappears when it leaves). Clicking an arrow scrolls the grid so the nearest hidden
  block in that direction is visible. Arrows are buttons with aria-labels ("Earlier items on
  Thursday" / "Later items on Thursday"); no time text.

## 6. Day view

- The same untimed strip + 00:00–24:00 grid as Week, one wide column for the shown day (today by
  default). Same interactions: move/resize/create, rename/delete items, strip↔grid, Unscheduled↔grid
  drops, keyboard, aria-labels, scroll to current hour on first open.
- Paging moves one day.

## 7. Month view

- Grid of 6 rows × 7 columns (Mon–Sun) covering the month; days outside the month are dimmed, today
  highlighted, past days dimmed as in Week.
- Each day cell lists entries by title only (no times): project tasks (project colour dot/tint),
  week-only items (sage), done history struck through. Order: untimed first, then timed by start
  time (time only orders, never shown). Overflow → "+N more" button.
- The day number and "+N more" are buttons that open that day in Day view.
- Drag & drop: tasks and done entries drag between day cells following the existing Week drop rules
  (future → schedule, today → Today, past → done that day; a day change removes a task's time;
  Unscheduled drawer ↔ day cell work as with the strip). Week-only items move to another day keeping
  their time (`updateCalendarItem`, cross-week file move as today). One apply per drop; no change if
  a file to write is skipped.
- No item creation in Month (create in Day/Week).

## 8. Edge-drag paging (all views)

- While a task/done entry/item is being dragged (dnd-kit drags and the grid's pointer gestures),
  holding the pointer within 40 px of the calendar area's right edge for 700 ms pages to the next
  period (day/week/month by view); the left edge pages to the previous one. Holding on keeps paging
  every 700 ms. Moving out of the band cancels the timer. Paging is armed only after the pointer
  has left the band during that drag: a drag that starts in a band (e.g. on a Monday or Sunday
  cell) does not page until it has been in the area's middle.
- A subtle accent band shows on the active edge while the pointer is in it (only once armed).
- After the drop the view stays on the period where the item was dropped. Escape cancels the drag
  (no change) but keeps the paged period.
- Paging during a drag never applies anything by itself.

## 9. Unchanged

- The Unscheduled drawer stays above every view; no time text anywhere (aria-labels only); data
  formats unchanged; times/items still never reach Board/Progress/review/AI/search.

## 10. Testing

- Unit: 00:00 grid bounds (parse/clamp/snap at 00:00 and 24:00), off-screen hint visibility per
  column for a given scroll window, period math (day/week/month offsets, month grid 6×7, ISO week numbers incl. year edges),
  titles and sizers, month cell ordering/overflow, month drop handler (tasks + items), edge-paging
  timer logic (pure, fake timers).
- UI (jsdom): view switcher + persistence, header order and labels, week number on/off, version
  line, Day view renders one column, Month view cells and "+N more" → Day, no time text.
- Playwright smoke: switch views, page with arrows, month drag of a task to another day, edge-drag
  of a task to next week's Monday, week number toggle; screenshots (light/dark) incl.
  `docs/screenshot-week.png` and a new `docs/screenshot-month.png`.
- Version 0.4.0 everywhere (Cargo `features = []` kept); README and CLAUDE.md updated.
