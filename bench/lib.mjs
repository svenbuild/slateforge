// Shared parts of the benchmarks. Every benchmark compares two checkouts:
//   node bench/<name>.mjs <folder before> <folder after> [size]
// Both folders need a build in out/ (npm run build). The runs alternate, so
// other programs on the computer slow down both sides alike.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const RUNS = Number(process.env.RUNS ?? 12)

export function readArguments(usualSize = 'large') {
  const [before, after, size = usualSize] = process.argv.slice(2)
  if (!before || !after) throw new Error('Usage: node bench/<name>.mjs <folder before> <folder after> [small|medium|large|folded]')
  return { checkouts: { before: resolve(before), after: resolve(after) }, size }
}

// A folder that is removed again when the benchmark ends.
export function tempFolder() {
  const folder = mkdtempSync(join(tmpdir(), 'slateforge-bench-'))
  process.on('exit', () => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  return folder
}

// Node runs the TypeScript sources as they are. It only needs help with
// imports that leave out ".ts" or ask for the plain text of a file.
registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith('.') && context.parentURL?.endsWith('.ts')
    return next(local && !/\.\w+(\?raw)?$/.test(specifier) ? `${specifier}.ts` : specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('?raw')) return next(url, context)
    const text = readFileSync(new URL(url.replace('?raw', '')), 'utf8')
    return { format: 'module', source: `export default ${JSON.stringify(text)}`, shortCircuit: true }
  }
})

// The modules of a checkout that need no Electron.
export async function loadModules(checkout) {
  const load = (path) => import(pathToFileURL(join(checkout, path)).href)
  return {
    ...(await load('src/main/db.ts')),
    ...(await load('src/main/web.ts')),
    ...(await load('src/main/files.ts')),
    ...(await load('src/main/agent.ts')),
    ...(await load('src/shared/page.ts')),
    logic: await load('src/shared/logic.ts')
  }
}

// Serves the built app of a checkout like "Open in browser" does. `files` replaces
// some of the calls for linked files. `change` tells the pages to load again.
const READS = /^(list|get|search|read|pick|open|setLastItem|showDataFolder)/
export async function serveApp(checkout, modules, store, files = {}) {
  const calls = {
    getFileInfo: (id) => modules.fileInfo(store.getFilePath(id)),
    readFileText: (id) => modules.readForEditor(store.getFilePath(id)),
    writeFileText: (id, text, expected) => modules.writeText(store.getFilePath(id), text, expected),
    ...files
  }
  let changes = 0
  const server = await modules.startWebServer({
    root: join(checkout, 'out/renderer'),
    call: (method, args) => {
      const result = (calls[method] ?? store[method])(...args)
      if (!READS.test(method)) changes += 1
      return result
    },
    changes: () => changes,
    view: async (path) => ({ status: 200, type: 'text/html; charset=utf-8', body: modules.pageDocument('', store.getPage(Number(path.split('/')[1]))), policy: modules.PAGE_POLICY })
  })
  return { server, change: () => (changes += 1) }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]
}

// With few runs the 95th percentile is just the slowest run, so it is called that.
const MANY = 20

const round = (value) => (value >= 100 ? Math.round(value) : Number(value.toPrecision(3)))

// `samples` is { name: { before: [...], after: [...] } }. Prints a table and
// saves all values when RESULT names a file. `part` tells the files of several
// tables apart.
export function report(title, samples, unit = 'ms', part = '') {
  const rows = Object.entries(samples).map(([name, { before, after }]) => {
    const slow = before.length < MANY ? 'slowest' : 'p95'
    return {
      name,
      unit,
      runs: before.length,
      before: round(median(before)),
      after: round(median(after)),
      [`before ${slow}`]: round(p95(before)),
      [`after ${slow}`]: round(p95(after)),
      less: `${(100 * (1 - median(after) / median(before))).toFixed(1)} %`
    }
  })
  console.log(`\n${title}`)
  console.table(rows)
  if (process.env.RESULT) {
    mkdirSync(resolve(process.env.RESULT, '..'), { recursive: true })
    writeFileSync(process.env.RESULT.replace('.json', `${part}.json`), JSON.stringify({ title, rows, samples }, null, 1))
  }
}

export function addSample(samples, name, side, value) {
  samples[name] ??= { before: [], after: [] }
  samples[name][side].push(value)
}
