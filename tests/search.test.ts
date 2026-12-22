import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createStore, openDatabase, type Store } from '../src/main/db'
import type { ItemType } from '../src/shared/types'

const QUERIES = ['garden', 'plan', 'GARDEN plan', 'ä', 'k', 'zebra', '&']
const WORDS = ['Garden', 'plan', 'Ärger', 'kitchen', 'R&D', 'budget']

// The same small random numbers in every run.
function randomNumbers(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (state * 48271) % 2147483647
    return state % below
  }
}

// Does something random through the store, like the app does.
function change(store: Store, random: (below: number) => number): void {
  const words = (): string => Array.from({ length: 1 + random(3) }, () => WORDS[random(WORDS.length)]).join(' ')
  const items = store.listItems()
  const any = items[random(items.length)]
  const folders = items.filter((item) => item.type === 'folder')
  const parentId = random(2) === 0 || folders.length === 0 ? null : folders[random(folders.length)].id
  const trash = store.listTrash()
  const entry = trash[random(trash.length || 1)]
  const of = (type: ItemType): number | undefined => items.filter((item) => item.type === type).at(-1)?.id
  const list = of('list')
  const board = of('board')
  const steps: (() => unknown)[] = [
    () => store.createItem((['list', 'board', 'folder', 'note', 'page'] as const)[random(5)], words(), parentId),
    () => store.createNote(words(), parentId, words()),
    () => store.createPage(words(), parentId, `<p>${words().replace('&', '&amp;')}</p>`),
    () => any && store.updateItem(any.id, { title: words() }),
    () => any && store.deleteItem(any.id, random(2) === 0),
    () => of('note') && store.setNoteMarkdown(of('note')!, words()),
    () => of('page') && store.savePage(of('page')!, words()),
    () => list && store.createTask(list, null, words()),
    () => board && store.createTask(board, store.getBoard(board).columns[0]?.id ?? 0, words()),
    () => board && store.deleteColumn(store.getBoard(board).columns[0]?.id ?? 0),
    () => list && store.listTasks(list)[0] && store.updateTask(store.listTasks(list)[0].id, { description: words() }),
    () => list && store.listTasks(list)[0] && store.deleteTask(store.listTasks(list)[0].id),
    () => entry && store.restore(entry.kind, entry.id),
    () => entry && store.purge(entry.kind, entry.id),
    () => random(6) === 0 && store.emptyTrash()
  ]
  try {
    steps[random(steps.length)]()
  } catch (error) {
    // Some random steps are not allowed, for example a task without a column.
    expect(String(error)).toMatch(/Invalid|not found/)
  }
}

describe('texts that the search keeps', () => {
  it('always finds what a new search would find', () => {
    const db = openDatabase(':memory:')
    const store = createStore(db)
    const random = randomNumbers(7)
    let found = 0
    for (let step = 0; step < 600; step += 1) {
      change(store, random)
      for (const query of QUERIES) {
        const results = store.search(query)
        found += results.length
        expect(results).toEqual(createStore(db).search(query))
      }
    }
    expect(found).toBeGreaterThan(1000)
  })

  it('notices what another program saved', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slateforge-search-'))
    const [app, tool] = [openDatabase(join(dir, 'a.db')), openDatabase(join(dir, 'a.db'))]
    try {
      const [store, other] = [createStore(app), createStore(tool)]
      const note = store.createNote('Note', null, 'first text')
      expect(store.search('first')).toHaveLength(1)
      other.setNoteMarkdown(note.id, 'second text')
      expect(store.search('first')).toHaveLength(0)
      expect(store.search('second')).toHaveLength(1)
      other.createItem('list', 'Second list', null)
      expect(store.search('second')).toHaveLength(2)
    } finally {
      app.close()
      tool.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shows at most 25 entries and 25 tasks, titles first', () => {
    const store = createStore(openDatabase(':memory:'))
    const list = store.createItem('list', 'Tasks', null)
    for (let i = 0; i < 30; i += 1) {
      store.createNote(`Note ${i}`, null, 'needle')
      store.updateTask(store.createTask(list.id, null, `Task ${i}`).id, { description: 'needle' })
    }
    store.createItem('board', 'Needle board', null)
    store.createTask(list.id, null, 'Needle task')
    const results = store.search('needle')
    expect(results.map((result) => result.kind)).toEqual([...Array(25).fill('item'), ...Array(25).fill('task')])
    expect([results[0].title, results[1].title, results[25].title]).toEqual(['Needle board', 'Note 0', 'Needle task'])
  })
})
