import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, type TestContext } from 'vitest'
import { createStore, openDatabase } from '../src/main/db'
import { watchData } from '../src/main/watch'

// What is registered last is cleaned up first.
function setUp({ onTestFinished }: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'slateforge-watch-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'slateforge.db')
  const [app, tool] = [openDatabase(file), openDatabase(file)]
  onTestFinished(() => app.close())
  onTestFinished(() => tool.close())
  return { file, app, tool: createStore(tool), own: createStore(app) }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

// Both tests mostly wait for the look once a second, so they wait together.
// `expect` comes from the test itself, because the shared one does not know which test runs.
it.concurrent('tells about changes of another program, but not about its own', async (context) => {
  const { expect } = context
  const { file, app, tool, own } = setUp(context)
  let calls = 0
  context.onTestFinished(watchData(app, file, () => (calls += 1)))
  own.createItem('list', 'Own list', null)
  await wait(1200)
  expect(calls).toBe(0)
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 3000 }).toBe(1)
  await wait(1200)
  expect(calls).toBe(1)
})

it.concurrent('tries again when the call back failed', async (context) => {
  const { expect } = context
  const { file, app, tool } = setUp(context)
  let calls = 0
  context.onTestFinished(
    watchData(app, file, () => {
      calls += 1
      if (calls === 1) throw new Error('locked')
    })
  )
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 4000 }).toBe(2)
})
