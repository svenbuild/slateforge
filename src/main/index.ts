import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, shell, type WebContents } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import iconPath from '../../build/icon.ico?asset'
import { PAGE_POLICY, pageDocument } from '../shared/page'
import { API_METHODS, UPDATE_METHODS, type Api, type Theme, type UpdateApi } from '../shared/types'
import { createStore, openDatabase } from './db'
import { fileInfo, NOT_FOUND, readForEditor, viewFile, writeText, type ViewResult } from './files'
import { watchData } from './watch'
import { startWebServer, type WebServer } from './web'

// English texts with day-first dates in the built-in date picker.
app.commandLine.appendSwitch('lang', 'en-GB')

// Lets Windows treat the app as its own program in the taskbar.
app.setAppUserModelId('com.slateforge.app')

// Pages and linked files are shown in frames under this address. It is a
// separate origin, so scripts inside them cannot reach the app.
const VIEW_SCHEME = 'slateforge-view'
// Address of the PDF viewer that is built into Electron.
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'
// The fetch and stream rights are what the built-in PDF viewer needs to read a file.
protocol.registerSchemesAsPrivileged([
  { scheme: VIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

// Tests and the screenshot script use their own data folder.
if (process.env.SLATEFORGE_DATA_DIR) app.setPath('userData', process.env.SLATEFORGE_DATA_DIR)

const dataFile = join(app.getPath('userData'), 'slateforge.db')
let mainWindow: BrowserWindow | null = null

// Colors that the main process paints itself: the window before the page has
// loaded, and the area of the minimize, maximize and close buttons. The page
// draws the rest of the title bar, so `bar` matches --bg-sidebar in styles.css.
const COLORS = {
  light: { window: '#ffffff', bar: '#f5f5f7', symbols: '#1d1e23' },
  dark: { window: '#16171b', bar: '#1b1c21', symbols: '#e9eaee' },
  black: { window: '#000000', bar: '#000000', symbols: '#ededed' }
}
// One pixel less than .titlebar in styles.css, so the line below the bar stays visible.
const TITLE_BAR_HEIGHT = 37
let theme: Theme = 'system'

function colors(): (typeof COLORS)['dark'] {
  return COLORS[theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : theme]
}

function titleBarOverlay(): Electron.TitleBarOverlayOptions {
  return { color: colors().bar, symbolColor: colors().symbols, height: TITLE_BAR_HEIGHT }
}

// The black theme is a variant of the dark one for the operating system.
function applyTheme(next: Theme): void {
  theme = next
  nativeTheme.themeSource = next === 'black' ? 'dark' : next
  mainWindow?.setTitleBarOverlay(titleBarOverlay())
}

// Windows switched between light and dark while the app follows the system.
nativeTheme.on('updated', () => mainWindow?.setTitleBarOverlay(titleBarOverlay()))

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'Slateforge',
    // Icon in the taskbar, also when the app is started from the source code.
    icon: iconPath,
    backgroundColor: colors().window,
    // The page draws its own title bar. Windows only adds the window buttons.
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Needed for the built-in PDF viewer.
      plugins: true
    }
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))

  // The app only ever shows its own page.
  // Web links in HTML pages open in the normal browser, after the user agreed.
  // A script in a page could otherwise send its text out in a link address.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if ((url.startsWith('https://') || url.startsWith('http://')) && mainWindow) {
      dialog
        .showMessageBox(mainWindow, {
          type: 'question',
          message: 'Open this link in your browser?',
          detail: url.length > 300 ? `${url.slice(0, 300)}...` : url,
          buttons: ['Open', 'Cancel'],
          defaultId: 0,
          cancelId: 1
        })
        .then(({ response }) => {
          if (response === 0) shell.openExternal(url)
        })
    }
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  // Frames only ever show pages and linked files, never websites. The
  // built-in PDF viewer shows the file in an inner frame of its own.
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    const allowed = event.url.startsWith(`${VIEW_SCHEME}://`) || event.url.startsWith(PDF_VIEWER)
    if (!allowed) event.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function start(): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const db = openDatabase(dataFile)
  const store = createStore(db)

  // Grows with every change of the data, whoever made it: the app window, a
  // browser tab or the command line tool. Browser tabs watch this number.
  let changes = 0
  // The command line tool writes to the same file. The window then loads again.
  watchData(db, dataFile, () => {
    // The change may have been the theme.
    applyTheme(store.getSettings().theme)
    mainWindow?.webContents.send('external-change')
    changes += 1
  })
  applyTheme(store.getSettings().theme)

  const api: Api = {
    ...store,
    setTheme(next) {
      store.setTheme(next)
      applyTheme(next)
    },
    getDataPath: () => dataFile,
    showDataFolder: () => shell.showItemInFolder(dataFile),
    getFileInfo: (itemId) => fileInfo(store.getFilePath(itemId)),
    readFileText: (itemId) => readForEditor(store.getFilePath(itemId)),
    writeFileText: (itemId, text, expected) => writeText(store.getFilePath(itemId), text, expected),
    async pickFiles() {
      const options: Electron.OpenDialogOptions = {
        title: 'Link files',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Markdown, HTML and PDF', extensions: ['md', 'markdown', 'html', 'htm', 'pdf'] },
          { name: 'All files', extensions: ['*'] }
        ]
      }
      const chosen = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options))
      return chosen.filePaths
    },
    // Documents open in their program. Anything else, which could be a
    // program itself, is only shown in its folder.
    async openFile(itemId) {
      const info = await fileInfo(store.getFilePath(itemId))
      if (info.kind === 'other') shell.showItemInFolder(info.path)
      else shell.openPath(info.path)
    },
    getViewBase: () => `${VIEW_SCHEME}://v/`,
    openInBrowser(itemId) {
      if (!Number.isInteger(itemId)) throw new Error('Invalid id')
      // The web server only starts with the first use of this button.
      webServer ??= startWebServer({ root: join(__dirname, '../renderer'), call: callFromBrowser, changes: () => changes, view })
      webServer.then(
        (server) => shell.openExternal(server.address(itemId)),
        (error) => {
          // The next click tries again.
          webServer = undefined
          dialog.showErrorBox('The browser view could not be started', String(error))
        }
      )
    }
  }
  let webServer: Promise<WebServer> | undefined

  const readTitle = db.prepare('SELECT title FROM items WHERE id = ?')
  // The document for a viewer frame: "page/<id>" or "file/<id>/<path in its folder>".
  const view = async (path: string): Promise<ViewResult> => {
    const [kind, idText, ...rest] = path.split('/')
    const itemId = Number(idText)
    try {
      if (kind === 'page') {
        // Throws when there is no such page, or when it is in the trash.
        const html = store.getPage(itemId)
        const title = String(readTitle.get(itemId)?.title ?? '')
        return { status: 200, type: 'text/html; charset=utf-8', body: pageDocument(title, html), policy: PAGE_POLICY }
      }
      if (kind === 'file') return await viewFile(store.getFilePath(itemId), rest.map(decodeURIComponent).join('/'))
    } catch {
      // An unknown or trashed entry is simply not found.
    }
    return NOT_FOUND
  }
  protocol.handle(VIEW_SCHEME, async (request) => {
    const result = await view(new URL(request.url).pathname.slice(1))
    return new Response(result.body as BodyInit, {
      status: result.status,
      headers: { 'Content-Type': result.type, ...(result.policy ? { 'Content-Security-Policy': result.policy } : {}) }
    })
  })

  // Reading, and remembering the last opened entry, change nothing others must load.
  const changesData = (method: string): boolean => !/^(list|get|search|read|pick|open|setLastItem|showDataFolder)/.test(method)

  const run = (method: string, args: unknown[]): unknown => {
    if (!(API_METHODS as readonly string[]).includes(method)) throw new Error('Unknown method')
    const result = (api[method as keyof Api] as (...values: unknown[]) => unknown)(...args)
    if (changesData(method)) changes += 1
    return result
  }

  // A call from a browser tab. The app window then loads the change.
  const callFromBrowser = (method: string, args: unknown[]): unknown => {
    const result = run(method, args)
    if (changesData(method)) mainWindow?.webContents.send('external-change')
    return result
  }

  // Only the app window may use the API.
  const checkSender = (sender: WebContents): void => {
    if (sender !== mainWindow?.webContents) throw new Error('Unknown sender')
  }
  for (const method of API_METHODS) {
    ipcMain.handle(`api:${method}`, (event, ...args) => {
      checkSender(event.sender)
      return run(method, args)
    })
  }
  // Updates only for the installed app, not when it runs from source. Their
  // code is most of the main program, so it only loads once the window asks.
  let updates: Promise<UpdateApi> | undefined
  const loadUpdates = (): Promise<UpdateApi> =>
    (updates ??= import('./updates').then(({ createUpdates }) =>
      createUpdates(app.getVersion(), store, (state) => mainWindow?.webContents.send('updates:changed', state))
    ))
  // Also when the window never asks, because it fails to start: an update may
  // be what repairs it.
  if (app.isPackaged) setTimeout(() => void loadUpdates().catch(console.error), 5000)
  for (const method of UPDATE_METHODS) {
    ipcMain.handle(`updates:${method}`, async (event, ...args) => {
      checkSender(event.sender)
      return app.isPackaged ? ((await loadUpdates())[method] as (...values: unknown[]) => unknown)(...args) : null
    })
  }
  // Used while the window closes, when an async call could get lost. Only
  // for the two saves of the editors.
  ipcMain.on('api:sync', (event, method, args) => {
    try {
      checkSender(event.sender)
      if (method !== 'saveNote' && method !== 'writeFileText') throw new Error('Unknown method')
      run(method, args)
    } catch (error) {
      console.error(error)
    }
    event.returnValue = null
  })

  Menu.setApplicationMenu(null)
  createWindow()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(() => {
    try {
      start()
    } catch (error) {
      dialog.showErrorBox(
        'Slateforge could not start',
        `The data file could not be opened:\n${dataFile}\n\n${error instanceof Error ? error.message : String(error)}`
      )
      app.quit()
    }
  })
}
