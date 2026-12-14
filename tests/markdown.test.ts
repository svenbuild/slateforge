import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { describe, expect, it } from 'vitest'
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
