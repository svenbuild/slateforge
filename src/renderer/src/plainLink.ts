import Link from '@tiptap/extension-link'

// Signs the Markdown writer escapes in text. In an address they would break it.
const ESCAPED_SIGNS = /[\\`*_[\]~&<>]/

// A bare address like "https://a.b", "www.a.b" or "x@y.z" becomes a link when
// read. It is written back as it was, not as "[x@y.z](mailto:x@y.z)".
export const PlainLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      // True for a link that was a bare address in the Markdown text.
      bare: { default: false, rendered: false, parseHTML: () => false }
    }
  },
  parseMarkdown: (token, helpers) =>
    helpers.applyMark('link', helpers.parseInline(token.tokens ?? []), {
      href: token.href,
      title: token.title ?? null,
      bare: token.raw === token.text
    }),
  renderMarkdown: (node, helpers, context) => {
    const href: string = node.attrs?.href ?? ''
    const title: string = node.attrs?.title ?? ''
    const text = helpers.renderChildren(node)
    // The writer passes the text of the link here and a stand-in as `text`.
    const shown = context?.meta?.markText
    const stillBare =
      node.attrs?.bare === true &&
      typeof shown === 'string' &&
      !ESCAPED_SIGNS.test(shown) &&
      [shown.startsWith('www.') ? `http://${shown}` : shown, `mailto:${shown}`].includes(href)
    if (stillBare) return text
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`
  }
})
