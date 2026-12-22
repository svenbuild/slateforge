import { useEffect, useState } from 'react'
import type { TextEditor } from './TextEditor'

// The editor is more than half of the program code. It is not part of the
// start: it loads in the first quiet moment after it, or when it is needed.
let loaded: typeof TextEditor | null = null
let loading: Promise<typeof TextEditor> | undefined

export function loadTextEditor(): Promise<typeof TextEditor> {
  loading ??= import('./TextEditor').then(
    (module) => (loaded = module.TextEditor),
    (error: unknown) => {
      // The next note tries again.
      loading = undefined
      throw error
    }
  )
  return loading
}

// The editor, or null while it is still loading.
export function useTextEditor(): typeof TextEditor | null {
  const [editor, setEditor] = useState(() => loaded)
  useEffect(() => {
    if (!editor) loadTextEditor().then((component) => setEditor(() => component))
  }, [])
  return editor
}
