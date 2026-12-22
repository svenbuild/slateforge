import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { keepTypedTitle, moveId, reorderSubset, reuseRows, sortTasks, todayIso } from '../../shared/logic'
import type { SortMode, Task } from '../../shared/types'
import { api } from './api'
import { TaskPanel } from './TaskPanel'
import { Checkbox, TaskMeta, ViewHeader, useDragSensors, useRowLimit, useSameIds, useScrollToSelected, useTaskActions, type ViewProps } from './ui'

interface RowActions {
  onOpen: (task: Task) => void
  onToggle: (task: Task, done: boolean) => void
}

// The actions come in a ref, which stays the same while the functions in it
// are always the newest. So a row is only drawn again when its task changed.
interface RowProps {
  task: Task
  selected: boolean
  today: string
  actions: RefObject<RowActions>
}

const RowContent = memo(function RowContent({ task, today, actions }: Omit<RowProps, 'selected'>) {
  return (
    <>
      <Checkbox checked={task.done} onChange={(done) => actions.current.onToggle(task, done)} label={`Done: ${task.title}`} />
      <span className="task-title">{task.title}</span>
      <TaskMeta task={task} today={today} />
    </>
  )
})

// Row of an open task. It can be dragged while the list is sorted manually.
const OpenRow = memo(function OpenRow(props: RowProps & { draggable: boolean }) {
  const sortable = useSortable({ id: props.task.id })
  const style = {
    transform: CSS.Translate.toString(sortable.transform && { ...sortable.transform, x: 0 }),
    transition: sortable.transition
  }
  return (
    <li
      ref={sortable.setNodeRef}
      style={style}
      className={`task-row ${props.selected ? 'selected' : ''} ${sortable.isDragging ? 'dragging' : ''}`}
      onClick={() => props.actions.current.onOpen(props.task)}
      {...sortable.attributes}
      {...(props.draggable ? sortable.listeners : {})}
    >
      <RowContent task={props.task} today={props.today} actions={props.actions} />
    </li>
  )
})

const DoneRow = memo(function DoneRow(props: RowProps) {
  return (
    <li className={`task-row done ${props.selected ? 'selected' : ''}`} onClick={() => props.actions.current.onOpen(props.task)}>
      <RowContent task={props.task} today={props.today} actions={props.actions} />
    </li>
  )
})

export function ListView({ item, version, focusTask, onUpdateItem, onDeleted, onTasksChanged }: ViewProps) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  // The open task for a load that is still on its way.
  const openId = useRef(selectedId)
  openId.current = selectedId
  const [showDone, setShowDone] = useState(true)
  const [newTitle, setNewTitle] = useState('')
  const { update, remove, edits } = useTaskActions(setTasks, onDeleted, onTasksChanged)
  const sensors = useDragSensors()

  useEffect(() => {
    let stale = false
    const load = async (): Promise<void> => {
      const before = edits.current
      const loaded = await api.listTasks(item.id)
      if (stale) return
      // A letter typed in the meantime is missing in the answer.
      if (edits.current !== before) return load()
      setTasks((current) => reuseRows(current, keepTypedTitle(current, loaded, openId.current)))
    }
    load()
    return () => {
      stale = true
    }
  }, [item.id, version])

  useEffect(() => {
    if (focusTask) setSelectedId(focusTask.taskId)
  }, [focusTask])
  useScrollToSelected(selectedId, tasks.length > 0)

  const open = useMemo(
    () =>
      sortTasks(
        tasks.filter((task) => !task.done),
        item.sortMode
      ),
    [tasks, item.sortMode]
  )
  const openIds = useSameIds(open)
  const done = useMemo(() => tasks.filter((task) => task.done), [tasks])
  const selected = tasks.find((task) => task.id === selectedId)
  const selectedPlace = selected ? [...open, ...done].indexOf(selected) + 1 : 0
  const limit = useRowLimit(tasks.length, undefined, selectedPlace)

  const addTask = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const title = newTitle.trim()
    if (title === '') return
    setNewTitle('')
    const task = await api.createTask(item.id, null, title)
    setTasks((current) => [...current, task])
    onTasksChanged()
  }

  const onDragEnd = ({ active, over }: DragEndEvent): void => {
    if (!over || active.id === over.id) return
    const newOpenIds = moveId(openIds, Number(active.id), openIds.indexOf(Number(over.id)))
    const order = reorderSubset(
      tasks.map((task) => task.id),
      newOpenIds
    )
    const taskOf = new Map(tasks.map((task) => [task.id, task]))
    setTasks(order.map((id) => taskOf.get(id) as Task))
    edits.current += 1
    api.setTaskOrder(item.id, null, order)
  }

  const actions = useRef<RowActions>(null!)
  actions.current = {
    onOpen: (task) => setSelectedId(task.id),
    onToggle: (task, isDone) => update(task.id, { done: isDone })
  }
  const today = todayIso()
  const rowProps = (task: Task): RowProps => ({ task, selected: task.id === selectedId, today, actions })

  return (
    <div className="view-with-panel">
      <div className="view">
        <ViewHeader item={item} onUpdateItem={onUpdateItem}>
          <label className="sort-select">
            <span className="sort-label">Sort</span>
            <select aria-label="Sort" value={item.sortMode} onChange={(event) => onUpdateItem({ sortMode: event.target.value as SortMode })}>
              <option value="manual">Manual</option>
              <option value="due">Due date</option>
              <option value="priority">Priority</option>
            </select>
          </label>
        </ViewHeader>

        <div className="view-body list-body">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={openIds} strategy={verticalListSortingStrategy}>
              <ul className="task-list">
                {open.slice(0, limit).map((task) => (
                  <OpenRow key={task.id} {...rowProps(task)} draggable={item.sortMode === 'manual'} />
                ))}
              </ul>
            </SortableContext>
          </DndContext>

          <form className="add-task" onSubmit={addTask}>
            <Plus size={16} />
            <input
              value={newTitle}
              placeholder="Add a task and press Enter"
              maxLength={200}
              onChange={(event) => setNewTitle(event.target.value)}
            />
          </form>

          {done.length > 0 && (
            <>
              <button type="button" className="section-toggle" onClick={() => setShowDone(!showDone)}>
                {showDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                Completed
                <span className="count">{done.length}</span>
              </button>
              {showDone && (
                <ul className="task-list">
                  {done.slice(0, Math.max(0, limit - open.length)).map((task) => (
                    <DoneRow key={task.id} {...rowProps(task)} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>

      {selected && (
        <TaskPanel
          task={selected}
          onChange={(patch) => update(selected.id, patch)}
          onDelete={() => remove(selected)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  )
}
