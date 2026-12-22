// The user interface in a browser without a window (chrome-headless-shell).
// The app is served by its own web server, like with "Open in browser".
// CHROME names the program. No window is opened and Electron is not started.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
if (!process.env.CHROME) throw new Error('Set CHROME to the path of chrome-headless-shell.exe')
const folder = tempFolder()
const READS = /^(list|get|search|read|pick|open|setLastItem|showDataFolder)/

async function startSide(side, checkout) {
  mkdirSync(join(folder, side), { recursive: true })
  const modules = await loadModules(checkout)
  const db = modules.openDatabase(join(folder, side, 'slateforge.db'))
  const ids = fillDatabase(db, size)
  const store = modules.createStore(db)
  store.setLastItem(ids.smallList)
  const file = join(folder, side, 'Report file.md')
  writeFileSync(file, ids.markdown)
  store.updateItem(store.createFile(file, null).id, { title: 'Report file', pinned: true })
  const files = {
    getFileInfo: (id) => modules.fileInfo(store.getFilePath(id)),
    readFileText: (id) => modules.readForEditor(store.getFilePath(id)),
    writeFileText: (id, text, expected) => modules.writeText(store.getFilePath(id), text, expected)
  }
  let changes = 0
  const server = await modules.startWebServer({
    root: join(checkout, 'out/renderer'),
    call: (method, args) => {
      const result = (files[method] ?? store[method])(...args)
      if (!READS.test(method)) changes += 1
      return result
    },
    changes: () => changes,
    view: async (path) => ({ status: 200, type: 'text/html; charset=utf-8', body: modules.pageDocument('', store.getPage(Number(path.split('/')[1]))), policy: modules.PAGE_POLICY })
  })
  // How many rows there are in the end.
  const items = store.listItems()
  const nextWeek = new Date()
  nextWeek.setDate(nextWeek.getDate() + 7)
  const rows = {
    sidebar: items.length + items.filter((item) => item.pinned).length,
    list: store.listTasks(ids.bigList).length,
    trash: store.listTrash().length,
    overview: () => store.listDueTasks(modules.logic.todayIso(nextWeek)).length + items.filter((item) => item.type === 'board' || item.type === 'list').length
  }
  return { ids, db, store, server, rows, change: () => (changes += 1) }
}

const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true })
const sides = {}
let current = ''
for (const [side, checkout] of Object.entries(checkouts)) {
  const running = await startSide(side, checkout)
  const context = await browser.newContext({ viewport: { width: 1240, height: 800 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => console.log(`[${side}]`, error.message))
  page.on('crash', () => console.log(`[${side}] the page crashed in "${current}"`))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  await page.addInitScript(() => {
    // Time from now until `done` holds and the result is on the screen.
    window.untilPainted = async (act, done = () => true) => {
      const start = performance.now()
      act?.()
      do await new Promise((go) => requestAnimationFrame(() => setTimeout(go)))
      while (!done())
      return performance.now() - start
    }
    // Times until the screen is full of rows and until all rows are there.
    window.untilRows = async (act, selector, total, ready = () => true) => {
      const start = performance.now()
      const times = {}
      act?.()
      for (;;) {
        await new Promise((go) => requestAnimationFrame(() => setTimeout(go)))
        const count = ready() ? document.querySelectorAll(selector).length : 0
        if (count >= Math.min(total, 40)) times['screen full'] ??= performance.now() - start
        if (count >= total) return { ...times, 'all rows': performance.now() - start }
      }
    }
    window.row = (title) => [...document.querySelectorAll('.sidebar-row')].find((row) => row.querySelector('.sidebar-title')?.textContent === title)
    window.heading = () => document.querySelector('.view-header h1')?.textContent
    // Time from the next key press until the screen shows its effect.
    window.nextKey = (done) =>
      new Promise((go) =>
        window.addEventListener('keydown', () => window.untilPainted(null, done).then(go), { once: true, capture: true })
      )
  })
  sides[side] = { ...running, page, cdp, address: running.server.address(running.ids.smallList) }
}

const settle = (page) => page.evaluate(() => new Promise((go) => setTimeout(go, 60)))
const open = (page, title, ready) =>
  page.evaluate(
    ([name, selector]) => window.untilPainted(() => window.row(name).click(), () => window.heading() === name && (!selector || document.querySelector(selector))),
    [title, ready]
  )
// Listens first and asks for the time afterwards: the browser crashes when a
// question is still open while a key arrives.
const press = async (page, key, done = 'true') => {
  await page.evaluate((condition) => void (window.keyTime = window.nextKey(new Function(`return ${condition}`))), done)
  await page.keyboard.type(key)
  return page.evaluate(() => window.keyTime)
}

// Moves the mouse once and waits until the screen shows the effect.
const moveMouse = (x, y) => async ({ page }) => {
  await page.evaluate(() => {
    window.moveTime = new Promise((go) => window.addEventListener('pointermove', () => window.untilPainted(null).then(go), { once: true, capture: true }))
  })
  await page.mouse.move(x, y)
  return page.evaluate(() => window.moveTime)
}

// `before` prepares and is not timed. `act` returns the time in the page.
const scenarios = {
  'load the app': {
    act: async ({ page, address, rows }) => {
      await page.goto('about:blank')
      const start = performance.now()
      await page.goto(address, { waitUntil: 'commit' })
      // The time of the page itself starts with the call above.
      const times = await page.evaluate(async (total) => {
        while (!window.untilRows) await new Promise((go) => setTimeout(go))
        const found = await window.untilRows(null, '.sidebar-row', total, () => window.heading() === 'Small list' && document.querySelector('.task-row'))
        return { ...found, now: performance.now() }
      }, rows.sidebar)
      const end = performance.now() - start
      return { 'screen full': end - (times['all rows'] - times['screen full']), 'all rows': end }
    }
  },
  'open a small list': {
    before: ({ page }) => open(page, 'Small note', '.note-content'),
    act: ({ page }) => open(page, 'Small list', '.task-row')
  },
  'open a small note': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page }) => open(page, 'Small note', '.note-content')
  },
  'fold a folder': {
    act: ({ page }) => page.evaluate(() => window.untilPainted(() => document.querySelector('.sidebar-row .chevron').closest('.sidebar-row').click())),
    after: ({ page }) => page.evaluate(() => window.untilPainted(() => document.querySelector('.sidebar-row .chevron').closest('.sidebar-row').click()))
  },
  'type one letter in the sidebar filter': {
    before: async ({ page }) => {
      await page.click('.sidebar-tools button[title="Filter entries"]')
      await page.keyboard.type('gard')
    },
    act: ({ page }) => press(page, 'e'),
    after: ({ page }) => page.keyboard.press('Escape')
  },
  'open the search window': {
    act: async ({ page }) => {
      await page.evaluate(() => void (window.keyTime = window.nextKey(() => document.querySelector('.search-dialog'))))
      await page.keyboard.press('Control+k')
      return page.evaluate(() => window.keyTime)
    },
    after: ({ page }) => page.keyboard.press('Escape')
  },
  'search: type "review", until the last results show': {
    before: ({ page }) => page.keyboard.press('Control+k'),
    act: ({ page }) => press(page, 'review', "document.querySelector('.search-name mark')?.textContent.toLowerCase() === 'review'"),
    after: ({ page }) => page.keyboard.press('Escape')
  },
  'open the overview': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page, rows }) =>
      page.evaluate(
        (total) => window.untilRows(() => document.querySelector('.sidebar-tools button[title="Overview"]').click(), '.overview-body .task-row, .progress-list li', total),
        rows.overview()
      )
  },
  'open a big list': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page, rows }) => page.evaluate((total) => window.untilRows(() => window.row('Big list').click(), '.task-row', total, () => window.heading() === 'Big list'), rows.list)
  },
  'big list: type one letter in a task title': {
    before: async ({ page }) => {
      await open(page, 'Big list', '.task-row')
      await page.click('.task-row .task-title')
      await page.click('.panel-title')
    },
    act: ({ page }) => press(page, 'x')
  },
  'big list: tick a task': {
    before: ({ page }) => open(page, 'Big list', '.task-row'),
    act: ({ page }) => page.evaluate(() => window.untilPainted(() => document.querySelector('.task-row .check').click()))
  },
  'open a big board': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page, rows }) => page.evaluate((total) => window.untilRows(() => window.row('Big board').click(), '.card', total, () => window.heading() === 'Big board'), rows.list)
  },
  'big board: type one letter in a task title': {
    before: async ({ page }) => {
      await open(page, 'Big board', '.card')
      await page.click('.card .task-title')
      await page.click('.panel-title')
    },
    act: ({ page }) => press(page, 'x')
  },
  'big board: tick a task': {
    before: ({ page }) => open(page, 'Big board', '.card'),
    act: ({ page }) => page.evaluate(() => window.untilPainted(() => document.querySelector('.card .check').click()))
  },
  'open a big note': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page }) => open(page, 'Big note', '.note-content p')
  },
  'open a note with 60 tables': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page }) => open(page, 'Report with tables', '.note-content td')
  },
  'open a Markdown file with 60 tables': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page }) => open(page, 'Report file', '.note-content td')
  },
  'open the trash': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: ({ page, rows }) => page.evaluate((total) => window.untilRows(() => [...document.querySelectorAll('.sidebar-link')].find((link) => link.textContent === 'Trash').click(), '.trash-list li', total), rows.trash)
  },
  'big list: move a dragged task by some rows': {
    before: async ({ page }) => {
      await open(page, 'Big list', '.task-row')
      await page.mouse.move(600, 300)
      await page.mouse.down()
      await page.mouse.move(604, 320, { steps: 3 })
    },
    act: moveMouse(604, 420),
    after: async ({ page }) => {
      await page.keyboard.press('Escape')
      await page.mouse.up()
    }
  },
  'big board: move a dragged card by some rows': {
    before: async ({ page }) => {
      await open(page, 'Big board', '.card')
      const box = await page.locator('.column >> nth=0').locator('.card').nth(2).boundingBox()
      await page.mouse.move(box.x + 100, box.y + 10)
      await page.mouse.down()
      await page.mouse.move(box.x + 104, box.y + 30, { steps: 3 })
    },
    act: moveMouse(500, 420),
    after: async ({ page }) => {
      await page.keyboard.press('Escape')
      await page.mouse.up()
    }
  },
  'big note: type one letter': {
    before: async ({ page }) => {
      await open(page, 'Big note', '.note-content p')
      await page.click('.note-content p')
    },
    act: ({ page }) => press(page, 'x')
  },
  'big page: type one letter in the HTML': {
    before: async ({ page }) => {
      await open(page, 'Big page')
      if (await page.locator('.page-source').count()) return
      await page.click('.view-header button:has-text("Edit HTML")')
      await page.click('.page-source')
    },
    act: ({ page }) => press(page, 'x')
  },
  'sidebar: move a dragged entry by one step': {
    before: async ({ page }) => {
      await open(page, 'Small list', '.task-row')
      const box = await page.locator('.sidebar-row:not(.pinned)').nth(6).boundingBox()
      await page.mouse.move(box.x + 60, box.y + 16)
      await page.mouse.down()
      await page.mouse.move(box.x + 70, box.y + 30, { steps: 3 })
      page.dragY = box.y + 30
    },
    act: (target) => moveMouse(200, target.page.dragY + 32)(target),
    after: async ({ page }) => {
      await page.keyboard.press('Escape')
      await page.mouse.up()
    }
  },
  'show a change of the command line tool': {
    before: ({ page }) => open(page, 'Small list', '.task-row'),
    act: async ({ page, store, ids, change }, run) => {
      const title = `From outside ${run}`
      const seen = page.evaluate((text) => new Promise((go) => {
        new MutationObserver((_changes, observer) => {
          if (![...document.querySelectorAll('.task-row .task-title')].some((row) => row.textContent === text)) return
          observer.disconnect()
          go()
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
      }), title)
      const start = performance.now()
      store.createTask(ids.smallList, null, title)
      change()
      await seen
      return performance.now() - start
    }
  }
}

process.on('uncaughtException', (error) => {
  console.error(error)
  process.exit(1)
})
const only = process.env.ONLY?.split(',')
const times = {}
const busy = {}
for (const side of Object.values(sides)) {
  await side.page.goto(side.address)
  await side.page.waitForSelector('.task-row')
}
for (const [name, scenario] of Object.entries(scenarios)) {
  if (only && !only.some((part) => name.includes(part))) continue
  current = name
  for (let run = 0; run < RUNS + 1; run += 1) {
    for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
      const target = sides[side]
      await target.page.bringToFront()
      await scenario.before?.(target)
      await settle(target.page)
      const taskTime = async () => (await target.cdp.send('Performance.getMetrics')).metrics.find((metric) => metric.name === 'TaskDuration').value * 1000
      const startBusy = await taskTime()
      const time = await scenario.act(target, run)
      const endBusy = await taskTime()
      await scenario.after?.(target)
      await settle(target.page)
      if (run === 0) continue
      if (typeof time === 'number') addSample(times, name, side, time)
      else for (const [part, value] of Object.entries(time)) addSample(times, `${name}: ${part}`, side, value)
      // A new page starts counting at zero, so its load has no such value.
      if (!name.startsWith('load')) addSample(busy, name, side, endBusy - startBusy)
    }
  }
}
const result = process.env.RESULT
report(`Until the result is on the screen, ${size} data`, times)
if (result) process.env.RESULT = result.replace('.json', '-busy.json')
report(`Work of the browser's main thread, ${size} data`, busy)
await browser.close()
for (const { server, db } of Object.values(sides)) {
  server.close()
  db.close()
}
process.exit(0)
