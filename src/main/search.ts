import type { StatementSync } from 'node:sqlite'
import { makeSnippet } from '../shared/logic'
import type { ItemType, SearchResult } from '../shared/types'

// Per kind of result (entries and tasks), so one kind cannot crowd out the other.
const SEARCH_LIMIT = 25
// The texts are only kept for a while after the last search, and only up to
// this many letters. Texts beyond that are read again by every search.
const KEEP_MS = 60_000
const MAX_KEPT = 100_000_000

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
  title: string
  description: string
  lowerTitle: string
  lowerDescription: string
}

export interface Search {
  // `query` has no spaces around it. Runs inside a transaction.
  find: (query: string) => SearchResult[]
  // Reads what the next search needs.
  prepare: () => void
  // Must be called when entries, columns or tasks change through this program.
  // Changes of other programs are noticed by the search itself.
  listsChanged: () => void
  // The same for the text of one entry, or without an id of any entries.
  textChanged: (itemId?: number) => void
}

// Searches in lowercase copies of all titles and texts. They stay in memory
// between the letters that the user types, so only the first search reads them.
export function createSearch(prepareStatement: (sql: string) => StatementSync): Search {
  let version: unknown
  let entries: Entry[] | null = null
  let tasks: TaskText[] | null = null
  const texts = new Map<number, string>()
  let kept = 0
  let timer: NodeJS.Timeout | undefined

  const clear = (): void => {
    entries = null
    tasks = null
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
      if (kept + text.length <= MAX_KEPT) {
        texts.set(entry.id, text)
        kept += text.length
      }
    }
    return text
  }

  const load = (): { entries: Entry[]; tasks: TaskText[] } => {
    clearTimeout(timer)
    timer = setTimeout(clear, KEEP_MS)
    timer.unref()
    // This number changes when another program has saved something.
    const now = prepareStatement('PRAGMA data_version').get()?.data_version
    if (now !== version) clear()
    version = now
    entries ??= prepareStatement("SELECT id, type, title FROM live_items WHERE type <> 'folder' ORDER BY position, id")
      .all()
      .map((row) => ({
        id: row.id as number,
        type: row.type as ItemType,
        title: row.title as string,
        lowerTitle: (row.title as string).toLowerCase()
      }))
    tasks ??= prepareStatement(
      `SELECT t.id, t.item_id, t.title, t.description
       FROM tasks t LEFT JOIN columns c ON c.id = t.column_id
       WHERE t.deleted_at IS NULL AND (t.column_id IS NULL OR c.deleted_at IS NULL)
       ORDER BY t.updated_at DESC, t.id`
    )
      .all()
      .map((row) => ({
        id: row.id as number,
        itemId: row.item_id as number,
        title: row.title as string,
        description: row.description as string,
        lowerTitle: (row.title as string).toLowerCase(),
        lowerDescription: (row.description as string).toLowerCase()
      }))
    return { entries, tasks }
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
      const { entries, tasks } = load()
      const entryOf = new Map(entries.map((entry) => [entry.id, entry]))
      const inText = (entry: Entry): boolean => lowerText(entry).includes(needle)
      const inDescription = (task: TaskText): boolean => task.lowerDescription.includes(needle)
      return [
        ...best(entries, needle, inText).map(
          (entry): SearchResult => ({
            kind: 'item',
            itemId: entry.id,
            itemType: entry.type,
            itemTitle: entry.title,
            taskId: null,
            title: entry.title,
            snippet: inText(entry) ? makeSnippet(readText(entry), query) : null
          })
        ),
        ...best(tasks.filter((task) => entryOf.has(task.itemId)), needle, inDescription).map((task): SearchResult => {
          const entry = entryOf.get(task.itemId) as Entry
          return {
            kind: 'task',
            itemId: entry.id,
            itemType: entry.type,
            itemTitle: entry.title,
            taskId: task.id,
            title: task.title,
            snippet: inDescription(task) ? makeSnippet(task.description, query) : null
          }
        })
      ]
    },
    prepare() {
      for (const entry of load().entries) lowerText(entry)
    },
    listsChanged() {
      entries = null
      tasks = null
    },
    textChanged(itemId) {
      if (itemId === undefined) return clear()
      kept -= texts.get(itemId)?.length ?? 0
      texts.delete(itemId)
    }
  }
}
