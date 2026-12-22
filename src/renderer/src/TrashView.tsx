import { CircleCheck, Columns3, RotateCcw, Trash2 } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { ItemType, TrashEntry } from '../../shared/types'
import { api } from './api'
import { ItemIcon, TYPE_LABEL } from './icons'
import { useRowLimit } from './ui'

function describe(entry: TrashEntry): string {
  if (entry.kind === 'item') return TYPE_LABEL[entry.context as ItemType] + (entry.hasContent ? ' with content' : '')
  return `${entry.kind === 'task' ? 'Task' : 'Column'} in ${entry.context}`
}

interface EntryActions {
  onRestore: (entry: TrashEntry) => void
  onPurge: (entry: TrashEntry) => void
}

// Only drawn again when its entry changed. The actions come in a ref, which
// stays the same while the functions in it are always the newest.
const TrashRow = memo(function TrashRow(props: { entry: TrashEntry; format: Intl.DateTimeFormat; actions: RefObject<EntryActions> }) {
  const { entry, format, actions } = props
  return (
    <li>
      {entry.kind === 'item' && <ItemIcon item={{ type: entry.context as ItemType, icon: '', color: '' }} />}
      {entry.kind === 'column' && <Columns3 size={16} className="item-icon muted" />}
      {entry.kind === 'task' && <CircleCheck size={16} className="item-icon muted" />}
      <div className="trash-text">
        <span className="trash-title">{entry.title}</span>
        <span className="trash-context">
          {describe(entry)} · deleted {format.format(new Date(entry.deletedAt))}
        </span>
      </div>
      <button type="button" className="ghost-button" onClick={() => actions.current.onRestore(entry)}>
        <RotateCcw size={15} />
        Restore
      </button>
      <button type="button" className="ghost-button danger" onClick={() => actions.current.onPurge(entry)}>
        <Trash2 size={15} />
        Delete forever
      </button>
    </li>
  )
})

// Everything that was deleted. `onChanged` tells the app to load its data again.
export function TrashView({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [entries, setEntries] = useState<TrashEntry[]>([])
  const limit = useRowLimit(entries.length)
  // One for all rows, because making one takes longer than using it.
  const [format] = useState(() => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }))

  const reload = useCallback(() => api.listTrash().then(setEntries), [])
  useEffect(() => {
    reload()
  }, [reload, version])

  const act = async (action: Promise<void>): Promise<void> => {
    await action
    await reload()
    onChanged()
  }

  const purge = (entry: TrashEntry): void => {
    const what = entry.hasContent ? `"${entry.title}" and everything inside it` : `"${entry.title}"`
    if (window.confirm(`Delete ${what} forever? This cannot be undone.`)) act(api.purge(entry.kind, entry.id))
  }

  const actions = useRef<EntryActions>(null!)
  actions.current = { onRestore: (entry) => act(api.restore(entry.kind, entry.id)), onPurge: purge }

  const empty = (): void => {
    if (window.confirm('Delete everything in the trash forever? This cannot be undone.')) act(api.emptyTrash())
  }

  return (
    <div className="view">
      <header className="view-header">
        <h1>Trash</h1>
        <div className="view-header-actions">
          {entries.length > 0 && (
            <button type="button" className="ghost-button danger" onClick={empty}>
              <Trash2 size={15} />
              Empty trash
            </button>
          )}
        </div>
      </header>
      <div className="view-body trash-body">
        {entries.length === 0 && <p className="empty-text">The trash is empty.</p>}
        <ul className="trash-list">
          {entries.slice(0, limit).map((entry) => (
            <TrashRow key={`${entry.kind}-${entry.id}`} entry={entry} format={format} actions={actions} />
          ))}
        </ul>
      </div>
    </div>
  )
}
