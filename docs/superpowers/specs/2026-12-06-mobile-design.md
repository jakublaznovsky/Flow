# Flow for iOS and Android — Design Spec

Date: 2026-12-06 · Target version: 0.6.0 (mobile 1.0) · Requires: `2026-12-06-sync-design.md`

## 1. Intent

The owner wants Flow on their phone with the same data as the desktop, for the moments away from the
computer: catching a thought before it is gone, seeing and ticking off today, glancing at the
calendar, moving a task to tomorrow. The app is free; AI (summaries and planning through the
owner's API key) becomes a paid add-on later.

## 2. Goals, non-goals, anti-goals

Goals (mobile 1.0)
- iOS and Android apps sharing the existing React + TypeScript code and model.
- Data comes only from sync (no Markdown folder on the phone); works fully offline.
- A phone-first layout: one thing at a time, big touch targets, no hover-only controls.
- Fast capture: open → "+" → type or dictate with the keyboard's microphone → saved to the
  Parking lot.

Non-goals (mobile 1.0; later phases)
- AI features and payments (phase 2: server-side AI proxy on the sync Worker + RevenueCat).
- Progress, Weekly review, Notes editing beyond today's note, Month view, focus timer.
- Share-to-Flow from other apps, home-screen widget, notifications.
- Tablet-specific layout (tablets get the phone layout scaled).

Anti-goals
- Nags, badges, streaks or notifications (CLAUDE.md rules apply on mobile too).
- A swipe meant to scroll that moves a card instead.
- Any data written outside sync (the phone must never fork the data).

## 3. Approaches considered

1. **Capacitor wrapping the existing Vite/React build (chosen).** Official Filesystem,
   Preferences, deep links and notifications plugins; the official RevenueCat plugin for later
   payments; maintained secure-storage, share-target and widget plugins. All Flow logic is
   TypeScript, so nothing is lost by not using Rust on mobile.
2. Tauri 2 mobile — rejected for now: its own plugin table marks `fs`, `persisted-scope` and
   `stronghold` as unconfirmed on mobile; share target, keychain, IAP and widget are community
   0.x crates (widget Android-only); the desktop crate does not compile for mobile without guards.
3. React Native / Expo — rejected: Automerge's WASM does not run on Hermes without fragile
   workarounds, and the whole UI would be rewritten.

The 2026-12-06 spike could not build an APK here (the network blocks the Android SDK) and has no
iOS toolchain; builds are verified on the owner's machines / CI (§8).

## 4. Architecture

- `mobile/` in this repo: a Capacitor project (`ios/`, `android/`) whose web assets are a second
  Vite entry (`src/mobile/main.tsx`) built from the same `src/`.
- Storage: an **AutomergeFileStore** implementing `FileStore` directly on the sync documents
  (read = render twin to text; write = diff into twin; list = from the index document; watch =
  remote changes). The model, parsers and `useFlow` run unchanged on top of it.
- Local document storage: native files through Capacitor Filesystem (an Automerge storage adapter;
  WebView storage can be cleared by the OS); the pairing code in secure storage (Keychain / Android
  Keystore plugin); other local settings (`calendarView`, etc.) in Capacitor Preferences behind the
  existing `Settings` interface.
- No Tauri, no global shortcut, no dictation command: the phone keyboard's own microphone does
  dictation.

## 5. First run

- Welcome screen: "Flow syncs with your computer." → **Scan code** (camera QR scanner plugin) or
  **Enter code** (paste). Joining downloads the space; then the Today tab opens.
- A phone can also **Start a new Flow** (creates a space) for someone without the desktop app.
- Without a code there is no data and nothing to show beyond the welcome screen.

## 6. Layout and screens

Bottom tab bar (always visible, 5 slots):

```
[ Today ] [ Board ] [  +  ] [ Calendar ] [ Parking ]
```

- **Today**: the In Today tasks as full-width cards; each card shows its checklist (tick steps,
  add a step); tap the task checkbox to complete. Below: "Tomorrow" collapsed, "Done today (N)"
  collapsed. Today's note (`notes-day`) as a small editable area at the bottom.
- **Board**: one column at a time (To do, Today, Tomorrow) with a segmented header; swipe between
  columns. Project filter as a chip row at the top (All projects + each active project).
- **+ (capture)**: a sheet with one text field focused (keyboard up, mic available), "Save to
  Parking lot" on Enter; a second line lets the owner pick "Add as task in <project>" instead.
- **Calendar**: Day (default) and Week as an agenda list (each day: untimed entries, then timed
  entries in time order with their times shown only to screen readers, following the "no time
  text" rule; the time grid is desktop-only in 1.0). Week-only items can be added (title + day +
  time picker) and deleted.
- **Parking**: the inbox list; each item has "Move to project…" (the existing `ProjectPicker`
  flow with To do / Today / Tomorrow / Done targets) and delete.
- Settings: reachable from a gear in the Today header: sync status, show code, stop syncing,
  theme, version line "Flow x.y.z".

Moving things on touch:
- Every card has a "⋯" button (always visible) with Move to Today / Tomorrow / To do / Done,
  Schedule… (date picker), Park, Edit, Delete — the same model functions as the desktop.
- No drag and drop in mobile 1.0: every move goes through the "⋯" menu; a swipe always scrolls.
  Card order stays per device, as on the desktop (`columnOrder` is a local setting).
- Touch targets ≥ 44×44 pt; no control appears only on hover.

## 7. Behaviour rules carried over

All CLAUDE.md data rules apply unchanged (strict parsing, unknown fields kept, dates local ISO,
promotion, Tomorrow = scheduled today+1, completing removes time, no streaks, problems only to the
issue log). On the phone the issue log is kept locally (not synced) and visible in Settings as a
plain text list for support.

## 8. Building and releasing

- Android: built on the owner's Windows PC (Android Studio) or in GitHub Actions (Linux runner
  with the Android SDK); signed with an upload key stored as a repository secret; published to
  Google Play (developer account, one-time fee).
- iOS: needs macOS with Xcode — a GitHub Actions macOS runner with signing certificates and an
  App Store Connect API key as repository secrets; published via TestFlight → App Store (Apple
  Developer Program, yearly fee).
- Version numbers follow the desktop (`package.json`).

## 9. Phase 2 (separate spec, later)

- AI on mobile and desktop through the owner's key, paid: the sync Worker gets accounts, a Claude
  proxy and subscription checks (RevenueCat on mobile; a web checkout for desktop).
- Share-to-Flow, widget, Progress, Weekly review, Month view on mobile.

## 10. Testing

- Unit: AutomergeFileStore against the same FileStore contract tests as MemoryFileStore.
- jsdom: mobile screens (tabs, capture sheet, card menu actions, project picker on mobile).
- Playwright with phone emulation (iPhone 13, Pixel 7) on the mobile Vite entry: capture, tick a
  step, move a task with the menu, a swipe scrolls without moving cards,
  sync with a desktop instance through a local `wrangler dev` server.
- Manual on real devices before each store release.

## 11. Owner actions needed

- Apple Developer Program and Google Play Console accounts.
- For iOS builds: GitHub Actions macOS runner secrets (certificate, provisioning, App Store
  Connect API key).

## 12. Decisions after the builder review (designer's calls, owner to check)

1. **Phone-only users are real** (people without the desktop app). Mobile 1.0 therefore adds a
   small Projects screen (from Settings): create, rename, pause/resume, archive; delete uses the
   desktop's `DeleteDialog` pattern. No export in 1.0: the data lives on the phone and on the sync
   server; export comes with the desktop app or later.
2. **No drag and drop in 1.0** (see §6): moves through the "⋯" menu only; order is per device.
3. **Stop syncing on a phone** keeps the local documents (the phone has no folder, so forgetting
   them would delete everything); "New code" from another device → enter the new code, it merges
   (sync spec §13.4). Removing all Flow data from the phone is done by uninstalling the app.
4. **A merged document that fails to parse** shows its last good version from a per-path cache of
   the last text that parsed (sync spec §13.5).
5. **Storage** is native files via Capacitor Filesystem, not WebView IndexedDB (§4).

## 13. Store identity (owner's answers, 2026-12-06)

- Store name: **Flow Planner** (App Store and Google Play); the app's in-app name stays "Flow".
- Developer accounts: personal (the owner's own name as the seller/developer).
- Main market: the United States; English UI as today.
- App / bundle id: `com.flowplanner.app` (owner's choice; Google Play shows no app with this id
  on 2026-12-06; final check happens when it is registered in Play Console and Apple Developer;
  reverse-DNS ids do not require owning the domain;
  it can never change after the first release). The App Store showed no clashing "Flow Planner".
- Privacy policy: written as part of this project (`docs/privacy-policy.md`, plain English, US
  audience; covers what sync sends to the Cloudflare server (no statement about ads or selling
  data: the owner may add advertising later, and the policy must then be updated before that ships),
  no analytics, how to delete data) and served by the sync Worker at `/privacy` (the GitHub repo is
  private, so GitHub Pages is not used). Store "App Privacy" / "Data safety" answers follow it.
