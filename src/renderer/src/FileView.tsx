import { FolderOpen, RotateCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { FileInfo } from '../../shared/types'
import { api, getViewBase } from './api'
import type { EditorSource } from './TextEditor'
import { ViewHeader, cleanMessage, type ViewProps } from './ui'
import { useTextEditor } from './useTextEditor'

// How often an open file is checked for changes made by other programs.
const WATCH_MS = 1500

// A Markdown file is edited as text and written back as Markdown.
const fileSource = (itemId: number): EditorSource => ({
  load: () => api.readFileText(itemId),
  parse: (text) => text,
  save: (editor, blocking, previous, markdown = editor.getMarkdown()) => {
    const write = blocking ? api.writeFileTextSync : api.writeFileText
    return { stored: markdown, done: write(itemId, markdown, previous) }
  }
})

// Shows a linked local file. Markdown can be edited, HTML and PDF are shown
// as they are. The file itself stays where it is on disk.
export function FileView({ item, version, onUpdateItem }: ViewProps) {
  const [info, setInfo] = useState<FileInfo | null>(null)
  // The Markdown text as it was first read. The editor follows later changes itself.
  const [text, setText] = useState<string | null>(null)
  const [base, setBase] = useState('')
  // Counts up to load the file again after it changed on disk.
  const [reloads, setReloads] = useState(0)
  // Why the file cannot be shown, for example because it is too large.
  const [problem, setProblem] = useState('')
  // Counts up to try again after the file could not be read.
  const [retries, setRetries] = useState(0)

  useEffect(() => {
    // The editor follows the file by itself.
    if (text !== null) return
    let stale = false
    let retry = 0
    const load = async (): Promise<void> => {
      const [loaded, viewBase] = await Promise.all([api.getFileInfo(item.id), getViewBase()])
      // A change is only taken over below, where it also counts as one. A file
      // that is gone again is noted here, so its return counts below.
      setInfo((before) => (before && loaded.exists ? before : loaded))
      setBase(viewBase)
      const markdown = loaded.exists && loaded.kind === 'markdown' ? await api.readFileText(item.id) : null
      if (stale) return
      setProblem('')
      setText(markdown)
    }
    load().catch((error: unknown) => {
      if (stale) return
      setProblem(error instanceof Error ? cleanMessage(error.message) : String(error))
      // A file that just came back can still be locked for a moment.
      retry = window.setTimeout(() => setRetries((current) => current + 1), WATCH_MS)
    })
    return () => {
      stale = true
      window.clearTimeout(retry)
    }
  }, [item.id, version, reloads, retries])

  // Looks at the file every moment. When another program changed it, the
  // view shows the new content by itself. The next look only starts after the
  // last one answered, so a hanging network drive never piles up requests.
  useEffect(() => {
    let timer = 0
    let stopped = false
    const look = async (): Promise<void> => {
      const now = await api.getFileInfo(item.id).catch(() => null)
      if (stopped) return
      if (now) {
        setInfo((before) => {
          if (!before || (before.modified === now.modified && before.exists === now.exists)) return before
          setReloads((current) => current + 1)
          return now
        })
      }
      timer = window.setTimeout(look, WATCH_MS)
    }
    timer = window.setTimeout(look, WATCH_MS)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [item.id])

  const TextEditor = useTextEditor()
  const source = useMemo(() => fileSource(item.id), [item.id])
  const address = info && `${base}file/${item.id}/${encodeURIComponent(info.name)}?reload=${reloads}`
  const framed = info?.exists && (info.kind === 'html' || info.kind === 'pdf')

  return (
    <div className="view">
      <ViewHeader item={item} onUpdateItem={onUpdateItem}>
        {framed && (
          <button type="button" className="icon-button" title="Load the file again" onClick={() => setReloads(reloads + 1)}>
            <RotateCw size={15} />
          </button>
        )}
        <button type="button" className="ghost-button" disabled={!info?.exists} onClick={() => api.openFile(item.id)}>
          <FolderOpen size={15} />
          Open with Windows
        </button>
      </ViewHeader>
      {info && (
        <div className="file-path">
          {info.path}
          {info.exists && info.kind === 'markdown' && !info.writable && ' (read only: network drive)'}
        </div>
      )}

      {problem !== '' && <p className="empty-text page-empty">{problem}</p>}
      {info && !info.exists && <p className="empty-text page-empty">This file was not found. It may have been moved or deleted.</p>}
      {info?.exists && info.kind === 'other' && (
        <p className="empty-text page-empty">This kind of file cannot be shown here. Use "Open with Windows".</p>
      )}
      {info?.exists && info.kind === 'markdown' && text !== null && TextEditor && (
        <TextEditor source={source} stored={text} version={version + reloads} readOnly={!info.writable} protect layoutKey={`table-columns-${item.id}`} />
      )}
      {/* An HTML file may run its scripts, but in a frame of its own that cannot reach the app. */}
      {info?.exists && info.kind === 'html' && address && (
        <iframe
          className="page-frame"
          title={item.title}
          sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
          src={address}
        />
      )}
      {info?.exists && info.kind === 'pdf' && address && <iframe className="page-frame" title={item.title} src={address} />}
    </div>
  )
}
