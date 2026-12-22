import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const CHECK_MS = 1000
// The first change is shown at once. While a script saves many times a second,
// the window loads only this often.
const PAUSE_MS = 1000

// Calls back when another program has saved something in the data file. A call
// back that fails, for example because the file is locked, is tried again.
// Returns a function that stops the calls.
export function watchData(db: DatabaseSync, file: string, onChange: () => void): () => void {
  // This number changes when another program has saved something, but not when
  // this one has.
  const readVersion = db.prepare('PRAGMA data_version')
  const dataVersion = (): unknown => readVersion.get()?.data_version
  let seen = dataVersion()
  let lastChange = 0
  const check = (): void => {
    try {
      const version = dataVersion()
      if (version === seen) return
      lastChange = Date.now()
      onChange()
      seen = version
    } catch (error) {
      console.error(error)
    }
  }

  // Windows tells at once when a program closes the data file after writing, as
  // the command line tool does. The regular check stays for everything else.
  const timer = setInterval(check, CHECK_MS)
  let soon: NodeJS.Timeout | undefined
  const name = basename(file)
  let watcher: FSWatcher | undefined
  try {
    watcher = watch(dirname(file), (_event, changed) => {
      if (changed !== null && !changed.startsWith(name)) return
      // Several writes in a row are looked at together.
      const pause = Math.min(PAUSE_MS, Math.max(10, lastChange + PAUSE_MS - Date.now()))
      soon ??= setTimeout(() => {
        soon = undefined
        check()
      }, pause)
    })
    watcher.on('error', (error) => console.error(error))
  } catch (error) {
    console.error(error)
  }

  return () => {
    clearInterval(timer)
    clearTimeout(soon)
    watcher?.close()
  }
}
