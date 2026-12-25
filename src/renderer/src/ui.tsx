import { PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { Check, ExternalLink, Flag } from 'lucide-react'
import { startTransition, useEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { dateInDays } from '../../shared/logic'
import type { Item, ItemPatch, Snippet, Task, TaskPatch, Theme, TrashEntry } from '../../shared/types'
import { api, inBrowser } from './api'
import { ItemIcon } from './icons'

export type Deleted = Pick<TrashEntry, 'kind' | 'id' | 'title'>

// Props shared by the views of an entry.
export interface ViewProps {
  item: Item
  // Changes when data was restored from the trash or changed by another
  // program (the command line tool), so views load again.
  version: number
  // Set when a search result asks to open a task.
  focusTask: { taskId: number } | null
  onUpdateItem: (patch: ItemPatch) => void
  onDeleted: (deleted: Deleted) => void
  // Called when the number of open tasks may have changed.
  onTasksChanged: () => void
}

// Light and dark follow the color scheme that the main process sets. The
// attribute lets the style sheet tell the black theme apart from the dark one.
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

// An error from the main process starts with technical words. This keeps
// only the sentence that was written for the user.
export function cleanMessage(message: string): string {
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

// Text that turns into an input. Enter or leaving the field saves, Escape cancels.
export function InlineEdit(props: {
  value: string
  editing: boolean
  onEditing: (editing: boolean) => void
  onCommit: (value: string) => void
  className?: string
}) {
  const [draft, setDraft] = useState(props.value)
  const cancelled = useRef(false)

  useEffect(() => {
    if (props.editing) {
      setDraft(props.value)
      cancelled.current = false
    }
  }, [props.editing, props.value])

  if (!props.editing) {
    return (
      <span className={`inline-text ${props.className ?? ''}`} onDoubleClick={() => props.onEditing(true)}>
        {props.value}
      </span>
    )
  }

  const finish = (): void => {
    const value = draft.trim()
    if (!cancelled.current && value !== '' && value !== props.value) props.onCommit(value)
    props.onEditing(false)
  }

  return (
    <input
      className={`inline-input ${props.className ?? ''}`}
      value={draft}
      autoFocus
      maxLength={200}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          cancelled.current = true
          event.currentTarget.blur()
        }
      }}
    />
  )
}

// Title bar above a board, list or note. The title can be renamed with a double click.
export function ViewHeader({ item, onUpdateItem, children }: Pick<ViewProps, 'item' | 'onUpdateItem'> & { children?: ReactNode }) {
  const [editing, setEditing] = useState(false)
  return (
    <header className="view-header">
      <ItemIcon item={item} size={22} />
      <h1>
        <InlineEdit
          value={item.title}
          editing={editing}
          onEditing={setEditing}
          onCommit={(title) => onUpdateItem({ title })}
        />
      </h1>
      <div className="view-header-actions">
        {children}
        {!inBrowser && (
          <button type="button" className="icon-button" title="Open in browser" onClick={() => api.openInBrowser(item.id)}>
            <ExternalLink size={15} />
          </button>
        )}
      </div>
    </header>
  )
}

// Small window in the middle of the screen with a question and a few answers.
// Escape or a click next to it cancels.
export function ChoiceDialog(props: {
  title: string
  text: string
  choices: { label: string; danger?: boolean; onChoose: () => void }[]
  onCancel: () => void
}) {
  const { onCancel } = props
  useEscape(onCancel)

  return (
    <div className="overlay-backdrop centered" onMouseDown={onCancel}>
      <div className="choice-dialog" role="dialog" aria-label={props.title} onMouseDown={(event) => event.stopPropagation()}>
        <h2>{props.title}</h2>
        <p>{props.text}</p>
        <div className="choice-buttons">
          <button type="button" className="ghost-button" onClick={onCancel}>
            Cancel
          </button>
          {props.choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              className={choice.danger ? 'primary-button danger' : 'primary-button'}
              onClick={choice.onChoose}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={`check ${checked ? 'checked' : ''}`}
      onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
    >
      {checked && <Check size={12} strokeWidth={3} />}
    </button>
  )
}

// Made only once, because making one takes longer than using it. A day has no
// time zone, so UTC on both sides also holds when the zone of Windows changes.
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const DAY_YEAR_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

function formatDue(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === dateInDays(1)) return 'Tomorrow'
  if (date === dateInDays(-1)) return 'Yesterday'
  const [year, month, day] = date.split('-').map(Number)
  const sameYear = year === new Date().getFullYear()
  return (sameYear ? DAY_FORMAT : DAY_YEAR_FORMAT).format(Date.UTC(year, month - 1, day))
}

export const PRIORITY_LABEL = { low: 'Low', medium: 'Medium', high: 'High' }

// Small line below a task title: priority (only when not medium) and due date.
// `today` is given, so rows that are only drawn after a change also follow a new day.
export function TaskMeta({ task, today }: { task: Task; today: string }) {
  const overdue = task.dueDate !== null && !task.done && task.dueDate < today
  if (task.priority === 'medium' && task.dueDate === null) return null
  return (
    <span className="task-meta">
      {task.priority !== 'medium' && (
        <span className={`pill priority-${task.priority}`}>
          <Flag size={11} />
          {PRIORITY_LABEL[task.priority]}
        </span>
      )}
      {task.dueDate !== null && <span className={`pill ${overdue ? 'overdue' : ''}`}>{formatDue(task.dueDate, today)}</span>}
    </span>
  )
}

// A text with its first match marked.
export function Highlight({ parts }: { parts: Snippet }) {
  return (
    <>
      {parts.before}
      {parts.match && <mark>{parts.match}</mark>}
      {parts.after}
    </>
  )
}

// A ref that always holds the newest value and stays the same itself. Rows get
// their actions in one, so they are only drawn again when their data changed.
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  ref.current = value
  return ref
}

// The task that is open in the panel of a board or list.
export function useSelectedTask(focusTask: ViewProps['focusTask'], loaded: boolean) {
  const [selectedId, setSelectedId] = useState<number | null>(null)
  useEffect(() => {
    if (focusTask) setSelectedId(focusTask.taskId)
  }, [focusTask])
  useScrollToSelected(selectedId, loaded)
  // `openId` is for a load that is still on its way.
  return { selectedId, setSelectedId, openId: useLatest(selectedId) }
}

// Closes something with Escape before anything else sees the key.
export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
}

// Keeps the selected task on screen, for example after opening a search result.
function useScrollToSelected(selectedId: number | null, loaded: boolean): void {
  useEffect(() => {
    if (selectedId === null || !loaded) return
    document.querySelector('.task-row.selected, .card.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selectedId, loaded])
}

// A click becomes a drag after 5 pixels. These options must stay the same
// object: with new ones the drag and drop library draws every row again.
const DRAG_OPTIONS = { activationConstraint: { distance: 5 } }
export const useDragSensors = (): ReturnType<typeof useSensors> => useSensors(useSensor(PointerSensor, DRAG_OPTIONS))

// How many rows of a long list to draw. It starts with a screen full of rows.
// The others follow in small steps, and the app reacts in between. `needed` is
// a number of rows that must be there at once. A new `key` starts from the top.
const FIRST_ROWS = 80
const MORE_ROWS = 200
export function useRowLimit(count: number, key?: unknown, needed = 0): number {
  const [state, setState] = useState({ key, limit: FIRST_ROWS })
  const limit = state.key === key ? state.limit : FIRST_ROWS
  useEffect(() => {
    if (count === 0 || limit === Infinity) return
    const next = limit + MORE_ROWS
    startTransition(() => setState({ key, limit: next < count ? next : Infinity }))
  }, [limit, count, key])
  return Math.max(limit, needed)
}

// The ids of the rows. It stays the same array as long as the ids in it are the
// same: a new array makes the drag and drop library draw every row again.
export function useSameIds(rows: readonly { id: number }[]): number[] {
  const ids = useRef<number[]>([])
  if (ids.current.length !== rows.length || rows.some((row, index) => row.id !== ids.current[index])) {
    ids.current = rows.map((row) => row.id)
  }
  return ids.current
}

// Change and delete tasks in the local state and in the database.
export function useTaskActions(
  setTasks: Dispatch<SetStateAction<Task[]>>,
  onDeleted: (deleted: Deleted) => void,
  onTasksChanged: () => void
) {
  // Counts the changes made here, so a view that loads its tasks at the same
  // moment can tell that the answer does not know them all yet.
  const edits = useRef(0)
  const update = (id: number, patch: TaskPatch): void => {
    edits.current += 1
    setTasks((tasks) => tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)))
    api.updateTask(id, patch)
    if (patch.done !== undefined) onTasksChanged()
  }
  const remove = async (task: Task): Promise<void> => {
    await api.deleteTask(task.id)
    setTasks((tasks) => tasks.filter((other) => other.id !== task.id))
    onDeleted({ kind: 'task', id: task.id, title: task.title })
    onTasksChanged()
  }
  return { update, remove, edits }
}
