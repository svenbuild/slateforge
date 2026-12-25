// Entry point of the command line tool (bin/slateforge.cmd). It works on the
// same data file as the app, whether the app is running or not.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { dataFolder, HELP, runCommand } from './agent'
import { createStore, openDatabase } from './db'

// The help also works where the data folder is unknown.
function answer(words: string[]): string {
  if (words.length === 0 || words[0] === 'help') return HELP
  const dataDir = dataFolder(process.env)
  const dataFile = join(dataDir, 'slateforge.db')
  if (words[0] === 'where') return dataFile
  mkdirSync(dataDir, { recursive: true })
  const db = openDatabase(dataFile)
  try {
    return runCommand(createStore(db), words)
  } finally {
    db.close()
  }
}

try {
  console.log(answer(process.argv.slice(2)))
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
