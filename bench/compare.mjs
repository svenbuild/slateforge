// Does the same random things in two checkouts and stops when any answer of
// the store differs. Usage: node bench/compare.mjs <folder before> <folder after>
import { randomFrom } from './data.mjs'
import { loadModules, readArguments } from './lib.mjs'

const STEPS = Number(process.env.STEPS ?? 3000)
const { checkouts } = readArguments()
const stores = []
for (const checkout of Object.values(checkouts)) {
  const { createStore, openDatabase, runCommand } = await loadModules(checkout)
  const store = createStore(openDatabase(':memory:'))
  stores.push({ store, runCommand })
}

const random = randomFrom(Number(process.env.SEED ?? 1))
const below = (limit) => Math.floor(random() * limit)
const pick = (list) => list[below(list.length)]
const WORDS = ['Garden', 'plan', 'Ärger', 'kitchen', 'R&D', 'budget', 'İstanbul', 'a\nb', '100%', '<b>']
const words = () => Array.from({ length: 1 + below(4) }, () => pick(WORDS)).join(' ')
// Mostly ids that exist, sometimes others.
const id = () => 1 + below(120)
const ids = () => [...new Set(Array.from({ length: below(12) }, id))]
const parent = () => (below(3) === 0 ? null : id())

const WRITES = {
  createItem: () => [pick(['board', 'list', 'note', 'page', 'file', 'folder', 'folder', 'folder']), words(), parent()],
  updateItem: () => [id(), pick([{ title: words() }, { collapsed: true }, { pinned: true }, { sortMode: 'due' }])],
  setItemOrder: () => [parent(), ids()],
  deleteItem: () => [id(), below(2) === 0],
  createColumn: () => [id(), words()],
  renameColumn: () => [id(), words()],
  setColumnOrder: () => [id(), ids()],
  deleteColumn: () => [id()],
  createTask: () => [id(), below(2) === 0 ? null : id(), words()],
  updateTask: () => [id(), pick([{ title: words() }, { done: true }, { description: words() }, { dueDate: '2026-05-01' }])],
  setTaskOrder: () => [id(), below(2) === 0 ? null : id(), ids()],
  deleteTask: () => [id()],
  setNoteMarkdown: () => [id(), words()],
  createNote: () => [words(), parent(), words()],
  savePage: () => [id(), `<p>${words()}</p>`],
  createPage: () => [words(), parent(), `<p>${words()}</p>`],
  restore: () => [pick(['item', 'column', 'task']), id()],
  purge: () => [pick(['item', 'column', 'task']), id()],
  setLastItem: () => [id()],
  setTheme: () => [pick(['dark', 'light'])]
}
const READS = {
  listItems: () => [],
  listProgress: () => [],
  listTrash: () => [],
  getSettings: () => [],
  getStats: () => [],
  listDueTasks: () => ['2026-12-31'],
  getBoard: () => [id()],
  listTasks: () => [id()],
  getNote: () => [id()],
  getNoteText: () => [id()],
  getPage: () => [id()],
  getFilePath: () => [id()],
  search: () => [pick([...WORDS, 'k', 'i', 'a b', 'plan garden', 'x'])]
}
// Times differ between the two sides. Equal ones leave the order open.
const clean = (value) => JSON.stringify(value)?.replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"time"')

const realNow = Date.prototype.toISOString
let clock = 0
Date.prototype.toISOString = () => realNow.call(new Date(1_700_000_000_000 + clock))

let answers = 0
let errors = 0
function both(name, args) {
  const results = stores.map(({ store, runCommand }) => {
    try {
      return clean(name === 'tree' ? runCommand(store, ['tree']) : store[name](...args))
    } catch (error) {
      return `Error: ${error.message}`
    }
  })
  answers += 1
  if (results[0]?.startsWith('Error')) errors += 1
  if (results[0] !== results[1]) throw new Error(`${name}(${JSON.stringify(args)}) differs:\n${results[0]}\n${results[1]}`)
}
for (let step = 0; step < STEPS; step += 1) {
  clock += 1000
  const name = pick(Object.keys(WRITES))
  both(name, WRITES[name]())
  for (const read of Object.keys(READS)) both(read, READS[read]())
  both('tree', [])
}
console.log(`${answers} answers compared, all the same (${errors} of them the same error).`)
