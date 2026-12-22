import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createStore, openDatabase } from '../src/main/db'
import { watchData } from '../src/main/watch'

const cleanUps: (() => void)[] = []
afterEach(() => cleanUps.splice(0).reverse().forEach((cleanUp) => cleanUp()))

function setUp() {
  const dir = mkdtempSync(join(tmpdir(), 'slateforge-watch-'))
  cleanUps.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'slateforge.db')
  const [app, tool] = [openDatabase(file), openDatabase(file)]
  cleanUps.push(() => app.close(), () => tool.close())
  return { file, app, tool: createStore(tool), own: createStore(app) }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

it('tells about changes of another program, but not about its own', async () => {
  const { file, app, tool, own } = setUp()
  let calls = 0
  cleanUps.push(watchData(app, file, () => (calls += 1)))
  own.createItem('list', 'Own list', null)
  await wait(1200)
  expect(calls).toBe(0)
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 3000 }).toBe(1)
  await wait(1200)
  expect(calls).toBe(1)
})

it('tries again when the call back failed', async () => {
  const { file, app, tool } = setUp()
  let calls = 0
  cleanUps.push(
    watchData(app, file, () => {
      calls += 1
      if (calls === 1) throw new Error('locked')
    })
  )
  tool.createItem('list', 'From the tool', null)
  await expect.poll(() => calls, { timeout: 4000 }).toBe(2)
})
