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
    expect(roundTrip('Mail Sven.Pache@example.com or see https://example.com and www.example.com today.')).toBe(
      'Mail Sven.Pache@example.com or see https://example.com and www.example.com today.'
    )
  })

  it('keeps written links', () => {
    expect(roundTrip('See [the docs](https://example.com) and [x](https://a.b "Title").')).toBe(
      'See [the docs](https://example.com) and [x](https://a.b "Title").'
    )
  })
})
