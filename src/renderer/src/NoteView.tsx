import type { JSONContent } from '@tiptap/react'
import { useEffect, useMemo, useState } from 'react'
import { api } from './api'
import type { EditorSource } from './TextEditor'
import { ViewHeader, type ViewProps } from './ui'
import { useTextEditor } from './useTextEditor'

// A note that cannot be read must fail loudly. Opening it as an empty note
// would overwrite the stored text with the first keystroke.
// Notes written by the command line tool are stored as { markdown: "..." }.
// They come back as a string and the editor formats them.
function parseNote(json: string): JSONContent | string | null {
  if (json === '') return null
  const content = JSON.parse(json)
  return typeof content.markdown === 'string' ? content.markdown : content
}

// Notes are saved as the document of the editor plus plain text for the search.
const noteSource = (itemId: number): EditorSource => ({
  load: () => api.getNote(itemId),
  parse: parseNote,
  save: (editor, blocking) => {
    const json = JSON.stringify(editor.getJSON())
    const text = editor.getText({ blockSeparator: '\n' })
    if (!blocking) return { stored: json, done: api.saveNote(itemId, json, text) }
    api.saveNoteSync(itemId, json, text)
    return { stored: json, done: null }
  }
})

export function NoteView({ item, version, onUpdateItem }: ViewProps) {
  // Null while the note is loading. The editor only exists with loaded content.
  const [note, setNote] = useState<{ json: string; version: number } | null>(null)
  const TextEditor = useTextEditor()
  const source = useMemo(() => noteSource(item.id), [item.id])

  useEffect(() => {
    let stale = false
    api.getNote(item.id).then((json) => !stale && setNote({ json, version }))
    return () => {
      stale = true
    }
  }, [item.id])

  return (
    <div className="view">
      <ViewHeader item={item} onUpdateItem={onUpdateItem} />
      {note && TextEditor && <TextEditor source={source} stored={note.json} version={version} loadedVersion={note.version} />}
    </div>
  )
}
