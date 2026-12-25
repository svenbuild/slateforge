import { API_METHODS, type RendererApi } from '../../shared/types'

declare global {
  interface Window {
    // Set by the preload script inside the app window. Missing in a browser.
    api?: RendererApi
  }
}

const CHANGE_POLL_MS = 250
// A browser lets a request outlive its tab only up to 64 KB, all of them together.
const MAX_CLOSING_BYTES = 65_536
const isLong = (args: unknown[]): boolean => new Blob([JSON.stringify(args)]).size > MAX_CLOSING_BYTES
const KEY_STORE = 'slateforge-key'

// The secret key comes in the address behind "#" when the app opens the
// browser. It is kept for this tab only and taken out of the address again.
function readKey(): string {
  const params = new URLSearchParams(window.location.hash.slice(1))
  const fromAddress = params.get('key')
  if (fromAddress) {
    window.sessionStorage.setItem(KEY_STORE, fromAddress)
    params.delete('key')
    window.history.replaceState(null, '', `#${params}`)
  }
  return window.sessionStorage.getItem(KEY_STORE) ?? ''
}

// The same API for a normal browser: every call goes to the small web server
// of the app instead of the direct line that the app window has.
function browserApi(): RendererApi {
  const key = readKey()
  if (key === '') {
    // Without the key nothing can be loaded, so the app does not start at all.
    document.body.textContent = 'Open this page with the browser button inside Slateforge.'
    throw new Error('No key')
  }
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
  // The change number of the data that this page has already seen.
  let seen = -1
  // Calls run one after the other, so an older save cannot overtake a newer one.
  let queue: Promise<unknown> = Promise.resolve()

  const request = async (method: string, args: unknown[], keepalive: boolean): Promise<unknown> => {
    const response = await fetch(`/api/${method}`, { method: 'POST', headers, body: JSON.stringify(args), keepalive })
    if (response.status === 403) throw new Error('This browser tab has no access. Open it again from Slateforge.')
    const data = await response.json()
    if (!response.ok) throw new Error(data.error)
    // When nobody else changed the data before this call, everything up to
    // its own change is known. Otherwise the next poll reloads.
    if (seen < 0 || Number(response.headers.get('X-Changes-Before')) === seen) {
      seen = Number(response.headers.get('X-Changes'))
    }
    return data.result
  }

  // Calls that have not ended, as "saveNote 12", and how many of them have a
  // long text. Closing the tab would stop a long text. So the browser first asks
  // whether to leave, and meanwhile it arrives.
  let open: string[] = []
  let openLong = 0
  window.addEventListener('beforeunload', (event) => {
    if (openLong > 0) event.preventDefault()
  })

  // Runs `send` once everything before it has ended.
  const enqueue = (name: string, long: boolean, send: () => Promise<unknown>): Promise<unknown> => {
    open.push(name)
    if (long) openLong += 1
    const result = queue.then(send).finally(() => {
      // Calls end in their order.
      open = open.slice(1)
      if (long) openLong -= 1
    })
    queue = result.catch(() => {})
    return result
  }

  const call = (method: string, args: unknown[]): Promise<unknown> => {
    // The regular look at a linked file only reads. It skips the queue, so a
    // hanging network drive cannot hold up the saves behind it.
    if (method === 'getFileInfo') return request(method, args, false)
    return enqueue(`${method} ${args[0]}`, isLong(args), () => request(method, args, false))
  }

  // The tab may be closing, so this save does not wait in the queue: it is
  // sent at once. `keepalive` lets the browser finish a short request. A long
  // one can still fail while the tab stays open, so the editor waits for it.
  const saveOnClose = (method: string, args: unknown[]): Promise<unknown> | null => {
    const long = isLong(args)
    const name = `${method} ${args[0]}`
    const sent = request(method, args, !long)
    sent.catch(() => {})
    // An older save of the same text could arrive after this one. If the tab
    // stays, the text is then sent once more when its turn comes.
    const again = open.includes(name)
    const result = enqueue(name, long, () => (again ? request(method, args, !long) : sent))
    if (long) return result
    result.catch(() => {})
    return null
  }

  const api: Record<string, unknown> = {
    saveNoteSync: (...args: unknown[]) => saveOnClose('saveNote', args),
    writeFileTextSync: (...args: unknown[]) => saveOnClose('writeFileText', args),
    pathOfFile: () => '',
    onExternalChange: (callback: () => void) => {
      const timer = window.setInterval(async () => {
        try {
          const response = await fetch('/changes', { headers })
          // Before the first answer of the app there is nothing to compare with.
          if (!response.ok || seen < 0) return
          const changes = Number(await response.text())
          if (changes > seen) callback()
          seen = Math.max(seen, changes)
        } catch {
          // The app was closed. Nothing to load until it runs again.
        }
      }, CHANGE_POLL_MS)
      return () => window.clearInterval(timer)
    }
  }
  for (const method of API_METHODS) api[method] = (...args: unknown[]) => call(method, args)
  return api as unknown as RendererApi
}

// Start of the addresses that show pages and linked files in a frame. It
// never changes while the app runs, so it is asked for only once.
let viewBase: Promise<string> | undefined
export const getViewBase = (): Promise<string> => (viewBase ??= api.getViewBase())

// True when the app runs in a normal browser instead of its own window.
export const inBrowser = window.api === undefined

export const api: RendererApi = window.api ?? browserApi()
