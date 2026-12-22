import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent
} from '@dnd-kit/core'
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  LayoutDashboard,
  ListFilter,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2
} from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { openTaskCounts, resolveDrop, treeRows, type DropMode } from '../../shared/logic'
import { ITEM_TYPES, type Item, type ItemPatch, type ItemType, type Progress } from '../../shared/types'
import { COLORS, ICONS, ItemIcon, TYPE_LABEL, colorKey, iconKey } from './icons'
import { InlineEdit, useRowLimit } from './ui'

const INDENT_PX = 16
// Height of a row, like in styles.css.
const ROW_PX = 32
// With more rows than this, rows far away from the visible part are plain.
const MANY_ROWS = 200
// The visible part is only looked at in blocks of this many rows.
const BLOCK_ROWS = 20
// Height of the "New" menu with its six rows.
const NEW_MENU_HEIGHT = 210

interface MenuState {
  item: Item
  top: number
  left: number
}

// Where the dragged item would land. A target of null is the end of the top level.
interface Drop {
  targetId: number | null
  mode: DropMode
}

// Small popup of one item: rename, icon, color, delete. Folders can also get new content.
function ItemMenu(props: {
  menu: MenuState
  onUpdate: (patch: ItemPatch) => void
  onRename: () => void
  onCreate: (type: ItemType) => void
  onDelete: () => void
  onClose: () => void
}) {
  const { item } = props.menu
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) props.onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      props.onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  })

  return (
    <div ref={ref} className="item-menu" style={{ top: props.menu.top, left: props.menu.left }}>
      <button type="button" className="menu-row" onClick={props.onRename}>
        <Pencil size={14} />
        Rename
      </button>
      {item.type !== 'folder' && (
        <button type="button" className="menu-row" onClick={() => props.onUpdate({ pinned: !item.pinned })}>
          {item.pinned ? <PinOff size={14} /> : <Pin size={14} />}
          {item.pinned ? 'Unpin' : 'Pin to top'}
        </button>
      )}
      {item.type === 'folder' && (
        <>
          <div className="menu-label">Add to this folder</div>
          <div className="menu-add">
            {ITEM_TYPES.map((type) => (
              <button key={type} type="button" className="ghost-button" onClick={() => props.onCreate(type)}>
                <Plus size={13} />
                {TYPE_LABEL[type]}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="menu-label">Icon</div>
      <div className="icon-grid">
        {Object.entries(ICONS).map(([key, Icon]) => (
          <button
            key={key}
            type="button"
            title={key}
            className={iconKey(item) === key ? 'active' : ''}
            onClick={() => props.onUpdate({ icon: key })}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      <div className="menu-label">Color</div>
      <div className="color-row">
        {Object.entries(COLORS).map(([key, value]) => (
          <button
            key={key}
            type="button"
            title={key}
            className={colorKey(item) === key ? 'active' : ''}
            style={{ background: value }}
            onClick={() => props.onUpdate({ color: key })}
          />
        ))}
      </div>
      <button type="button" className="menu-row danger" onClick={props.onDelete}>
        <Trash2 size={14} />
        Delete
      </button>
    </div>
  )
}

function RowText({ item, openTasks }: { item: Item; openTasks: number }) {
  return (
    <>
      <span className="inline-text sidebar-title">{item.title}</span>
      {openTasks > 0 && <span className="count">{openTasks}</span>}
    </>
  )
}

const RowContent = memo(function RowContent({ item, openTasks }: { item: Item; openTasks: number }) {
  return (
    <>
      {item.type === 'folder' && (item.collapsed ? <ChevronRight size={14} className="chevron" /> : <ChevronDown size={14} className="chevron" />)}
      <ItemIcon item={item} />
      <RowText item={item} openTasks={openTasks} />
    </>
  )
})

interface RowActions {
  onRenaming: (item: Item, renaming: boolean) => void
  onOpen: (item: Item) => void
  onRename: (item: Item, title: string) => void
  onMenu: (item: Item, anchor: DOMRect) => void
}

// Only drawn again when one of its own values changed. The actions come in a
// ref, which stays the same while the functions in it are always the newest.
const SidebarRow = memo(function SidebarRow(props: {
  item: Item
  depth: number
  openTasks: number
  active: boolean
  // Its menu is open, so the row shows which entry the menu belongs to.
  menuOpen: boolean
  renaming: boolean
  draggable: boolean
  dropMode: DropMode | null
  // Far away from the visible part: only the text, without icons and button.
  plain: boolean
  actions: RefObject<RowActions>
}) {
  const { item, actions } = props
  const draggable = useDraggable({ id: item.id })
  const classes = [
    'sidebar-row',
    props.active ? 'active' : '',
    props.menuOpen ? 'menu-open' : '',
    draggable.isDragging ? 'dragging' : '',
    props.dropMode ? `drop-${props.dropMode}` : ''
  ]
  return (
    <li
      ref={draggable.setNodeRef}
      style={{ paddingLeft: 8 + props.depth * INDENT_PX }}
      className={classes.join(' ')}
      // Files dragged in from outside land in this folder.
      data-drop-folder={item.type === 'folder' ? item.id : (item.parentId ?? '')}
      onClick={() => actions.current.onOpen(item)}
      onDoubleClick={() => actions.current.onRenaming(item, true)}
      onContextMenu={(event) => {
        event.preventDefault()
        actions.current.onMenu(item, event.currentTarget.getBoundingClientRect())
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') actions.current.onOpen(item)
        if (event.key === 'F2') actions.current.onRenaming(item, true)
      }}
      {...draggable.attributes}
      {...(props.draggable && !props.renaming ? draggable.listeners : {})}
    >
      {props.renaming ? (
        <>
          <ItemIcon item={item} />
          <InlineEdit
            className="sidebar-title"
            value={item.title}
            editing
            onEditing={(renaming) => actions.current.onRenaming(item, renaming)}
            onCommit={(title) => actions.current.onRename(item, title)}
          />
        </>
      ) : props.plain ? (
        <RowText item={item} openTasks={props.openTasks} />
      ) : (
        <>
          <RowContent item={item} openTasks={props.openTasks} />
          <button
            type="button"
            className="icon-button row-menu"
            title="Rename, icon, color, delete"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              actions.current.onMenu(item, event.currentTarget.getBoundingClientRect())
            }}
          >
            <Ellipsis size={15} />
          </button>
        </>
      )}
    </li>
  )
})

// The rows that are drawn completely: the visible ones and some around them.
function useVisibleRows(list: RefObject<HTMLUListElement | null>, pinned: number): { from: number; to: number } {
  const [first, setFirst] = useState(0)
  const [height, setHeight] = useState(window.innerHeight)
  useEffect(() => {
    const element = list.current
    if (!element) return
    const look = (): void => {
      setFirst(Math.floor((element.scrollTop / ROW_PX - pinned) / BLOCK_ROWS) * BLOCK_ROWS)
      setHeight(window.innerHeight)
    }
    look()
    element.addEventListener('scroll', look, { passive: true })
    window.addEventListener('resize', look)
    return () => {
      element.removeEventListener('scroll', look)
      window.removeEventListener('resize', look)
    }
  }, [list, pinned])
  return { from: first - BLOCK_ROWS, to: first + Math.ceil(height / ROW_PX) + 2 * BLOCK_ROWS }
}

export function Sidebar(props: {
  items: Item[]
  progress: Progress[]
  activeId: number | null
  activeKind: string
  renamingId: number | null
  onRenaming: (id: number | null) => void
  onOpen: (id: number) => void
  onCreate: (type: ItemType, parentId: number | null) => void
  onUpdate: (id: number, patch: ItemPatch) => void
  onMove: (id: number, parentId: number | null, index: number) => void
  onDelete: (item: Item) => void
  onOverview: () => void
  onSettings: () => void
  onTrash: () => void
}) {
  const { items } = props
  const [menu, setMenu] = useState<MenuState | null>(null)
  // The filter field is hidden until its button is used. An empty string means no filter.
  const [filterOpen, setFilterOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [dragId, setDragId] = useState<number | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  // Place of the "New" menu on screen while it is open.
  const [newMenu, setNewMenu] = useState<{ top: number; left: number } | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  // Where the mouse really is. The drag events only report a distance, and
  // that distance is wrong once the list has scrolled during a drag.
  const pointer = useRef({ x: 0, y: 0 })
  const list = useRef<HTMLUListElement>(null)
  const endZone = useRef<HTMLLIElement>(null)
  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      pointer.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointermove', onMove, true)
    return () => window.removeEventListener('pointermove', onMove, true)
  }, [])
  // The menu shows the current state of its item, also after a change.
  const menuItem = menu && items.find((item) => item.id === menu.item.id)
  const dragItem = items.find((item) => item.id === dragId)

  // With a filter the matching entries are shown as a plain list without folders.
  const needle = filter.trim().toLowerCase()
  const rows = useMemo(
    () =>
      needle === ''
        ? treeRows(items)
        : items
            .filter((item) => item.type !== 'folder' && item.title.toLowerCase().includes(needle))
            .map((item) => ({ item, depth: 0 })),
    [items, needle]
  )

  const shownRows = rows.slice(0, useRowLimit(rows.length, needle === ''))
  const pinnedItems = needle === '' ? items.filter((item) => item.pinned && item.type !== 'folder') : []
  const visible = useVisibleRows(list, pinnedItems.length)

  const openCounts = useMemo(() => openTaskCounts(items, props.progress), [items, props.progress])
  const openTasks = (item: Item): number => openCounts.get(item.id) ?? 0

  // The upper part of a row means "before it". The rest means "into it" for
  // a folder and "after it" for everything else. All rows have the same height,
  // so the row under the mouse can be calculated from the first one. Making
  // every row a drop target of the library takes very long with many rows.
  const findDrop = ({ active }: Pick<DragMoveEvent, 'active'>): Drop | null => {
    const first = list.current?.querySelector('.sidebar-row:not(.pinned)')?.getBoundingClientRect()
    const end = endZone.current?.getBoundingClientRect()
    const { x, y } = pointer.current
    if (!first || !end || x < first.left || x > first.right || y < first.top || y > end.bottom) return null
    let found: Drop = { targetId: null, mode: 'after' }
    const place = (y - first.top) / first.height
    const target = shownRows[Math.floor(place)]?.item
    if (target) {
      const ratio = place % 1
      const lower: DropMode = target.type === 'folder' ? 'into' : 'after'
      found = { targetId: target.id, mode: ratio < (lower === 'into' ? 0.3 : 0.5) ? 'before' : lower }
    }
    return resolveDrop(items, Number(active.id), found.targetId, found.mode) ? found : null
  }

  const onDragMove = (event: DragMoveEvent): void => {
    const next = findDrop(event)
    setDrop((current) => (current?.targetId === next?.targetId && current?.mode === next?.mode ? current : next))
  }

  const onDragEnd = (event: DragEndEvent): void => {
    const target = findDrop(event)
    const place = target && resolveDrop(items, Number(event.active.id), target.targetId, target.mode)
    if (place) props.onMove(Number(event.active.id), place.parentId, place.index)
    setDragId(null)
    setDrop(null)
  }

  const onDragCancel = (): void => {
    setDragId(null)
    setDrop(null)
  }

  const closeFilter = (): void => {
    setFilter('')
    setFilterOpen(false)
  }

  const openMenu = (item: Item, anchor: DOMRect): void => {
    // Keep the popup inside the window.
    const height = item.type === 'folder' ? 470 : 380
    const top = Math.min(anchor.bottom + 4, window.innerHeight - height)
    setMenu({ item, top: Math.max(8, top), left: anchor.left })
  }

  const rowActions = useRef<RowActions>(null!)
  rowActions.current = {
    onRenaming: (item, renaming) => props.onRenaming(renaming ? item.id : null),
    onOpen: (item) =>
      item.type === 'folder' ? props.onUpdate(item.id, { collapsed: !item.collapsed }) : props.onOpen(item.id),
    onRename: (item, title) => props.onUpdate(item.id, { title }),
    onMenu: openMenu
  }

  return (
    <nav className="sidebar">
      <div className="sidebar-tools">
        Entries
        <button
          type="button"
          className={`icon-button ${props.activeKind === 'overview' ? 'active' : ''}`}
          title="Overview"
          onClick={props.onOverview}
        >
          <LayoutDashboard size={15} />
        </button>
        <button
          type="button"
          className={`icon-button ${filterOpen ? 'active' : ''}`}
          title="Filter entries"
          onClick={() => (filterOpen ? closeFilter() : setFilterOpen(true))}
        >
          <ListFilter size={15} />
        </button>
      </div>

      {filterOpen && (
        <input
          className="sidebar-filter"
          autoFocus
          value={filter}
          placeholder="Filter entries"
          maxLength={100}
          onChange={(event) => setFilter(event.target.value)}
          onBlur={() => filter.trim() === '' && closeFilter()}
          onKeyDown={(event) => event.key === 'Escape' && closeFilter()}
        />
      )}

      <DndContext
        sensors={sensors}
        onDragStart={({ active }) => setDragId(Number(active.id))}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <ul className="sidebar-items" ref={list}>
          {pinnedItems.map((item) => (
            <li
              key={item.id}
              className={`sidebar-row pinned ${props.activeId === item.id ? 'active' : ''} ${menu?.item.id === item.id ? 'menu-open' : ''}`}
              onClick={() => props.onOpen(item.id)}
              onContextMenu={(event) => {
                event.preventDefault()
                openMenu(item, event.currentTarget.getBoundingClientRect())
              }}
            >
              <RowContent item={item} openTasks={openTasks(item)} />
              <Pin size={12} className="pin-mark" />
            </li>
          ))}
          {pinnedItems.length > 0 && <li className="sidebar-divider" />}
          {shownRows.map(({ item, depth }, index) => (
            <SidebarRow
              key={item.id}
              item={item}
              depth={depth}
              openTasks={openTasks(item)}
              active={props.activeId === item.id}
              menuOpen={menu?.item.id === item.id}
              renaming={props.renamingId === item.id}
              draggable={needle === ''}
              dropMode={drop?.targetId === item.id ? drop.mode : null}
              plain={rows.length > MANY_ROWS && (index < visible.from || index >= visible.to)}
              actions={rowActions}
            />
          ))}
          {/* Empty strip below the last row: dropping here moves an item to the end of the top level. */}
          {needle === '' && <li ref={endZone} className={`sidebar-end ${drop !== null && drop.targetId === null ? 'drop-before' : ''}`} />}
          {needle !== '' && rows.length === 0 && <li className="sidebar-empty">No entry matches.</li>}
          {needle === '' && items.length === 0 && <li className="sidebar-empty">No entries yet. Use "New" below to add one.</li>}
        </ul>
        <DragOverlay dropAnimation={null}>
          {dragItem && (
            <div className="sidebar-row overlay">
              <RowContent item={dragItem} openTasks={0} />
            </div>
          )}
        </DragOverlay>
      </DndContext>

      <div className="sidebar-new">
        <button
          type="button"
          className={`ghost-button ${newMenu ? 'open' : ''}`}
          onClick={(event) => {
            // Below the button, or above it when the window is too low for the menu.
            const anchor = event.currentTarget.getBoundingClientRect()
            const below = anchor.bottom + 4 + NEW_MENU_HEIGHT <= window.innerHeight
            setNewMenu({ top: below ? anchor.bottom + 4 : Math.max(8, anchor.top - 4 - NEW_MENU_HEIGHT), left: anchor.left })
          }}
        >
          <Plus size={14} />
          New
        </button>
        {newMenu && (
          <>
            <div className="menu-backdrop" onMouseDown={() => setNewMenu(null)} />
            <div className="item-menu new-menu" style={newMenu}>
              {ITEM_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  className="menu-row"
                  onClick={() => {
                    setNewMenu(null)
                    props.onCreate(type, null)
                  }}
                >
                  <ItemIcon item={{ type, icon: '', color: '' }} />
                  {TYPE_LABEL[type]}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="sidebar-footer">
        <button type="button" className={`sidebar-link ${props.activeKind === 'trash' ? 'active' : ''}`} onClick={props.onTrash}>
          <Trash2 size={15} />
          Trash
        </button>
        <button type="button" className={`sidebar-link ${props.activeKind === 'settings' ? 'active' : ''}`} onClick={props.onSettings}>
          <Settings size={15} />
          Settings
        </button>
      </div>

      {menu && menuItem && (
        <ItemMenu
          menu={{ ...menu, item: menuItem }}
          onUpdate={(patch) => props.onUpdate(menuItem.id, patch)}
          onRename={() => {
            setMenu(null)
            props.onRenaming(menuItem.id)
          }}
          onCreate={(type) => {
            setMenu(null)
            props.onCreate(type, menuItem.id)
          }}
          onDelete={() => {
            setMenu(null)
            props.onDelete(menuItem)
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </nav>
  )
}
