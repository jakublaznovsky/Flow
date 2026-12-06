# Sync between devices — Design Spec

Date: 2026-12-06 · Target version: 0.5.0 · Builds on v0.4.0 (see CLAUDE.md for current rules)
Followed by: `2026-12-06-mobile-design.md` (the phone app, which needs this sync).

## 1. Intent

The owner (ADHD; Flow is their daily planner) wants Flow on their phone next to the desktop, with the
same data on every device. Writing something down offline on the phone and editing the same task on
the computer must both survive. Sync comes first so it can be built and tried between two
computers before the phone app exists.

Business shape (owner's decision): the app stays free. Only access to AI through the owner's API
key (summaries and planning) will be paid, later. Sync must therefore start at zero cost for the
first few users and grow onto the same platform's paid plan without a rewrite.

## 2. Goals, non-goals, anti-goals

Goals
- Opt-in sync of a Flow folder between any number of devices, with offline edits merged
  field-by-field (CRDT), not "last file wins".
- Zero hosting cost for the first users; growth = switch the same server to a paid plan.
- The desktop keeps its Markdown folder as the readable, backup-able copy; nothing about the
  folder format changes.
- No accounts, e-mail or passwords yet.

Non-goals (v1)
- User accounts, payments, the AI proxy (a later spec; it will reuse this server).
- End-to-end encryption (data on the server is protected by the space's secret only).
- Sharing a space between different people; per-file permissions; history UI or undo of sync.
- Syncing `flow-issues.log`, `deleted/`, `README.md`, local app settings, the API key.

Anti-goals (would make it a failure even if it "works")
- Any data loss: a merge must never drop a task, a step, a note body or unknown fields.
- Writing a file Flow cannot parse, or overwriting a file that failed to parse.
- Pop-ups, warnings or nags about sync (CLAUDE.md: problems go only to the issue log).
- Loading the sync code (≈1.2 MB gzipped WASM) for people who never turn sync on.

## 3. Approaches considered

1. **Own small sync server on Cloudflare Workers + Durable Objects, Automerge CRDT (chosen).**
   Free plan: 100,000 requests/day, 5 GB storage, SQLite-backed Durable Objects. Growth: Workers
   Paid (≈ $5/month) with the same code. The same Worker later hosts accounts and the AI proxy.
2. InstantDB (hosted, free, never pauses) — rejected: per-field last-write-wins rather than a
   real merge, data lives in their database instead of our files, moving away later means
   rewriting sync.
3. Liveblocks (hosted Yjs) — rejected: the free plan requires a visible "Powered by Liveblocks"
   badge and its limits are unclear.
   Also rejected: PowerSync (free projects are switched off after a week idle), Jazz (no
   lasting free plan), Triplit (hosted future unclear after joining Supabase), the public
   Automerge test server (no data guarantees).

A spike (2026-12-06) confirmed `@automerge/automerge` 3.x merges concurrent edits correctly in
Chromium with phone emulation, ~150 ms init, no Vite plugin needed for the build (dev needs
`optimizeDeps.exclude: ['@automerge/automerge']`).

## 4. Concepts

- **Space**: one synced Flow folder. Identified by a random `spaceId`; access requires the
  space's `secret` (≥128 bits, random). The server stores only a hash of the secret.
- **Device**: an app install that joined the space. It keeps a local copy of every document and
  works fully offline.
- **Pairing code**: `spaceId + secret` encoded as one string (shown as text and as a QR code).
  Whoever has it can read and write the space.
- **Documents**: one Automerge document per synced Flow file, plus one **index document** per
  space mapping each relative path (e.g. `projects/flow-app.md`) to its document id, and holding
  a `schema` number.

## 5. Document model (the "twin" of each file)

Each synced file's twin holds the file as structure, not as raw text:

- `frontmatter`: the YAML frontmatter as JSON-compatible values (maps, lists, strings, numbers,
  booleans), exactly what `splitFrontmatter` returns, including unknown fields.
- `body`: the Markdown body as Automerge Text (character-level merge).

Converting both ways reuses the existing code: text → `splitFrontmatter` → twin; twin →
`joinFrontmatter` → text. Flow's model parsers (`parseProject`, `parseDay`, …) run on the text as
today, so strict validation is unchanged.

Applying a local change to a twin is a **minimal diff**, not a replace, so concurrent edits
merge:
- Maps: set only keys whose values changed; delete removed keys.
- Lists whose items have an `id` (tasks, inbox items, calendar items): match items by `id`;
  insert, delete and reorder by id; recurse into matched items.
- Lists without ids (task `steps`, day lists): match by position; recurse into each item.
  (Known limit: a step reordered on one device while ticked on another can tick the step that
  moved into that position. Acceptable for v1.)
- Strings inside frontmatter: replaced as a whole value. Body: Automerge text diff (`updateText`).

Paths covered: `projects/*.md`, `inbox.md`, `days/*.md`, `calendar/*.md`, `reviews/*.md`,
`notes.md` — i.e. everything `loadFlow` reads. Excluded: `flow-issues.log`, `deleted/**`,
`README.md`, anything else.

## 6. How the desktop uses it

The seam is the existing `FileStore` interface (`list/read/write/append/remove/watch`). When sync
is on, the desktop wraps its `TauriFileStore` in a **SyncedFileStore**:

- `write(path)` (Flow saving a change): writes the file as today, then, for a synced path,
  applies the diff to that path's twin.
- External edits of a synced file (the folder watcher already reports them): parse → if the file
  parses, diff into the twin; if not, leave the twin unchanged and log it (as today, a file that
  fails to parse is skipped).
- A remote change to a twin: render text → run the matching strict Flow parser → if it parses,
  write the file and report the path through `watch` as an external change (so `useFlow`'s
  existing reload/merge path updates the screen); if it does not parse, do not write, log one
  line in `flow-issues.log` (`sync`, path, reason) and keep the file on disk as it was.
- `remove(path)` deletes the path from the index; a remote delete removes the file (a file that
  failed to parse locally is never deleted by sync; logged instead).
- A new file on another device appears via the index and is written locally.

The local copy of all documents (Automerge storage) lives in the app's data directory, never in
the Flow folder. The pairing code lives in local app settings, never in the Flow folder.

The sync module is loaded lazily only when sync is on.

## 7. Server (Cloudflare)

- One Worker; one Durable Object per space (SQLite-backed, free plan compatible).
- Devices connect over a WebSocket: `wss://<worker>/sync/<spaceId>` with the secret as a bearer
  token in the first message (never in the URL). The Durable Object checks the secret's hash.
- The DO stores every document of the space and relays changes: it runs the Automerge sync
  protocol per document with each connected device and persists the merged result. A device that
  reconnects after being offline catches up from the DO.
- Creating a space: `POST /spaces` returns a new `spaceId`; the creating device generates the
  secret locally and registers its hash.
- New code: a device can rotate the secret (`POST /spaces/<id>/rotate`, authenticated with the old
  one); devices with the old code stop syncing (logged on those devices, data kept locally).
- Limits to respect on the free plan: batch messages (debounce local changes ~1 s), keep the
  socket idle without pings more often than needed (Durable Object WebSocket hibernation), and
  cap a single document size defensively (log and refuse > 5 MB).
- Implementation choice left to the builder: `automerge-repo` with custom network/storage
  adapters for the DO, or the plain Automerge sync protocol (`generateSyncMessage` /
  `receiveSyncMessage`) per document. Either must keep the server free of Flow-specific logic.
- The Worker also serves the privacy policy at `/privacy` (see the mobile spec §13).
- Deploy with Wrangler from `server/` in this repo, via a GitHub Actions workflow using a
  Cloudflare API token stored as a repository secret (never in the repo). The Worker URL is baked
  into the app build as configuration.

## 8. Settings UI (desktop)

A "Sync" section in Settings, matching the existing calm style (no dialogs except the one below):

- Off (default): "Sync this Flow folder with your other devices" + buttons **Start syncing** and
  **Join with a code**.
- **Start syncing**: creates the space, uploads every synced file, then shows the pairing code
  (text with a Copy button and a QR code) under "Add a device".
- **Join with a code**: one text field. If this device's Flow folder already has data, joining
  first moves its synced files into `before-sync-YYYY-MM-DD/` inside the Flow folder (a copy the
  owner can look at later; never read by Flow), then downloads the space. One confirmation in an
  in-app dialog (same pattern as `DeleteDialog`: alertdialog, focus on Cancel) stating that the
  folder's current files will be moved aside. This is the only dialog.
- On: one muted status line — "Synced", "Syncing…", or "Offline — changes will sync later" — plus
  **Show code**, **New code** (rotate) and **Stop syncing on this device** (keeps all local files;
  forgets the code; the local documents are kept, so rejoining the same space later merges, see §13).
- Errors (server unreachable, wrong code, a merged file that failed to parse, schema too new) go
  only to `flow-issues.log`; the status line says "Offline" or "Not syncing" at most.

## 9. Versions and safety

- The index document carries `schema: 1`. A device whose Flow version knows a lower schema stops
  syncing (logged, status "Not syncing — update Flow") instead of writing data it does not
  understand.
- Unknown frontmatter fields sync as-is (they are just values in the twin), so older and newer
  Flow versions with the same schema keep each other's extra fields.
- The repeated-id rule stays as a safety net (`dedupeCalendarIds`, task id assignment at parse time), but new ids no longer collide (§13.1);
  a repaired id is written back through the normal save path (and synced from there).

## 10. Testing

- Unit: twin conversion round-trip for every file type (text → twin → text is byte-identical to
  `serialize*(parse*(text))`); minimal diff produces the expected Automerge patches; concurrent
  edit pairs merge as expected (rename + tick step, add task on both sides, edit note body on both
  sides, delete vs edit); a merged twin that fails strict parsing is never written.
- SyncedFileStore with `MemoryFileStore` underneath and an in-memory pair of "devices" connected
  through an in-process relay: offline edits on both, reconnect, both folders end identical.
- Server: Worker + Durable Object tests with Miniflare / `wrangler dev` (auth, create, rotate,
  persistence across DO restarts, oversized document refused).
- Manual/Playwright: two browser instances of `npm run dev` with a local `wrangler dev` server
  syncing a change both ways.

## 11. Left to the builder

- Exact Automerge APIs and whether to use `automerge-repo`.
- Message batching interval, reconnect back-off.
- QR code library (small, no network).
- The `server/` project layout and Wrangler config.

## 12. Owner actions needed

- A free Cloudflare account and an API token (stored as a GitHub repository secret) to deploy the
  Worker.

## 13. Decisions after the builder review (designer's calls, owner to check)

1. **Ids made offline must not collide.** While sync is on, new task / inbox / calendar item ids
   get a short random suffix: `t<n>-<4 base36 chars>` (e.g. `t7-k3f9`), likewise `i…`, `c…`.
   Existing ids are untouched; refs in day files (`slug/t7-k3f9`) work as today. The parsers
   accept any non-empty id string (check and widen if needed). This is the one folder-format
   change; it bumps the index `schema` to 1 (older Flow versions never sync, see §9).
2. **The same path created on two devices offline** (today's day file, a week's calendar file,
   `inbox.md`, a project with the same name) must become one document. Each path's document is
   created from a deterministic genesis (fixed initial change derived from `spaceId + path`), so
   two devices that create it independently share history and merge. Lists without ids (`planned`,
   `done`, `focus`) are diffed so additions are list inserts (both sides' entries survive), never
   positional overwrites of other entries. Two projects created with the same name merge into one.
3. **Delete vs edit, and moves across files** (delete project, park, promote, move a calendar item
   to another week, `completeOn`): an edit beats a delete — if remote edits arrive for a path this
   device deleted, the file is recreated; a project deleted on one device is copied to `deleted/`
   on every desktop that had it. A move racing an edit may leave the item in both places; a
   duplicate is acceptable, a lost edit is not. Known v1 limits, covered by tests.
4. **"New code" and rejoining.** Joining a space this device already holds documents for (same
   `spaceId`) just stores the new secret and merges — no moving aside, no dialog. The
   `before-sync-…` move only happens when joining a *different* space with a non-empty folder.
5. **A merged document that no longer parses** stays frozen: each device keeps showing its last
   good version (desktop: the file on disk; phone: a last-good text cache), logs once, and does not
   retry in a loop. The next valid local save of that file on any device is diffed from that
   device's last good version and replaces the invalid fields, which ends the conflict.
6. Builder's own calls recorded by the review: diff local saves against the last version the app
   saw (not the live merged document), catch up on start after the app was closed, rate-limit
   `POST /spaces`.
