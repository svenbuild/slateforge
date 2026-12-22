// Fills a database with made-up entries for the benchmarks. The same seed
// always gives the same data.

export const SIZES = {
  // Only for quick checks.
  small: { folders: 14, boards: 8, lists: 12, notes: 30, pages: 20, tasks: 400, bigTasks: 260, trash: 40 },
  // Someone who uses the app every day for some months.
  medium: { folders: 60, boards: 40, lists: 60, notes: 180, pages: 160, tasks: 3000, bigTasks: 300, trash: 300 },
  // Someone whose scripts and agents have filled it for years.
  large: { folders: 300, boards: 300, lists: 400, notes: 1000, pages: 1000, tasks: 20000, bigTasks: 1000, trash: 1500 }
}
// As much as in "large", but all folders except the first one are closed.
SIZES.folded = { ...SIZES.large, folded: true }

export function randomFrom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = (
  'plan review budget Übersicht sensor cable release garden meeting customer draft window Prüfung order invoice travel ' +
  'design board connector voltage summary report test device update number table color weekly notes Grösse kitchen paint ' +
  'photo music ticket hotel train answer question idea problem fix build deploy server client memory index search folder'
).split(' ')

export function makeText(random, count) {
  const words = []
  for (let i = 0; i < count; i += 1) words.push(WORDS[Math.floor(random() * WORDS.length)])
  return words.join(' ')
}

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })

// A note as the editor stores it, with headings, paragraphs and lists.
export function makeNote(random, blocks) {
  const content = []
  const lines = []
  for (let i = 0; i < blocks; i += 1) {
    const text = makeText(random, 8 + Math.floor(random() * 40))
    if (i % 12 === 0) {
      const heading = makeText(random, 4)
      content.push({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: heading }] })
      lines.push(heading)
    } else if (i % 5 === 0) {
      const points = [1, 2, 3].map(() => makeText(random, 6))
      content.push({ type: 'bulletList', content: points.map((point) => ({ type: 'listItem', content: [paragraph(point)] })) })
      lines.push(...points)
    } else {
      content.push(paragraph(text))
      lines.push(text)
    }
  }
  return { json: JSON.stringify({ type: 'doc', content }), text: lines.join('\n') }
}

// A report page as an agent writes it.
export function makePage(random, rows) {
  const parts = [`<h1>${makeText(random, 3)}</h1><p>${makeText(random, 40)}</p>`]
  parts.push('<style>:root { --accent: #2ec4b6; } h1 { font-size: 40px }</style>')
  parts.push('<table><thead><tr><th>Name</th><th>Value</th><th>Comment</th></tr></thead><tbody>')
  for (let i = 0; i < rows; i += 1) {
    parts.push(`<tr><td>${makeText(random, 2)}</td><td>${Math.floor(random() * 1000)}</td><td>${makeText(random, 9)} &amp; more</td></tr>\n`)
  }
  parts.push('</tbody></table>')
  return parts.join('')
}

// A report in Markdown with one small table per section, as an agent writes it.
export function makeReport(random, sections) {
  const parts = [`# ${makeText(random, 3)}`]
  for (let i = 0; i < sections; i += 1) {
    parts.push(`## ${makeText(random, 3)}`, makeText(random, 40), `| Name | Value | State | Comment |\n| --- | --- | --- | --- |`)
    const rows = Array.from({ length: 8 }, () => `| ${makeText(random, 2)} | ${Math.floor(random() * 1000)} | open | ${makeText(random, 6)} |`)
    parts[parts.length - 1] += `\n${rows.join('\n')}`
    parts.push(`- ${makeText(random, 6)}\n- **${makeText(random, 2)}** ${makeText(random, 5)}`)
  }
  return parts.join('\n\n')
}

const pageText = (html) => html.replace(/<style>.*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

function dayFromToday(offset) {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Returns the ids of the entries that the benchmarks open.
export function fillDatabase(db, sizeName, seed = 42) {
  const size = SIZES[sizeName]
  const random = randomFrom(seed)
  const pick = (list) => list[Math.floor(random() * list.length)]
  const item = db.prepare(
    `INSERT INTO items (parent_id, type, title, position, collapsed, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const column = db.prepare('INSERT INTO columns (board_id, title, position) VALUES (?, ?, ?)')
  const task = db.prepare(
    `INSERT INTO tasks (item_id, column_id, title, description, priority, due_date, done, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const time = '2026-01-01T00:00:00.000Z'
  let position = 0
  const addItem = (parentId, type, title, pinned = 0) => {
    position += 1
    return Number(item.run(parentId, type, title, position, 0, pinned, time, time).lastInsertRowid)
  }
  // Everything was changed at a moment of its own.
  let changed = Date.parse(time)
  const nextTime = () => new Date((changed += 1000 + Math.floor(random() * 100000))).toISOString()
  const addTasks = (itemId, columns, count) => {
    for (let i = 0; i < count; i += 1) {
      const due = random() < 0.4 ? dayFromToday(Math.floor(random() * 400) - 20) : null
      const description = random() < 0.5 ? makeText(random, 10 + Math.floor(random() * 40)) : ''
      const priority = pick(['low', 'medium', 'medium', 'medium', 'high'])
      task.run(itemId, columns ? pick(columns) : null, makeText(random, 5), description, priority, due, random() < 0.5 ? 1 : 0, i, time, nextTime())
    }
  }
  const addColumns = (boardId) =>
    ['To do', 'In progress', 'Done'].map((title, index) => Number(column.run(boardId, title, index).lastInsertRowid))

  db.exec('BEGIN')
  // Folders up to four levels deep.
  const folders = []
  for (let i = 0; i < size.folders; i += 1) {
    const parent = i < 10 ? undefined : pick(folders)
    const nested = parent !== undefined && parent.depth < 3
    folders.push({ id: addItem(nested ? parent.id : null, 'folder', `Folder ${i} ${makeText(random, 2)}`), depth: nested ? parent.depth + 1 : 0 })
  }
  const folder = () => pick(folders).id
  const holders = []
  for (let i = 0; i < size.boards; i += 1) {
    const id = addItem(folder(), 'board', `Board ${i} ${makeText(random, 2)}`)
    holders.push({ id, columns: addColumns(id) })
  }
  for (let i = 0; i < size.lists; i += 1) holders.push({ id: addItem(folder(), 'list', `List ${i} ${makeText(random, 2)}`), columns: null })
  const perHolder = Math.floor(size.tasks / holders.length)
  for (const holder of holders) addTasks(holder.id, holder.columns, perHolder)

  const note = db.prepare('INSERT INTO notes (item_id, content_json, content_text) VALUES (?, ?, ?)')
  for (let i = 0; i < size.notes; i += 1) {
    const { json, text } = makeNote(random, 10 + Math.floor(random() * 60))
    note.run(addItem(folder(), 'note', `Note ${i} ${makeText(random, 2)}`), json, text)
  }
  const page = db.prepare('INSERT INTO pages (item_id, html, content_text) VALUES (?, ?, ?)')
  for (let i = 0; i < size.pages; i += 1) {
    const html = makePage(random, 20 + Math.floor(random() * 200))
    page.run(addItem(folder(), 'page', `Page ${i} ${makeText(random, 2)}`), html, pageText(html))
  }

  // The entries that the benchmarks open, pinned so they are always on screen.
  const bigList = addItem(null, 'list', 'Big list', 1)
  addTasks(bigList, null, size.bigTasks)
  const bigBoard = addItem(null, 'board', 'Big board', 1)
  addTasks(bigBoard, addColumns(bigBoard), size.bigTasks)
  const smallList = addItem(null, 'list', 'Small list', 1)
  addTasks(smallList, null, 10)
  const bigNote = addItem(null, 'note', 'Big note', 1)
  const bigNoteText = makeNote(random, 1500)
  note.run(bigNote, bigNoteText.json, bigNoteText.text)
  const smallNote = addItem(null, 'note', 'Small note', 1)
  const smallNoteText = makeNote(random, 10)
  note.run(smallNote, smallNoteText.json, smallNoteText.text)
  const bigPage = addItem(null, 'page', 'Big page', 1)
  const bigHtml = makePage(random, 4000)
  page.run(bigPage, bigHtml, pageText(bigHtml))
  const report = addItem(null, 'note', 'Report with tables', 1)
  const markdown = makeReport(random, 60)
  note.run(report, JSON.stringify({ markdown }), markdown)
  if (size.folded) db.prepare("UPDATE items SET collapsed = 1 WHERE type = 'folder' AND id <> ?").run(folders[0].id)
  // Things that were deleted one by one over the time.
  const trashItem = db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?')
  for (let i = 0; i < size.trash; i += 1) trashItem.run(nextTime(), addItem(null, 'list', `Deleted ${i} ${makeText(random, 3)}`))
  db.exec('COMMIT')
  return { bigList, bigBoard, smallList, bigNote, smallNote, bigPage, report, markdown, someFolder: folders[0].id }
}
