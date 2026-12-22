import { Code, Eye } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api, getViewBase } from './api'
import { ViewHeader, type ViewProps } from './ui'

// A page of free HTML in the house style. AI agents write these for summaries
// and reports, the user can read them here and change the HTML by hand.
export function PageView({ item, version, onUpdateItem }: ViewProps) {
  const [html, setHtml] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [base, setBase] = useState('')
  // The frame loads the page from the app by its address. This number goes
  // into the address and counts up when there is new HTML to show.
  const [revision, setRevision] = useState(0)
  const shown = useRef<string | null>(null)

  // Counts what the user typed, and tells whether the last of it was not saved.
  const edits = useRef(0)
  const unsaved = useRef(false)
  // Counts up when saving works again, so the view loads what it left out.
  const [recovered, setRecovered] = useState(0)
  const field = useRef<HTMLTextAreaElement>(null)

  // Loads the page, and again when another program changed the data. Also while
  // the user edits the HTML: otherwise the next letter would write the old text
  // over the new page. What was typed in the meantime is never replaced.
  useEffect(() => {
    let stale = false
    const load = async (): Promise<void> => {
      if (unsaved.current) return
      const before = edits.current
      const [loaded, viewBase] = await Promise.all([api.getPage(item.id), getViewBase()])
      if (stale || unsaved.current) return
      if (edits.current !== before) return load()
      const typing = field.current
      if (typing && typing.value !== loaded) {
        // A new text moves the cursor to the end. It goes back to its place.
        const { selectionStart, selectionEnd, scrollTop } = typing
        flushSync(() => setHtml(loaded))
        typing.setSelectionRange(selectionStart, selectionEnd)
        typing.scrollTop = scrollTop
      } else setHtml(loaded)
      setBase(viewBase)
      if (loaded !== shown.current) {
        shown.current = loaded
        setRevision((current) => current + 1)
      }
    }
    load()
    return () => {
      stale = true
    }
  }, [item.id, version, editing, recovered])

  const change = (value: string): void => {
    setHtml(value)
    edits.current += 1
    const edit = edits.current
    api.savePage(item.id, value).then(
      () => {
        if (edit !== edits.current || !unsaved.current) return
        unsaved.current = false
        setRecovered((current) => current + 1)
      },
      (error: unknown) => {
        unsaved.current = true
        throw error
      }
    )
  }

  // A text that could not be saved gets another try. Until it is saved, the
  // view does not load, so it would hide changes of other programs.
  const switchEditing = (): void => {
    if (unsaved.current && html !== null) change(html)
    setEditing(!editing)
  }

  return (
    <div className="view">
      <ViewHeader item={item} onUpdateItem={onUpdateItem}>
        <button type="button" className="ghost-button" disabled={html === null} onClick={switchEditing}>
          {editing ? <Eye size={15} /> : <Code size={15} />}
          {editing ? 'Show page' : 'Edit HTML'}
        </button>
      </ViewHeader>
      {html !== null && editing && (
        <textarea
          ref={field}
          className="page-source"
          value={html}
          spellCheck={false}
          placeholder="<h1>Title</h1>&#10;<p>Write HTML here.</p>"
          onChange={(event) => change(event.target.value)}
        />
      )}
      {html !== null && !editing && html.trim() === '' && (
        <p className="empty-text page-empty">This page is empty. Use "Edit HTML" to write it, or let an AI agent fill it.</p>
      )}
      {html !== null && !editing && html.trim() !== '' && (
        // The page may run its own scripts, but in a frame of its own: it
        // cannot reach the app and cannot load anything from the internet.
        // Links may only ask for a new window, which opens the normal browser.
        <iframe
          className="page-frame"
          title={item.title}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          src={`${base}page/${item.id}?revision=${revision}`}
        />
      )}
    </div>
  )
}
