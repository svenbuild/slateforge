import Link from '@tiptap/extension-link'

// A bare address like "https://a.b", "www.a.b" or "x@y.z" becomes a link when read. It
// is written back as it was, not as "[x@y.z](mailto:x@y.z)".
export const PlainLink = Link.extend({
  renderMarkdown: (node, helpers, context) => {
    const href: string = node.attrs?.href ?? ''
    const title: string = node.attrs?.title ?? ''
    const text = helpers.renderChildren(node)
    // The writer passes the text of the link here and a stand-in as `text`.
    const shown = context?.meta?.markText
    const bare = [shown, `mailto:${shown}`, `http://${shown}`]
    if (!title && bare.includes(href)) return text
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`
  }
})
