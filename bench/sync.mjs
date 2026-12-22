// How long it takes until the running app notices a change of the command line
// tool. The time starts when the change can be read from the data file. "before"
// is the check once a second that the app did until now, "after" is watchData of
// this checkout. The tool runs as a process of its own, because Windows reports
// a change when the file is closed.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
const folder = tempFolder()
const { openDatabase } = await loadModules(checkouts.after)
const { watchData } = await import(pathToFileURL(join(checkouts.after, 'src/main/watch.ts')).href)

const file = join(folder, 'slateforge.db')
const db = openDatabase(file)
const ids = fillDatabase(db, size)
const runTool = (...words) =>
  spawn(process.execPath, [join(checkouts.after, 'out/main/cli.js'), ...words], {
    env: { ...process.env, SLATEFORGE_DATA_DIR: folder },
    windowsHide: true,
    stdio: 'ignore'
  })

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
  const readVersion = db.prepare('PRAGMA data_version')
  const old = readVersion.get().data_version
  runTool('createTask', String(ids.smallList), 'null', `Task ${run}`)
  while (readVersion.get().data_version === old) await new Promise((done) => setImmediate(done))
  const saved = performance.now()
  await Promise.all(seen)
  for (const side of ['before', 'after']) addSample(samples, 'the app notices a change of the command line tool', side, noticed[side] - saved)
}
report(`Change from outside, ${size} data`, samples)
db.close()
