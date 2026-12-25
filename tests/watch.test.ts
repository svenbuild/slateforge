import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, it } from 'vitest'
import { createStore, openDatabase } from '../src/main/db'
import { watchData } from '../src/main/watch'

const cleanUps: (() => void)[] = []
let places: ReturnType<typeof setUp>[]

// Opening the files takes long on a busy computer. Here it takes no time from the tests.
beforeAll(() => {
  places = [setUp(), setUp(), setUp()]
})
afterAll(() => cleanUps.reverse().forEach((cleanUp) => cleanUp()))

function setUp() {
  const dir = mkdtempSync(join(tmpdir(), 'slateforge-watch-'))
  cleanUps.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'slateforge.db')
  const [app, tool] = [openDatabase(file), openDatabase(file)]
  cleanUps.push(() => app.close(), () => tool.close())
  return { file, app, tool: createStore(tool), own: createStore(app) }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

// The tests mostly wait for the look once a second, so they wait together.
// `expect` comes from the test itself, because the shared one does not know which test runs.
it.concurrent('does not tell about its own changes, but about a later one of another program', async ({ expect, onTestFinished }) => {
  const { file, app, tool, own } = places[0]
  let calls = 0
  onTestFinished(watchData(app, file, () => (calls += 1)))
  own.createItem('list', 'Own list', null)
  await wait(1200)
  expect(calls).toBe(0)
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 3000 }).toBe(1)
})

it.concurrent('tells once about a change of another program', async ({ expect, onTestFinished }) => {
  const { file, app, tool } = places[1]
  let calls = 0
  onTestFinished(watchData(app, file, () => (calls += 1)))
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 3000 }).toBe(1)
  await wait(1200)
  expect(calls).toBe(1)
})

it.concurrent('tries again when the call back failed', async ({ expect, onTestFinished }) => {
  const { file, app, tool } = places[2]
  let calls = 0
  onTestFinished(
    watchData(app, file, () => {
      calls += 1
      if (calls === 1) throw new Error('locked')
    })
  )
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 4000 }).toBe(2)
})
