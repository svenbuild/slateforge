import type { Item, Priority, Progress, Snippet, SortMode, Task, UpdateStatus } from './types'

// Returns a new id list with `id` placed at `toIndex`. Works for moves inside a
// list and for inserting an id that is not in the list yet.
export function moveId(ids: readonly number[], id: number, toIndex: number): number[] {
  const rest = ids.filter((other) => other !== id)
  const index = Math.max(0, Math.min(toIndex, rest.length))
  rest.splice(index, 0, id)
  return rest
}

// Applies a new order to some ids of a list. All other ids keep their place.
// Used by lists: open tasks get reordered while done tasks stay where they are.
export function reorderSubset(allIds: readonly number[], subsetOrder: readonly number[]): number[] {
  const subset = new Set(subsetOrder)
  let next = 0
  return allIds.map((id) => (subset.has(id) ? subsetOrder[next++] : id))
}

// Moves a row into a group at `index` (counted among the other rows of that
// group). `key` names the field that holds the group: the column of a task or
// the folder of a sidebar item. The position of a row in the array is its
// order inside its group.
export function placeRow<T extends { id: number }, K extends keyof T>(
  rows: readonly T[],
  id: number,
  key: K,
  group: T[K],
  index: number
): T[] {
  const row = rows.find((entry) => entry.id === id)
  if (!row) return [...rows]
  const rest = rows.filter((entry) => entry.id !== id)
  const inGroup = rest.filter((entry) => entry[key] === group)
  const before = inGroup[Math.max(0, index)]
  const insertAt = before ? rest.indexOf(before) : rest.length
  rest.splice(insertAt, 0, { ...row, [key]: group })
  return rest
}

// Freshly loaded rows, but with the old object for every row that is still the
// same. The screen then only draws the rows that really changed.
export function reuseRows<T extends { id: number }>(old: readonly T[], loaded: readonly T[]): T[] {
  const oldOf = new Map(old.map((row) => [row.id, row]))
  return loaded.map((row) => {
    const before = oldOf.get(row.id)
    return before && (Object.keys(row) as (keyof T)[]).every((key) => row[key] === before[key]) ? before : row
  })
}

// Freshly loaded tasks, but the open one with its title as it is being typed.
// The stored title has no spaces at its ends, and an empty one is "Untitled".
export function keepTypedTitle(old: readonly Task[], loaded: readonly Task[], openId: number | null): Task[] {
  const title = old.find((task) => task.id === openId)?.title
  return loaded.map((task) =>
    task.id === openId && title !== undefined && task.title === (title.trim() || 'Untitled') ? { ...task, title } : task
  )
}

// ---- sidebar tree ----

interface TreeRow {
  item: Item
  depth: number
}

// The items of every folder, in their order. The top level is under null.
function childrenByFolder(items: readonly Item[]): Map<number | null, Item[]> {
  const children = new Map<number | null, Item[]>()
  for (const item of items) {
    const siblings = children.get(item.parentId)
    if (siblings) siblings.push(item)
    else children.set(item.parentId, [item])
  }
  return children
}

// The sidebar as a flat list from top to bottom. The content of collapsed
// folders is left out, unless `unfolded` asks for everything.
export function treeRows(items: readonly Item[], unfolded = false): TreeRow[] {
  const children = childrenByFolder(items)
  const rows: TreeRow[] = []
  const add = (parentId: number | null, depth: number): void => {
    for (const item of children.get(parentId) ?? []) {
      rows.push({ item, depth })
      if (unfolded || !item.collapsed) add(item.id, depth + 1)
    }
  }
  add(null, 0)
  return rows
}

// Everything inside a folder, on all levels.
export function descendantIds(items: readonly Item[], id: number): number[] {
  const children = childrenByFolder(items)
  const ids: number[] = []
  const add = (parentId: number): void => {
    for (const child of children.get(parentId) ?? []) {
      ids.push(child.id)
      add(child.id)
    }
  }
  add(id)
  return ids
}

// Open tasks of every entry that has some. A folder counts everything inside it.
export function openTaskCounts(items: readonly Item[], progress: readonly Progress[]): Map<number, number> {
  const itemOf = new Map(items.map((item) => [item.id, item]))
  const counts = new Map<number, number>()
  for (const { itemId, total, done } of progress) {
    if (total === done) continue
    // Adds the tasks to the entry itself and to all folders around it.
    for (let item = itemOf.get(itemId); item; item = item.parentId === null ? undefined : itemOf.get(item.parentId)) {
      counts.set(item.id, (counts.get(item.id) ?? 0) + total - done)
    }
  }
  return counts
}

export type DropMode = 'before' | 'after' | 'into'

// Where a dragged sidebar item lands: its new folder and its place among the
// other items there. A target of null means the end of the top level. Returns
// null when the drop makes no sense, like a folder dropped into itself.
export function resolveDrop(
  items: readonly Item[],
  draggedId: number,
  targetId: number | null,
  mode: DropMode
): { parentId: number | null; index: number } | null {
  if (targetId === null) return { parentId: null, index: items.length }
  if (targetId === draggedId || descendantIds(items, draggedId).includes(targetId)) return null
  const target = items.find((item) => item.id === targetId)
  if (!target) return null
  if (mode === 'into') return target.type === 'folder' ? { parentId: target.id, index: items.length } : null
  const siblings = items.filter((item) => item.parentId === target.parentId && item.id !== draggedId)
  return { parentId: target.parentId, index: siblings.indexOf(target) + (mode === 'after' ? 1 : 0) }
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 }

// Sorts tasks for a list view. The input order is the manual order and is kept
// as tie breaker. Tasks without a due date go last when sorting by due date.
export function sortTasks(tasks: readonly Task[], mode: SortMode): Task[] {
  const sorted = [...tasks]
  if (mode === 'due') {
    sorted.sort((a, b) => {
      if (a.dueDate === b.dueDate) return 0
      if (a.dueDate === null) return 1
      if (b.dueDate === null) return -1
      return a.dueDate < b.dueDate ? -1 : 1
    })
  } else if (mode === 'priority') {
    sorted.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
  }
  return sorted
}

// Cuts a short piece of text around the first match of `query` (case-insensitive).
// Without a match the start of the text is returned.
export function makeSnippet(text: string, query: string, radius: number): Snippet {
  const flat = text.replace(/\s+/g, ' ').trim()
  const needle = query.replace(/\s+/g, ' ').trim()
  const index = needle === '' ? -1 : flat.toLowerCase().indexOf(needle.toLowerCase())
  if (index < 0) {
    const cut = flat.length > radius * 2
    return { before: cut ? flat.slice(0, radius * 2) + '…' : flat, match: '', after: '' }
  }
  const start = Math.max(0, index - radius)
  const matchEnd = index + needle.length
  const end = Math.min(flat.length, matchEnd + radius)
  return {
    before: (start > 0 ? '…' : '') + flat.slice(start, index),
    match: flat.slice(index, matchEnd),
    after: flat.slice(matchEnd, end) + (end < flat.length ? '…' : '')
  }
}

// ---- HTML pages ----

// Changes the tags in a text. Without the part after the last ">", which holds
// no complete tag: with many "<" in it the search would take minutes.
export function replaceTags(html: string, tags: RegExp, change: (tag: string) => string): string {
  const end = html.lastIndexOf('>') + 1
  return html.slice(0, end).replace(tags, change) + html.slice(end)
}

// Takes out style and script blocks with everything in them. A block without
// an end stays. Written as a loop, because one expression would look for the
// missing end again from every start.
function withoutBlocks(html: string): string {
  const start = /<(style|script)\b/gi
  const endless = new Set<string>()
  let result = ''
  let from = 0
  for (let found = start.exec(html); found; found = start.exec(html)) {
    const name = found[1].toLowerCase()
    if (endless.has(name)) continue
    const end = new RegExp(`</${name}>`, 'gi')
    end.lastIndex = start.lastIndex
    if (!end.exec(html)) {
      endless.add(name)
      continue
    }
    result += `${html.slice(from, found.index)} `
    from = start.lastIndex = end.lastIndex
  }
  return result + html.slice(from)
}

// The few HTML codes that matter for the search text of a page.
const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }

// The text of a page without tags, for the search.
export function textOfHtml(html: string): string {
  return replaceTags(withoutBlocks(html), /<[^>]+>/g, () => ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => HTML_ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim()
}

export function todayIso(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function dateInDays(days: number): string {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return todayIso(day)
}

// The line about updates in the settings.
export function updateMessage(status: UpdateStatus, automatic: boolean): string {
  switch (status.kind) {
    case 'idle':
      return 'Not checked yet.'
    case 'checking':
      return 'Checking for updates…'
    case 'current':
      return 'Slateforge is up to date.'
    case 'downloading':
      return 'Downloading the update…'
    case 'ready':
      return automatic
        ? `Version ${status.version} is ready. It installs when Slateforge closes.`
        : `Version ${status.version} is ready. Choose Restart now to install it.`
    case 'error':
      return status.message
  }
}
