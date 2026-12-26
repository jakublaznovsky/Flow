# Flow

Flow is a calm desktop planner for one person, built to help you stay with one thing at a time.
Everything you enter is stored as plain Markdown files in a folder you choose, so you (or an
AI assistant) can read and edit them any time. Nothing is sent anywhere unless you press one
of the Claude buttons (see below).

![Flow board](docs/screenshot.png)

## What you can do

- **Board.** Four columns: **Parking lot** (loose thoughts), **To do**, **Today** and
  **Tomorrow**, with a **Done today** bar underneath. Drag cards between columns and tick them off;
  drop a card on the Done bar to finish it. The bar folds down to one thin line when you want the
  room. Drop a task on the Parking lot to park it (its steps and planned day are kept in the note).
  Drop a Parking lot note on a column or on the Done bar and pick its project (or make a new one
  right there with "+ New project"); dropped on Done, it is finished today.
  Tasks in Tomorrow move to Today by themselves the next morning.
- **Plan a task in two clicks.** The small calendar button on a card offers Today, Tomorrow, the
  next few days, next week or any date. A new task can get a "Plan for" date right away.
- **Focus on one project.** Click a project in the sidebar to see only its cards, with its goal,
  a progress bar and how much you finished this week. Edit the goal and the project notes in
  place, and add short dated decisions. A project's ⋯ menu pauses, completes, archives or
  deletes it (Flow asks first; a deleted project's file moves to `deleted/`, so it can be restored).
- **Focus timer.** Press **Focus** on a Today card to start a quiet 15, 25 or 45 minute timer.
  When it ends, nothing pops up; the bar at the top just offers "Mark done" or "Another round".
  Finished sessions are logged so you can see your focus time.
- **Checklists.** Break a task into steps, right on the card: its steps are always visible, with a
  small "Add step" line and `2/5` next to the title. Drag a step by its grip to reorder it (or
  focus the grip and press Alt+Up / Alt+Down).
- **Calendar.** The **Calendar** tab shows your plans as a **Day**, **Week** or **Month** (switch
  at the top; Flow remembers your choice). Day and Week show the whole day, 0 to 24, with a thin
  line at every hour; they open at the current hour, or at 7 in the morning for another week. An
  Unscheduled drawer sits across the top (it folds away). At the top of each day is a strip for
  tasks that have a day but no hour, and what you finished that day. Drag a task into the hours
  to give it a time; stretch it from its top or bottom edge to make it longer or shorter; drag it
  back to the strip to drop the time. Moving the task around the Board keeps its time. Moving it
  to another day in the Calendar or its plan menu, unscheduling, parking or finishing it removes
  the time. Click or drag on an empty spot to add your own item, like a swim or a dentist visit.
  It lives only in the Calendar: double-click to rename it, × to delete it. No times are written
  anywhere; where a block sits shows its time. When something is scrolled out of sight above or
  below, a small arrow at the top or bottom of that day takes you to it.
  Month shows six weeks of days with the titles of what is planned; a busy day shows "+3 more",
  and clicking a day's number opens it in Day. Drag tasks and your own items from day to day
  there too (your items keep their time). While dragging, hold the pointer at the left or right
  edge for a moment to turn to the previous or next day, week or month. When a planned day comes,
  the task moves to Today by itself. Dropping a task on a past day marks it done that day. Click
  the title to jump to any month and year.
- **Weekly review.** A short guided review: what you finished, what is unfinished (keep, push to
  next week, send back or delete), a project to focus on next week, and a few words of reflection.
  It is saved in your folder and the chosen project gets a star in the sidebar next week.
- **Progress.** This week by day, a year heatmap of finished tasks, progress per project and a
  note for today. There are no streaks: Flow never counts consecutive days.
- **Notes.** A big, quiet place for general notes and for each project's notes.
- **Claude built in (optional).** See the section below.
- **Light and dark** theme, following your system.

![Calendar, Week view](docs/screenshot-week.png)

![Calendar, Month view](docs/screenshot-month.png)

![Progress view](docs/screenshot-progress.png)

![Dark theme](docs/screenshot-dark.png)

## Keyboard shortcuts

They work when you are not typing in a text field.

| Key | What it does |
| --- | --- |
| `/` | Search tasks |
| `n` | New task in To do |
| `b` | Board |
| `w` | Calendar |
| `p` | Progress |
| `o` | Notes |
| `r` | Weekly review |
| Ctrl+Shift+Space | Quick capture into the Parking lot, from any app (Cmd+Shift+Space on Mac) |

**Speak a thought (Windows).** The microphone button next to the search box opens a small field
and starts Windows voice typing. Talk, then press Enter: the text lands in the Parking lot
(Escape cancels). Flow records no audio itself; the dictation language follows your keyboard
language (switch with Win+Space). If voice typing does not start, press Win+H yourself.

## Claude built in

Flow can ask Claude (made by Anthropic) to **review your week** and to **plan tomorrow**. It is
optional and off until you add a key.

1. Create an account at https://console.anthropic.com and make an API key there (usage is billed
   by Anthropic, separately from Flow).
2. In Flow, open **Settings** (bottom of the sidebar), paste the key and press Save. You can also
   choose the model.
3. Use **Review my week** or **Plan tomorrow** in the Progress view or in the last step of the
   weekly review.

What it sends: only when you press one of those buttons, Flow sends the data shown in that
request to Anthropic: your last few days (finished tasks, focus minutes, day notes), your active
projects with goals and open tasks, and your general notes (cut to 2,000 characters). The key is
kept in Flow's own settings on this computer and is never written into your Flow folder. Without
a key you can still press **Copy AI review** and paste the text into any AI yourself.

## Sync between devices

Flow can keep the same plans on your computers. It is off until you turn it on, and it needs no
account: a **pairing code** links your devices.

1. On the first device, open **Settings → Sync** and press **Start syncing**. **Show code** shows
   the pairing code as text (with **Copy**) and as a QR code.
2. On the other device, press **Join with a code**, paste the code and press **Join**. If that
   device's Flow folder already has plans, Flow asks first and moves its files into
   `before-sync-<date>/` inside the folder (kept, never loaded or synced); the device then gets
   the synced plans.
3. **New code** makes a fresh code; the old one stops working on every device. Your other
   devices then say "Not syncing": press **Join with a code** there and enter the new code (their
   files stay and merge; nothing is moved). **Stop syncing on this device** keeps every file as it
   is.

One quiet line shows the state: Synced, Syncing…, "Offline — changes will sync later", Not
syncing, or "Not syncing — update Flow" (another device runs a newer Flow; update this one; if
`flow-issues.log` says the sync server is older than this Flow, the server needs updating).
Problems never pop up; they go to `flow-issues.log`.

**What syncs:** projects, the Parking lot, day files, Calendar items, weekly reviews and notes.
Not synced: `flow-issues.log`, `deleted/`, the folder's `README.md` and `before-sync-…` folders.
Your files stay in your Flow folder as before; the pairing code is kept in Flow's own settings on
each device, never in the folder.

**Where the data goes:** a copy of the synced files is stored on the Flow sync server (Cloudflare)
so a device that was offline can catch up. Anyone with your pairing code can read and change it,
so keep the code private; it is not end-to-end encrypted. The privacy policy is at the sync
server's `/privacy` page ([docs/privacy-policy.md](docs/privacy-policy.md)).

Good to know:
- Changes are sent about a second after Flow saves them; edits made offline sync when the device
  is back online. Edits on two devices to the same file are merged.
- An edit beats a delete: a project deleted on one device while another edits it comes back.
  A deleted project is copied to `deleted/` on every computer that had it.
- A file you delete outside Flow (in a file manager) comes back from the other devices; delete
  things inside Flow instead.
- Removing an entry from a list (for example a planned task in a day file) while another device
  edits that entry loses that edit. Extra fields you added to a file's header by hand are kept,
  but may be put in A–Z order once.
- If syncing takes longer than 20 seconds to start, Flow works on the folder without syncing
  meanwhile; once sync has started it takes over, and what you changed meanwhile is synced.
- Flow remembers which folder it synced on each device. If you point Flow at another folder (for
  example a copy), that folder's files are first moved into `before-sync-<date>/` and the synced
  files are written there.
- If Flow or the computer crashes at the wrong moment while syncing, an entry in a list (a planned
  or done task) or a line of notes can show up twice. Nothing is lost; delete the extra one.

### Setting up the sync server (for the maintainer)

The released app shows the Sync section only when it was built with a sync server address.

1. Create a free Cloudflare account. Make an API token with the "Edit Cloudflare Workers"
   template and note your account ID (Workers & Pages overview).
2. In the GitHub repository, **Settings → Secrets and variables → Actions**: add the secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Fill in the contact line at the end of `docs/privacy-policy.md` (it is served at `/privacy`).
4. Run the **Deploy sync server** workflow (Actions tab; it also runs on every push to `main`
   that changes `server/`, `src/sync/protocol.ts` or `docs/privacy-policy.md`). Without the two
   secrets it is skipped with a notice.
5. Add the repository variable `SYNC_URL` with the server's address from the deploy log (for
   example `https://flow-sync.<your-subdomain>.workers.dev`; it must start with `https://`, or the
   release has no sync), then make a release as below.

To run the server on your own computer: `cd server && npm install && npx wrangler dev --local`
(http://localhost:8787, which `npm run dev` uses).

## Phone

Flow for iPhone and Android shows the same plans as your computer: Today, the Board, the Calendar
(day and week) and the Parking lot. It works offline and gets its data only through
[sync](#sync-between-devices): open **Settings → Sync → Show code** on the computer and scan the
code with the phone, or start a new Flow on the phone and join from the computer. Instead of
dragging, every card has a "⋯" menu.

The phone apps are not in the stores yet and have not been tested on real phones. For the
maintainer: [docs/mobile-release.md](docs/mobile-release.md) has all steps from accounts to
release. `npm run mobile:dev` opens the phone app in a browser (http://localhost:1421/?seed=1 with
example data), and `node scripts/smoke-mobile.mjs` tests it there.

## Settings

- **Board columns:** tick the columns you want on the board (Parking lot, To do, Today, Tomorrow,
  Done — unticking Done hides the Done bar). Hidden columns keep their cards; the others share the
  width. One of the four columns always stays. The choice, and whether the Done bar and the
  Calendar's Unscheduled drawer are open, is kept in Flow's own settings on this computer, not in
  your Flow folder.
- **Calendar:** tick **Show week number** to see "Week 50" after the title in Day and Week, and a
  narrow column of week numbers (ISO 8601) in Month. Kept on this computer only.
- At the bottom, a quiet line shows which version of Flow you have (for example "Flow 0.6.0").
- **Sync:** start, join or stop syncing with your other devices (see above).
- **Quick capture:** in the desktop app, Settings shows whether Ctrl+Shift+Space is working. If
  another app already uses that shortcut, it says so there (details in `flow-issues.log`).

## Install on Windows (no setup needed)

1. Open the [Releases page](https://github.com/jakublaznovsky/Flow/releases/latest).
2. Download `Flow_<version>_x64-setup.exe` and run it.
3. The installer is not code-signed, so Windows SmartScreen may say "Windows protected your PC".
   Click **More info → Run anyway**.

To update, install the newer `.exe` over the old one. Your tasks stay in your Flow folder.

**Making a new release (for the maintainer):** bump `version` in `package.json`,
`package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and
`src-tauri/Cargo.lock`, run `node scripts/mobile-version.mjs` (it updates the phone projects), commit, then push a tag such as `v0.2.0`
(`git tag v0.2.0 && git push origin v0.2.0`). The GitHub Actions workflow
`.github/workflows/release.yml` builds the installer and attaches it to the release (with the
sync server address from the `SYNC_URL` variable, if set).

## Run it from source

You only need to do the setup once.

1. Install the prerequisites for your system (Node.js, and on some systems Rust and a few
   system libraries). Follow the official list for your platform:
   https://v2.tauri.app/start/prerequisites/
2. Open a terminal in this project folder.
3. Install the project's packages (one time):
   ```
   npm install
   ```
4. Start Flow as a desktop app:
   ```
   npm run app:dev
   ```
   The first start takes a few minutes while it compiles. Later starts are quick.
5. On first launch Flow asks you to choose a folder. Pick (or create) an empty folder; Flow
   writes its files there.

To make an installable app instead of running from the terminal:
```
npx tauri build
```
The installer appears under `src-tauri/target/release/bundle/`.

To try the board quickly in a web browser (no desktop app; it shows example data that lives only in memory and is
lost on reload), run `npm run dev` and open http://localhost:1420.

## What to check by hand

Automated tests cover the logic, and a browser smoke test (`node scripts/smoke.mjs`, with
`npm run dev` running; it also refreshes the screenshots) covers drag and drop and the main
views; `node scripts/smoke-sync.mjs` (with `npm run dev` and the local sync server running)
checks two devices syncing. These only work in the real desktop app:

- **Quick capture window:** press Ctrl+Shift+Space (Cmd+Shift+Space on Mac) from any app. A
  small window should appear; type a thought, press Enter, and it should land in the Parking
  lot. Escape closes it. Settings should read "Quick capture: Ctrl+Shift+Space"; if it says the
  shortcut isn't available, another app holds it (see `flow-issues.log`).
- **Choosing the folder:** on first launch pick a folder; close and reopen Flow and check it
  remembers the folder and shows your data.
- **Editing in a text editor:** with Flow open, edit a project file in the data folder with
  a text editor (for example change a task title) and save. Flow should show the change
  without a restart. A file with broken formatting is skipped and noted in `flow-issues.log`;
  Flow never overwrites it.

## What the data folder looks like

```
Flow/
  README.md          describes the format in full (Flow writes it on first run)
  inbox.md           the Parking lot
  notes.md           general notes (created when you first write some)
  projects/<slug>.md one file per project: tasks (with steps and planned dates) in the
                     YAML header, project notes and decisions below
  days/YYYY-MM-DD.md what you planned and finished each day, plus focus sessions
  reviews/YYYY-Www.md one file per weekly review
  calendar/YYYY-Www.md your own Calendar items (swim, dentist…), one file per week
  deleted/           deleted projects (move a file back to projects/ to restore it)
  flow-issues.log    files Flow could not read (Flow never overwrites them)
  before-sync-YYYY-MM-DD/  your files from before joining a sync (never loaded)
```

Dates are YYYY-MM-DD in local time. Your Claude key and sync pairing code are not in this folder.

## Ask an AI about your week

Point an AI assistant at your Flow folder and try prompts like:

- Read the files in Flow/days from the last 7 days and give me honest feedback on my week.
- Look at my active projects in Flow/projects and suggest what I should plan for tomorrow.
