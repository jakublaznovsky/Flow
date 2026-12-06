// Real-browser smoke test: run `npm run dev` first, then `node scripts/smoke.mjs`.
// Uses Playwright (installed globally); drives real pointer drag-and-drop.
// Writes docs/screenshot.png, screenshot-dark.png, screenshot-progress.png, screenshot-week.png,
// screenshot-month.png.
// Calendar (Week): strip drops (no time), past-day drop = done, items by click/drag, resize, move,
// strip <-> grid; off-screen hint; Day/Week/Month and their arrows; Month drags (cell -> cell,
// cell <-> drawer, an item to another week); week number; edge-drag paging to next week's Monday.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const url = process.env.FLOW_URL ?? 'http://localhost:1420'
const shot = (page, name) => page.screenshot({ path: new URL(`../docs/${name}`, import.meta.url).pathname })
const fail = (msg) => { console.error(`SMOKE FAIL: ${msg}`); process.exitCode = 1 }
const VIEWPORT = { width: 1280, height: 800 }

/** Where a board card is picked up: its title row (its checklist keeps its own clicks). */
const grip = async (el) => ((await el.locator('.card-head').count()) ? el.locator('.card-head').first() : el)

/** Real pointer drag from the centre of one element (a card: its title row) to the centre of another. */
async function drag(page, from, to) {
  const a = await (await grip(from)).boundingBox()
  const b = await to.boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 })
  await page.mouse.up()
}

/** Shortcuts only fire when no text field has focus. */
async function key(page, k) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press(k)
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'light' })
  // FLOW_NOW (e.g. 2026-12-10T10:00) pins the page's clock, to run the day-dependent Calendar steps.
  if (process.env.FLOW_NOW) await page.clock.setFixedTime(new Date(process.env.FLOW_NOW))
  await page.goto(url)
  const col = (name) => page.getByRole('region', { name, exact: true })

  const doneBar = col('Done')
  const doneToggle = doneBar.getByRole('button', { name: /^Done today \(\d+\)$/ })
  const doneCount = async () => Number(/\((\d+)\)/.exec(await doneToggle.innerText())?.[1])

  // --- Board: Parking lot | To do | Today | Tomorrow, and the Done bar underneath ---
  for (const name of ['Parking lot', 'To do', 'Today', 'Tomorrow']) {
    await col(name).getByRole('heading', { name }).waitFor({ timeout: 5000 })
  }
  await doneToggle.waitFor({ timeout: 5000 })
  // Four columns fit 1280x800 next to the sidebar (no horizontal page scroll); the Done bar spans
  // their width below them and the whole board fits the window height.
  {
    const { scroll, names, widths, bar, columnsBottom, vscroll } = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect()
      const bar = document.querySelector('.done-bar')
      const cols = [...document.querySelectorAll('.column')]
      return {
        scroll: document.documentElement.scrollWidth - window.innerWidth,
        vscroll: document.documentElement.scrollHeight - window.innerHeight,
        names: cols.map((c) => c.querySelector('h2')?.textContent),
        widths: cols.map((c) => Math.round(r(c).width)),
        bar: bar && { top: r(bar).top, bottom: r(bar).bottom, left: r(bar).left, right: r(bar).right },
        columnsBottom: Math.max(...cols.map((c) => r(c).bottom)),
        columnsLeft: Math.min(...cols.map((c) => r(c).left)),
      }
    })
    if (names.join() !== 'Parking lot,To do,Today,Tomorrow') fail(`column order: ${names.join(', ')}`)
    else if (scroll > 0 || vscroll > 0) fail(`board scrolls (${scroll}px across, ${vscroll}px down)`)
    else if (widths.some((w) => w < 220)) fail(`columns too narrow: ${widths.join(', ')}`)
    else if (!bar || bar.top < columnsBottom || bar.bottom > 800) fail('Done bar is not below the columns, inside the window')
    else console.log(`ok: four columns (${widths.join(', ')} px) and the Done bar below them, no page scroll`)
  }
  // --- Card: the checklist is always visible (no chevron, no "Next:" line) ---
  {
    const c = col('Today').locator('li.card', { hasText: 'Build the week view' })
    const steps = await c.locator('ul.steps > li').count()
    const toggles = await c.locator('[aria-expanded]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
    const next = await c.getByText(/^Next:/).count()
    if (steps < 2) fail(`checklist not visible on the card (${steps} steps)`)
    else if (toggles.some((t) => !t?.startsWith('Plan '))) fail(`card has a toggle besides the plan menu: ${toggles.join(', ')}`)
    else if (next) fail('card still shows a "Next:" line')
    else if (!(await c.getByRole('textbox', { name: 'Add step' }).isVisible())) fail('Add step input not visible')
    else console.log(`ok: card shows its ${steps} steps and Add step, with no chevron`)
  }
  // --- Checklist: drag the first step's handle below the second; the card stays put ---
  {
    const stepCard = col('Today').locator('li.card', { hasText: 'Build the week view' })
    const rows = stepCard.locator('ul.steps > li')
    const order = async () => (await rows.locator('.step-text').allInnerTexts()).map((t) => t.trim())
    const before = await order()
    if (before.length < 2) throw new Error(`expected at least 2 steps, got ${before.length}`)
    const h = await rows.nth(0).locator('.step-grip').boundingBox()
    const r1 = await rows.nth(1).boundingBox()
    const sx = h.x + h.width / 2, sy = h.y + h.height / 2
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(sx, r1.y + r1.height * 0.9, { steps: 12 })
    await page.waitForTimeout(250)
    if (process.env.FLOW_STEP_SHOT) await stepCard.screenshot({ path: process.env.FLOW_STEP_SHOT })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const after = await order()
    const want = [before[1], before[0], ...before.slice(2)]
    if (after.join('|') !== want.join('|')) fail(`step order after drag: ${after.join(', ')} (wanted ${want.join(', ')})`)
    else if (!(await col('Today').locator('li.card', { hasText: 'Build the week view' }).count())) fail('step drag moved the card out of Today')
    else console.log(`ok: step "${before[0]}" dragged below "${before[1]}"; card stayed in Today`)
  }

  const card = col('To do').locator('li.card').first()
  const title = (await card.locator('.card-title').innerText()).trim()
  // Mid-drag: the dragged card must follow the pointer across columns (not be clipped by its column).
  {
    const a = await (await grip(card)).boundingBox()
    const b = await col('Today').locator('ul.cards').boundingBox()
    const sx = a.x + a.width / 2, sy = a.y + a.height / 2
    const mx = (sx + b.x + b.width / 2) / 2, my = (sy + b.y + 40) / 2
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(mx, my, { steps: 8 })
    // Visible = the card's box, cut by every ancestor that clips overflow, still contains the pointer.
    const visible = await page.evaluate(([x, y, t]) => [...document.querySelectorAll('.card')].some((el) => {
      if (!el.textContent?.includes(t)) return false
      let r = el.getBoundingClientRect()
      let l = r.left, top = r.top, rt = r.right, b = r.bottom
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
          const q = p.getBoundingClientRect()
          l = Math.max(l, q.left); top = Math.max(top, q.top); rt = Math.min(rt, q.right); b = Math.min(b, q.bottom)
        }
      }
      return x >= l && x <= rt && y >= top && y <= b
    }), [mx, my, title])
    if (!visible) fail(`mid-drag: dragged card "${title}" is not visible under the pointer`)
    else console.log('ok: dragged card follows the pointer between columns')
    await page.keyboard.press('Escape') // cancel this probe drag
    await page.mouse.up()
    await page.waitForTimeout(300)
  }
  await drag(page, card, col('Today').locator('ul.cards'))
  await col('Today').getByText(title).waitFor({ timeout: 3000 })
  // Screenshot while the dragged card sits in Today, so the board looks lived-in.
  await page.waitForTimeout(800) // let the drop animation settle
  await shot(page, 'screenshot.png')
  await page.getByLabel(`Done: ${title}`).check()
  await col('Done').getByText(title).waitFor({ timeout: 3000 })
  console.log(`ok: "${title}" dragged to Today and completed`)

  // --- Done bar: drop a card on it (open, then collapsed); its checkbox reopens a card ---
  {
    await page.waitForTimeout(100) // dnd-kit ignores clicks for 50 ms after a drag
    // Picked up from the empty space beside a step (not its title): the card itself moves.
    const verbs = col('Today').locator('li.card', { hasText: 'Learn the 50 most common verbs' })
    const row = verbs.locator('ul.steps > li').nth(1)
    const text = await row.locator('.step-text').boundingBox()
    const rb = await row.boundingBox()
    const sx = text.x + text.width + (rb.x + rb.width - 24 - (text.x + text.width)) / 2, sy = rb.y + rb.height / 2
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [sx, sy])
    if (hit && /step-(text|del|grip)/.test(hit)) fail(`expected empty row space at the start point, got .${hit}`)
    const bar = await doneBar.boundingBox()
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2, { steps: 12 })
    await page.mouse.up()
    await doneBar.getByText('Learn the 50 most common verbs').waitFor({ timeout: 3000 })
    console.log('ok: a Today card dragged from the space beside a step and dropped on the open Done bar is done')
    const before = await doneCount()
    await page.waitForTimeout(100)
    await doneToggle.click()
    if ((await doneToggle.getAttribute('aria-expanded')) !== 'false' || (await doneBar.locator('li.card').count())) fail('Done bar did not collapse')
    const week = col('Today').locator('li.card', { hasText: 'Build the week view' })
    await drag(page, week, doneBar)
    await page.waitForFunction((n) => /\((\d+)\)/.exec(document.querySelector('.done-bar-toggle')?.textContent ?? '')?.[1] === String(n), before + 1, { timeout: 3000 })
    if (await col('Today').getByText('Build the week view', { exact: true }).count()) fail('card dropped on the collapsed Done bar is still in Today')
    else console.log(`ok: dropped on the collapsed Done bar (count ${before} -> ${before + 1})`)
    await page.waitForTimeout(100)
    await doneToggle.click()
    await doneBar.getByLabel('Done: Build the week view').click()
    await col('Today').getByText('Build the week view', { exact: true }).waitFor({ timeout: 3000 })
    console.log('ok: Done bar toggles open again; unticking there reopens the card in Today')
  }

  // --- Parking lot -> Done: the project picker ("Done in which project?") then Done today ---
  {
    await page.waitForTimeout(100)
    const item = col('Parking lot').locator('li.card', { hasText: 'Buy a new notebook' })
    await drag(page, item, doneBar)
    const picker = page.getByRole('listbox', { name: 'Choose a project' })
    await picker.waitFor({ timeout: 3000 })
    if (!(await page.getByText('Done in which project?').isVisible())) fail('picker label for a Done drop is not "Done in which project?"')
    await page.waitForTimeout(100) // dnd-kit ignores clicks for 50 ms after a drag
    await picker.getByRole('option', { name: '+ New project' }).click()
    await page.getByRole('textbox', { name: 'New project name' }).waitFor({ timeout: 3000 })
    if (process.env.FLOW_PICKER_SHOT) await page.locator('.picker-wrap').screenshot({ path: process.env.FLOW_PICKER_SHOT })
    await page.keyboard.press('Escape') // back to the list
    await picker.getByRole('option').first().click()
    await doneBar.getByText('Buy a new notebook').waitFor({ timeout: 3000 })
    if (await col('Parking lot').getByText('Buy a new notebook').count()) fail('item dropped on Done is still in the Parking lot')
    else console.log('ok: a Parking lot item dropped on the Done bar is done today in the chosen project')
  }

  // --- Tomorrow: drag a To do card into Tomorrow ---
  const todoCard = col('To do').locator('li.card').first()
  const tomorrowTitle = (await todoCard.locator('.card-title').innerText()).trim()
  await drag(page, todoCard, col('Tomorrow').locator('ul.cards'))
  await col('Tomorrow').getByText(tomorrowTitle).waitFor({ timeout: 3000 })
  console.log(`ok: "${tomorrowTitle}" dragged into Tomorrow`)

  // --- Plan menu: opens next to the card, fully on screen; Escape closes it ---
  await col('Tomorrow').getByRole('button', { name: `Plan ${tomorrowTitle}` }).click()
  const menu = page.getByRole('menu', { name: `Plan ${tomorrowTitle}` })
  await menu.waitFor({ timeout: 3000 })
  const mb = await menu.boundingBox()
  if (!mb || mb.x < 0 || mb.y < 0 || mb.x + mb.width > VIEWPORT.width || mb.y + mb.height > VIEWPORT.height) fail('plan menu is off screen')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached', timeout: 3000 })
  console.log('ok: plan menu opens on screen and closes with Escape')

  // --- Park it: drag a task onto the Parking lot ---
  const parkCard = col('Tomorrow').locator('li.card', { hasText: tomorrowTitle })
  await drag(page, parkCard, col('Parking lot').locator('ul.cards'))
  await col('Parking lot').getByText(tomorrowTitle).waitFor({ timeout: 3000 })
  if (await col('Tomorrow').getByText(tomorrowTitle).count()) fail(`"${tomorrowTitle}" is still in Tomorrow after parking`)
  console.log(`ok: "${tomorrowTitle}" parked in the Parking lot`)

  // --- Calendar (Week view): drag from Unscheduled to a future day (key w) ---
  await key(page, 'w')
  const week = page.getByRole('region', { name: 'Calendar', exact: true })
  /** A day's untimed strip (header + list): a drop there gives the day without a time. */
  const strip = (day) => day.locator('.week-col-top')
  await week.waitFor({ timeout: 3000 })
  const isSunday = await page.evaluate(() => new Date().getDay() === 0)
  // The day after tomorrow is in next week on Saturday; on Sunday the target is tomorrow (Monday).
  const nextWeek = isSunday || (await page.evaluate(() => new Date().getDay() === 6))
  if (nextWeek) await page.getByRole('button', { name: 'Next week' }).click()
  const target = await page.evaluate((sunday) => {
    const d = new Date()
    d.setDate(d.getDate() + (sunday ? 1 : 2)) // day after tomorrow (Monday of next week when it is Sunday)
    return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' })}`
  }, isSunday)
  const tray = week.getByRole('region', { name: 'Unscheduled' })
  const dayCol = week.getByRole('region', { name: target, exact: true })
  {
    const t = await tray.boundingBox()
    const head = await week.locator('.week-cal').boundingBox()
    if (!(t && head && t.y + t.height <= head.y && t.width >= head.width - 1)) fail('Unscheduled drawer is not a full-width row above the days')
    else console.log('ok: Unscheduled drawer sits above the seven days, full width')
  }
  // A card dragged around inside the drawer (above the grid) never scrolls the grid, also held still.
  {
    const cal = week.locator('.week-cal')
    await cal.evaluate((el) => { el.scrollTop = 200 })
    const c = await tray.locator('li.week-card').first().boundingBox()
    const t = await tray.boundingBox()
    const before = await cal.evaluate((el) => el.scrollTop)
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
    await page.mouse.down()
    for (const [fx, fy] of [[0.5, 0.9], [0.8, 0.95], [0.3, 0.6], [0.6, 0.98]]) {
      await page.mouse.move(t.x + t.width * fx, t.y + t.height * fy, { steps: 6 })
      await page.waitForTimeout(150)
    }
    const during = await cal.evaluate((el) => el.scrollTop)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(150)
    if (during !== before) fail(`dragging inside the drawer scrolled the grid (${before} -> ${during})`)
    else console.log(`ok: dragging a card inside the drawer leaves the grid scroll alone (${before}px)`)
  }
  const weekCard = tray.locator('li.week-card').first()
  const weekTitle = (await weekCard.locator('.week-card-title').innerText()).trim()
  await drag(page, weekCard, strip(dayCol)) // the strip: the day without a time
  await strip(dayCol).getByText(weekTitle).waitFor({ timeout: 3000 })
  // Screenshot from 08:00 down, so the seed's timed tasks and week-only items show.
  await week.locator('.week-cal').evaluate((el) => {
    const grid = el.querySelector('.cal-day')
    const strip = el.querySelector('.week-col-top')
    el.scrollTop += grid.getBoundingClientRect().top + 8 * 48 - strip.getBoundingClientRect().bottom
  })
  await page.waitForTimeout(800)
  await shot(page, 'screenshot-week.png')
  console.log(`ok: "${weekTitle}" scheduled for ${target}${nextWeek ? ' (next week)' : ''}`)
  {
    await page.waitForTimeout(100)
    const toggle = tray.getByRole('button', { name: /^Unscheduled/ })
    await toggle.click()
    const closed = (await toggle.getAttribute('aria-expanded')) === 'false' && (await tray.locator('li.week-card').count()) === 0
    await toggle.click()
    if (!closed || (await toggle.getAttribute('aria-expanded')) !== 'true') fail('Unscheduled drawer does not collapse and reopen')
    else console.log('ok: Unscheduled drawer collapses and reopens')
  }

  // --- Week: a Today item onto a future day, a card onto a past day (done that day) ---
  {
    if (nextWeek) await page.getByRole('button', { name: 'This week', exact: true }).click()
    const label = (n) => page.evaluate((n) => {
      const d = new Date()
      d.setDate(d.getDate() + n)
      return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' })}`
    }, n)
    const todayCol = week.locator('section.week-col[aria-current="date"]')
    if (isSunday) console.log('skip: Today item to a future day (today is Sunday, no later day this week)')
    else {
      const item = todayCol.locator('li.week-in-today').first()
      const itemTitle = (await item.locator('.week-in-today-title').innerText()).trim()
      const future = week.getByRole('region', { name: await label(1), exact: true })
      await drag(page, item, strip(future))
      await future.locator('li.week-card', { hasText: itemTitle }).waitFor({ timeout: 3000 })
      if (await todayCol.locator('li.week-in-today', { hasText: itemTitle }).count()) fail(`"${itemTitle}" is still In Today after the drop`)
      await key(page, 'b')
      await col('Today').getByRole('heading', { name: 'Today' }).waitFor({ timeout: 3000 })
      if (await col('Today').getByText(itemTitle, { exact: true }).count()) fail(`"${itemTitle}" is still in the board's Today`)
      else console.log(`ok: Today item "${itemTitle}" moved to ${await label(1)} and left the board's Today`)
      await key(page, 'w')
      await week.waitFor({ timeout: 3000 })
    }
    const isMonday = await page.evaluate(() => new Date().getDay() === 1)
    if (isMonday) console.log('skip: drop on a past day (today is Monday, no earlier day this week)')
    else {
      const pastName = await label(-1)
      const past = week.getByRole('region', { name: pastName, exact: true })
      // Any To do card or In Today item (the seed's tray may be empty by now).
      const c = week.locator('li.week-card, li.week-in-today').first()
      const t = (await c.locator('.week-card-title, .week-in-today-title').innerText()).trim()
      await drag(page, c, strip(past))
      await past.locator('li.week-done.is-done', { hasText: t }).waitFor({ timeout: 3000 })
      if (await week.locator('li.week-card', { hasText: t }).count()) fail(`"${t}" is still a To do card after the past-day drop`)
      else console.log(`ok: "${t}" dropped on ${pastName} shows as done there`)
    }
  }

  // --- Week calendar: create items (click, drag), resize, move, a task strip -> grid -> strip ---
  {
    const cal = week.locator('.week-cal')
    const cols = week.locator('section.week-col')
    const dateOf = (i) => cols.nth(i).locator('.cal-day').getAttribute('data-grid-date')
    const weekday = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' }) }
    const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
    /** Scrolls the grid so `min` is in view below the sticky strips; the pointer point there in column i. */
    const at = async (i, min, dx = 0.5) => {
      await cal.evaluate((el, [date, min]) => {
        const grid = el.querySelector(`[data-grid-date="${date}"]`)
        const strip = grid.closest('.week-col').querySelector('.week-col-top')
        const y = grid.getBoundingClientRect().top + (min / 60) * 48
        el.scrollTop += y - (strip.getBoundingClientRect().bottom + 120)
      }, [await dateOf(i), min])
      const g = await cols.nth(i).locator('.cal-day').boundingBox()
      return { x: g.x + g.width * dx, y: g.y + (min / 60) * 48 }
    }
    const block = (title) => week.locator('.cal-block').filter({ has: page.locator(`.cal-block-body[aria-label^="${title}, "]`) })
    const label = async (title) => block(title).locator('.cal-block-body').getAttribute('aria-label')
    const expectLabel = async (title, want, what) => {
      await page.waitForFunction(([t, w]) => [...document.querySelectorAll('.cal-block-body')].some((e) => e.getAttribute('aria-label') === `${t}, ${w}`), [title, want], { timeout: 3000 }).catch(() => {})
      const got = await label(title)
      if (got !== `${title}, ${want}`) fail(`${what}: aria-label "${got}", wanted "${title}, ${want}"`)
      else console.log(`ok: ${what} ("${got}")`)
    }
    const typeTitle = async (title) => {
      const input = page.getByRole('textbox', { name: 'New item title' })
      await input.waitFor({ timeout: 3000 })
      await input.fill(title)
      await page.keyboard.press('Enter')
    }
    const [fri, sat] = [await dateOf(4), await dateOf(5)]

    // Click on empty grid: a one-hour item from the 15-minute slot clicked.
    let p = await at(4, 11 * 60 + 10)
    await page.mouse.click(p.x, p.y)
    await typeTitle('Smoke run')
    await expectLabel('Smoke run', `${weekday(fri)} 11:00 to 12:00`, 'item created by a click on Friday')

    // Drag on empty grid: an item spanning the drag.
    p = await at(5, 19 * 60 + 5, 0.3)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x, p.y + 1.33 * 48, { steps: 10 })
    await page.mouse.up()
    await typeTitle('Smoke dinner')
    await expectLabel('Smoke dinner', `${weekday(sat)} 19:00 to 20:30`, 'item created by a drag on Saturday')

    // Resize: bottom edge down 30 minutes, then top edge down 30 minutes.
    const edgeDrag = async (title, edge, dy) => {
      const e = await block(title).locator(`.cal-block-edge.is-${edge}`).boundingBox()
      const x = e.x + e.width / 2, y = e.y + e.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + dy, { steps: 8 })
      await page.mouse.up()
    }
    await at(4, 11 * 60 + 30)
    await edgeDrag('Smoke run', 'bottom', 24)
    await expectLabel('Smoke run', `${weekday(fri)} 11:00 to 12:30`, 'bottom edge stretched by 30 minutes')
    await edgeDrag('Smoke run', 'top', 24)
    await expectLabel('Smoke run', `${weekday(fri)} 11:30 to 12:30`, 'top edge moved down 30 minutes')

    // Move: the body dragged one day to the right keeps its time.
    {
      const b = await block('Smoke run').locator('.cal-block-body').boundingBox()
      const target = await cols.nth(5).locator('.cal-day').boundingBox()
      const x = b.x + b.width / 2, y = b.y + b.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(target.x + target.width * 0.7, y, { steps: 12 })
      await page.mouse.up()
      await expectLabel('Smoke run', `${weekday(sat)} 11:30 to 12:30`, 'item moved from Friday to Saturday')
      if (!(await cols.nth(5).locator('.cal-block', { has: page.locator('[aria-label^="Smoke run, "]') }).count())) fail('moved item is not in the Saturday column')
    }

    // No time is written anywhere: positions show the time (aria-labels only).
    {
      const times = await page.evaluate(() => document.body.innerText.match(/\d{1,2}:\d{2}/g))
      if (times) fail(`time text in the Week view: ${times.join(', ')}`)
      else console.log('ok: no time text in the Week view (only aria-labels)')
    }

    // Clean up: × deletes the week-only items.
    for (const title of ['Smoke run', 'Smoke dinner']) {
      await block(title).hover()
      await page.getByRole('button', { name: `Delete ${title}` }).click()
      await block(title).waitFor({ state: 'detached', timeout: 3000 })
    }
    console.log('ok: × deleted both items')

    // A task: from its strip into the grid (a one-hour block), then back to the strip (no time).
    {
      const cards = week.locator('section.week-col:not(.is-past) .week-strip').locator('li.week-card, li.week-in-today')
      // Late in the week this week's open days may have no task left: use next week's.
      const later = !(await cards.count())
      if (later) await page.getByRole('button', { name: 'Next week' }).click()
      const card = cards.first()
      const t = (await card.locator('.week-card-title, .week-in-today-title').innerText()).trim()
      const col = week.locator('section.week-col', { has: page.locator('.week-strip li', { hasText: t }) })
      const i = await col.evaluate((el) => [...el.parentElement.querySelectorAll('section.week-col')].indexOf(el))
      const date = await dateOf(i)
      await cal.evaluate((el) => { el.scrollTop = 0 })
      const c = await card.boundingBox()
      p = await at(i, 20)
      await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
      await page.mouse.down()
      await page.mouse.move(p.x, p.y, { steps: 14 })
      await page.waitForTimeout(100)
      await page.mouse.up()
      await expectLabel(t, `${weekday(date)} 00:15 to 01:15`, `task "${t}" dragged from its strip into the grid`)
      if (await cols.nth(i).locator('.week-strip li', { hasText: t }).count()) fail(`"${t}" is still in the strip after the grid drop`)
      await page.waitForTimeout(100)
      const b = await block(t).locator('.cal-block-body').boundingBox()
      const s = await strip(cols.nth(i)).boundingBox()
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      await page.mouse.down()
      await page.mouse.move(s.x + s.width / 2, s.y + 12, { steps: 12 })
      await page.mouse.up()
      await cols.nth(i).locator('.week-strip li', { hasText: t }).waitFor({ timeout: 3000 })
      if (await block(t).count()) fail(`"${t}" still has a block after the drop on its strip`)
      else console.log(`ok: "${t}" dragged back to its strip (no time)`)
      if (later) await page.getByRole('button', { name: 'This week', exact: true }).click()
    }

  }

  // --- Calendar header: the ‹ button stays put for short and long titles; the month/year picker ---
  {
    const weekHead = page.getByRole('group', { name: 'Calendar navigation' })
    const hb = await weekHead.boundingBox()
    const sb = await page.getByRole('search').boundingBox()
    const inBar = await weekHead.evaluate((el) => !!el.closest('.topbar') && !el.closest('.week-view'))
    if (!inBar || Math.abs((hb.y + hb.height / 2) - (sb.y + sb.height / 2)) > 4 || hb.x + hb.width > sb.x) fail(`calendar header not on the search row (head ${JSON.stringify(hb)}, search ${JSON.stringify(sb)})`)
    else console.log('ok: calendar header sits in the top bar, left of the search box on its row')
    const prev = weekHead.getByRole('button', { name: 'Previous week' })
    const next = weekHead.getByRole('button', { name: 'Next week' })
    const titleBtn = weekHead.locator('.week-title-btn')
    await weekHead.getByRole('button', { name: 'This week', exact: true }).click()
    const xs = new Map()
    for (let i = 0; i < 60; i++) { // more than a year ahead: every month, one Dec–Jan week with two years
      const t = (await titleBtn.innerText()).trim()
      xs.set(t, (await prev.boundingBox()).x)
      await next.click()
    }
    const titles = [...xs.keys()]
    const longT = titles.find((t) => /\d{4} – .*\d{4}/.test(t))
    const shortT = titles.reduce((a, b) => (b.length < a.length ? b : a))
    const distinct = [...new Set(xs.values())]
    if (!longT) fail('no Dec–Jan week title in the measured weeks')
    else if (distinct.length !== 1) fail(`‹ moves with the title: ${distinct.join(', ')} px`)
    else console.log(`ok: ‹ at x=${distinct[0]} for all ${titles.length} titles ("${shortT}" … "${longT}")`)

    await weekHead.getByRole('button', { name: 'This week', exact: true }).click()
    const before = (await titleBtn.innerText()).trim()
    await titleBtn.click()
    const dialog = page.getByRole('dialog', { name: 'Choose month' })
    await dialog.waitFor({ timeout: 3000 })
    const nm = await page.evaluate(() => {
      const d = new Date(); const n = new Date(d.getFullYear(), d.getMonth() + 1, 1)
      return { label: `${n.toLocaleDateString('en-US', { month: 'long' })} ${n.getFullYear()}`, nextYear: n.getFullYear() !== d.getFullYear() }
    })
    if (process.env.FLOW_MONTH_SHOT) await page.screenshot({ path: process.env.FLOW_MONTH_SHOT, clip: { x: 0, y: 0, width: 800, height: 380 } })
    if (nm.nextYear) await dialog.getByRole('button', { name: 'Next year' }).click()
    await dialog.getByRole('button', { name: nm.label }).click()
    await dialog.waitFor({ state: 'detached', timeout: 3000 })
    const after = (await titleBtn.innerText()).trim()
    await weekHead.getByRole('button', { name: 'This week', exact: true }).click()
    const back = (await titleBtn.innerText()).trim()
    if (after === before || back !== before) fail(`month picker: "${before}" → "${after}" → "${back}"`)
    else console.log(`ok: picked ${nm.label} → "${after}"; This week → "${back}"`)
  }

  // --- Calendar views: off-screen hint, Day / Week / Month and their arrows, Month drags, week
  //     number, edge-drag paging. Dates are computed from the page's clock (FLOW_NOW). ---
  {
    const head = page.getByRole('group', { name: 'Calendar navigation' })
    const titleText = async () => (await head.locator('.week-title-btn').innerText()).trim()
    const radio = (name) => head.getByRole('radiogroup', { name: 'Calendar view' }).getByRole('radio', { name, exact: true })
    const cal = week.locator('.week-cal')
    const todayIso = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })
    const utc = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)) }
    const plus = (iso, n) => { const d = utc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
    const fmt = (iso, o) => utc(iso).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o })
    const longDay = (iso) => fmt(iso, { weekday: 'long' })
    const dayTitle = (iso) => `${longDay(iso)} ${utc(iso).getUTCDate()} ${fmt(iso, { month: 'short' })} ${utc(iso).getUTCFullYear()}`
    const monthTitle = (iso) => `${fmt(iso, { month: 'long' })} ${utc(iso).getUTCFullYear()}`
    const monday = (iso) => plus(iso, -((utc(iso).getUTCDay() + 6) % 7))
    const isoWeekNum = (iso) => { // ISO 8601: the week of its Thursday
      const th = utc(plus(monday(iso), 3))
      return Math.floor((th - Date.UTC(th.getUTCFullYear(), 0, 1)) / 86_400_000 / 7) + 1
    }
    const noTimeText = async (where) => {
      const times = await page.evaluate(() => document.body.innerText.match(/\d{1,2}:\d{2}/g))
      if (times) fail(`time text in the ${where}: ${times.join(', ')}`)
      else console.log(`ok: no time text in the ${where}`)
    }
    const blockLabel = (title) => week.locator(`.cal-block-body[aria-label^="${title}, "]`).getAttribute('aria-label')
    await head.getByRole('button', { name: 'This week', exact: true }).click()

    // Off-screen hint: with 08:00 just below the sticky strips, the seed's 06:00 "Morning run" today
    // is above the view; its column's up arrow sits below the strip, and a click scrolls to it.
    {
      const todayCol = week.locator('section.week-col[aria-current="date"]')
      await cal.evaluate((el) => {
        const col = el.querySelector('section.week-col[aria-current="date"]')
        el.scrollTop += col.querySelector('.cal-day').getBoundingClientRect().top + 8 * 48 - col.querySelector('.week-col-top').getBoundingClientRect().bottom
      })
      const hint = todayCol.getByRole('button', { name: `Earlier items on ${longDay(todayIso)}`, exact: true })
      await hint.waitFor({ timeout: 3000 })
      const h = await hint.boundingBox()
      const s = await todayCol.locator('.week-col-top').boundingBox()
      if (h.y < s.y + s.height) fail(`hint arrow (top ${h.y}) is under the sticky strip (bottom ${s.y + s.height})`)
      await hint.click()
      await hint.waitFor({ state: 'detached', timeout: 3000 })
      const b = await week.locator('.cal-block-body[aria-label^="Morning run, "]').boundingBox()
      const c = await cal.boundingBox()
      const s2 = await todayCol.locator('.week-col-top').boundingBox()
      if (!(b.y + b.height > s2.y + s2.height && b.y < c.y + c.height)) fail('"Morning run" is not in view after the hint click')
      else console.log(`ok: "Earlier items on ${longDay(todayIso)}" sits below the strip; a click shows "Morning run" and the arrow goes`)
    }

    // Day: one column for today; ‹ › page one day; Today returns.
    {
      await radio('Day').click()
      await page.waitForFunction(() => document.querySelectorAll('section.week-col').length === 1, null, { timeout: 3000 })
      const t0 = await titleText()
      await head.getByRole('button', { name: 'Next day' }).click()
      const t1 = await titleText()
      await head.getByRole('button', { name: 'Previous day' }).click()
      await head.getByRole('button', { name: 'Previous day' }).click()
      const t2 = await titleText()
      await head.getByRole('button', { name: 'Today', exact: true }).click()
      const t3 = await titleText()
      const want = [dayTitle(todayIso), dayTitle(plus(todayIso, 1)), dayTitle(plus(todayIso, -1)), dayTitle(todayIso)]
      if ([t0, t1, t2, t3].join('|') !== want.join('|')) fail(`Day titles: ${[t0, t1, t2, t3].join(' / ')} (wanted ${want.join(' / ')})`)
      else console.log(`ok: Day view, one column: "${t0}" → Next day "${t1}" → Previous day ×2 "${t2}" → Today`)
      await noTimeText('Day view')
    }

    // Month: 6×7 cells; ‹ › page one month; This month returns.
    const cells = () => week.locator('[data-month-date]').evaluateAll((els) => els.map((e) => e.getAttribute('data-month-date')))
    const cell = (iso) => week.locator(`[data-month-date="${iso}"]`)
    {
      await radio('Month').click()
      await week.locator('.month-grid').waitFor({ timeout: 3000 })
      const n = (await cells()).length
      const t0 = await titleText()
      await head.getByRole('button', { name: 'Next month' }).click()
      const t1 = await titleText()
      await head.getByRole('button', { name: 'This month', exact: true }).click()
      const t2 = await titleText()
      const first = `${todayIso.slice(0, 8)}01`
      const want = [monthTitle(first), monthTitle(plus(first, 32)), monthTitle(first)]
      if (n !== 42) fail(`Month grid has ${n} cells, wanted 42`)
      else if ([t0, t1, t2].join('|') !== want.join('|')) fail(`Month titles: ${[t0, t1, t2].join(' / ')} (wanted ${want.join(' / ')})`)
      else console.log(`ok: Month view, 42 cells: "${t0}" → Next month "${t1}" → This month`)
      await noTimeText('Month view')
      await page.mouse.move(0, VIEWPORT.height - 1) // no hover highlight in the shot
      await page.waitForTimeout(300)
      await shot(page, 'screenshot-month.png')
    }

    // Month drags: a task from cell to cell; cell -> Unscheduled drawer -> cell; a week-only item to a
    // cell in another week (it keeps its time: checked in Day view).
    {
      const dates = await cells()
      const future = dates.filter((d) => d > todayIso)
      const entry = week.locator('section.month-cell:not(.is-past) li.month-entry.is-draggable:not(.is-item):not(.is-done)').first()
      const t = (await entry.innerText()).trim()
      const from = await entry.evaluate((el) => el.closest('[data-month-date]').getAttribute('data-month-date'))
      const to = [...future].reverse().find((d) => d !== from)
      await drag(page, entry, cell(to))
      await cell(to).locator('li.month-entry', { hasText: t }).waitFor({ timeout: 3000 })
      if (await cell(from).locator('li.month-entry', { hasText: t }).count()) fail(`"${t}" is still on ${from} after the Month drop`)
      else console.log(`ok: Month: "${t}" dragged from ${from} to ${to}`)

      await page.waitForTimeout(100)
      await drag(page, cell(to).locator('li.month-entry', { hasText: t }), tray)
      await tray.locator('li.week-card', { hasText: t }).waitFor({ timeout: 3000 })
      const back = future.find((d) => d !== to)
      await page.waitForTimeout(100)
      await drag(page, tray.locator('li.week-card', { hasText: t }), cell(back))
      await cell(back).locator('li.month-entry', { hasText: t }).waitFor({ timeout: 3000 })
      if (await tray.locator('li.week-card', { hasText: t }).count()) fail(`"${t}" is still in the drawer after the drop on ${back}`)
      else console.log(`ok: Month: "${t}" dragged to the Unscheduled drawer, then from it to ${back}`)

      // A seed item shown in a cell from today on (a busy cell may hide some behind "+N more").
      const seedTimes = { 'Lunch with Sam': '12:30 to 13:30', Dentist: '14:00 to 14:45', Swim: '15:30 to 17:00' }
      const item = week.locator('section.month-cell:not(.is-past) li.month-entry.is-item').filter({ hasText: /^(Lunch with Sam|Dentist|Swim)$/ }).first()
      const it = (await item.innerText()).trim()
      const src = await item.evaluate((el) => el.closest('[data-month-date]').getAttribute('data-month-date'))
      const other = dates.includes(plus(src, 7)) ? plus(src, 7) : plus(src, -7)
      await page.waitForTimeout(100)
      await drag(page, item, cell(other))
      await cell(other).locator('li.month-entry.is-item', { hasText: it }).waitFor({ timeout: 3000 })
      await page.waitForTimeout(100)
      await cell(other).locator('.month-day-num').click()
      await page.waitForFunction(() => document.querySelectorAll('section.week-col').length === 1, null, { timeout: 3000 })
      const got = await blockLabel(it)
      const want = `${it}, ${longDay(other)} ${seedTimes[it]}`
      if ((await titleText()) !== dayTitle(other)) fail(`day number opened "${await titleText()}", wanted "${dayTitle(other)}"`)
      else if (got !== want) fail(`moved item: aria-label "${got}", wanted "${want}"`)
      else console.log(`ok: Month: "${it}" moved from ${src} to ${other} (another week) keeps its time; its day number opens Day ("${got}")`)
    }

    // Week number: Settings "Show week number" → "Week NN" after the title (Day, Week), a column in Month.
    {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const box = page.getByRole('checkbox', { name: 'Show week number' })
      await box.check()
      await key(page, 'w')
      await week.waitFor({ timeout: 3000 })
      await radio('Week').click()
      await head.getByRole('button', { name: 'This week', exact: true }).click()
      const num = head.locator('.week-num')
      const text = (await num.innerText()).trim()
      const tb = await head.locator('.week-title-btn').boundingBox()
      const nb = await num.boundingBox()
      const pb = await head.getByRole('button', { name: 'Previous week' }).boundingBox()
      if (text !== `Week ${isoWeekNum(todayIso)}`) fail(`week number "${text}", wanted "Week ${isoWeekNum(todayIso)}"`)
      else if (!(tb.x + tb.width <= nb.x + 1 && nb.x + nb.width <= pb.x + 1)) fail('week number is not between the title and ‹')
      else console.log(`ok: Show week number → "${text}" between the title and ‹`)
      await radio('Month').click()
      const rows = await week.locator('.month-week-num').count()
      if (rows !== 6 || (await num.count())) fail(`Month: ${rows} week-number cells, header number shown: ${await num.count()}`)
      else console.log('ok: Month shows a week-number column (6 rows) instead')
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await box.uncheck()
      await key(page, 'w')
      await week.waitFor({ timeout: 3000 })
      await radio('Week').click()
      if (await num.count()) fail('week number still shown after unchecking')
    }

    // Edge-drag: a strip card dragged through the middle and held 0.8 s at the board's right edge pages to the next week; dropped
    // on that week's Monday. (Late in the week this week may have no open strip card: page on.)
    {
      await head.getByRole('button', { name: 'This week', exact: true }).click()
      const stripCards = week.locator('section.week-col:not(.is-past) .week-strip').locator('li.week-card, li.week-in-today')
      for (let i = 0; i < 3 && !(await stripCards.count()); i++) await head.getByRole('button', { name: 'Next week' }).click()
      const card = stripCards.first()
      const t = (await card.locator('.week-card-title, .week-in-today-title').innerText()).trim()
      const startMon = await week.locator('section.week-col').first().locator('.cal-day').getAttribute('data-grid-date')
      const board = await week.locator('.week-board').boundingBox()
      const c = await card.boundingBox()
      await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
      await page.mouse.down()
      // Through the board's middle first: paging arms only once the drag has left the band (the
      // card may sit in Sunday's column, inside the right band).
      await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2, { steps: 8 })
      await page.mouse.move(board.x + board.width - 12, board.y + board.height / 2, { steps: 8 })
      const band = await week.locator('.cal-edge.is-next').count()
      await page.waitForTimeout(800)
      const mon = week.locator('section.week-col').first()
      const monDate = await mon.locator('.cal-day').getAttribute('data-grid-date')
      const s = await strip(mon).boundingBox()
      await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2, { steps: 12 })
      await page.mouse.up()
      await strip(mon).locator('li', { hasText: t }).waitFor({ timeout: 3000 }).catch(() => {})
      const landed = await strip(mon).locator('li', { hasText: t }).count()
      const shownMon = await week.locator('section.week-col').first().locator('.cal-day').getAttribute('data-grid-date')
      if (!band) fail('no accent band at the right edge while held there')
      else if (monDate !== plus(startMon, 7)) fail(`edge hold showed the week of ${monDate}, wanted ${plus(startMon, 7)}`)
      else if (!landed) fail(`"${t}" is not on ${monDate} after the edge-drag`)
      else if (shownMon !== monDate) fail(`after the drop the view went back to the week of ${shownMon}`)
      else console.log(`ok: edge-drag: "${t}" held at the right edge paged to the week of ${monDate} and dropped on its Monday`)
      await head.getByRole('button', { name: 'This week', exact: true }).click()
    }
  }

  // --- Progress (key p): heatmap and "This week" ---
  await key(page, 'p')
  await page.getByRole('heading', { name: 'This week' }).waitFor({ timeout: 3000 })
  await page.getByRole('heading', { name: 'Year' }).waitFor()
  const cells = await page.locator('.heat-cell').count()
  if (cells < 53 * 7) throw new Error(`heatmap has ${cells} cells, expected ${53 * 7}`)
  if ((await page.locator('.heat-cell.level-1, .heat-cell.level-2, .heat-cell.level-3, .heat-cell.level-4').count()) === 0) throw new Error('heatmap shows no activity')
  await shot(page, 'screenshot-progress.png')
  console.log(`ok: Progress shows This week and a heatmap of ${cells} cells`)

  // --- Notes (key o) ---
  await key(page, 'o')
  await page.getByRole('textbox', { name: 'Notes text' }).waitFor({ timeout: 3000 })
  console.log('ok: Notes view')

  // --- Weekly review (key r): click through all four steps ---
  await key(page, 'r')
  const review = page.getByRole('region', { name: 'Weekly review' })
  await review.waitFor({ timeout: 3000 })
  for (const heading of ['Your week', 'Unfinished', "Next week's focus", 'Reflect']) {
    await review.getByRole('heading', { name: heading }).waitFor({ timeout: 3000 })
    if (heading !== 'Reflect') await review.getByRole('button', { name: 'Next', exact: true }).click()
  }
  console.log('ok: Weekly review steps')

  // --- Delete a project: create one, delete it via the confirmation dialog ---
  {
    const nav = page.getByRole('navigation', { name: 'Sidebar' })
    const name = 'Smoke test project'
    await nav.getByRole('button', { name: '+ New project' }).click()
    await nav.getByRole('textbox', { name: 'Project name' }).fill(name)
    await page.keyboard.press('Enter')
    await nav.getByRole('button', { name, exact: true }).waitFor({ timeout: 3000 })
    await nav.getByRole('button', { name: `Project menu for ${name}` }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete project?' })
    await dialog.waitFor({ timeout: 3000 })
    if (process.env.FLOW_DELETE_SHOT) await page.screenshot({ path: process.env.FLOW_DELETE_SHOT })
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await nav.getByRole('button', { name, exact: true }).waitFor({ state: 'detached', timeout: 3000 })
    if (await dialog.count()) fail('delete dialog still open')
    else console.log(`ok: "${name}" created and deleted via the dialog`)
  }

  // --- Settings: API key field ---
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Claude API key').waitFor({ timeout: 3000 })
  console.log('ok: Settings shows the API key field')

  // --- Settings: hide two board columns; the other two share the width ---
  {
    const group = page.getByRole('group', { name: 'Board columns' })
    for (const name of ['Parking lot', 'Tomorrow']) await group.getByRole('checkbox', { name, exact: true }).uncheck()
    await key(page, 'b')
    await col('Today').getByRole('heading', { name: 'Today' }).waitFor({ timeout: 3000 })
    const { names, widths, scroll, bar } = await page.evaluate(() => ({
      names: [...document.querySelectorAll('.column h2')].map((h) => h.textContent),
      widths: [...document.querySelectorAll('.column')].map((c) => Math.round(c.getBoundingClientRect().width)),
      scroll: document.documentElement.scrollWidth - window.innerWidth,
      bar: !!document.querySelector('.done-bar'),
    }))
    if (names.join() !== 'To do,Today' || !bar) fail(`visible columns: ${names.join(', ')}${bar ? ' + Done bar' : ''}`)
    else if (scroll > 0 || widths.some((w) => w < 400)) fail(`two columns do not share the width: ${widths.join(', ')}`)
    else console.log(`ok: hidden columns; two share the width (${widths.join(', ')} px) above the Done bar`)
    if (process.env.FLOW_COLUMNS_SHOT) await page.screenshot({ path: process.env.FLOW_COLUMNS_SHOT })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    for (const name of ['Parking lot', 'Tomorrow']) await group.getByRole('checkbox', { name, exact: true }).check()
  }

  // --- Dark board screenshot ---
  const dark = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'dark' })
  await dark.goto(url)
  await dark.getByRole('region', { name: 'Today', exact: true }).getByRole('heading', { name: 'Today' }).waitFor({ timeout: 5000 })
  await shot(dark, 'screenshot-dark.png')
  if (process.env.FLOW_STEP_SHOT_DARK) {
    const c = dark.getByRole('region', { name: 'Today', exact: true }).locator('li.card', { hasText: 'Build the week view' })
    const rows = c.locator('ul.steps > li')
    const h = await rows.nth(0).locator('.step-grip').boundingBox()
    const r1 = await rows.nth(1).boundingBox()
    await dark.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await dark.mouse.down()
    await dark.mouse.move(h.x + h.width / 2, r1.y + r1.height * 0.9, { steps: 12 })
    await dark.waitForTimeout(250)
    await c.screenshot({ path: process.env.FLOW_STEP_SHOT_DARK })
    await dark.keyboard.press('Escape')
    await dark.mouse.up()
  }
  if (process.env.FLOW_PICKER_SHOT_DARK) {
    const dcol = (name) => dark.getByRole('region', { name, exact: true })
    await drag(dark, dcol('Parking lot').locator('li.card').first(), dcol('Done'))
    await dark.waitForTimeout(100)
    await dark.getByRole('option', { name: '+ New project' }).click()
    await dark.getByRole('textbox', { name: 'New project name' }).fill('Garden')
    await dark.locator('.picker-wrap').screenshot({ path: process.env.FLOW_PICKER_SHOT_DARK })
    await dark.keyboard.press('Escape')
    await dark.keyboard.press('Escape')
  }

  if (process.env.FLOW_MONTH_SHOT_DARK) {
    await dark.keyboard.press('w')
    await dark.locator('.week-title-btn').click()
    await dark.getByRole('dialog', { name: 'Choose month' }).waitFor({ timeout: 3000 })
    await dark.screenshot({ path: process.env.FLOW_MONTH_SHOT_DARK, clip: { x: 0, y: 0, width: 800, height: 380 } })
    await dark.keyboard.press('Escape')
  }

  console.log('SMOKE OK')
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
} finally {
  await browser.close()
}
