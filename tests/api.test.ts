import { afterEach, expect, it, vi } from 'vitest'
import type { RendererApi } from '../src/shared/types'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

// The API of a browser tab. `fetch` refuses what a browser refuses: more than
// 64 KB in a request that has to outlive its tab.
async function browserTab(): Promise<{ api: RendererApi; received: string[]; asksBeforeClosing: () => boolean }> {
  const received: string[] = []
  const tab = new EventTarget()
  vi.stubGlobal('window', {
    addEventListener: tab.addEventListener.bind(tab),
    location: { hash: '#key=secret' },
    history: { replaceState: () => {} },
    sessionStorage: { setItem: () => {}, getItem: () => 'secret' }
  })
  vi.stubGlobal('fetch', async (_address: string, { body, keepalive }: { body: string; keepalive: boolean }) => {
    if (keepalive && Buffer.byteLength(body) > 65536) throw new TypeError('Failed to fetch')
    received.push(body)
    return new Response('{"result":null}')
  })
  return { api: (await import('../src/renderer/src/api')).api, received, asksBeforeClosing: () => !tab.dispatchEvent(new Event('beforeunload', { cancelable: true })) }
}

it('sends a short text of a closing tab without waiting', async () => {
  const { api, received } = await browserTab()
  expect(api.saveNoteSync(1, '{}', 'short')).toBeNull()
  expect(received).toEqual(['[1,"{}","short"]'])
  await api.listItems()
  expect(api.writeFileTextSync(2, 'short', 'before')).toBeNull()
  expect(received).toEqual(['[1,"{}","short"]', '[]', '[2,"short","before"]'])
})

it('does not lose a long text of a closing tab, and says that it is still on its way', async () => {
  const { api, received } = await browserTab()
  // Two bytes for each letter, so it is the size in bytes that counts.
  const long = 'ä'.repeat(33000)
  const note = api.saveNoteSync(1, '{}', long)
  expect(note).toBeInstanceOf(Promise)
  await note
  const file = api.writeFileTextSync(2, long, 'before')
  expect(file).toBeInstanceOf(Promise)
  await file
  expect(received).toEqual([JSON.stringify([1, '{}', long]), JSON.stringify([2, long, 'before'])])
})

it('asks before closing only while a long text is on its way', async () => {
  const { api, asksBeforeClosing } = await browserTab()
  const short = api.saveNote(1, '{}', 'short')
  await Promise.resolve()
  expect(asksBeforeClosing()).toBe(false)
  await short
  const long = api.saveNote(1, '{}', 'a'.repeat(70000))
  await Promise.resolve()
  expect(asksBeforeClosing()).toBe(true)
  await long
  expect(asksBeforeClosing()).toBe(false)
})

it('lets the text of a closing tab win over an older save that is still open', async () => {
  const { api, received } = await browserTab()
  const older = [api.saveNote(1, '{}', 'old'), api.saveNote(1, '{}', 'newer')]
  api.saveNoteSync(1, '{}', 'newest')
  // At once, for a tab that closes.
  expect(received).toEqual(['[1,"{}","newest"]'])
  await Promise.all(older)
  // And last, for one that stays.
  await api.listItems()
  expect(received.slice(1)).toEqual(['[1,"{}","old"]', '[1,"{}","newer"]', '[1,"{}","newest"]', '[]'])
})

// Otherwise it could undo what another program changed in between.
it('sends the text of a closing tab only once when nothing older is open', async () => {
  const { api, received } = await browserTab()
  const others = [api.listItems(), api.saveNote(2, '{}', 'other')]
  api.saveNoteSync(1, '{}', 'newest')
  await Promise.all([...others, api.listItems()])
  expect(received.filter((body) => body.includes('newest'))).toHaveLength(1)
})

it('asks before closing also when a long text only waits for its turn', async () => {
  const { api, asksBeforeClosing } = await browserTab()
  const calls = [api.listItems(), api.saveNote(1, '{}', 'a'.repeat(70000))]
  expect(asksBeforeClosing()).toBe(true)
  await Promise.all(calls)
  expect(asksBeforeClosing()).toBe(false)
})
