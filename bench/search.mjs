// Searching like a user does: open the search window (it asks with an empty
// text), then type a word letter by letter. The search has nothing in memory at
// the start of a run, because every run makes a new store. The database and the
// files are warm on both sides. "review" is found in so many entries that the
// new search can stop early. "zebra" is nowhere, so it has to read every text.
// "Blocked" is the longest time the app's main process could do nothing else.
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { fillDatabase } from './data.mjs'
import { RUNS, addSample, loadModules, readArguments, report, tempFolder } from './lib.mjs'

const { checkouts, size } = readArguments()
// Fast typing: 80 ms between the letters, the first one 300 ms after opening.
const BEFORE_TYPING_MS = 300
const BETWEEN_LETTERS_MS = 80
// A word that is everywhere and one that is nowhere.
const WORDS = ['review', 'zebra']
const folder = tempFolder()
const sides = {}
for (const [side, checkout] of Object.entries(checkouts)) {
  const modules = await loadModules(checkout)
  const db = modules.openDatabase(join(folder, `${side}.db`))
  fillDatabase(db, size)
  sides[side] = { db, createStore: modules.createStore }
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

// Runs `work` and returns the time it took and the longest time without a
// pause until `ms` later.
async function watch(ms, work) {
  const start = performance.now()
  let last = start
  let longest = 0
  let stop = false
  const beat = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
    if (!stop) setImmediate(beat)
  }
  setImmediate(beat)
  const result = work()
  const time = performance.now() - start
  await wait(Math.max(0, ms - time))
  stop = true
  return { time, longest, result }
}

const samples = {}
const memory = {}
// Node only hands out its garbage collector when it is asked for it.
setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc')
const mb = () => {
  gc()
  return process.memoryUsage().heapUsed / 1e6
}
for (let run = 0; run < RUNS + 1; run += 1) {
  for (const word of WORDS) {
    const letters = [...word].map((_, index) => word.slice(0, index + 1))
    const answers = {}
    for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
      const { db, createStore } = sides[side]
      const add = (name, value) => run > 0 && addSample(samples, name, side, value)

      // Opening and typing without any pause: all the work there is.
      const store = createStore(db)
      const empty = mb()
      const start = performance.now()
      store.search('')
      const results = letters.map((text) => store.search(text))
      add(`all work: ${letters.length + 1} searches for "${word}"`, performance.now() - start)
      answers[side] = JSON.stringify(results)
      // "zebra" is nowhere, so after it every text has been read.
      if (word === 'zebra' && run > 0) addSample(memory, 'memory kept after the search', side, Math.max(0.001, mb() - empty))

      // PAUSES=0 leaves out the part with pauses, which takes most of the time.
      if (process.env.PAUSES === '0') continue
      // The same with the pauses of a fast typist.
      const typed = createStore(db)
      const opened = await watch(BEFORE_TYPING_MS, () => typed.search(''))
      const typing = []
      for (const text of letters) typing.push(await watch(BETWEEN_LETTERS_MS, () => typed.search(text)))
      add(`with pauses, "${word}": the window waits for the answers`, opened.time + typing.reduce((sum, letter) => sum + letter.time, 0))
      add(`with pauses, "${word}": first letter`, typing[0].time)
      add(`with pauses, "${word}": slowest letter`, Math.max(...typing.map((letter) => letter.time)))
      add(`with pauses, "${word}": longest time blocked after opening`, opened.longest)
      if (JSON.stringify(typing.map((letter) => letter.result)) !== answers[side]) console.log(`DIFFERENT with pauses: ${side}`)
    }
    if (answers.before !== answers.after) console.log('DIFFERENT RESULT')
  }
}
const result = process.env.RESULT
report(`Search window, nothing in memory, ${size} data`, samples)
if (result) process.env.RESULT = result.replace('.json', '-memory.json')
report(`Memory, ${size} data`, memory, 'MB')
for (const { db } of Object.values(sides)) db.close()
