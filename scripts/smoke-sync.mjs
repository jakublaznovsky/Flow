// Real-browser smoke test for sync between two devices. Starts nothing itself: run `npm run dev`
// (port 1420) and `cd server && npx wrangler dev --local` (port 8787) first, then
// `node scripts/smoke-sync.mjs`. Two browser contexts are two devices (each its own in-memory
// folder): A starts syncing and shows its code, B joins with it (its own data is moved aside),
// a Parking lot item added on A appears on B, a step ticked on B appears on A, and edits made on
// both while B is offline reach both once B is back online.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const url = process.env.FLOW_URL ?? 'http://localhost:1420'
const fail = (msg) => { console.error(`SMOKE-SYNC FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`ok: ${msg}`)
const VIEWPORT = { width: 1280, height: 800 }
const WAIT = 15_000

/** Open Settings and wait for its (lazy) Sync section. */
async function settings(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const region = page.getByRole('region', { name: 'Settings' })
  await region.locator('.settings-sync').waitFor({ timeout: WAIT })
  return region
}
const status = (region) => region.locator('.settings-sync-status')
const board = (page) => page.getByRole('button', { name: 'Board', exact: true }).click()
const col = (page, name) => page.getByRole('region', { name, exact: true })

/** Add a Parking lot item from the board. */
async function capture(page, text) {
  await board(page)
  const lot = col(page, 'Parking lot')
  await lot.getByRole('button', { name: 'Add to Parking lot' }).click()
  await lot.getByRole('textbox', { name: 'Capture a thought' }).fill(text)
  await lot.getByRole('textbox', { name: 'Capture a thought' }).press('Enter')
  await lot.getByText(text, { exact: true }).waitFor({ timeout: 3000 })
}

const browser = await chromium.launch()
try {
  const ctxA = await browser.newContext({ viewport: VIEWPORT })
  const ctxB = await browser.newContext({ viewport: VIEWPORT })
  // `setOffline` does not close a WebSocket that is already open, so B's sync sockets go through a
  // route: taking B offline also closes them, and refuses new ones until B is back online.
  let bOffline = false
  const bSockets = new Set()
  await ctxB.routeWebSocket(/:8787\//, (ws) => {
    if (bOffline) return void ws.close()
    ws.connectToServer()
    bSockets.add(ws)
    ws.onClose(() => bSockets.delete(ws))
  })
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  await Promise.all([a.goto(url), b.goto(url)])
  for (const p of [a, b]) await col(p, 'Parking lot').waitFor({ timeout: WAIT })

  // --- A: Start syncing, then read the code ---
  const sa = await settings(a)
  await sa.getByRole('button', { name: 'Start syncing' }).click()
  await status(sa).filter({ hasText: /^Synced$/ }).waitFor({ timeout: WAIT })
  ok('A: Start syncing → "Synced"')
  await sa.getByRole('button', { name: 'Show code' }).click()
  const code = (await sa.locator('.settings-sync-text').innerText()).trim()
  if (!/^flow1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/.test(code)) fail(`code looks wrong: ${code.slice(0, 7)}…`)
  else ok('A: Show code shows a flow1 pairing code')
  await sa.getByRole('img', { name: 'Pairing code as a QR code' }).waitFor({ timeout: WAIT })
  ok('A: the code is also shown as a QR code')

  // --- B: Join with the code (its seeded folder has data: the move-aside dialog asks first) ---
  const sb = await settings(b)
  await sb.getByRole('button', { name: 'Join with a code' }).click()
  await sb.getByLabel('Pairing code').fill(code)
  await sb.getByRole('button', { name: 'Join', exact: true }).click()
  const dialog = b.getByRole('alertdialog')
  await dialog.waitFor({ timeout: WAIT })
  const dialogText = await dialog.innerText()
  if (!/before-sync-\d{4}-\d{2}-\d{2}/.test(dialogText)) fail(`join dialog does not name its folder: ${dialogText}`)
  await dialog.getByRole('button', { name: 'Join', exact: true }).click()
  await status(sb).filter({ hasText: /^Synced$/ }).waitFor({ timeout: WAIT })
  ok('B: Join (folder moved aside after the dialog) → "Synced"')

  // --- A adds a Parking lot item → it appears on B ---
  await capture(a, 'Sync smoke from A')
  await board(b)
  await col(b, 'Parking lot').getByText('Sync smoke from A', { exact: true }).waitFor({ timeout: WAIT })
  ok('a Parking lot item added on A appears on B')

  // --- B ticks a step → it appears on A ---
  const step = 'Unscheduled tray'
  const boxB = b.getByRole('checkbox', { name: step, exact: true })
  const boxA = a.getByRole('checkbox', { name: step, exact: true })
  await board(a)
  if (await boxA.isChecked()) fail(`"${step}" already ticked on A`)
  await boxB.check()
  await a.waitForFunction((name) => [...document.querySelectorAll('input[type=checkbox]')].some((el) => el.getAttribute('aria-label') === name && el.checked), step, { timeout: WAIT })
  ok(`step "${step}" ticked on B appears ticked on A`)

  // --- B offline: edits on both, then back online → both edits on both ---
  bOffline = true
  await ctxB.setOffline(true)
  for (const ws of bSockets) await ws.close()
  const sb2 = await settings(b)
  await status(sb2).filter({ hasText: /^Offline — changes will sync later$/ }).waitFor({ timeout: WAIT })
  ok('B offline → "Offline — changes will sync later"')
  await capture(a, 'Made on A while B is offline')
  await capture(b, 'Made on B while offline')
  await b.waitForTimeout(1500)
  if (await col(b, 'Parking lot').getByText('Made on A while B is offline', { exact: true }).count()) fail('B (offline) already shows A\'s edit')
  if (await col(a, 'Parking lot').getByText('Made on B while offline', { exact: true }).count()) fail('A already shows offline B\'s edit')
  bOffline = false
  await ctxB.setOffline(false)
  for (const [p, name] of [[a, 'A'], [b, 'B']]) {
    for (const text of ['Made on A while B is offline', 'Made on B while offline', 'Sync smoke from A']) {
      await col(p, 'Parking lot').getByText(text, { exact: true }).waitFor({ timeout: WAIT })
    }
    ok(`${name} shows both offline edits after B is back online`)
  }
  const sb3 = await settings(b)
  await status(sb3).filter({ hasText: /^Synced$/ }).waitFor({ timeout: WAIT })
  ok('B back online → "Synced"')
  await ctxA.close()
  await ctxB.close()
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
} finally {
  await browser.close()
}
if (!process.exitCode) console.log('SMOKE-SYNC OK')
