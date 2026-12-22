// Commands of the store, called directly: what the app window waits for.
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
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
const byFolder = Map.groupBy(items, (item) => item.parentId)
const fullest = [...byFolder].filter(([parent]) => parent !== null).sort((a, b) => b[1].length - a[1].length)[0]
// Drops the last one at the front, so every place in the order changes.
const lastToFront = (ids) => [ids.at(-1), ...ids.slice(0, -1)]
const inFolder = (store, parentId) => store.listItems().filter((item) => item.parentId === parentId).map((item) => item.id)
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
  'change a task': {
    prepare: (store, run) => [store.listTasks(ids.smallList)[0].id, run],
    work: (store, [taskId, run]) => store.updateTask(taskId, { title: `Changed ${run}` })
  },
  'add a task': (store, run) => store.createTask(ids.smallList, null, `New ${run}`),
  'move an entry on the top level': { prepare: (store) => lastToFront(inFolder(store, null)), work: (store, order) => store.setItemOrder(null, order) },
  'move an entry in the fullest folder': {
    prepare: (store) => lastToFront(inFolder(store, fullest[0])),
    work: (store, order) => store.setItemOrder(fullest[0], order)
  },
  'move a task in a big list': {
    prepare: (store) => lastToFront(store.listTasks(ids.bigList).map((task) => task.id)),
    work: (store, order) => store.setTaskOrder(ids.bigList, null, order)
  },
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
for (const [name, scenario] of Object.entries(scenarios)) {
  const work = scenario.work ?? scenario
  if (only && !name.includes(only)) continue
  for (let run = 0; run < RUNS + 1; run += 1) {
    const results = {}
    for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
      const { store, modules } = sides[side]
      const given = scenario.prepare ? scenario.prepare(store, run) : run
      const start = performance.now()
      const result = work(store, given, modules)
      const time = performance.now() - start
      results[side] = JSON.stringify(result ?? store.listItems())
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
