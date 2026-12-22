import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { todayIso, treeRows } from '../../shared/logic'
import { ENTRY_TYPES, type Item, type ItemType, type Progress, type Task } from '../../shared/types'
import { api } from './api'
import { ItemIcon, TYPE_LABEL } from './icons'
import { Checkbox, TaskMeta, useRowLimit } from './ui'

const DAYS_AHEAD = 7

function dateInDays(days: number): string {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return todayIso(day)
}

// The folders an item is in, from the outside in, like "Work / Projects".
function folderPath(itemOf: Map<number, Item>, item: Item): string {
  const parent = item.parentId === null ? undefined : itemOf.get(item.parentId)
  if (!parent) return ''
  const before = folderPath(itemOf, parent)
  return before === '' ? parent.title : `${before} / ${parent.title}`
}

// The actions come in a ref, which stays the same while the functions in it are
// always the newest. So a row is only drawn again when its own data changed.
interface RowActions {
  onOpen: (itemId: number, taskId?: number) => void
  onComplete: (task: Task) => void
}

const DueRow = memo(function DueRow(props: { task: Task; item?: Item; today: string; actions: RefObject<RowActions> }) {
  const { task, item, actions } = props
  return (
    <li className="task-row" onClick={() => actions.current.onOpen(task.itemId, task.id)}>
      <Checkbox checked={false} onChange={() => actions.current.onComplete(task)} label={`Done: ${task.title}`} />
      <span className="task-title">{task.title}</span>
      {item && (
        <span className="entry-chip">
          <ItemIcon item={item} size={13} />
          <span className="inline-text">{item.title}</span>
        </span>
      )}
      <TaskMeta task={task} today={props.today} />
    </li>
  )
})

// How far one board or list is. `path` names the folders around it.
const ProgressRow = memo(function ProgressRow(props: { item: Item; path: string; total: number; done: number; actions: RefObject<RowActions> }) {
  const { item, path, total, done } = props
  return (
    <li onClick={() => props.actions.current.onOpen(item.id)}>
      <ItemIcon item={item} />
      <span className="progress-title">
        {item.title}
        {path !== '' && <span className="progress-path">{path}</span>}
      </span>
      <span className="progress-bar">
        <span style={{ width: total === 0 ? 0 : `${(done / total) * 100}%` }} />
      </span>
      <span className="progress-text">{total === 0 ? 'No tasks' : `${done} of ${total} done`}</span>
    </li>
  )
})

// Start page: what is due soon in all boards and lists, and how far each one is.
export function OverviewView(props: {
  items: Item[]
  progress: Progress[]
  version: number
  onOpen: (itemId: number, taskId?: number) => void
  onCreate: (type: ItemType) => void
  onTasksChanged: () => void
}) {
  const { items } = props
  const [due, setDue] = useState<Task[]>([])

  useEffect(() => {
    let stale = false
    api.listDueTasks(dateInDays(DAYS_AHEAD)).then((tasks) => !stale && setDue(tasks))
    return () => {
      stale = true
    }
  }, [props.version])

  const complete = (task: Task): void => {
    setDue((tasks) => tasks.filter((other) => other.id !== task.id))
    api.updateTask(task.id, { done: true })
    props.onTasksChanged()
  }

  const today = todayIso()
  // The tasks come sorted by date. `start` is the place of the first one.
  const sections = [
    { title: 'Overdue', tasks: due.filter((task) => (task.dueDate ?? '') < today) },
    { title: 'Today', tasks: due.filter((task) => task.dueDate === today) },
    { title: `Next ${DAYS_AHEAD} days`, tasks: due.filter((task) => (task.dueDate ?? '') > today) }
  ]
    .filter((section) => section.tasks.length > 0)
    .map((section) => ({ ...section, start: due.indexOf(section.tasks[0]) }))

  const itemOf = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const progressOf = new Map(props.progress.map((entry) => [entry.itemId, entry]))
  // All boards and lists in the order of the sidebar, also those in collapsed folders.
  const taskHolders = useMemo(
    () =>
      treeRows(items.map((item) => ({ ...item, collapsed: false })))
        .map((row) => itemOf.get(row.item.id) as Item)
        .filter((item) => item.type === 'board' || item.type === 'list'),
    [items, itemOf]
  )
  const actions = useRef<RowActions>(null!)
  actions.current = { onOpen: props.onOpen, onComplete: complete }
  const dueLimit = useRowLimit(due.length)
  const holderLimit = useRowLimit(taskHolders.length)

  if (!items.some((item) => item.type !== 'folder')) {
    return (
      <div className="empty-state">
        <h1>Welcome to Slateforge</h1>
        <p>Create your first entry to get started.</p>
        <div className="empty-actions">
          {ENTRY_TYPES.map((type) => (
            <button key={type} type="button" className="primary-button" onClick={() => props.onCreate(type)}>
              New {TYPE_LABEL[type].toLowerCase()}
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="view">
      <header className="view-header">
        <h1>Overview</h1>
        <span className="overview-date">
          {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        </span>
      </header>
      <div className="view-body overview-body">
        <section>
          <h2>Due soon</h2>
          {sections.length === 0 && <p className="empty-text">Nothing is due in the next {DAYS_AHEAD} days.</p>}
          {sections.map((section) => (
            <div key={section.title} className="due-group">
              <h3 className={section.title === 'Overdue' ? 'overdue' : ''}>
                {section.title}
                <span className="count">{section.tasks.length}</span>
              </h3>
              <ul className="task-list">
                {section.tasks.slice(0, Math.max(0, dueLimit - section.start)).map((task) => (
                  <DueRow key={task.id} task={task} item={itemOf.get(task.itemId)} today={today} actions={actions} />
                ))}
              </ul>
            </div>
          ))}
        </section>

        <section>
          <h2>Boards and lists</h2>
          {taskHolders.length === 0 && <p className="empty-text">No boards or lists yet.</p>}
          <ul className="progress-list">
            {taskHolders.slice(0, holderLimit).map((item) => {
              const { total, done } = progressOf.get(item.id) ?? { total: 0, done: 0 }
              return <ProgressRow key={item.id} item={item} path={folderPath(itemOf, item)} total={total} done={done} actions={actions} />
            })}
          </ul>
        </section>
      </div>
    </div>
  )
}
