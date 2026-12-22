import { Search, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { placeRow, reuseRows } from '../../shared/logic'
import type { Item, ItemPatch, ItemType, Progress, SearchResult, UpdateState } from '../../shared/types'
import iconUrl from '../../../assets/icon.svg'
import { api, inBrowser } from './api'
import { BoardView } from './BoardView'
import { FileView } from './FileView'
import { ListView } from './ListView'
import { NoteView } from './NoteView'
import { OverviewView } from './OverviewView'
import { PageView } from './PageView'
import { SearchDialog } from './SearchDialog'
import { SettingsView } from './SettingsView'
import { Sidebar } from './Sidebar'
import { TrashView } from './TrashView'
import { loadTextEditor } from './useTextEditor'
import { ChoiceDialog, applyTheme, cleanMessage, isEditable, type Deleted, type ViewProps } from './ui'

type View = { kind: 'item'; id: number } | { kind: 'overview' } | { kind: 'settings' } | { kind: 'trash' }

interface Toast {
  text: string
  canUndo: boolean
}

const TOAST_MS = 6000
const ITEM_VIEWS = { board: BoardView, list: ListView, note: NoteView, page: PageView, file: FileView, folder: null }

export function App() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [progress, setProgress] = useState<Progress[]>([])
  const [view, setView] = useState<View>({ kind: 'overview' })
  const [focusTask, setFocusTask] = useState<{ taskId: number } | null>(null)
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [folderToDelete, setFolderToDelete] = useState<Item | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState | null>(null)
  // Set by "Later": hides the notice. Settings > Updates still offers the restart.
  const [updateLater, setUpdateLater] = useState(false)
  // Shown while files from outside are dragged over the window.
  const [dropHint, setDropHint] = useState<string | null>(null)
  const linkFiles = useRef<(paths: string[], parentId: number | null) => void>(() => {})
  // Counts up when trashed data comes back or another program changed the
  // data, so the open view loads again.
  const [version, setVersion] = useState(0)
  // Deletes of this session, newest last. Undo restores the newest one.
  const undoStack = useRef<Deleted[]>([])
  // The newest items for callbacks that are created only once.
  const itemsRef = useRef<Item[]>([])
  itemsRef.current = items ?? []

  // Shows freshly loaded entries. Only those that changed are drawn again.
  const showItems = useCallback((loaded: Item[]) => setItems((current) => reuseRows(current ?? [], loaded)), [])

  const updateItem = useCallback((id: number, patch: ItemPatch) => {
    setItems((current) => (current ?? []).map((item) => (item.id === id ? { ...item, ...patch } : item)))
    api.updateItem(id, patch)
  }, [])

  // Opens an entry and unfolds the folders around it so it shows in the sidebar.
  const openItem = useCallback(
    (id: number, taskId: number | null = null, list: Item[] = itemsRef.current) => {
      setView({ kind: 'item', id })
      setFocusTask(taskId === null ? null : { taskId })
      api.setLastItem(id)
      const folderOf = (child?: Item): Item | undefined => list.find((item) => item.id === child?.parentId)
      for (let folder = folderOf(list.find((item) => item.id === id)); folder; folder = folderOf(folder)) {
        if (folder.collapsed) updateItem(folder.id, { collapsed: false })
      }
    },
    [updateItem]
  )

  // The open task counts next to the entries and on the overview.
  const refreshProgress = useCallback(() => {
    // A failure is not reported: the report loads everything again, also this.
    api.listProgress().then(setProgress, () => {})
  }, [])

  useEffect(() => {
    Promise.all([api.listItems(), api.getSettings()]).then(([loaded, settings]) => {
      applyTheme(settings.theme)
      setItems(loaded)
      // A browser tab is opened on one entry, given in the address as #item=12.
      const linked = Number(new URLSearchParams(window.location.hash.slice(1)).get('item'))
      const startId = loaded.some((item) => item.id === linked) ? linked : settings.lastItemId
      if (startId !== null) openItem(startId, null, loaded)
    })
  }, [openItem])

  // The first entry is on the screen: now the editor can load, so the first
  // note does not have to wait for it. The question about updates loads much
  // code in the main process, so it also waits until here.
  const started = items !== null
  useEffect(() => {
    if (!started) return
    const waiting = window.requestIdleCallback(() => {
      void loadTextEditor().catch(() => {})
      void api.updates?.getState().then(setUpdateState)
    })
    return () => window.cancelIdleCallback(waiting)
  }, [started])

  useEffect(refreshProgress, [refreshProgress, version])

  // Update notices come only from the installed app window.
  useEffect(() => {
    if (!api.updates) return
    return api.updates.onChange(setUpdateState)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [toast])

  // An AI agent or script changed something: show it without a restart.
  useEffect(
    () =>
      api.onExternalChange(() => {
        api.getSettings().then((settings) => applyTheme(settings.theme))
        // Items and views change together, so a view of a deleted entry closes
        // before it would try to load again.
        api.listItems().then((loaded) => {
          showItems(loaded)
          setVersion((current) => current + 1)
        })
      }),
    []
  )

  // A failed database call must not leave the screen out of sync with the data.
  useEffect(() => {
    const onFailure = (event: PromiseRejectionEvent): void => {
      console.error(event.reason)
      const reason = event.reason instanceof Error ? cleanMessage(event.reason.message) : 'Something went wrong.'
      setToast({ text: `${reason} The data was loaded again.`, canUndo: false })
      api.listItems().then(showItems, () => {})
      setVersion((current) => current + 1)
    }
    window.addEventListener('unhandledrejection', onFailure)
    return () => window.removeEventListener('unhandledrejection', onFailure)
  }, [])

  const onDeleted = useCallback((deleted: Deleted) => {
    undoStack.current.push(deleted)
    setToast({ text: `Deleted "${deleted.title}"`, canUndo: true })
  }, [])

  const undo = useCallback(async () => {
    const last = undoStack.current.pop()
    if (!last) return
    await api.restore(last.kind, last.id)
    const loaded = await api.listItems()
    showItems(loaded)
    setVersion((current) => current + 1)
    const restored = loaded.find((item) => last.kind === 'item' && item.id === last.id)
    if (restored && restored.type !== 'folder') openItem(restored.id, null, loaded)
    setToast({ text: `Restored "${last.title}"`, canUndo: false })
  }, [openItem])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        setSearchOpen(true)
      } else if (key === 'z' && !event.shiftKey && !isEditable(event.target)) {
        event.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo])

  // Files dragged in from outside (for example from the Explorer) are linked.
  // Dropped on a folder they go into it, on an entry next to it, anywhere
  // else to the top level.
  useEffect(() => {
    if (inBrowser) return
    const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
    const folderAt = (event: DragEvent): number | null => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-drop-folder]') : null
      return row?.dataset.dropFolder ? Number(row.dataset.dropFolder) : null
    }
    const onOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = 'copy'
      const folder = itemsRef.current.find((item) => item.id === folderAt(event))
      setDropHint(folder ? `Drop to link into "${folder.title}"` : 'Drop to link the files')
    }
    const onLeave = (event: DragEvent): void => {
      if (event.relatedTarget === null) setDropHint(null)
    }
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      setDropHint(null)
      // Folders can not be linked, only files.
      const paths = Array.from(event.dataTransfer!.items)
        .filter((entry) => entry.webkitGetAsEntry()?.isFile)
        .map((entry) => api.pathOfFile(entry.getAsFile()!))
        .filter((path) => path !== '')
      linkFiles.current(paths, folderAt(event))
    }
    window.addEventListener('dragover', onOver, true)
    window.addEventListener('dragleave', onLeave, true)
    window.addEventListener('drop', onDrop, true)
    return () => {
      window.removeEventListener('dragover', onOver, true)
      window.removeEventListener('dragleave', onLeave, true)
      window.removeEventListener('drop', onDrop, true)
    }
  }, [])

  if (items === null) return null

  // Links files into a folder (or the top level) and opens the last one.
  const addFiles = async (paths: string[], parentId: number | null): Promise<void> => {
    const created: Item[] = []
    for (const path of paths) created.push(await api.createFile(path, parentId))
    if (created.length === 0) return
    const loaded = [...itemsRef.current, ...created]
    setItems(loaded)
    openItem(created[created.length - 1].id, null, loaded)
  }
  linkFiles.current = addFiles

  const createItem = async (type: ItemType, parentId: number | null = null): Promise<void> => {
    // A file entry is a link to files the user picks. Everything else starts
    // empty and gets its name right away.
    if (type === 'file') return addFiles(await api.pickFiles(), parentId)
    const created = await api.createItem(type, `New ${type}`, parentId)
    setRenamingId(created.id)
    setItems((current) => [...(current ?? []), created])
    if (type === 'folder') {
      // A new folder inside a collapsed folder would be invisible.
      const parent = items.find((other) => other.id === parentId)
      if (parent?.collapsed) updateItem(parent.id, { collapsed: false })
    } else {
      openItem(created.id, null, [...items, created])
    }
  }

  // Puts an item into a folder (or the top level) at a place among the items there.
  const moveItem = (id: number, parentId: number | null, index: number): void => {
    const moved = placeRow(items, id, 'parentId', parentId, index)
    setItems(moved)
    const parent = items.find((item) => item.id === parentId)
    if (parent?.collapsed) updateItem(parent.id, { collapsed: false })
    api.setItemOrder(
      parentId,
      moved.filter((item) => item.parentId === parentId).map((item) => item.id)
    )
  }

  // With `keepContent` only the folder goes and its content moves one level up.
  const removeItem = async (item: Item, keepContent: boolean): Promise<void> => {
    setFolderToDelete(null)
    await api.deleteItem(item.id, keepContent)
    const loaded = await api.listItems()
    showItems(loaded)
    // The open entry may have been deleted, alone or together with its folder.
    setView((current) =>
      current.kind === 'item' && !loaded.some((other) => other.id === current.id) ? { kind: 'overview' } : current
    )
    onDeleted({ kind: 'item', id: item.id, title: item.title })
    // Task counts and the overview must forget the tasks that went with it.
    setVersion((current) => current + 1)
  }

  // A folder with content asks first what should happen to the content.
  const deleteItem = (item: Item): void => {
    if (item.type === 'folder' && items.some((other) => other.parentId === item.id)) setFolderToDelete(item)
    else removeItem(item, false)
  }

  // Restoring or deleting forever in the trash makes the undo list outdated.
  const onTrashChanged = async (): Promise<void> => {
    undoStack.current = []
    setToast(null)
    showItems(await api.listItems())
    setVersion((current) => current + 1)
  }

  const openResult = (result: SearchResult): void => {
    setSearchOpen(false)
    openItem(result.itemId, result.taskId)
  }

  const activeItem = view.kind === 'item' ? items.find((item) => item.id === view.id) : undefined
  const ItemView = activeItem && ITEM_VIEWS[activeItem.type]
  const viewProps: ViewProps | undefined = activeItem && {
    item: activeItem,
    version,
    focusTask,
    onUpdateItem: (patch) => updateItem(activeItem.id, patch),
    onDeleted,
    onTasksChanged: refreshProgress
  }
  // An entry that no longer exists falls back to the overview.
  const showOverview = view.kind === 'overview' || (view.kind === 'item' && !ItemView)

  return (
    <div className="app">
      {/* Own title bar. The empty parts can be used to move the window. */}
      <header className="titlebar">
        <img src={iconUrl} alt="" />
        <span className="titlebar-name">Slateforge</span>
        <button type="button" className="search-button" onClick={() => setSearchOpen(true)}>
          <Search size={14} />
          Search
          <kbd>Ctrl K</kbd>
        </button>
      </header>

      <div className="app-body">
      <Sidebar
        items={items}
        progress={progress}
        activeId={activeItem?.id ?? null}
        activeKind={showOverview ? 'overview' : view.kind}
        renamingId={renamingId}
        onRenaming={setRenamingId}
        onOpen={openItem}
        onCreate={createItem}
        onUpdate={updateItem}
        onMove={moveItem}
        onDelete={deleteItem}
        onOverview={() => setView({ kind: 'overview' })}
        onSettings={() => setView({ kind: 'settings' })}
        onTrash={() => setView({ kind: 'trash' })}
      />

      <main className="main">
        {ItemView && viewProps && <ItemView key={viewProps.item.id} {...viewProps} />}
        {showOverview && (
          <OverviewView
            items={items}
            progress={progress}
            version={version}
            onOpen={openItem}
            onCreate={createItem}
            onTasksChanged={refreshProgress}
          />
        )}
        {view.kind === 'settings' && <SettingsView version={version} updateState={updateState} />}
        {view.kind === 'trash' && <TrashView version={version} onChanged={onTrashChanged} />}
      </main>
      </div>

      {searchOpen && <SearchDialog items={items} onOpen={openResult} onClose={() => setSearchOpen(false)} />}

      {folderToDelete && (
        <ChoiceDialog
          title={`Delete folder "${folderToDelete.title}"?`}
          text="The folder is not empty. You can keep what is inside (it moves one level up) or move everything to the trash together with the folder."
          choices={[
            { label: 'Keep content', onChoose: () => removeItem(folderToDelete, true) },
            { label: 'Delete content too', danger: true, onChoose: () => removeItem(folderToDelete, false) }
          ]}
          onCancel={() => setFolderToDelete(null)}
        />
      )}

      {dropHint && <div className="toast drop-hint">{dropHint}</div>}

      {toast && !dropHint && (
        <div className="toast" role="status">
          {toast.text}
          {toast.canUndo && (
            <button type="button" className="text-button" onClick={undo}>
              <Undo2 size={14} />
              Undo
            </button>
          )}
        </div>
      )}

      {!toast && !dropHint && updateState?.status.kind === 'ready' && !updateLater && (
        <div className="toast update-toast" role="status">
          Slateforge {updateState.status.version} is ready.
          <button type="button" className="text-button" onClick={() => api.updates?.restart()}>
            Restart now
          </button>
          <button type="button" className="ghost-button" onClick={() => setUpdateLater(true)}>
            Later
          </button>
        </div>
      )}
    </div>
  )
}
