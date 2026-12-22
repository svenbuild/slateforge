// The command line tool as a whole: from the start of the process to its end.
// Everything runs on a database of its own in a temp folder.
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
const folder = tempFolder()
let ids
for (const [side, checkout] of Object.entries(checkouts)) {
  mkdirSync(join(folder, side, 'data'), { recursive: true })
  const { openDatabase } = await loadModules(checkout)
  const db = openDatabase(join(folder, side, 'data', 'slateforge.db'))
  ids = fillDatabase(db, size)
  db.close()
}

function runCli(side, words) {
  const start = performance.now()
  const result = spawnSync(process.execPath, [join(checkouts[side], 'out/main/cli.js'), ...words], {
    env: { ...process.env, SLATEFORGE_DATA_DIR: join(folder, side, 'data') },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1e9
  })
  const time = performance.now() - start
  if (result.status !== 0) throw new Error(`${side} ${words[0]}: ${result.stderr}`)
  return { time, output: result.stdout }
}

// The top level with the last entry at the front, so every place changes.
const movedOrder = (side) => {
  const db = new DatabaseSync(join(folder, side, 'data', 'slateforge.db'))
  const rows = db.prepare('SELECT id FROM items WHERE parent_id IS NULL AND deleted_at IS NULL ORDER BY position, id').all()
  db.close()
  const order = rows.map((row) => row.id)
  return JSON.stringify([order.at(-1), ...order.slice(0, -1)])
}
const commands = {
  'node starts and does nothing': null,
  help: ['help'],
  tree: ['tree'],
  listItems: ['listItems'],
  search: ['search', 'kitchen paint'],
  createTask: ['createTask', String(ids.smallList), 'null', 'New task'],
  setItemOrder: (side) => ['setItemOrder', 'null', movedOrder(side)]
}

const samples = {}
for (const [name, words] of Object.entries(commands)) {
  for (let run = 0; run < RUNS + 1; run += 1) {
    const outputs = {}
    for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
      let time
      if (words) {
        const result = runCli(side, typeof words === 'function' ? words(side) : words)
        time = result.time
        outputs[side] = result.output
      } else {
        const start = performance.now()
        spawnSync(process.execPath, ['-e', '0'], { windowsHide: true })
        time = performance.now() - start
      }
      if (run > 0) addSample(samples, name, side, time)
    }
    if (outputs.before !== outputs.after) console.log(`DIFFERENT OUTPUT: ${name}`)
  }
}
report(`Command line tool, ${size} data`, samples)
