import type { StatementSync } from 'node:sqlite'
import { makeSnippet } from '../shared/logic'
import type { ItemType, SearchResult } from '../shared/types'

// Per kind of result (entries and tasks), so one kind cannot crowd out the other.
const SEARCH_LIMIT = 25
// The texts are only kept for a while after the last search, and only up to
// this many letters, tasks included. What is beyond that is read again by
// every search.
const KEEP_MS = 60_000
const MAX_KEPT = 25_000_000
// About how long the app is busy at a time while it reads the texts ahead. With
// thousands of entries, reading their titles takes some milliseconds longer.
const SLICE_MS = 5
const TASKS_AT_ONCE = 1000
const SNIPPET_RADIUS = 40
// Letters to look at on both sides of a match. Usually far more than needed.
const NEAR = 400

// A task is active when the task and its column are not in the trash. Its entry
// has to be checked as well.
export const ACTIVE_IN_ENTRY = 't.deleted_at IS NULL AND (t.column_id IS NULL OR c.deleted_at IS NULL)'

// Table with the search text of an entry. The other types only have a title.
const TEXT_TABLES: Partial<Record<ItemType, string>> = { note: 'notes', page: 'pages' }

interface Entry {
  id: number
  type: ItemType
  title: string
  lowerTitle: string
}

interface TaskText {
  id: number
  itemId: number
  lowerTitle: string
  lowerDescription: string
  changed: string
}

export interface Search {
  // `query` has no spaces around it. Runs inside a transaction.
  find: (query: string) => SearchResult[]
  // Reads ahead what the next search needs, in small pieces and in the
  // background. A search in the meantime reads the rest itself.
  prepare: () => void
  // Must be called when entries, columns or tasks change through this program.
  // Changes of other programs are noticed by the search itself.
  listsChanged: () => void
  // The same for the text of one entry.
  textChanged: (itemId: number) => void
}

// Searches in lowercase copies of all titles and texts. They stay in memory
// between the letters that the user types, so only the first search reads them.
export function createSearch(prepareStatement: (sql: string) => StatementSync): Search {
  let version: unknown
  let entries: Entry[] | null = null
  let tasks: TaskText[] = []
  let tasksComplete = false
  let taskLetters = 0
  const texts = new Map<number, string>()
  let kept = 0
  let timer: NodeJS.Timeout | undefined
  let nextPiece: NodeJS.Immediate | undefined

  const clearLists = (): void => {
    entries = null
    tasks = []
    tasksComplete = false
    taskLetters = 0
  }
  const clear = (): void => {
    clearLists()
    texts.clear()
    kept = 0
  }

  const readText = (entry: Entry): string => {
    const table = TEXT_TABLES[entry.type]
    if (!table) return ''
    const row = prepareStatement(`SELECT content_text FROM ${table} WHERE item_id = ?`).get(entry.id)
    return (row?.content_text as string | undefined) ?? ''
  }

  const lowerText = (entry: Entry): string => {
    if (!TEXT_TABLES[entry.type]) return ''
    let text = texts.get(entry.id)
    if (text === undefined) {
      text = readText(entry).toLowerCase()
      if (kept + taskLetters + text.length <= MAX_KEPT) {
        texts.set(entry.id, text)
        kept += text.length
      }
    }
    return text
  }

  // The part of a text around the first match. It is long enough for
  // makeSnippet to give the same result as for the whole, maybe very long text.
  const nearMatch = (text: string, lower: string, needle: string): string => {
    const words = needle.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const match = new RegExp(words.join('\\s+')).exec(lower)
    // A few letters get longer in lowercase. Then the places do not fit.
    if (!match || lower.length !== text.length) return text
    const start = Math.max(0, match.index - NEAR)
    const end = Math.min(text.length, match.index + match[0].length + NEAR)
    const enough = (part: string): boolean => part.replace(/\s+/g, ' ').trim().length > SNIPPET_RADIUS + 1
    if (start > 0 && !enough(text.slice(start, match.index))) return text
    if (end < text.length && !enough(text.slice(match.index + match[0].length, end))) return text
    return text.slice(start, end)
  }

  // Forgets everything when another program has saved something.
  const refresh = (): void => {
    clearTimeout(timer)
    timer = setTimeout(clear, KEEP_MS)
    timer.unref()
    // This number changes when another program has saved something.
    const now = prepareStatement('PRAGMA data_version').get()?.data_version
    if (now !== version) clear()
    version = now
  }

  const loadEntries = (): Entry[] =>
    (entries ??= prepareStatement("SELECT id, type, title FROM live_items WHERE type <> 'folder' ORDER BY position, id")
      .all()
      .map((row) => ({
        id: row.id as number,
        type: row.type as ItemType,
        title: row.title as string,
        lowerTitle: (row.title as string).toLowerCase()
      })))

  // Reads some more tasks. The newest come first once all of them are there.
  const loadSomeTasks = (): void => {
    const rows = prepareStatement(
      `SELECT t.id, t.item_id, t.title, t.description, t.updated_at
       FROM tasks t LEFT JOIN columns c ON c.id = t.column_id
       WHERE t.id > ? AND ${ACTIVE_IN_ENTRY}
       ORDER BY t.id LIMIT ?`
    ).all(tasks.at(-1)?.id ?? 0, TASKS_AT_ONCE)
    for (const row of rows) {
      tasks.push({
        id: row.id as number,
        itemId: row.item_id as number,
        lowerTitle: (row.title as string).toLowerCase(),
        lowerDescription: (row.description as string).toLowerCase(),
        changed: row.updated_at as string
      })
      taskLetters += (row.title as string).length + (row.description as string).length
    }
    if (rows.length === TASKS_AT_ONCE) return
    tasks.sort((a, b) => (a.changed === b.changed ? a.id - b.id : a.changed < b.changed ? 1 : -1))
    tasksComplete = true
  }

  // Reads for a moment and goes on when the app had time for other things.
  const readAhead = (): void => {
    try {
      refresh()
      const stop = performance.now() + SLICE_MS
      const missing = loadEntries().filter((entry) => TEXT_TABLES[entry.type] && !texts.has(entry.id))
      while (performance.now() < stop) {
        if (!tasksComplete && taskLetters <= MAX_KEPT) {
          loadSomeTasks()
          continue
        }
        const entry = missing.pop()
        if (!entry) return
        lowerText(entry)
        // The memory is full.
        if (!texts.has(entry.id)) return
      }
      nextPiece = setImmediate(readAhead)
      nextPiece.unref()
    } catch {
      // The data file is closed or locked. The next search reads it itself.
      clear()
    }
  }

  // Matches in the title come first. Apart from that the order stays.
  const best = <T extends { lowerTitle: string }>(rows: T[], needle: string, inText: (row: T) => boolean): T[] => {
    const inTitle: T[] = []
    const others: T[] = []
    for (const row of rows) {
      if (row.lowerTitle.includes(needle)) inTitle.push(row)
      else if (others.length < SEARCH_LIMIT && inText(row)) others.push(row)
      if (inTitle.length === SEARCH_LIMIT) break
    }
    return [...inTitle, ...others].slice(0, SEARCH_LIMIT)
  }

  return {
    find(query) {
      const needle = query.toLowerCase()
      clearImmediate(nextPiece)
      refresh()
      const entries = loadEntries()
      while (!tasksComplete) loadSomeTasks()
      const entryOf = new Map(entries.map((entry) => [entry.id, entry]))
      const inText = (entry: Entry): boolean => lowerText(entry).includes(needle)
      const snippet = (text: string, lower: string): SearchResult['snippet'] =>
        lower.includes(needle) ? makeSnippet(nearMatch(text, lower, needle), query, SNIPPET_RADIUS) : null
      const inDescription = (task: TaskText): boolean => task.lowerDescription.includes(needle)
      const results = [
        ...best(entries, needle, inText).map(
          (entry): SearchResult => ({
            kind: 'item',
            itemId: entry.id,
            itemType: entry.type,
            itemTitle: entry.title,
            taskId: null,
            title: entry.title,
            snippet: snippet(readText(entry), lowerText(entry))
          })
        ),
        ...best(tasks.filter((task) => entryOf.has(task.itemId)), needle, inDescription).map((task): SearchResult => {
          const entry = entryOf.get(task.itemId) as Entry
          const row = prepareStatement('SELECT title, description FROM tasks WHERE id = ?').get(task.id)
          return {
            kind: 'task',
            itemId: entry.id,
            itemType: entry.type,
            itemTitle: entry.title,
            taskId: task.id,
            title: row?.title as string,
            snippet: snippet(row?.description as string, task.lowerDescription)
          }
        })
      ]
      if (taskLetters > MAX_KEPT) clearLists()
      return results
    },
    prepare() {
      clearImmediate(nextPiece)
      nextPiece = setImmediate(readAhead)
      nextPiece.unref()
    },
    listsChanged: clearLists,
    textChanged(itemId) {
      kept -= texts.get(itemId)?.length ?? 0
      texts.delete(itemId)
    }
  }
}
