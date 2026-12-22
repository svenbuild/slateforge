// How long the program code of the main process takes to load. A stand-in
// takes the place of Electron, so no app and no window is started.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { RUNS, addSample, readArguments, report } from './lib.mjs'

const LOADER = `
const Module = require('node:module')
const anything = () => new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : anything()), apply: anything, construct: anything })
const app = { commandLine: { appendSwitch() {} }, setAppUserModelId() {}, setPath() {}, getPath: () => '', on() {}, quit() {}, requestSingleInstanceLock: () => false }
const load = Module._load
Module._load = (name, ...rest) => (name === 'electron' ? new Proxy({}, { get: (_, key) => (key === 'app' ? app : anything()) }) : load(name, ...rest))
const start = performance.now()
require(process.argv[1])
console.log(performance.now() - start)`

const { checkouts } = readArguments()
const samples = {}
for (let run = 0; run < RUNS + 1; run += 1) {
  for (const side of run % 2 ? ['after', 'before'] : ['before', 'after']) {
    const result = spawnSync(process.execPath, ['--no-warnings', '-e', LOADER, join(checkouts[side], 'out/main/index.js')], { encoding: 'utf8', windowsHide: true })
    if (result.status !== 0) throw new Error(result.stderr)
    if (run > 0) addSample(samples, 'load the code of the main process', side, Number(result.stdout))
  }
}
report('Start of the app: code of the main process', samples)
