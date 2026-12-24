import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableCell, TableHeader, TableKit, TableRow } from '@tiptap/extension-table'
import { MarkdownManager } from '@tiptap/markdown'
import type { Extensions } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Marked, marked } from 'marked'
import { describe, expect, it, vi } from 'vitest'
import { QuickTable, QuickTaskList } from '../src/renderer/src/markdownBlocks'
import { PlainLink } from '../src/renderer/src/plainLink'

const markdown = new MarkdownManager({
  extensions: [StarterKit.configure({ link: false }), PlainLink, TaskList, TaskItem, TableKit]
})
const roundTrip = (text: string): string => markdown.serialize(markdown.parse(text))

describe('links in Markdown', () => {
  it('keeps bare addresses as they are', () => {
    const text = 'Mail Sven.Pache@example.com or see https://example.com and www.example.com today.'
    expect(roundTrip(text)).toBe(text)
  })

  it('keeps written links', () => {
    for (const text of [
      'See [the docs](https://example.com) and [x](https://a.b "Title").',
      'Mail [a@b.com](mailto:a@b.com) or [a@**b.com**](mailto:a@b.com).'
    ]) {
      expect(roundTrip(text)).toBe(text)
    }
  })

  it('keeps the address of a bare link with escaped signs', () => {
    const once = roundTrip('see https://example.com/a_b and a_b@b.com')
    expect(once).toBe('see [https://example.com/a\\_b](https://example.com/a_b) and [a\\_b@b.com](mailto:a_b@b.com)')
    expect(roundTrip(once)).toBe(once)
  })
})

it('reads the same with a reader of its own, and leaves nothing behind for others', () => {
  const extensions = [StarterKit.configure({ link: false }), PlainLink, TaskList, TaskItem, TableKit]
  const rules = (): number => marked.defaults.extensions?.block?.length ?? 0
  const before = rules()
  const own = new MarkdownManager({ extensions, marked: new Marked() as unknown as typeof marked })
  expect(rules()).toBe(before)
  for (const text of ['- [ ] a\n  - [x] b', '| a | b |\n| --- | --- |\n| 1 \\| 2 | x |', '1. a\n\n   b', '> - a\n\nwww.a.b']) {
    expect(own.parse(text)).toEqual(markdown.parse(text))
  }
})

describe('checklists and tables', () => {
  const reader = (extensions: Extensions): MarkdownManager =>
    new MarkdownManager({
      extensions: [StarterKit.configure({ link: false }), PlainLink, TaskItem.configure({ nested: true }), ...extensions],
      marked: new Marked() as unknown as typeof marked
    })
  const library = reader([TaskList, TableKit])
  const quick = reader([QuickTaskList, QuickTable, TableCell, TableHeader, TableRow])

  it('are read like the library reads them', () => {
    const lines = [
      '', '', '', '  ', 'text', '- [ ] a', '- [x] b', '  - [ ] c', '    - [X] d', ' - [ ] one', '  more', '\t- [ ] tab',
      '* [ ] s', '+ [ ] p', '- [ ]', '- [ ] ', '- [ ]\u00a0n', '- [ ] l\u2028m', '- plain', '1. one', '  2) two', '> - [ ] in',
      '- - [ ] in', '| a | b |', '| - | - |', '| c `x|y` | d |', 'a | b', '-|-', '> | a | b |', '> | - | - |', '  | a | b |',
      '  | - | - |', '---', '# h', '> q', '```', '    code', '<br>', '[a]: `x|y`', '\u00a0'
    ]
    // Always the same row of numbers.
    let seed = 1
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below
    let checklists = 0
    let tables = 0
    for (let count = 0; count < 500; count += 1) {
      const text = Array.from({ length: 1 + next(12) }, () => lines[next(lines.length)]).join(['\n', '\n', '\r\n'][next(3)])
      const expected = library.parse(text)
      expect(quick.parse(text), JSON.stringify(text)).toEqual(expected)
      expect(quick.serialize(expected)).toBe(library.serialize(expected))
      if (JSON.stringify(expected).includes('"taskList"')) checklists += 1
      if (JSON.stringify(expected).includes('"table"')) tables += 1
    }
    expect(checklists).toBeGreaterThan(100)
    expect(tables).toBeGreaterThan(5)
  })

  // Counts the characters that are split into lines, for each character of the text.
  const work = (manager: MarkdownManager, text: string): number => {
    const split = String.prototype.split as (...args: unknown[]) => string[]
    let characters = 0
    const spy = vi.spyOn(String.prototype, 'split').mockImplementation(function (this: string, ...args: unknown[]) {
      const parts = split.apply(this, args)
      for (const part of parts) characters += part.length
      return parts
    })
    manager.parse(text)
    spy.mockRestore()
    return characters / text.length
  }

  it('take no more work for each line of a long text', () => {
    const kinds: Record<string, (blocks: number) => string> = {
      prose: (blocks) => 'Some words of text.\n\n'.repeat(blocks),
      'lines of spaces': (blocks) => 'Hello\n  \n'.repeat(blocks),
      headings: (blocks) => 'Heading\n---\n'.repeat(blocks),
      checklist: (blocks) => '- [ ] Some words\n'.repeat(blocks),
      'checklist with blank lines': (blocks) => ' - [ ] Some words\n\n'.repeat(blocks),
      table: (blocks) => `| a | b |\n| - | - |\n${'| `x|y` | b |\n'.repeat(blocks)}`,
      'many tables': (blocks) => '| a | b |\n| - | - |\n| `x|y` | b |\n\n'.repeat(blocks)
    }
    for (const [name, make] of Object.entries(kinds)) {
      expect(work(quick, make(400)), name).toBeLessThan(1.2 * work(quick, make(100)))
    }
    // The count does see the work of the library, which grows with the text.
    expect(work(library, kinds.prose(400))).toBeGreaterThan(3 * work(library, kinds.prose(100)))
  })
})
