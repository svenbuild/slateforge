import { TaskItem } from '@tiptap/extension-list'
import { TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import { TableMap } from '@tiptap/pm/tables'
import { useEditor, useEditorState, type Editor, type JSONContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  Strikethrough,
  type LucideIcon
} from 'lucide-react'
import { Marked, type marked } from 'marked'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { QuickTable, QuickTaskList } from './markdownBlocks'
import { PlainLink } from './plainLink'

const SAVE_DELAY_MS = 400

// Plain text that is very likely Markdown: headings, lists, checklists, quotes,
// code fences, bold text or links.
const MARKDOWN_HINT = /^(#{1,6} |[-*+] |\d+\. |> |```)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/m

// Where the text of an editor comes from and where it is saved: a note in
// the database or a Markdown file on disk.
export interface EditorSource {
  // Reads the stored form again, to notice changes made elsewhere.
  load: () => Promise<string>
  // Turns the stored form into editor content. A string is taken as Markdown.
  parse: (stored: string) => JSONContent | string | null
  // Saves the editor content. `previous` is the stored form before this
  // save. Returns the new stored form, and a promise that fails when the save
  // failed (null when the save cannot be waited for). `markdown` is the
  // content as Markdown, when it is already known.
  save: (editor: Editor, blocking: boolean, previous: string, markdown?: string) => { stored: string; done: Promise<unknown> | null }
}

interface Tool {
  name: string
  title: string
  icon: LucideIcon
  attributes?: Record<string, unknown>
  run: (editor: Editor) => void
}

const TOOLS: Tool[] = [
  { name: 'heading', attributes: { level: 1 }, title: 'Heading 1 (# )', icon: Heading1, run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run() },
  { name: 'heading', attributes: { level: 2 }, title: 'Heading 2 (## )', icon: Heading2, run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { name: 'heading', attributes: { level: 3 }, title: 'Heading 3 (### )', icon: Heading3, run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run() },
  { name: 'bold', title: 'Bold (Ctrl+B)', icon: Bold, run: (e) => e.chain().focus().toggleBold().run() },
  { name: 'italic', title: 'Italic (Ctrl+I)', icon: Italic, run: (e) => e.chain().focus().toggleItalic().run() },
  { name: 'strike', title: 'Strikethrough', icon: Strikethrough, run: (e) => e.chain().focus().toggleStrike().run() },
  { name: 'bulletList', title: 'Bullet list (- )', icon: List, run: (e) => e.chain().focus().toggleBulletList().run() },
  { name: 'orderedList', title: 'Numbered list (1. )', icon: ListOrdered, run: (e) => e.chain().focus().toggleOrderedList().run() },
  { name: 'taskList', title: 'Checklist ([ ] )', icon: ListTodo, run: (e) => e.chain().focus().toggleTaskList().run() },
  { name: 'blockquote', title: 'Quote (> )', icon: Quote, run: (e) => e.chain().focus().toggleBlockquote().run() },
  { name: 'codeBlock', title: 'Code block (```)', icon: Code, run: (e) => e.chain().focus().toggleCodeBlock().run() }
]

function Toolbar({ editor }: { editor: Editor }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) => TOOLS.map((tool) => current.isActive(tool.name, tool.attributes))
  })
  return (
    <div className="note-toolbar">
      {TOOLS.map((tool, index) => (
        <button
          key={tool.title}
          type="button"
          title={tool.title}
          className={`icon-button ${active[index] ? 'active' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => tool.run(editor)}
        >
          <tool.icon size={16} />
        </button>
      ))}
    </div>
  )
}

// Puts the text on the screen. The library has a component for this as well,
// but it builds the whole text again when it appears and when it goes, for
// parts of the text that are drawn with React. This editor has none.
function EditorText({ editor }: { editor: Editor }) {
  const place = useRef<HTMLDivElement>(null)
  // Set as soon as the text is in its place. React then runs all waiting
  // effects at once, so the column widths and the write protection are there
  // before the text is on the screen.
  const [, setPlaced] = useState(false)
  useLayoutEffect(() => {
    place.current?.append(editor.view.dom)
    editor.view.updateRoot()
    setPlaced(true)
  }, [editor])
  return <div ref={place} />
}

// The letters of a text, without spaces, signs and digits. Two Markdown texts
// with the same letters say the same, however they are formatted.
const lettersOf = (text: string): string => text.replace(/[^\p{L}]/gu, '')

// True when the editor would not write back everything that is in the
// Markdown text, for example because the text holds HTML that it drops.
// `written` is what the editor would write.
function losesText(written: string, markdown: string): boolean {
  return lettersOf(written) !== lettersOf(markdown)
}

// The Markdown writer turns every "&", "<" and ">" of the text into a code
// like "&gt;", so "a -> b" would come back as "a -&gt; b". Where the plain
// sign cannot be mistaken for HTML or a quote, it is written as it is.
function keepPlainSigns(editor: Editor): void {
  // The library keeps this function to itself, so its type is given here.
  const writer = editor.markdown as unknown as { encodeTextForMarkdown: (...args: unknown[]) => string } | undefined
  if (!writer) return
  const encode = writer.encodeTextForMarkdown.bind(writer)
  writer.encodeTextForMarkdown = (...args) =>
    encode(...args)
      // Not at the start, where ">" would begin a quote.
      .replace(/(?<=[^\n])&gt;/g, '>')
      // Not before a letter, "/", "!" or "?", where "<" would begin a tag.
      .replace(/&lt;(?![a-zA-Z/!?])/g, '<')
      // Not before something that reads as a code itself, like "&copy;".
      .replace(/&amp;(?!#?\w+;)/g, '&')
}

// A column that would start very wide is cut to this, the rest wraps.
const MAX_START_WIDTH = 420

// The column widths of every table in the text, table by table.
function columnWidths(editor: Editor): number[][] {
  const tables: number[][] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'table') return true
    const widths: number[] = []
    node.firstChild?.forEach((cell) => widths.push(...((cell.attrs.colwidth as number[] | null) ?? [])))
    tables.push(widths)
    return false
  })
  return tables
}

// Gives every table column a width of its own, so dragging one edge moves
// only that edge and the other columns stay as they are. A column without a
// width gets the remembered one, or else the width it has on screen now.
function fixColumnWidths(editor: Editor, remembered: number[][]): void {
  const { state, view } = editor
  const change = state.tr
  let missing = false
  state.doc.descendants((node) => {
    if (['tableCell', 'tableHeader'].includes(node.type.name) && !node.attrs.colwidth) missing = true
    return !missing
  })
  if (!missing) return

  const elements: (HTMLTableElement | null | undefined)[] = []
  state.doc.descendants((node, position) => {
    if (node.type.name !== 'table') return true
    elements.push((view.nodeDOM(position) as HTMLElement | null)?.querySelector('table'))
    return false
  })
  // Measured without line breaks, so a column starts as wide as its longest
  // text needs (up to the limit), not squeezed by the window. All tables
  // together: the browser lays out the whole text again after each change.
  for (const element of elements) if (element) element.style.whiteSpace = 'nowrap'
  const measured = elements.map((element) =>
    Array.from(element?.querySelector('tr')?.children ?? [], (cell) =>
      Math.min(MAX_START_WIDTH, Math.ceil(cell.getBoundingClientRect().width) + 2)
    )
  )
  for (const element of elements) if (element) element.style.whiteSpace = ''

  let tableIndex = 0
  state.doc.descendants((table, tablePosition) => {
    if (table.type.name !== 'table') return true
    const onScreen = measured[tableIndex]
    const known = remembered[tableIndex] ?? []
    const widths = known.length === onScreen.length ? known : onScreen
    tableIndex += 1
    // The map knows the real column of every cell. A first row with merged
    // cells does not show one cell per column, so such a table is left alone.
    const map = TableMap.get(table)
    if (onScreen.length !== map.width) return false
    table.forEach((row, rowOffset) => {
      row.forEach((cell, cellOffset) => {
        const inTable = rowOffset + 1 + cellOffset
        const span = (cell.attrs.colspan as number | undefined) ?? 1
        const column = map.colCount(inTable)
        const own = widths.slice(column, column + span)
        if (!cell.attrs.colwidth && own.length === span && own.every((width) => width > 0)) {
          change.setNodeMarkup(tablePosition + 1 + inTable, undefined, { ...cell.attrs, colwidth: own })
        }
      })
    })
    return false
  })
  // Every cell is a step of its own. The search for new links would compare each
  // step with all others, which takes seconds with many tables. A width cannot
  // contain a link.
  if (change.docChanged) view.dispatch(change.setMeta('addToHistory', false).setMeta('preventAutolink', true))
}

function readRemembered(key: string | undefined): number[][] {
  try {
    return key ? JSON.parse(window.localStorage.getItem(key) ?? '[]') : []
  } catch {
    return []
  }
}

// The editor with its toolbar. `stored` is the content as it was loaded.
// With `protect`, a Markdown text that the editor cannot keep completely is
// only shown, never written back.
export const TextEditor = memo(function TextEditor(props: {
  source: EditorSource
  stored: string
  version: number
  // The version for which `stored` was loaded, if that is known.
  loadedVersion?: number
  readOnly?: boolean
  protect?: boolean
  // Name under which the column widths of tables are remembered on this
  // computer. For Markdown files, which cannot hold widths themselves.
  layoutKey?: string
}) {
  const { source } = props
  const [initial] = useState(() => source.parse(props.stored))
  // What the note or file holds, as far as this editor knows.
  const stored = useRef(props.stored)
  // True while the editor has changes that are not in the database yet.
  const dirty = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const editorRef = useRef<Editor | null>(null)
  // True while new text is put into the editor.
  const loading = useRef(false)
  // The Markdown form of what the editor shows, to tell real changes of the
  // text from changes of the layout only. Used for Markdown files.
  const shown = useRef('')
  // True once the user has clicked or typed in the editor since the last
  // loading. Only then a change of the text is the user's and is saved.
  const touched = useRef(false)

  const markTouched = (): void => {
    touched.current = true
    // What follows is a change of the user, also right after loading.
    loading.current = false
  }

  // Writes unsaved changes. `blocking` is for a closing window, where an
  // async call could get lost. Tells whether the save is still on its way.
  const save = (blocking = false): boolean => {
    window.clearTimeout(timer.current)
    const current = editorRef.current
    if (!dirty.current || !current || locked.current) return false
    dirty.current = false
    const shownBefore = shown.current
    let markdown: string | undefined
    if (props.layoutKey) {
      // Column widths of Markdown files are remembered here, not in the
      // file. If that fails, for example because the store is full, the
      // text is saved all the same.
      try {
        const widths = columnWidths(current)
        if (widths.length === 0) window.localStorage.removeItem(props.layoutKey)
        else window.localStorage.setItem(props.layoutKey, JSON.stringify(widths))
      } catch {
        // The widths are just not remembered.
      }
      // A new column width changes nothing in the Markdown text. Then there
      // is nothing to write to the file.
      markdown = current.getMarkdown()
      if (markdown === shownBefore) return false
      shown.current = markdown
    }
    const previous = stored.current
    const saved = source.save(current, blocking, previous, markdown)
    stored.current = saved.stored
    saved.done?.catch((error: unknown) => {
      // Still unsaved: the next change or closing the window tries again.
      dirty.current = true
      stored.current = previous
      shown.current = shownBefore
      throw error
    })
    return saved.done !== null
  }

  // A Markdown reader of its own. By default all editors share one, each adds
  // its rules to it and never takes them away. Reading then became slower with
  // every note that was opened.
  const [reader] = useState(() => new Marked() as unknown as typeof marked)
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false }),
      PlainLink.configure({ openOnClick: false }),
      QuickTaskList,
      TaskItem.configure({ nested: true }),
      // Columns can be made wider or narrower by dragging their edge.
      QuickTable.configure({ resizable: true, cellMinWidth: 60, handleWidth: 8 }),
      TableCell,
      TableHeader,
      TableRow,
      Placeholder.configure({ placeholder: 'Write something… Try "# " for a heading, "- " for a list or "[ ] " for a checklist.' }),
      Markdown.configure({ marked: reader })
    ],
    content: initial ?? '',
    ...(typeof initial === 'string' ? { contentType: 'markdown' as const } : {}),
    editable: !props.readOnly,
    // Compares the steps of a change in the same way, only to report deleted
    // parts of the text. Nothing here listens to that.
    enableCoreExtensions: { delete: false },
    onBeforeCreate: ({ editor: created }) => keepPlainSigns(created),
    editorProps: {
      attributes: { class: 'note-content', spellcheck: 'false' },
      // Plain Markdown text from the clipboard is turned into formatted content.
      handlePaste: (_view, event) => {
        const data = event.clipboardData
        const text = data?.getData('text/plain') ?? ''
        const hasHtml = (data?.getData('text/html') ?? '') !== '' && !data?.types.includes('vscode-editor-data')
        if (hasHtml || !MARKDOWN_HINT.test(text) || !editorRef.current) return false
        if (editorRef.current.isActive('codeBlock')) return false
        return editorRef.current.commands.insertContent(text, { contentType: 'markdown' })
      }
    },
    onUpdate: () => {
      // The editor may adjust the text by itself after loading, for example
      // the layout of a table. Only what follows an action of the user (a
      // click, a key, pasting or dropping something), and not the loading
      // itself, is a change to save.
      if (!touched.current || loading.current) return
      dirty.current = true
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(save, SAVE_DELAY_MS)
    }
  })
  editorRef.current = editor

  // Set when the editor would lose text. Then nothing is ever saved.
  const locked = useRef(false)
  const [lossy, setLossy] = useState(false)
  const protectText = (content: JSONContent | string | null, written: string): void => {
    locked.current = props.protect === true && typeof content === 'string' && losesText(written, content)
    setLossy(locked.current)
    editor.setEditable(!props.readOnly && !locked.current)
  }
  // Puts loaded text in order: fixed column widths, and the lock if needed.
  const settle = (content: JSONContent | string | null): void => {
    const remembered = readRemembered(props.layoutKey)
    loading.current = true
    touched.current = false
    fixColumnWidths(editor, remembered)
    const written = props.layoutKey || props.protect ? editor.getMarkdown() : ''
    shown.current = written
    // Adjustments that follow at once still belong to the loading.
    window.setTimeout(() => (loading.current = false), 0)
    protectText(content, written)
  }
  useEffect(() => settle(initial), [])

  // The data changed somewhere. Only when it was this text, and the
  // user is not in the middle of typing, the new text replaces the old one.
  useEffect(() => {
    // The text on the screen was just loaded for this version.
    if (props.version === props.loadedVersion) return
    let stale = false
    const before = stored.current
    source
      .load()
      .then((json) => {
        // A save that happened while waiting makes this answer outdated.
        if (stale || dirty.current || stored.current !== before || json === before) return
        stored.current = json
        const content = source.parse(json)
        loading.current = true
        editor.commands.setContent(content ?? '', {
          emitUpdate: false,
          ...(typeof content === 'string' ? { contentType: 'markdown' as const } : {})
        })
        settle(content)
      })
      // A text that cannot be read right now keeps what the editor shows. The
      // error must not count as a failed call, which would only load again.
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [props.version])

  // Save what the timer did not save yet when the window closes or the note is left.
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent): void => {
      // The browser then asks whether to leave. Meanwhile the text arrives.
      if (save(true)) event.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      save()
    }
  }, [])

  return (
    <div
      className="editor"
      onPointerDownCapture={markTouched}
      onKeyDownCapture={markTouched}
      onPasteCapture={markTouched}
      onDropCapture={markTouched}
    >
      {!props.readOnly && !lossy && <Toolbar editor={editor} />}
      {lossy && (
        <p className="editor-notice">
          This file has parts that the editor cannot keep, for example HTML. It is shown read only, so nothing gets lost.
          Change it with "Open with Windows".
        </p>
      )}
      <div className="view-body note-body" onClick={(event) => event.target === event.currentTarget && editor.commands.focus('end')}>
        <EditorText editor={editor} />
      </div>
    </div>
  )
})
