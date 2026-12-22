// How long it takes until the running app notices a change of the command line
// tool, measured from the moment it is saved. "before" is the check once a second
// that the app did until now, "after" is watchData of this checkout.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
const folder = tempFolder()
const { openDatabase, createStore } = await loadModules(checkouts.after)
const { watchData } = await import(pathToFileURL(join(checkouts.after, 'src/main/watch.ts')).href)

const file = join(folder, 'slateforge.db')
const db = openDatabase(file)
const ids = fillDatabase(db, size)
// A connection of its own, like the command line tool has.
const toolDb = openDatabase(file)
const tool = createStore(toolDb)

const watchers = {
  before(onChange) {
    const readVersion = db.prepare('PRAGMA data_version')
    let seen = readVersion.get().data_version
    const timer = setInterval(() => {
      const version = readVersion.get().data_version
      if (version === seen) return
      onChange()
      seen = version
    }, 1000)
    return () => clearInterval(timer)
  },
  after: (onChange) => watchData(db, file, onChange)
}

const samples = {}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
for (let run = 0; run < RUNS; run += 1) {
  const noticed = {}
  // Both watch at the same time, so both see the very same change.
  const seen = Object.entries(watchers).map(([side, start]) => {
    let stop
    return new Promise((done) => {
      stop = start(() => {
        noticed[side] ??= performance.now()
        done()
      })
    }).then(() => stop())
  })
  // The change falls on any moment between two checks.
  await wait(300 + ((run * 370) % 1000))
  tool.createTask(ids.smallList, null, `Task ${run}`)
  const saved = performance.now()
  await Promise.all(seen)
  for (const side of ['before', 'after']) addSample(samples, 'the app notices a change of the command line tool', side, noticed[side] - saved)
}
report(`Change from outside, ${size} data`, samples)
db.close()
toolDb.close()
