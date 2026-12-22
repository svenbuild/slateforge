// Commands of the store, called directly: what the app window waits for.
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
const folder = tempFolder()
const sides = {}
let ids
for (const [side, checkout] of Object.entries(checkouts)) {
  const modules = await loadModules(checkout)
  const file = join(folder, `${side}.db`)
  if (!ids) {
    const db = modules.openDatabase(file)
    ids = fillDatabase(db, size)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    copyFileSync(file, join(folder, 'after.db'))
  }
  const db = modules.openDatabase(file)
  sides[side] = { modules, db, store: modules.createStore(db) }
}

const items = sides.before.store.listItems()
const topLevel = items.filter((item) => item.parentId === null).map((item) => item.id)
const byFolder = Map.groupBy(items, (item) => item.parentId)
const fullest = [...byFolder].filter(([parent]) => parent !== null).sort((a, b) => b[1].length - a[1].length)[0]
const words = ['r', 're', 'rev', 'revi', 'revie', 'review']

const scenarios = {
  'list all entries': (store) => store.listItems(),
  'open a small list': (store) => store.listTasks(ids.smallList),
  'open a big board': (store) => store.getBoard(ids.bigBoard),
  'open a big page': (store) => store.getPage(ids.bigPage),
  'open a small note': (store) => store.getNote(ids.smallNote),
  'save a big page': (store, run) => store.savePage(ids.bigPage, `${store.getPage(ids.bigPage)}<p>${run}</p>`),
  'task counts of all entries': (store) => store.listProgress(),
  'due tasks for the overview': (store) => store.listDueTasks('2099-01-01'),
  'read the settings': (store) => store.getSettings(),
  'statistics': (store) => store.getStats(),
  'change a task': (store, run) => store.updateTask(store.listTasks(ids.smallList)[0].id, { title: `Changed ${run}` }),
  'add a task': (store, run) => store.createTask(ids.smallList, null, `New ${run}`),
  'reorder the top level': (store) => store.setItemOrder(null, topLevel),
  'reorder the fullest folder': (store) => store.setItemOrder(fullest[0], fullest[1].map((item) => item.id)),
  'reorder a big list': (store) => store.setTaskOrder(ids.bigList, null, store.listTasks(ids.bigList).map((task) => task.id)),
  'search: type "review" (6 searches)': (store) => words.map((word) => store.search(word)),
  'search: one word': (store) => store.search('kitchen paint'),
  'search: no match': (store) => store.search('zebra crossing'),
  'search: after a note was saved': (store, run) => {
    store.setNoteMarkdown(ids.smallNote, `changed text ${run}`)
    return store.search(`text ${run}`)
  },
  'tree as text': (store, _run, modules) => modules.runCommand(store, ['tree']),
  'trash': (store) => store.listTrash()
}

const only = process.env.ONLY
const samples = {}
let different = 0
for (const [name, work] of Object.entries(scenarios)) {
  if (only && !name.includes(only)) continue
  for (let run = 0; run < RUNS + 1; run += 1) {
    const results = {}
    for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
      const { store, modules } = sides[side]
      const start = performance.now()
      const result = work(store, run, modules)
      const time = performance.now() - start
      results[side] = JSON.stringify(result)
      // The first run warms up both sides.
      if (run > 0) addSample(samples, name, side, time)
      else if (process.env.FIRST) addSample(samples, `${name} (first time)`, side, time)
    }
    if (results.before !== results.after) {
      different += 1
      console.log(`DIFFERENT RESULT: ${name}`)
    }
  }
}
report(`Store commands, ${size} data (${items.length} entries)`, samples)
console.log(different === 0 ? 'Both sides returned the same results.' : `${different} different results`)
for (const { db } of Object.values(sides)) db.close()
