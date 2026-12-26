// Phone smoke test. Starts nothing itself: run `npm run mobile:dev` (port 1421) first, then
// `node scripts/smoke-mobile.mjs`: an iPhone 13, a Pixel 7 and a 320x640 screen, each on the dev-only
// example data (`?seed=1`, no server). Writes docs/screenshot-mobile-today.png and
// docs/screenshot-mobile-calendar.png (from the iPhone 13 run).
// `node scripts/smoke-mobile.mjs --sync` pairs a phone with the desktop instead; it also needs
// `npm run dev` (1420) and `cd server && npx wrangler dev --local` (8787).
// Every run is Chromium: "iPhone 13" is its screen size, pixel ratio, touch and user agent, not
// WebKit. Nothing here replaces a try on a real phone (keyboard, safe areas, back, scanner).
// Swipes are real touches sent through CDP (Playwright's own touchscreen can only tap).
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright')

const mobileUrl = process.env.FLOW_MOBILE_URL ?? 'http://localhost:1421/mobile.html'
const desktopUrl = process.env.FLOW_URL ?? 'http://localhost:1420'
const WAIT = 15_000
/** A pairing code is a secret; Playwright's errors quote what was typed. */
const masked = (msg) => String(msg).replace(/flow1\.\S+/g, 'flow1.…')
const ok = (msg) => console.log(masked(`ok: ${msg}`))
/** The first failed check ends the run. */
const check = (cond, msg) => { if (!cond) throw new Error(msg) }

const SMALL = { viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
const PHONES = [['iPhone 13', devices['iPhone 13']], ['Pixel 7', devices['Pixel 7']], ['320x640', SMALL]]
const TABS = ['Today', 'Board', 'Calendar', 'Parking']
/** 120 characters, with one word wider than a small screen. */
const long = (start) => `${start} with a very long name and ${'unbreakable'.repeat(5)} `.padEnd(119, 'and more words ') + '.'
const TIME_TEXT = /\d{1,2}:\d{2}/

/** Console and page errors of a page. `expected(text)`: one that the test causes itself. */
function watchErrors(page, expected = () => false) {
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error' && !expected(m.text())) errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(e.message))
  return (who) => check(errors.length === 0, `${who}: console errors: ${errors.join(' | ')}`)
}

const tabBar = (page) => page.getByRole('navigation', { name: 'Tabs' })
const goTab = async (page, name) => {
  await tabBar(page).getByRole('button', { name, exact: true }).tap()
  await page.locator('.m-tab[aria-current]', { hasText: name }).waitFor()
}
const card = (page, title) => page.locator('li.m-card').filter({ has: page.getByText(title, { exact: true }) })
const titles = (page) => page.locator('.m-card-title').allInnerTexts()

/** Capture `text` with "+": into the Parking lot, or as a task in the project titled `project`. */
async function capture(page, text, project) {
  await tabBar(page).getByRole('button', { name: 'Capture', exact: true }).tap()
  const sheet = page.getByRole('dialog', { name: 'Capture' })
  await sheet.getByRole('textbox', { name: 'Capture a thought' }).fill(text)
  if (project) {
    await sheet.getByRole('combobox', { name: 'Project' }).selectOption({ label: project })
    await sheet.getByRole('button', { name: `Add as task in ${project}`, exact: true }).tap()
  } else {
    await sheet.getByRole('button', { name: 'Save to Parking lot' }).tap()
  }
  await sheet.waitFor({ state: 'detached' })
}

/**
 * One finger from `from` to `to` ({x, y} in CSS pixels), at the speed of a real swipe. Waits for the
 * scroll to run out: until then (about 0.2 s) Chromium itself makes no click out of a tap.
 */
async function swipe(cdp, from, to, steps = 12) {
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await send('touchStart', [from])
  for (let i = 1; i <= steps; i++) {
    await send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }])
    await new Promise((r) => setTimeout(r, 16))
  }
  await send('touchEnd', [])
  await new Promise((r) => setTimeout(r, 400))
}

/** What must hold on every screen it is called for: nothing wider than the screen, every control at least 44x44. */
async function checkScreen(page, where) {
  const found = await page.evaluate(() => {
    const wide = [document.documentElement, ...document.querySelectorAll('.m-scroll, .m-sheet-body, .modal')]
      .filter((el) => el.scrollWidth > el.clientWidth).map((el) => `${el.className || 'page'} ${el.scrollWidth} > ${el.clientWidth}`)
    if (document.documentElement.scrollWidth > innerWidth) wide.push(`page ${document.documentElement.scrollWidth} > ${innerWidth}`)
    const controls = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=option]')]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
    const small = controls.flatMap((el) => {
      // A checkbox is ticked by a tap anywhere on its label.
      const target = el.matches('[type=checkbox], [type=radio]') ? el.closest('label') ?? el : el
      const { width, height } = target.getBoundingClientRect()
      return width >= 43.99 && height >= 43.99 ? [] : [`${el.getAttribute('aria-label') ?? el.textContent} ${width}x${height}`]
    })
    return { wide, small, count: controls.length }
  })
  check(found.wide.length === 0, `${where}: scrolls sideways (${found.wide.join(', ')})`)
  check(found.count > 0, `${where}: no controls found`)
  check(found.small.length === 0, `${where}: smaller than 44x44: ${found.small.join(', ')}`)
}

/** The element is on the screen and a tap on its middle reaches it (or what is in it). */
const reachable = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect()
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && el.contains(hit)
})

/** Every sheet and dialog, with the long names in it; each is left without a change. */
async function checkSheets(page, name, project, task) {
  const sheet = page.getByRole('dialog')
  const close = async () => {
    await sheet.getByRole('button', { name: 'Close' }).tap()
    await sheet.waitFor({ state: 'detached' })
  }
  await goTab(page, 'Today')
  for (const [action, title] of [['Schedule…', 'Schedule'], ['Edit', 'Edit']]) {
    await page.getByRole('button', { name: `More actions for ${task}` }).tap()
    await sheet.getByRole('button', { name: action, exact: true }).tap()
    await page.getByRole('dialog', { name: title, exact: true }).waitFor()
    await checkScreen(page, `${name}, ${title}`)
    await close()
  }
  await goTab(page, 'Calendar')
  await page.getByRole('button', { name: 'Add item' }).first().tap()
  await page.getByRole('dialog', { name: 'Add item' }).waitFor()
  await checkScreen(page, `${name}, Add item`)
  await close()

  await tabBar(page).getByRole('button', { name: 'Capture', exact: true }).tap()
  await sheet.getByRole('combobox', { name: 'Project' }).selectOption({ label: project })
  await sheet.getByRole('button', { name: `Add as task in ${project}`, exact: true }).waitFor()
  await checkScreen(page, `${name}, Capture with the long project`)
  await close()

  await goTab(page, 'Parking')
  await page.locator('.m-parked', { hasText: long('Thought') }).getByRole('button', { name: 'Move to project…' }).tap()
  await sheet.getByRole('option', { name: project }).waitFor()
  await checkScreen(page, `${name}, project picker`)
  await sheet.getByRole('radio', { name: 'Done' }).check({ force: true })
  await sheet.getByRole('option', { name: 'No project' }).waitFor()
  await checkScreen(page, `${name}, project picker for Done`)
  await sheet.getByRole('option', { name: '+ New project' }).tap()
  await sheet.getByRole('textbox', { name: 'New project name' }).waitFor()
  await checkScreen(page, `${name}, project picker with a new name`)
  await close()

  await goTab(page, 'Today')
  await page.getByRole('button', { name: 'Settings', exact: true }).tap()
  await page.getByRole('button', { name: 'Projects', exact: true }).tap()
  const menu = page.getByRole('button', { name: `Project menu for ${project}` })
  await menu.tap()
  await sheet.waitFor()
  await checkScreen(page, `${name}, project menu`)
  await sheet.getByRole('button', { name: 'Rename' }).tap()
  await page.getByRole('textbox', { name: `New name for ${project}` }).waitFor()
  await checkScreen(page, `${name}, project rename`)
  await menu.tap()
  await sheet.getByRole('button', { name: 'Delete' }).tap()
  const dialog = page.getByRole('alertdialog', { name: 'Delete project?' })
  await dialog.waitFor()
  await checkScreen(page, `${name}, delete dialog`)
  await page.waitForTimeout(450) // the dialog drops taps for 400 ms after the menu's Delete
  await dialog.getByRole('button', { name: 'Cancel' }).tap()
  await dialog.waitFor({ state: 'detached' })
  await page.locator('.m-project-title', { hasText: project }).waitFor()
}

async function phoneRun(browser, name, device, shots) {
  const context = await browser.newContext({ ...device, colorScheme: 'light' })
  context.setDefaultTimeout(WAIT)
  const page = await context.newPage()
  const noErrors = watchErrors(page)
  const cdp = await context.newCDPSession(page)
  const said = (msg) => ok(`${name}: ${msg}`)
  await page.goto(`${mobileUrl}?seed=1`)
  await card(page, 'Build the week view').waitFor({ timeout: WAIT })

  if (shots) {
    const shot = (file) => page.screenshot({ path: new URL(`../docs/${file}`, import.meta.url).pathname })
    await shot('screenshot-mobile-today.png')
    await goTab(page, 'Calendar')
    await page.getByRole('radio', { name: 'Week' }).tap()
    await page.getByText('Lunch with Sam', { exact: true }).waitFor()
    await shot('screenshot-mobile-calendar.png')
    await page.getByRole('radio', { name: 'Day' }).tap()
    await goTab(page, 'Today')
  }

  // --- A captured thought is in Parking ---
  await capture(page, 'Smoke thought')
  await goTab(page, 'Parking')
  await page.getByText('Smoke thought', { exact: true }).waitFor()
  said('a captured thought is listed in Parking')

  // --- A ticked step changes the pill ---
  await goTab(page, 'Today')
  const week = card(page, 'Build the week view')
  await week.getByRole('img', { name: '2 of 4 steps done' }).waitFor()
  await week.locator('.m-step', { hasText: 'Unscheduled tray' }).tap()
  await week.getByRole('img', { name: '3 of 4 steps done' }).waitFor()
  check((await week.locator('.m-pill').innerText()) === '3/4', `${name}: pill text`)
  said('a ticked step changes the pill 2/4 -> 3/4')

  // --- "⋯" → Move to Tomorrow ---
  await page.getByRole('button', { name: 'More actions for Build the week view' }).tap()
  const menu = page.getByRole('dialog', { name: 'Build the week view' })
  await menu.waitFor()
  await checkScreen(page, `${name}, card menu`)
  await menu.getByRole('button', { name: 'Move to Tomorrow' }).tap()
  await week.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Tomorrow', exact: true }).tap()
  await week.waitFor()
  said('"⋯" → Move to Tomorrow: the card leaves Today and is under Tomorrow')

  // --- A project and a task with 120-character names ---
  const project = long('Project')
  const task = long('Task')
  await page.getByRole('button', { name: 'Settings', exact: true }).tap()
  await checkScreen(page, `${name}, Settings`)
  await page.getByRole('button', { name: 'Show code' }).tap()
  await page.getByRole('img', { name: 'Pairing code as a QR code' }).waitFor()
  await checkScreen(page, `${name}, Settings with the code`)
  await page.getByRole('button', { name: 'Projects', exact: true }).tap()
  const field = page.getByRole('textbox', { name: 'New project' })
  await field.fill(project)
  await field.press('Enter')
  await page.locator('.m-project-title', { hasText: project }).waitFor()
  await checkScreen(page, `${name}, Projects`)
  await page.getByRole('button', { name: 'Back' }).tap()
  await page.getByRole('button', { name: 'Issue log', exact: true }).tap()
  await page.getByText('No problems recorded.').waitFor()
  await checkScreen(page, `${name}, Issue log`)
  await capture(page, task, project)
  await goTab(page, 'Board')
  await card(page, task).waitFor()
  await page.getByRole('button', { name: `More actions for ${task}` }).tap()
  await page.getByRole('dialog', { name: task }).waitFor()
  await checkScreen(page, `${name}, card menu with the long title`)
  await page.getByRole('dialog', { name: task }).getByRole('button', { name: 'Move to Today' }).tap()
  await goTab(page, 'Today')
  await card(page, task).waitFor()
  // The same names in Calendar and Parking: the task is on today's list, a long thought is parked.
  await capture(page, long('Thought'))
  for (const tab of TABS) {
    await goTab(page, tab)
    await page.getByText(tab === 'Parking' ? long('Thought') : tab === 'Board' ? project : task, { exact: true }).first().waitFor()
    await checkScreen(page, `${name}, ${tab}`)
  }
  await checkSheets(page, name, project, task)
  said('no sideways scroll and every control at least 44x44 on all tabs, Settings and its screens, and every sheet and dialog, with 120-character names')

  // --- Calendar: no time text, the times are in the accessible names ---
  await goTab(page, 'Calendar')
  for (const view of ['Day', 'Week']) {
    await page.getByRole('radio', { name: view }).tap()
    await page.locator('.m-agenda [aria-label*=":"]').first().waitFor() // timed entries are shown
    const text = await page.locator('.m-app').innerText()
    check(text.includes('Lunch with Sam'), `${name}: the ${view} view does not show today's item`)
    check(!TIME_TEXT.test(text), `${name}: time text in the ${view} view: ${TIME_TEXT.exec(text)?.[0]}`)
    await checkScreen(page, `${name}, Calendar ${view}`)
  }
  said('no time text in Calendar, Day and Week')

  // --- Board: a vertical swipe scrolls and moves no card, a horizontal one changes the column ---
  for (let i = 1; i <= 10; i++) await capture(page, `Filler task ${i}`, 'Garden shed')
  await goTab(page, 'Board')
  const segment = (title) => page.getByRole('radio', { name: title, exact: true })
  const columns = async () => {
    const all = {}
    for (const title of ['Today', 'Tomorrow', 'To do']) {
      await segment(title).tap()
      all[title] = await titles(page)
    }
    return JSON.stringify(all)
  }
  const before = await columns()
  check(/Filler task 10/.test(before), `${name}: the added tasks are not in To do`)
  const list = page.locator('.m-scroll')
  const top = () => list.evaluate((el) => el.scrollTop)
  check((await top()) === 0, `${name}: the Board list is not at its top`)
  const box = await list.boundingBox()
  const x = box.x + box.width / 2
  await swipe(cdp, { x, y: box.y + box.height * 0.85 }, { x: x + 8, y: box.y + box.height * 0.35 })
  const scrolled = await top()
  check(scrolled > 0, `${name}: a vertical swipe did not scroll the Board`)
  check(await segment('To do').isChecked(), `${name}: a vertical swipe changed the column`)
  check((await columns()) === before, `${name}: a vertical swipe moved a card`)
  said(`a vertical swipe scrolls the Board (${Math.round(scrolled)}px) and moves no card`)

  const across = async (from, to, column, start = '.m-card-title') => {
    const at = await page.locator(start).first().boundingBox()
    const y = at.y + Math.min(at.height / 2, 60)
    await swipe(cdp, { x: box.x + box.width * from, y }, { x: box.x + box.width * to, y: y + 5 })
    await page.waitForFunction((t) => document.querySelector('.m-segments [aria-checked=true]')?.textContent === t, column, { timeout: 3000 })
      .catch(() => { throw new Error(`${name}: a horizontal swipe did not change the column to ${column}`) })
  }
  await across(0.8, 0.2, 'Today')
  await across(0.2, 0.8, 'To do')
  // The same from an empty "Add step": no field gets the focus, so no keyboard; a tap still does that.
  const addStep = '.m-board-cols .m-add-step'
  const focusedField = () => page.evaluate(() => document.activeElement?.matches('input:not([type=checkbox])') ?? false)
  await across(0.6, 0.15, 'Today', addStep)
  check(!(await focusedField()), `${name}: a swipe from "Add step" focused a field`)
  await across(0.2, 0.7, 'To do', addStep)
  check(!(await focusedField()), `${name}: a swipe back from "Add step" focused a field`)
  await page.locator(addStep).first().tap()
  check(await focusedField(), `${name}: a tap on "Add step" does not focus it`)
  await page.locator(addStep).first().blur()
  check((await page.getByRole('dialog').count()) === 0, `${name}: a horizontal swipe opened something`)
  check((await columns()) === before, `${name}: a horizontal swipe moved a card`)
  said('a horizontal swipe changes the column (To do -> Today -> To do), also from an empty "Add step", and moves no card')

  // --- The tab bar and the focused field, also when the on-screen keyboard takes half the screen ---
  await goTab(page, 'Today')
  for (const label of [...TABS, 'Capture']) {
    check(await reachable(tabBar(page).getByRole('button', { name: label, exact: true })), `${name}: tab "${label}" cannot be tapped`)
  }
  const step = card(page, task).getByRole('textbox', { name: 'Add step' })
  await step.tap()
  await step.pressSequentially('Typed step')
  check(await reachable(step), `${name}: the focused step field is covered`)
  await step.press('Enter')
  await card(page, task).getByText('Typed step', { exact: true }).waitFor()
  await tabBar(page).getByRole('button', { name: 'Capture', exact: true }).tap()
  const thought = page.getByRole('textbox', { name: 'Capture a thought' })
  await page.setViewportSize({ width: device.viewport.width, height: Math.round(device.viewport.height * 0.55) })
  await page.keyboard.type('Typed above the keyboard')
  check((await thought.inputValue()) === 'Typed above the keyboard', `${name}: "+" does not focus the field`)
  check(await reachable(thought), `${name}: the capture field is covered with a keyboard open`)
  check(await reachable(page.getByRole('button', { name: 'Save to Parking lot' })), `${name}: Save is covered with a keyboard open`)
  await checkScreen(page, `${name}, Capture`)
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.setViewportSize(device.viewport)
  said('the tab bar, a focused step field and Capture can be reached and typed in')

  noErrors(name)
  await context.close()
}

async function syncRun(browser) {
  const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const phoneCtx = await browser.newContext({ ...devices['iPhone 13'] })
  for (const c of [deskCtx, phoneCtx]) c.setDefaultTimeout(WAIT)
  // As in smoke-sync.mjs: `setOffline` leaves an open WebSocket open, so the phone's go through a route.
  let offline = false
  const sockets = new Set()
  await phoneCtx.routeWebSocket(/:8787\//, (ws) => {
    if (offline) return void ws.close()
    ws.connectToServer()
    sockets.add(ws)
    ws.onClose(() => sockets.delete(ws))
  })
  const desk = await deskCtx.newPage()
  const phone = await phoneCtx.newPage()
  const deskErrors = watchErrors(desk)
  const phoneErrors = watchErrors(phone, (text) => offline && /WebSocket|ERR_INTERNET_DISCONNECTED/.test(text))
  await Promise.all([desk.goto(desktopUrl), phone.goto(mobileUrl)])
  const lot = desk.getByRole('region', { name: 'Parking lot', exact: true })
  await lot.waitFor({ timeout: WAIT })

  // --- Desktop: Start syncing → the code ---
  await desk.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = desk.getByRole('region', { name: 'Settings' })
  await settings.getByRole('button', { name: 'Start syncing' }).click({ timeout: WAIT })
  await settings.locator('.settings-sync-status').filter({ hasText: /^Synced$/ }).waitFor({ timeout: WAIT })
  await settings.getByRole('button', { name: 'Show code' }).click()
  const code = (await settings.locator('.settings-sync-text').innerText()).trim()
  await desk.getByRole('button', { name: 'Board', exact: true }).click()
  ok('desktop: Start syncing → "Synced" and a code')

  // --- Phone: the welcome screen → Enter code → Join → the desktop's data ---
  await phone.getByRole('heading', { name: 'Flow syncs with your computer.' }).waitFor({ timeout: WAIT })
  await phone.getByRole('button', { name: 'Enter code' }).tap()
  await phone.getByRole('textbox', { name: 'Pairing code' }).fill(code)
  await checkScreen(phone, 'phone, welcome with the code field')
  await phone.getByRole('button', { name: 'Join', exact: true }).tap()
  const week = card(phone, 'Build the week view')
  await week.waitFor({ timeout: WAIT })
  await goTab(phone, 'Board')
  await phone.getByRole('button', { name: 'Garden shed', exact: true }).waitFor()
  ok("phone: Enter code → Join → the desktop's projects are there")

  // --- Phone capture → desktop; desktop tick → phone ---
  await capture(phone, 'Sync thought from the phone')
  await lot.getByText('Sync thought from the phone', { exact: true }).waitFor({ timeout: 10_000 })
  ok('a thought captured on the phone is in the desktop Parking lot')
  await goTab(phone, 'Today')
  await week.getByRole('img', { name: '2 of 4 steps done' }).waitFor()
  await desk.getByRole('checkbox', { name: 'Unscheduled tray', exact: true }).check()
  await week.getByRole('img', { name: '3 of 4 steps done' }).waitFor({ timeout: 10_000 })
  ok('a step ticked on the desktop changes the pill on the phone')

  // --- Phone offline: edits on both, then online again → both on both ---
  offline = true
  await phoneCtx.setOffline(true)
  for (const ws of sockets) await ws.close()
  await phone.getByRole('button', { name: 'Settings', exact: true }).tap()
  await phone.getByText('Offline — changes will sync later', { exact: true }).waitFor({ timeout: WAIT })
  await capture(phone, 'Made on the phone while offline')
  await lot.getByRole('button', { name: 'Add to Parking lot' }).click()
  const add = lot.getByRole('textbox', { name: 'Capture a thought' })
  await add.fill('Made on the desktop meanwhile')
  await add.press('Enter')
  await phone.waitForTimeout(2000)
  await goTab(phone, 'Parking')
  check((await lot.getByText('Made on the phone while offline', { exact: true }).count()) === 0, 'the desktop already has the offline edit')
  check((await phone.getByText('Made on the desktop meanwhile', { exact: true }).count()) === 0, 'the offline phone already has the desktop edit')
  await phoneCtx.setOffline(false)
  offline = false
  await lot.getByText('Made on the phone while offline', { exact: true }).waitFor({ timeout: WAIT })
  await phone.getByText('Made on the desktop meanwhile', { exact: true }).waitFor({ timeout: WAIT })
  await phone.getByText('Made on the phone while offline', { exact: true }).waitFor()
  ok('edits made while the phone was offline are on both after it reconnects')
  await goTab(phone, 'Today')
  await phone.getByRole('button', { name: 'Settings', exact: true }).tap()
  await phone.getByText('Synced', { exact: true }).waitFor({ timeout: WAIT })
  ok('phone: "Synced" again')

  deskErrors('desktop')
  phoneErrors('phone')
}

const browser = await chromium.launch()
try {
  if (process.argv.includes('--sync')) {
    await syncRun(browser)
    console.log('mobile sync smoke ok')
  } else {
    for (const [i, [name, device]] of PHONES.entries()) await phoneRun(browser, name, device, i === 0)
    console.log(`mobile smoke ok (${PHONES.length} devices)`)
  }
} catch (e) {
  console.error(masked(`SMOKE-MOBILE FAIL: ${e instanceof Error ? e.message : e}`))
  process.exitCode = 1
} finally {
  await browser.close()
}
