import { TaskList } from '@tiptap/extension-list'
import { Table } from '@tiptap/extension-table'

// The library looks for a checklist and a table at the start of every block, and
// splits the whole rest of the text into lines each time. Here it only gets
// the lines it can use.

const readTaskList = TaskList.config.markdownTokenizer!
const readTable = Table.config.markdownTokenizer!
const startOfTable = readTable.start as (text: string) => number

// The same rule as in the library.
const CHECKLIST_ITEM = /^\s*[-+*]\s+\[[ xX]\]\s+.*$/

// Where the checklist at the start of a text ends, or 0 if there is none. The
// deeper lines below an item belong to it, also after blank lines.
function checklistEnd(text: string): number {
  let end = 0
  let level = Infinity
  let afterBlank = false
  for (let at = 0; at < text.length; ) {
    const lineEnd = text.indexOf('\n', at)
    const next = lineEnd < 0 ? text.length : lineEnd + 1
    const line = text.slice(at, lineEnd < 0 ? next : lineEnd)
    const indent = line.search(/\S/)
    at = next
    if (indent < 0) {
      afterBlank = true
      continue
    }
    if (indent <= level) {
      if ((end > 0 && afterBlank) || !CHECKLIST_ITEM.test(line)) break
      level = indent
    }
    end = next
    afterBlank = false
  }
  return end
}

export const QuickTaskList = TaskList.extend({
  markdownTokenizer: {
    ...readTaskList,
    tokenize: (src, tokens, lexer) => {
      const end = checklistEnd(src)
      return end > 0 ? readTaskList.tokenize(src.slice(0, end), tokens, lexer) : undefined
    }
  }
})

export const QuickTable = Table.extend({
  markdownTokenizer: {
    ...readTable,
    // Only the first two lines tell if a table starts here.
    start: (src) => startOfTable(src.split('\n', 2).join('\n')),
    tokenize: (src, tokens, lexer) => {
      const line = src.split('\n', 2)[1] ?? ''
      if (!line.includes('|') || !line.includes('-')) return undefined
      // A table ends at a blank line.
      const end = src.indexOf('\n\n')
      return readTable.tokenize(end < 0 ? src : src.slice(0, end), tokens, lexer)
    }
  }
})
