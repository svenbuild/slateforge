// Uses the interface of two checkouts in the same way and compares what is on
// the screen and in the data after every step. Set CHROME like for ui.mjs.
// Usage: node bench/same-ui.mjs <folder before> <folder after>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { fillDatabase } from './data.mjs'
import { loadModules, readArguments, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
process.on('uncaughtException', (error) => {
  console.error(error.message)
  process.exit(1)
})
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true })
const sides = []
const folder = tempFolder()
// Both sides write the same times.
Date.prototype.toISOString = () => '2026-01-02T00:00:00.000Z'
for (const [side, checkout] of Object.entries(checkouts)) {
  const modules = await loadModules(checkout)
  const db = modules.openDatabase(':memory:')
  const ids = fillDatabase(db, size === 'large' ? 'small' : size)
  const store = modules.createStore(db)
  store.setLastItem(ids.smallList)
  // The file has the same name on both sides, only its folder differs.
  mkdirSync(join(folder, side))
  const file = join(folder, side, 'Report file.md')
  writeFileSync(file, ids.markdown)
  store.updateItem(store.createFile(file, null).id, { pinned: true })
  const files = {
    getDataPath: () => 'test.db',
    getFileInfo: async (id) => ({ ...(await modules.fileInfo(store.getFilePath(id))), path: 'Report file.md', modified: 1 }),
    readFileText: (id) => modules.readForEditor(store.getFilePath(id)),
    writeFileText: (id, text, expected) => modules.writeText(store.getFilePath(id), text, expected)
  }
  let changes = 0
  const server = await modules.startWebServer({
    root: join(checkout, 'out/renderer'),
    call: (method, args) => {
      const result = (files[method] ?? store[method])(...args)
      if (!/^(list|get|search|setLastItem)/.test(method)) changes += 1
      return result
    },
    changes: () => changes,
    view: async (path) => ({ status: 200, type: 'text/html; charset=utf-8', body: modules.pageDocument('', store.getPage(Number(path.split('/')[1]))), policy: modules.PAGE_POLICY })
  })
  // High enough that nothing is dragged near an edge, where the list scrolls by
  // itself and the result depends on the moment.
  const page = await (await browser.newContext({ viewport: { width: 1240, height: 1100 } })).newPage()
  page.on('pageerror', (error) => console.log(`[${side}]`, error.message))
  page.on('console', (message) => message.type() === 'error' && console.log(`[${side}]`, message.text()))
  page.setDefaultTimeout(5000)
  await page.goto(server.address(ids.smallList))
  await page.waitForSelector('.task-row')
  sides.push({ side, page, db, file, ids, store, change: () => (changes += 1) })
}

const row = (page, title) => page.locator('.sidebar-row:not(.pinned):not(.overlay)').filter({ has: page.getByText(title, { exact: true }) })
const pinned = (page, title) => page.locator('.sidebar-row.pinned').filter({ has: page.getByText(title, { exact: true }) })
async function drag(page, from, to, part = 0.5, steps = 6) {
  await from.scrollIntoViewIfNeeded()
  const a = await from.boundingBox()
  const b = await to.boundingBox()
  await page.mouse.move(a.x + 60, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + 66, a.y + a.height / 2 + 6, { steps: 3 })
  await page.mouse.move(b.x + 60, b.y + b.height * part, { steps })
  await page.waitForTimeout(120)
  // Without the notice of an earlier step, which goes away by itself just now or not.
  const during = (await snapshot(page)).replace(/<div class="toast" role="status">.*?<\/div>/, '')
  await page.mouse.up()
  await page.waitForTimeout(350)
  return during
}

// What the user sees and what a screen reader reads, without numbers and
// transitions that the drag and drop library makes up for itself.
const snapshot = (page) =>
  page.evaluate(() => {
    const copy = document.getElementById('root').cloneNode(true)
    const inputs = [...document.querySelectorAll('#root input, #root textarea')].map((field) => `${field.className}=${field.value}`)
    // Of sidebar rows outside the visible part only the text counts. The icons
    // of the visible ones are compared in the picture.
    const far = [...document.querySelectorAll('#root .sidebar-row')].map((row) => {
      const { top, bottom } = row.getBoundingClientRect()
      return bottom < 0 || top > window.innerHeight
    })
    copy.querySelectorAll('.sidebar-row').forEach((row, index) => far[index] && row.replaceChildren(...row.querySelectorAll('.sidebar-title, .count')))
    copy.querySelectorAll('iframe').forEach((frame) => frame.removeAttribute('src'))
    copy.querySelectorAll('[id^="DndDescribedBy"], [id^="DndLiveRegion"]').forEach((hidden) => hidden.remove())
    const html = copy.innerHTML.replace(/aria-describedby="[^"]*"/g, '').replace(/transition: transform [^;"]*;? ?/g, '').replace(/ style=""| aria-pressed="true"/g, '').replace(/  +/g, ' ')
    return `${html}\n${inputs.join('\n')}\nfocus: ${document.activeElement?.className}`
  })
const dataOf = ({ db, file }) =>
  [readFileSync(file, 'utf8'), ...['items', 'columns', 'tasks', 'notes', 'pages', 'settings'].map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()))].join('\n')

const rowAt = (page, index) => page.locator('.sidebar-row:not(.pinned):not(.overlay)').nth(index)
const steps = {
  'at the start': async () => {},
  'fold a folder': ({ page }) => rowAt(page, 0).click(),
  'unfold it': ({ page }) => rowAt(page, 0).click(),
  'drag an entry before another': ({ page }) => drag(page, rowAt(page, 3), rowAt(page, 9), 0.1),
  'drag an entry after another': ({ page }) => drag(page, rowAt(page, 12), rowAt(page, 5), 0.9),
  'drag an entry onto a folder': async ({ page }) => drag(page, page.locator('.sidebar-row[data-drop-folder]:not(.pinned)').nth(8), page.locator('.sidebar-row:not(.pinned):has(.chevron)').nth(1), 0.6),
  'drag a folder into itself': ({ page }) => drag(page, rowAt(page, 0), rowAt(page, 1), 0.5),
  'drag an entry over the pinned ones': ({ page }) => drag(page, rowAt(page, 6), pinned(page, 'Big list'), 0.5),
  'drag an entry out of the sidebar': ({ page }) => drag(page, rowAt(page, 6), page.locator('.view-header h1'), 0.5),
  'drag an entry to the end': async ({ page }) => {
    await page.locator('.sidebar-items').evaluate((list) => list.scrollTo(0, 1e6))
    const last = page.locator('.sidebar-row:not(.pinned)').last()
    return drag(page, page.locator('.sidebar-row:not(.pinned)').nth(-6), last, 1.3)
  },
  'scroll to the middle': ({ page }) => page.locator('.sidebar-items').evaluate((list) => list.scrollTo(0, list.scrollHeight / 2)),
  'scroll back': ({ page }) => page.locator('.sidebar-items').evaluate((list) => list.scrollTo(0, 0)),
  'rename with F2': async ({ page }) => {
    await rowAt(page, 2).press('F2')
    await page.keyboard.type('Renamed entry')
    await page.keyboard.press('Enter')
  },
  'cancel a rename': async ({ page }) => {
    await rowAt(page, 2).dblclick()
    await page.keyboard.type('Never saved')
    await page.keyboard.press('Escape')
  },
  'jump over many rows with the tab key': async ({ page }) => {
    await rowAt(page, 2).focus()
    for (let i = 0; i < 60; i += 1) await page.keyboard.press('Tab')
  },
  'open the menu': ({ page }) => rowAt(page, 4).click({ button: 'right' }),
  'change the color': ({ page }) => page.click('.color-row button[title="pink"]'),
  'close the menu': ({ page }) => page.keyboard.press('Escape'),
  'filter': async ({ page }) => {
    await page.click('.sidebar-tools button[title="Filter entries"]')
    await page.keyboard.type('garden')
  },
  'filter without a match': ({ page }) => page.keyboard.type('zzz'),
  'close the filter': ({ page }) => page.keyboard.press('Escape'),
  'open the big list': ({ page }) => pinned(page, 'Big list').click(),
  'open a task': ({ page }) => page.locator('.task-row').nth(5).click(),
  'type a title': async ({ page }) => {
    await page.click('.panel-title')
    await page.keyboard.type(' typed text')
  },
  'change the date and priority': async ({ page }) => {
    await page.fill('#task-due', '2030-05-06')
    await page.click('.segmented button >> nth=2')
  },
  'write a description': ({ page }) => page.fill('#task-description', 'Some words'),
  'tick a task': ({ page }) => page.locator('.task-row .check').nth(3).click(),
  'untick a done task': ({ page }) => page.locator('.task-row.done .check').nth(2).click(),
  'close the panel': ({ page }) => page.keyboard.press('Escape'),
  'drag a task': ({ page }) => drag(page, page.locator('.task-row').nth(1), page.locator('.task-row').nth(7)),
  'sort by date': ({ page }) => page.selectOption('.sort-select select', 'due'),
  'sort by hand': ({ page }) => page.selectOption('.sort-select select', 'manual'),
  'add a task': async ({ page }) => {
    await page.fill('.add-task input', 'Added task')
    await page.press('.add-task input', 'Enter')
  },
  'delete a task': async ({ page }) => {
    await page.locator('.task-row').nth(4).click()
    await page.click('.task-panel button[title="Delete task"]')
  },
  'undo': ({ page }) => page.click('.toast .text-button'),
  'fold the done tasks': ({ page }) => page.click('.section-toggle'),
  'open the big board': ({ page }) => pinned(page, 'Big board').click(),
  'open a card': ({ page }) => page.locator('.card').nth(2).click(),
  'type a card title': async ({ page }) => {
    await page.click('.panel-title')
    await page.keyboard.type(' typed card')
    await page.keyboard.press('Escape')
  },
  'drag a card in its column': ({ page }) => drag(page, page.locator('.column >> nth=0').locator('.card').nth(1), page.locator('.column >> nth=0').locator('.card').nth(4)),
  'drag a card to another column': ({ page }) => drag(page, page.locator('.column >> nth=0').locator('.card').nth(1), page.locator('.column >> nth=1').locator('.card').nth(3)),
  'drag a column': ({ page }) => drag(page, page.locator('.column-header').nth(0), page.locator('.column-header').nth(1)),
  'add a card': async ({ page }) => {
    await page.locator('.column-add-button').first().click()
    await page.keyboard.type('Added card')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
  },
  'add and rename a column': async ({ page }) => {
    await page.click('.add-column')
    await page.locator('.column-header input').waitFor()
    await page.keyboard.type('New name')
    await page.keyboard.press('Enter')
  },
  'delete a column': ({ page }) => page.locator('.column-delete').nth(1).evaluate((button) => button.click()),
  'undo the column': ({ page }) => page.keyboard.press('Control+z'),
  'search': async ({ page }) => {
    await page.keyboard.press('Control+k')
    await page.keyboard.type('garden')
  },
  'pick the third result': async ({ page }) => {
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
  },
  'open a task from the search': async ({ page }) => {
    await page.keyboard.press('Control+k')
    await page.keyboard.type('typed card')
    // The first result, which Enter opens.
    await page.locator('.search-results li:first-child .search-name mark', { hasText: /^typed card$/ }).waitFor()
    await page.keyboard.press('Enter')
    await page.locator('.card.selected').waitFor()
  },
  'open a note and type': async ({ page }) => {
    await pinned(page, 'Small note').click()
    await page.locator('.note-content p').first().click()
    await page.keyboard.type('Typed into the note ')
    await page.waitForTimeout(600)
  },
  'change the note from outside': async ({ page, store, ids, change }) => {
    store.setNoteMarkdown(ids.smallNote, '# From outside\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    change()
    await page.getByText('From outside').waitFor()
  },
  'open the big note': async ({ page }) => {
    await pinned(page, 'Big note').click()
    await page.locator('.note-content p').first().waitFor()
  },
  'type into the big note': async ({ page }) => {
    await page.locator('.note-content p').nth(2).click()
    await page.keyboard.type('Typed text ')
    await page.keyboard.press('Control+b')
    await page.keyboard.type('bold')
    await page.waitForTimeout(600)
  },
  'open a note with many tables': async ({ page }) => {
    await pinned(page, 'Report with tables').click()
    await page.locator('.note-content td').first().waitFor()
  },
  'type into a table': async ({ page }) => {
    await page.locator('.note-content td').nth(5).click()
    await page.keyboard.type('Cell ')
    await page.waitForTimeout(600)
  },
  'make a list and leave at once': async ({ page }) => {
    await page.locator('.note-content p').first().click()
    await page.click('.note-toolbar button[title^="Bullet list"]')
    await page.keyboard.type('point')
    await pinned(page, 'Small list').click()
  },
  'open a Markdown file': async ({ page }) => {
    await pinned(page, 'Report file.md').click()
    await page.locator('.note-content td').first().waitFor()
  },
  'type into the file': async ({ page }) => {
    await page.locator('.note-content p').first().click()
    await page.keyboard.type('Typed into the file ')
    await page.waitForTimeout(600)
  },
  'open a page': ({ page }) => pinned(page, 'Big page').click(),
  'edit its HTML': async ({ page }) => {
    await page.click('.view-header button:has-text("Edit HTML")')
    await page.locator('.page-source').press('Control+Home')
    await page.keyboard.type('<b>new</b>')
    await page.click('.view-header button:has-text("Show page")')
  },
  'change a task from outside': async ({ page, store, ids, change }) => {
    await pinned(page, 'Small list').click()
    await page.locator('.task-row').first().waitFor()
    store.createTask(ids.smallList, null, 'Task from outside')
    store.createItem('list', 'List from outside', null)
    change()
    await page.locator('.task-row').getByText('Task from outside').waitFor()
  },
  'open the overview': ({ page }) => page.click('.sidebar-tools button[title="Overview"]'),
  'complete a due task': ({ page }) => page.locator('.due-group .check').first().click(),
  'create a list': async ({ page }) => {
    await page.click('.sidebar-new > button')
    await page.locator('.new-menu button', { hasText: 'List' }).click()
    await page.locator('.sidebar-row input').fill('Created list')
    await page.keyboard.press('Enter')
  },
  'delete a folder with content': async ({ page }) => {
    await page.locator('.sidebar-items').evaluate((list) => list.scrollTo(0, 0))
    // Rows far away have no icons until they come near. The first folder must
    // be complete, or its arrow is looked for further down.
    await page.waitForTimeout(150)
    const first = await page.locator('.sidebar-row:not(.pinned)').first().locator('.chevron').count()
    if (first !== 1) throw new Error('The first folder has no arrow after scrolling')
    await page.locator('.sidebar-row:not(.pinned):has(.chevron)').nth(0).click({ button: 'right' })
    await page.locator('.item-menu .danger').click()
    await page.locator('.choice-dialog .danger').click()
  },
  'open the trash': ({ page }) => page.locator('.sidebar-link', { hasText: 'Trash' }).click(),
  'restore from the trash': ({ page }) => page.locator('.trash-list .ghost-button', { hasText: 'Restore' }).first().click(),
  'open the settings': ({ page }) => page.locator('.sidebar-link', { hasText: 'Settings' }).click()
}

// Counts the pixels that a person could see as different. The smoothing of
// letters may differ by a few shades without any change.
const judge = await (await browser.newContext()).newPage()
const differentPixels = (pictures) =>
  judge.evaluate(async (sources) => {
    const [a, b] = await Promise.all(
      sources.map(async (source) => {
        const image = new Image()
        image.src = `data:image/png;base64,${source}`
        await image.decode()
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
        canvas.drawImage(image, 0, 0)
        return canvas.getImageData(0, 0, image.width, image.height).data
      })
    )
    let count = 0
    let most = 0
    for (let i = 0; i < a.length; i += 4) {
      const shades = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
      most = Math.max(most, shades)
      if (shades > 24) count += 1
    }
    return { count, most }
  }, pictures.map((picture) => picture.toString('base64')))

let different = 0
let compared = 0
// FROM and TO name the first and the last step, to look at a part only.
const names = Object.keys(steps)
const first = Math.max(0, names.indexOf(process.env.FROM))
const last = names.includes(process.env.TO) ? names.indexOf(process.env.TO) : names.length - 1
for (const name of names.slice(first, last + 1)) {
  const step = steps[name]
  const during = await Promise.all(
    sides.map((target) =>
      step(target).catch((error) => {
        throw new Error(`"${name}" failed on the side "${target.side}": ${error.message}`)
      })
    )
  )
  // Until nothing moves any more.
  await Promise.all(sides.map(({ page }) => page.waitForTimeout(250)))
  const notice = (page) => page.evaluate(() => document.querySelector('.toast')?.textContent ?? '')
  const look = () =>
    Promise.all(
      sides.map(async (target, side) => ({
        noticeBefore: await notice(target.page),
        during: typeof during[side] === 'string' ? during[side] : '',
        html: await snapshot(target.page),
        data: dataOf(target),
        picture: await target.page.screenshot({ animations: 'disabled', caret: 'hide' }),
        noticeAfter: await notice(target.page)
      }))
    )
  let views = await look()
  // The notice at the bottom goes away by itself. When that happens just now,
  // both sides are looked at once more.
  if (new Set(views.flatMap((view) => [view.noticeBefore, view.noticeAfter])).size > 1) {
    console.log(`"${name}": the notice went away during the look, looking again`)
    await Promise.all(sides.map(({ page }) => page.waitForTimeout(500)))
    views = await look()
  }
  for (const part of ['during', 'html', 'data', 'picture']) {
    const [a, b] = views.map((view) => view[part])
    compared += 1
    if (part === 'picture') {
      const { count, most } = await differentPixels([a, b])
      if (most > 0 && process.env.PICTURES) console.log(`"${name}": ${count} pixels, up to ${most} shades`)
      if (count === 0) continue
    } else if (a === b) continue
    different += 1
    let at = 0
    while (a[at] === b[at]) at += 1
    console.log(`DIFFERENT ${part} after "${name}"`, part === 'picture' ? '' : `\n  before: ${a.slice(Math.max(0, at - 120), at + 160)}\n  after:  ${b.slice(Math.max(0, at - 120), at + 160)}`)
    if (process.env.PICTURES && part === 'picture') views.forEach((view, side) => writeFileSync(join(process.env.PICTURES, `${name} ${side}.png`), view.picture))
  }
  // After a difference in the data everything else would differ as well.
  if (views[0].data !== views[1].data) break
}
console.log(`${last - first + 1} steps, ${compared} comparisons, ${different} different.`)
process.exit(different === 0 ? 0 : 1)
