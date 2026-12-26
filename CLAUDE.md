# Flow

Tauri 2 + React + TypeScript desktop planner. One board: Parking lot | To do | Today | Tomorrow columns,
with Done as a collapsible bar underneath (v0.2.6).
Phone apps (iOS, Android; v0.6.0) share `src/` through Capacitor.
Data is Markdown files with YAML frontmatter in a user-chosen folder. See
`docs/superpowers/specs/2026-11-03-flow-design.md` for the design.

## Commands

- `npm test` runs the whole Vitest suite; `npm test -- <path>` runs one file.
- `npm run typecheck` runs `tsc -b --noEmit`.
- `npm run dev` starts Vite on port 1420 (browser mode).
- `npm run app:dev` runs the desktop app via Tauri.
- `node scripts/smoke.mjs` is a Playwright smoke test with real pointer drag-and-drop
  across Board, Calendar, Progress, Notes, Review, Settings (needs `npm run dev` running; writes
  `docs/screenshot*.png`: board, dark, progress, week, month). jsdom cannot drive dnd-kit. Board cards are
  dragged by their title row (the always-open checklist keeps its own pointer events). Week steps
  drop on a day's strip (`.week-col-top`) for a day without a time; calendar steps create items by
  click and drag, resize both edges, move an item to another day, drag a task strip → grid → strip
  (checked via block aria-labels) and check no time text is visible. v0.4.0 steps: the seed's
  06:00 item → "Earlier items on <Weekday>" below the strip, click → gone; Day/Week/Month titles
  and arrows; Month drags (cell → cell, cell ↔ drawer, an item to a cell in another week, then its
  day number → Day, time kept); Settings "Show week number" → `Week NN` / Month column; a strip
  card held 0.8 s at `.week-board`'s right edge → next week, dropped on its Monday.
  `FLOW_NOW=2026-12-10T10:00` pins the page clock to run the weekday-dependent steps.
- Sync server (v0.5.0): `cd server && npx vitest run` (Workers pool tests); `cd server && npx wrangler dev
  --local` serves it on 8787 (browser dev's default sync URL). `node scripts/smoke-sync.mjs` (needs both
  dev servers) drives two browser contexts: Start → code → Join (move-aside dialog) → Parking lot item
  A → B, step tick B → A, B offline (`setOffline` + its routed sockets closed) with edits on both → both.
- Mobile (v0.6.0): `npm run mobile:dev` serves the phone app on 1421 (memory only; welcome screen, or
  `/mobile.html?seed=1`, dev only: paired with a server that never answers, example data).
  `npm run mobile:build` → `dist-mobile/`; `npm run mobile:sync` = build, `scripts/mobile-version.mjs`
  (native versions from `package.json`), `cap sync` in `mobile/`.
- `mobile.yml` (dispatch; Android also on main pushes touching `src/**`, `mobile/**`, `package.json`): debug APK +
  iOS simulator build (CocoaPods, x86_64), signed `.aab` / TestFlight only with the secrets of `docs/mobile-release.md`.
- `node scripts/smoke-mobile.mjs` (needs `mobile:dev`): iPhone 13, Pixel 7 and 320×640, all Chromium
  emulation (no WebKit), swipes as real touches through CDP (after one, Chromium makes no click of a tap
  for ~0.2 s). With 120-character names where names show, checks for sideways scroll and controls under
  44×44: the tabs, Settings (+ code), Projects, Issue log, card menu, Schedule, Edit, Add item, Capture,
  project picker, project menu, rename and `DeleteDialog` (`--sync`: the welcome's code field; not:
  joining, a refused code, "Try again"). Also Calendar for time text, Board swipes, console errors;
  writes `docs/screenshot-mobile-{today,calendar}.png`. `--sync` (also needs `npm run dev` and wrangler)
  pairs a phone with the desktop: edits both ways, phone offline.

## Structure

- `src/model/` pure logic over `FlowData` (tasks, projects, inbox, board columns, dates, ids). No I/O.
  v0.2 modules: `focus` (log timer sessions into day files), `stats` (week, heatmap, project
  progress), `review` (Copy AI review prompt text), `notes` (general notes), `notes-day` (today's
  note), `steps` (task checklists), `schedule` (scheduled dates, `promoteScheduled`, `weekPlan`),
  `review-week` (weekly review files, focus project), `plan` (apply Claude's suggested tasks).
  v0.2.3: `moveStep` (steps.ts) reorders a task's checklist; `src/ui/stepDrop.ts` has the pure
  `handleStepDrop` and `stepIds` used by the Checklist in Card.tsx.
  v0.3.0: `timeblock` (`HH:MM-HH:MM` parse/format, 15-min snap, 00:00–24:00 clamp since v0.4.0,
  overlap lanes), `calendar` (week-only items CRUD incl. cross-week move, `setTaskTime`, `splitByTime`).
  v0.4.0: `period` (day/week/month `periodStart`/`periodDates`, `offsetForMonth`, titles,
  `titleSizer`, `centreLabel`, ISO `weekNumber`, `monthCell` ordering/overflow); `schedule.periodPlan`.
  v0.2.1: `boardColumns` puts To do tasks scheduled for tomorrow in the Tomorrow column (not in
  To do); `parkTask` (inbox.ts) turns a task dropped on the Parking lot into an inbox item.
- `src/storage/` Markdown/frontmatter parsing, `FileStore` interface (`MemoryFileStore`,
  `TauriFileStore`), and `flowRepo` (load/save, README text, issue log).
- `src/ai/` Claude client (`claude.ts`, lazy-loaded `@anthropic-ai/sdk`), prompt builders
  (`prompts.ts`) and the dev-only canned client (`fake.ts`).
- `src/ui/` React components (Board, Column, Card, quick capture, folder setup) and `useFlow`.
  Board.tsx is the shell; views: `BoardView`, `WeekView` (the Calendar), `ProgressView`, `NotesView`,
  `WeeklyReview`, `SettingsPanel`; plus `DoneBar` (Done under the columns), `useStoredFlag` (boolean
  local settings), `Sidebar`, `ProjectHeader`, `NotesPanel`, `PlanMenu` (calendar
  menu on To do/Tomorrow/Today cards: scheduleTask), `FocusBar` +
  `useFocus`, `SearchBox`, `AiPanel`; tokens and themes in `theme.css`, styles in `board.css`.
  Week calendar (v0.3.0): `WeekStrip` (day header + untimed strip, dnd-kit), `TimeGrid` (axis, day
  grids, pointer gestures: move/resize/create, keys, title inputs), `CalendarBlock` (one block,
  `HOUR_PX`), pure `calendarDrop` (`dropTask`, `dropItem`, `createItem`, block math, `blockLabel`);
  `edgeScroll` (grid auto-scroll only inside `.week-cal`, top band below the sticky strips, rAF loop
  while held in a band); WeekView is lazy-loaded inside `QuietBoundary` (a failure → issue log
  'calendar view', renders nothing). v0.4.0: `MonthView` (6×7 cells, `monthLimit`/cell fit),
  `offscreen` (`hiddenBlocks`, `OffscreenHints`), `edgePage` (`edgeSide`, `useEdgePaging`),
  `useStoredChoice` (string local settings: `calendarView`).
- `src/sync/` (v0.5.0, lazy chunk with Automerge; `load.ts` is the desktop app's only door,
  `src/mobile/load.ts` the phone's): `twin` (file ↔ document, deterministic genesis per `spaceId +
  path`, minimal diff), `paths` (synced paths, strict parse per path), `space` (documents + index,
  `DocStorage`, peers), `protocol` (frames shared with the server), `connection` (WebSocket, status,
  back-off), `pairing` (`flow1.<spaceId>.<secret>` codes), `syncedFileStore` (FileStore over the folder
  and space), `automergeFileStore` (v0.6.0: FileStore on a space alone, for the phone), `mergeLocal` (diff
  and §13.5 repair, used by both), `storageKey` (document keys ↔ file names), `tauriDocStorage` (app data
  dir), `start` (`startSync`/`beginSync`/`joinPlan`/`joinSync`). `src/ui/useSync.ts` (`StoreSwitch`,
  session lifecycle), `SyncSettings`, `src/syncUrl.ts`. `server/`: Cloudflare Worker (`index.ts` routes,
  `/privacy` from `docs/privacy-policy.md`) + one SQLite Durable Object per space (`spaceObject.ts`).
- `src/mobile/` (v0.6.0): `main.tsx` (entry of `mobile.html`, `vite.mobile.config.ts`), `host`
  (`MobileHost`: what the platform gives; `deviceHost` = Capacitor, `browserHost` = memory, `seedHost`),
  `session` (`openMobile`/`joinMobile`/`startNewMobile`/`stopMobile`, one session at a time),
  `sessionControl` (phases opening/failed/welcome/joining/open for the shell), `mobileSettings`, `drafts`,
  `capacitorDocStorage` + `capacitorFileStore` over `nativeFiles`, `theme`. `ui/`: `MobileApp` →
  `Shell` (tabs, sheets, `useBackStack`), `mobileContext` (`useMobile`), one file per tab, sheet and
  Settings screen, `mobile.css` on the tokens of `theme.css`. `mobile/`: the Capacitor 8 project
  (`capacitor.config.ts`, `android/`, `ios/` with CocoaPods: the barcode plugin has no SPM).
- Shared by desktop and phone (v0.6.0): `src/devSeed.ts`, `src/storage/safePath.ts` (`join`), and in
  `src/ui/` `DeleteDialog`, `ProjectPicker` (`targets` = the phone's column choice), `QrCode`,
  `hiddenColumns` (`cleanHiddenColumns`), `useEnter`, `useCopyText`; `taskColumn` (board.ts),
  `moveToColumn`/`planTask` (schedule.ts), `promoteToProject`/`looseDoneOn` (inbox.ts), `mergeNote`
  (notes-day.ts). `src/storage/fileStoreContract.ts`: shared tests, run by `MemoryFileStore`,
  `AutomergeFileStore` and `CapacitorFileStore` (not the Tauri and synced stores).
- `src/shortcut.ts` idempotent global-shortcut registration (injected plugin functions).
- `tauri-plugin-persisted-scope` (lib.rs, after fs) persists folder access granted via the folder
  picker, so a Flow folder outside `$HOME` (e.g. on D:) is reopened after a restart without asking.
- `src/main.tsx` picks the shell: browser or Tauri (main window / capture window).
- All app logic is TypeScript; Rust (`src-tauri`) only registers plugins, plus one command:
  `start_dictation` (v0.3.2, Windows only via `windows-sys` SendInput: presses Win+H; elsewhere an error).

## Rules

- v0.2.6 board: `COLUMNS` order is inbox, todo, today, tomorrow, done; `done` renders as the
  `DoneBar` (region "Done", heading/toggle "Done today (N)", aria-expanded), a drop target open or
  closed; open shows compact done cards (checkbox, title, pill, tag; no checklist).
- v0.2.6 cards: no chevron, no "Next:" line, no first-step line; a task card always shows its
  checklist between the title row (title + `n/m` pill) and the footer. Only the checklist's controls
  (grip, step checkbox, step text, ×, edit/Add step inputs) stop pointer-down; empty row space drags
  the card. Informational text uses `--text-muted` (≥ 4.5:1); `--text-faint` is for placeholders,
  icons and grips only. Footer: project tag tinted ~15% with
  a dot, day chip, calendar. Light theme: warm paper/linen, amber accent (`--accent`, darker
  `--accent-strong` for filled buttons, `--accent-text`), sage `--success*` for done/checks/heatmap.
- Never write a file that failed to parse; it is skipped and recorded in `Flow/flow-issues.log`.
- No warnings, nags or pop-ups in the UI; problems go only to the issue log. One owner exception:
  deleting a project asks first in an in-app dialog (`src/ui/DeleteDialog.tsx`: alertdialog,
  focus on Cancel, Escape/backdrop cancel; never `window.confirm`).
- Unknown frontmatter fields and Markdown bodies are preserved on write.
- Dates are local-time ISO `YYYY-MM-DD` (never `toISOString().slice(0, 10)`).
- Slugs are derived once at creation and never change on rename.
- Browser dev (`npm run dev`) uses `MemoryFileStore` seeded with example data; nothing persists.
- Day `focus` list: entries `ref, title, project, minutes`; omitted when empty; sessions under
  1 minute are not logged; each session is logged once. Timer state is in memory only.
- `first_step` is kept in files but never shown on cards; the edit form offers "First step" only for
  a task that already has one (so it can be cleared). Claude's suggested first step is added as the
  new task's first checklist step, not as `first_step`.
- Task `steps: [{text, done}]` and `scheduled: YYYY-MM-DD` are omitted when empty; unknown fields
  on steps are preserved. Ticking the last step never completes the task.
- Step reorder: only the step's grip handle starts a drag, in a nested DndContext inside the
  Checklist (the board never sees step drags; the card never moves). Alt+Up/Down on the focused
  grip moves the step; focus stays on its grip. Done state and step extras move with the step.
- Decisions are `- YYYY-MM-DD: <text>` lines, last in the `## Decisions` section of the project body.
- Promotion is active-only: To do tasks with `scheduled <= today` in active projects move to Today
  on load/date change and lose `scheduled`; paused/done/archived projects keep their date.
- Calendar drops (v0.2.5, `handleWeekDrop`): To do, In Today and done entries (task still in an
  active project) all drag. Future day: reopen if done, then `scheduleTask`. Today's column:
  `moveTask(today)`. Past day: `completeOn` (tasks.ts) = done that day, `scheduled` cleared,
  snapshot `extra: {}` on that day (no duplicate), removed from the previous done day; planned lists
  untouched; no change if a file to write is skipped. Unscheduled: back to To do, date cleared.
- Delete project (⋯ menu / Hidden list, v0.2.5): `useFlow.removeProject` runs in the save chain:
  `moveToDeleted` (flowRepo) copies the exact on-disk text to `deleted/<slug>-<date>.md` (-2, -3…),
  then `FileStore.remove`s the original (never if the copy failed; failures → one log line, project
  stays); only then `deleteProject` (projects.ts) drops it from FlowData. Days/inbox untouched;
  focus filter and lastProject cleared. loadFlow never reads `deleted/`.
- Calendar header (v0.2.9, v0.4.0): WeekView portals its header (group "Calendar navigation": h2
  title, optional muted "Week N", ‹ centre › as 36×36 icon buttons "Previous/Next day|week|month",
  radiogroup "Calendar view" Day/Week/Month) into the top bar's left `header-slot` (Board.tsx
  `headerSlot`), on the search box's row; other views' top bar is unchanged. The header never
  shrinks under its content (`.header-slot:has(> .week-head)`); the search box gives way (≥160px).
  The title is a button (aria-haspopup="dialog") inside the h2; its text shares a grid cell with an
  invisible sizer (`titleSizer(view)`: the longest real title, tabular digits) so the arrows never move. It
  opens `MonthPicker` (dialog "Choose month": year with ↑ Previous year / ↓ Next year, 4×3 months,
  aria-label "November 2026"; aria-current = month of the shown week's Sunday, `.is-today` = today's
  month). Choosing a month shows, in Day its 1st, in Week the week containing it, in Month that
  month (kept as the view's `offset`). Picker classes are `month-picker-*` (never MonthView's). Arrows move
  (±1/±4, across years), Enter/Space choose, Escape/outside click close, Tab cycles; keys never reach
  app shortcuts while it is open; focus returns to the title.
- Weekly review (v0.2.9): the card fills the main area (flex column; Back + Next together at its
  bottom-right). Step 1's seven day boxes fill the card (each list scrolls inside its box); step 2's
  rows are a responsive grid; steps 3–4 content is at most 900px wide.
- Week calendar (v0.3.0): Day and Week are a 00:00–24:00 grid (v0.4.0; hour lines, axis 0…24) under each
  day's untimed strip (tasks with a day but no time, In Today, done history). Task `time:
  "HH:MM-HH:MM"` (quoted; 15-min multiples; 00:00 ≤ start < end ≤ 24:00) is strict (invalid → file
  skipped) and omitted when absent; it applies to the task's calendar day (`scheduled`, or today for a
  Today task). Week-only items live in `calendar/YYYY-Www.md` (`week`, `items: [{id, title, date,
  time}]`, strict, unknown fields kept; a date in another ISO week moves the item to that file in
  one apply; repeated item ids get new ids in memory only (`dedupeCalendarIds` on load/reload), and the
  new id is written when that file is next saved). Board moves keep the time (To do / Today /
  Tomorrow in any direction; Tomorrow moves pass `keepTime`; a Today task keeps it at rollover).
  Only these remove it: in the Calendar, unscheduling, a strip drop or a day change (except a
  grid drop, which sets a new time); Plan menu / WeeklyReview rescheduling to another day or
  unscheduling; completing; parking. A block moved/resized on its own day (pointer or Alt+arrows)
  only changes its time (`placeTask` → `setTaskTime`, never the day-drop rules).
  Strip/drawer drops onto the grid start in the 15-min slot under the pointer (floor), 1 hour.
  Click/drag on empty grid creates an item with an inline title: Enter or blur saves (blank = no
  item), Escape cancels; double-click/Enter/F2 renames, × or Delete/Backspace deletes a week-only
  item (task blocks only move/resize). Week-only items show under the project filter. The grid
  scrolls to the current hour (this period) or 07:00 only when the grid mounts (view opens, or Month
  → Day/Week); paging and Day ↔ Week keep the scroll. No time text
  anywhere: a block shows its title; times exist only in its aria-label ("Swim, Thursday 18:00 to
  19:30"). Times and items never reach Board, Progress, review, AI prompts or search. dnd-kit
  drops read the real pointer position (its auto-scroll is off; the grid scrolls near its edges).
  While a block is resized or moved, `html[data-cal-gesture=resize|move]` forces one cursor
  (ns-resize / grabbing) everywhere until release or Escape (v0.3.1).
- Calendar views (v0.4.0): sidebar tab "Calendar" (key `w`), region "Calendar"; `calendarView`
  ('day' | 'week' | 'month', default week) and `showWeekNumber` (default off) are local app settings,
  never in the Flow folder. Changing view keeps the anchor date (today if shown, else the period's
  first day). Week number = ISO 8601 of the shown day / Monday, muted after the title; Month shows a
  left column instead. Settings ends with a muted "Flow x.y.z" (`__APP_VERSION__`, Vite `define`).
  Day = one wide column, same interactions as Week; paging ±1 day.
  Hints (`offscreen.tsx`): per column, an up/down button ("Earlier/Later items on Thursday", no
  time text) while a block lies wholly above/below the visible grid (up arrow sits below the sticky
  strip); a click scrolls the nearest one into view with an hour of context; live on scroll/resize.
  Month: 6×7 `section` cells ("Thu 10 Dec", `data-month-date`, `.is-outside/.is-today/.is-past`),
  titles only (untimed, then by start; done struck through), as many 18px lines as fit (`monthLimit`;
  4 before measuring) else "+N more"; the day number ("Open Thursday 10 December") and "+N more" open
  Day. A cell is a strip target: Week drop rules, a day change removes a task's time, items keep
  theirs; a same-day drop (incl. a done entry on its own day) is a no-op. No item creation in Month.
  Edge paging (`edgePage.ts`): during a dnd-kit drag or a grid block move (never resize/create),
  the pointer within 40px of `.week-board`'s left/right edge or past it (only within its height)
  pages after 700 ms and again every 700 ms, armed only after the pointer has left the band during
  that drag (a drag started in the band never pages until it has); `.cal-edge.is-prev/.is-next` accent band; drag data is
  kept from drag start (paging may unmount the source); paging applies nothing; the drop lands
  where released and the view stays there; Escape cancels the drag but keeps the paged period.
- Tomorrow column = no new state: it is `scheduled === today + 1`. Drops onto it schedule tomorrow
  (Done tasks reopen first); Tomorrow → To do clears the date.
- Promoting a Parking lot item (v0.2.8): dropping it on To do / Today / Tomorrow / the Done bar
  (open or collapsed) always opens `ProjectPicker` (also with no active project). Label "Move to
  which project?", or "Done in which project?" for Done. `promoteInboxItem(..., to: 'todo' |
  'today' | 'done')`: done = addTask + `moveTask(done, today)` (day `done` snapshot); no change if
  inbox.md, the project or (today/done) the day file is skipped. The picker's last option
  "+ New project" swaps to an input ("New project name"): Enter (non-blank) runs `createProject` +
  the promotion in ONE apply (neither happens without the other); Escape there returns to the list
  (focus on "+ New project"); Escape anywhere else cancels (window capture: no other handler or
  shortcut sees it); a pointer-down outside the picker cancels, except while the name input holds
  text. The picker closes (pending cleared) once its item is gone from the inbox (deleted, or id/text
  changed by a reload). Escape/cancel never changes anything. Done only: "No project" row after the
  projects, before "+ New project" (never preselected unless no active project) →
  `completeInboxItem(d, id, today)`: item leaves inbox.md, today's `done` gets `{ref: 'inbox/<id>',
  title: text, project: '', extra: item extra minus ref/title/project, + created}`; one apply; no
  change if inbox.md or the day file is skipped. Inbox ids are never reused (`nextInboxIdFor`
  counts `inbox/iN` done refs).
- Project-less done entries (`isLooseDone`: project '', ref `inbox/…`; serialized without `project`):
  the Done bar shows today's as compact cards (ticked checkbox, title, muted "No project" pill; not
  draggable, no checklist/calendar; counted in N; hidden under a project filter); unticking =
  `reopenLooseDone` (new Parking lot item, same text/extra, original `created`, entry removed, one apply). Counted in day
  totals/heatmap, never under a project (`projectProgress`, ids, filters); prompts say "(no project)".
- Parking a task: text `<title> — first step: X; steps: a ✓, b; planned: <scheduled ?? planned>`
  (only parts present), task `extra` kept on the item; day files untouched; no change if inbox.md or
  the project file is skipped.
- Add forms close on Escape, Cancel, or an outside click while empty (typed text is kept).
- Weekly reviews live in `reviews/YYYY-Www.md` (ISO week; `week`, `focus_project`, `intention`,
  body = reflection). The focus project applies to the following week (review W-1, fallback W).
- No streaks anywhere: nothing counts consecutive days.
- The Claude API key and model live in local app settings only, never in the Flow folder. AI
  buttons send data only on press; errors show as one calm line in the AI panel.
  The API's own error (status, type, message — never the key) goes to `flow-issues.log` via
  `aiErrorDetail`. Structured-output schemas must avoid unsupported keywords (`maxItems`,
  `minItems`, `minimum`/`maximum`, `minLength`/`maxLength`…); enforce such limits client-side.
- Dev-only `?fakeAi=1` (browser dev) swaps in a canned Claude client; never in production builds.
- Shortcuts (`/ n b w p o r`) fire only when no input, textarea or select has focus. `n` is a
  no-op while To do is hidden.
- Dictation (v0.3.2): `DictateBox` (mic "Dictate a thought" left of the search box, in `.topbar-tools`)
  exists only when `dictate` is passed (main.tsx: Tauri on Windows → `invoke('start_dictation')`).
  Click → field "Speak a thought" replaces the search box, focused; Win+H is pressed 150 ms later.
  Enter (non-blank) → `addInboxItem`; Escape cancels; an outside pointer-down closes it only while
  empty (window blur, e.g. the voice typing bar, never closes it). A failed start → issue log only
  (`dictation`), the field stays open. Flow never records audio.
- The global quick-capture shortcut is registered once per app run in `renderTauri` (main.tsx),
  never from a React effect (StrictMode would register → unregister → register), via
  `registerShortcut` (`src/shortcut.ts`): unregister first, then register, serialized. Failures go
  only to the issue log; Settings shows one muted status line (none in the browser).
- `hiddenColumns` (array of ColumnId) in local app settings hides board columns; never all four
  real columns (the Done bar does not count and can be hidden on its own), never in the Flow
  folder. Hidden columns' data and promotion are unchanged. Hiding `done` hides the Done bar.
- `doneBarOpen` and `weekTrayOpen` (booleans, default true) in local app settings remember whether
  the Done bar and the Calendar's Unscheduled drawer (full width, above the days/month) are open.
- Browser seed data (`src/devSeed.ts`) is generated relative to today's local date.
- Sync (v0.5.0, spec `docs/superpowers/specs/2026-12-06-sync-design.md`, §13 overrides): synced paths
  are exactly `projects/*.md`, `inbox.md`, `days/*.md`, `calendar/*.md`, `reviews/*.md`, `notes.md`;
  never `flow-issues.log`, `deleted/**`, `README.md`, `before-sync-*/**` (never loaded either). A project
  file name has no `/`, `\`, `:`, control character or leading `.` (`PROJECT_RE`; remote docs with
  other paths are ignored); `TauriFileStore` `join` refuses `..`/`.`/empty segments, `\`, `:`. Each file
  is an Automerge twin from a deterministic genesis, so one path made offline on two devices merges;
  id-less lists (`planned`, `done`, `focus`) merge as inserts. Never write text that fails the strict
  parser, never overwrite/delete a local file that fails to parse; a merged doc that no longer parses
  stays frozen (logged once) until the next valid local save. Problems → issue log (`sync` or the path).
  `syncCode` (local settings) and documents (app data dir) never live in the Flow folder. Ids while
  syncing: `t<n>-xxxx`/`i…`/`c…` (4 base36; numbering continues past both); the suffix is on while any
  session runs (refcount). Index `schema: 1`; a newer schema stops syncing ("Not syncing — update
  Flow"). Secret ≥ 128 bits, server keeps only its SHA-256, sent in the first WebSocket frame (never
  a URL). Local changes are sent ~1 s after save; docs > 5 MB are refused and logged. Status texts
  only: `Synced`, `Syncing…`, `Offline — changes will sync later`, `Not syncing`, `Not syncing —
  update Flow`. Settings → Sync: off = Start syncing / Join with a code; on = status, Show code (text,
  Copy, QR), New code (old code dies everywhere), Stop syncing on this device (files and documents
  kept; rejoining merges). Join of a new space over a folder with data = the only other dialog
  (alertdialog naming `before-sync-<date>[-n]/`, focus on Cancel): files copied there, verified, then
  removed; rejoining a held space just merges. Edit beats delete (the file comes back); a project
  deleted remotely is copied to `deleted/` on every desktop. Accepted v1 limits: a file deleted
  outside Flow comes back; a list delete/move racing an edit loses the edit; unknown keys reorder A–Z
  once; §13.5 repair replaces the other side's frontmatter edits; after a crash between a twin save and
  the disk-record save, some list entries or note lines can appear twice (duplication, never loss).
  `saveFlow` with `texts` passes base `''` for a path the data never read (created from nothing: the
  diff only adds; over a removed file it starts empty, `mergeLocal`). An external edit's merged write-back is reported (useFlow reloads). Startup: the
  code loads lazily only with a `syncCode`; after 20 s Flow uses the folder unsynced (one log line)
  while `StoreSwitch.record` notes each saved path's first base (removed: null); a session that
  starts later is adopted (hold, drain, `SyncedFileStore.adopt` diffs those saves from their bases,
  then reconciles; new view → useFlow reloads; Settings shows its state). The folder's path is kept
  in the space's DocStorage (`folder`; main.tsx passes it, browser dev not): a first start records
  it; another path → the folder's synced files go to `before-sync-<date>[-n]/` (copy, verify,
  remove; no dialog), the twins are written, one log line. "Not syncing" (denied) also offers Join
  with a code; a code for the running or a held space rejoins (merge, nothing moved). New code
  stops the connection before the request (no reconnect with the old secret; a failure reconnects).
  Server `denied: schema` = the server is older (status `outdated`, log says so). Store switches
  happen in process (`StoreSwitch`): ops wait, `useFlow` reloads and replays queued changes; unsaved
  paths dropped by the switch are logged (paths only); views retired by a join-with-move never write
  ("not saved: the folder was moved aside to join"). Sync URL =
  `VITE_SYNC_URL` at build time (release.yml ← repo variable `SYNC_URL`), dev → `http://localhost:8787`;
  no URL, or one that is not https, in a production build = no Sync section (`vite build` warns for
  non-https). `deploy-sync.yml` (dispatch / `server/**`, `src/sync/protocol.ts`,
  `docs/privacy-policy.md` on main) deploys with `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`,
  skipped with a notice without them.
- Ids are never asked for twice: with sync suffixes on, `nextTaskIdFor`/`nextInboxIdFor` answer
  differently each time. Use the `ref`/`id` that `addTask`, `addInboxItem`, `promoteInboxItem` return.
- Mobile (v0.6.0, spec `docs/superpowers/specs/2026-12-06-mobile-design.md`). Data: only from sync, no
  Markdown folder; all data rules above apply. `AutomergeFileStore` is the only store: `flow-issues.log`
  and `deleted/**` stay on the phone, never synced. A twin that does not parse shows its last good text
  (cache per path); without one, a save with a base only merges and one without is refused. With a newer
  index schema saves and removals reject, and `NewerData` ("Not syncing — update Flow" + one line) replaces
  the tabs (`session.readOnly()`, not the status: `outdated` also means an older server). Works offline: a
  stored code opens at once whatever the server says; only a join waits for data (Cancel). Documents are
  native files (Filesystem; iOS `Directory.LibraryNoCloud`, left out of backups; Android `Directory.Data`;
  write `.tmp` → `.new` → name, because a native rename is not atomic; a folder is made before it is
  listed, so any listing error is a real one), never WebView storage. The issue log keeps its newest 500
  lines. The code lives only in secure storage: one left by an earlier install is dropped; an unreadable
  one shows "Try again" (iOS can report a locked one as missing: the welcome looks again on resume and
  before storing another). Other settings are in Preferences. Pause applies pending text (`beforePause`),
  stores the drafts, then `saved()` and `flush()`; resume refreshes `today` and wakes the connection
  (`Connection.wake`: connect now; a socket is replaced after more than 30 s in the background; never when
  denied, outdated or stopped). A closed session's store refuses saves. "Stop syncing on this device" shows
  the code and the button "Stop syncing" (two taps, no dialog), which forgets the code and drafts and keeps
  the documents (uninstalling removes them); "Enter code" (merges) is offered in Settings while the code is
  refused, and next to "Try again". No `@tauri-apps` in `src/mobile/`, no Capacitor or `src/mobile/` in the
  desktop.
  UI: tab bar always `Today, Board, + (Capture), Calendar, Parking`; targets ≥ 44×44, fields ≥ 16px; no
  sideways page scroll at 320px. No drag and drop: moves go through the card's "⋯" sheet (Move to Today
  / Tomorrow / To do / Done, Schedule…, Park, Edit, Delete; its own column ticked and disabled). Board =
  one column at a time; a horizontal swipe changes it (from a text field only while it is empty and unfocused, and never focusing it; never moves a card), chips
  filter by project. Today and Calendar ignore that filter; Today has Tomorrow, "Done today (N)" (both
  closed at first) and the day's note. Calendar = Day/Week lists (stored Month = Day), untimed, done,
  then by start; a clock marks timed entries, the times are only in accessible names and the "Add item"
  sheet's fields. `columnOrder` is read, never written. Back and Escape close the newest sheet or screen
  first (`useBack` for anything that opens). A remote change never replaces typed text: edit saves only
  the changed fields, the note is merged (`mergeNote`: edits to different words of a line merge into one
  line; both versions of it are kept only when the same words changed). Closed sheets keep their draft
  (Capture, Add item; `drafts.ts`: local setting `drafts` on pause, never synced, gone once saved). Enter
  goes through `useEnter` (composition, Android's 229); double taps: a save runs once, a second Delete
  within 400 ms is ignored. No streaks, badges, notifications or pop-ups; the only dialogs are
  `DeleteDialog` and the picker. Not in 1.0: AI, Progress, Weekly review,
  Month, focus timer, notes other than today's.
