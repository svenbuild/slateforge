// The user interface in a browser without a window (chrome-headless-shell).
// The app is served by its own web server, like with "Open in browser".
// CHROME names the program. No window is opened and Electron is not started.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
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
    sidebar: modules.logic.treeRows(items).length + items.filter((item) => item.pinned).length,
    list: store.listTasks(ids.bigList).length,
    trash: store.listTrash().length,
    overview: () => store.listDueTasks(modules.logic.todayIso(nextWeek)).length + items.filter((item) => item.type === 'board' || item.type === 'list').length
  }
  // Another program saves something, so nothing that is kept in memory is valid any more.
  const other = modules.openDatabase(join(folder, side, 'slateforge.db'))
  const forget = () => other.exec("UPDATE settings SET value = value")
  return { ids, db, store, server, rows, forget, other, change: () => (changes += 1) }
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
    // Counts the answers of the search, to know when the last one is there.
    window.answers = 0
    const originalFetch = window.fetch
    window.fetch = async (address, ...rest) => {
      const response = await originalFetch(address, ...rest)
      if (address === '/api/search') response.clone().text().then(() => setTimeout(() => (window.answers += 1)))
      return response
    }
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
  const laterParts = readdirSync(join(checkout, 'out/renderer/assets')).some((name) => name.startsWith('TextEditor'))
  await page.addInitScript((later) => void (window.hasLaterParts = later), laterParts)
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

const freshPage = async (page, address) => {
  await page.goto('about:blank')
  await page.goto(address)
  await page.waitForFunction(() => window.row?.('Small list') && document.querySelector('.task-row'))
  // The text editor loads in the first quiet moment.
  await page.waitForTimeout(250)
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
      // The text editor belongs to the program as well. It loads last.
      const editor = await page.evaluate(async () => {
        const start = performance.now()
        const loaded = () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('TextEditor') && entry.responseEnd > 0)
        while (!loaded() && performance.now() - start < 3000 && window.hasLaterParts) await new Promise((go) => setTimeout(go, 5))
        return performance.now() - start
      })
      return { 'screen full': end - (times['all rows'] - times['screen full']), 'all rows': end, 'all rows and the text editor': end + editor }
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
    before: async ({ page, forget }) => {
      // Every run starts without texts in memory. The window is open for a moment before the typing starts.
      forget()
      await page.keyboard.press('Control+k')
      await page.waitForTimeout(300)
      await page.evaluate(() => void (window.answers = 0))
    },
    act: ({ page }) => press(page, 'review', "window.answers === 6 && document.querySelector('.search-name mark')"),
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
  // A fresh page each time: the version before got slower with every opened note.
  'open a note with 60 tables': {
    before: ({ page, address }) => freshPage(page, address),
    act: ({ page }) => open(page, 'Report with tables', '.note-content td')
  },
  'open a Markdown file with 60 tables': {
    before: ({ page, address }) => freshPage(page, address),
    act: ({ page }) => open(page, 'Report file', '.note-content td')
  },
  'after 50 opened notes: open a note with 60 tables': {
    before: async ({ page, address }) => {
      if (!(await page.evaluate(() => window.openedNotes === 50))) {
        await freshPage(page, address)
        for (let i = 0; i < 25; i += 1) {
          await open(page, 'Small note', '.note-content')
          await open(page, 'Big note', '.note-content')
        }
        await page.evaluate(() => void (window.openedNotes = 50))
      }
      await open(page, 'Small list', '.task-row')
    },
    act: ({ page }) => open(page, 'Report with tables', '.note-content td')
  },
  'delete an entry': {
    before: async (target) => {
      await open(target.page, 'Small list', '.task-row')
      target.store.createItem('note', 'Short life', null)
      target.change()
      await target.page.waitForFunction(() => window.row('Short life'))
      await target.page.evaluate(() => window.row('Short life').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      await target.page.waitForSelector('.item-menu .danger')
    },
    act: ({ page }) => page.evaluate(() => window.untilPainted(() => document.querySelector('.item-menu .danger').click(), () => !window.row('Short life')))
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
// What is in the page after loading. These numbers do not depend on the computer.
const sizes = {}
async function measureSize(side, { page, cdp }) {
  await cdp.send('HeapProfiler.collectGarbage')
  const { metrics } = await cdp.send('Performance.getMetrics')
  addSample(sizes, 'elements on the page', side, await page.evaluate(() => document.querySelectorAll('*').length))
  addSample(sizes, 'memory of the scripts in MB', side, metrics.find((metric) => metric.name === 'JSHeapUsedSize').value / 1e6)
}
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
      // For loading, everything the page did until it came to rest.
      if (name === 'load the app') await target.page.waitForTimeout(500)
      const endBusy = await taskTime()
      await scenario.after?.(target)
      await settle(target.page)
      if (run === 0) continue
      if (name === 'load the app') await measureSize(side, target)
      if (typeof time === 'number') addSample(times, name, side, time)
      else for (const [part, value] of Object.entries(time)) addSample(times, `${name}: ${part}`, side, value)
      // A new page starts counting at zero.
      addSample(busy, name, side, name === 'load the app' ? endBusy : endBusy - startBusy)
    }
  }
}
const result = process.env.RESULT
report(`Until the result is on the screen, ${size} data`, times)
if (result) process.env.RESULT = result.replace('.json', '-busy.json')
report(`Work of the browser's main thread, ${size} data`, busy)
if (result) process.env.RESULT = result.replace('.json', '-sizes.json')
if (Object.keys(sizes).length > 0) report(`After loading the app, ${size} data`, sizes, '')
await browser.close()
for (const { server, db, other } of Object.values(sides)) {
  server.close()
  other.close()
  db.close()
}
process.exit(0)
