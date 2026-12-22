<img src="assets/icon.svg" width="64" height="64" alt="">

# Slateforge

A Windows desktop app to organize tasks and notes. All data stays on your
computer: no cloud, no account.

## Install

Download `Slateforge-Setup-x.y.z.exe` from
[GitHub Releases](https://github.com/svenbuild/slateforge/releases/latest) and
run it. It installs for your Windows account only (no admin rights) and adds a
Start menu and a desktop shortcut. The installer is not signed, so Windows
SmartScreen may warn: choose **More info**, then **Run anyway**.

Updates download in the background. When one is ready, choose **Restart now**,
or **Later** to install it when you close the app. **Settings > Updates** shows
the version, checks by hand and turns automatic updates off.

## Features

- **Sidebar** with boards, lists and notes. Each entry has its own icon and
  color, can be renamed in place (double click or F2) and reordered by drag and
  drop. The app opens the entry you used last.
- **Folders** group entries and can be nested as deep as you like. Drag an
  entry onto a folder to move it in. A number next to each entry and folder
  shows the open tasks, and a filter narrows the sidebar by name.
- **Overview** page with everything that is overdue or due in the next 7 days
  across all boards and lists, plus the progress of each board and list.
- **Boards**: kanban columns and tasks, both movable by drag and drop.
- **Lists**: checkable tasks, sorted manually, by due date or by priority.
  Completed tasks are shown separately.
- **Tasks**: title, description, priority, due date and done state, edited in
  a side panel.
- **Notes**: editor with live formatting (`# ` heading, `- ` list, `[ ] `
  checklist). Pasted Markdown text is formatted automatically.
- **Search** over everything with `Ctrl+K`, usable with the keyboard only.
- **Trash and undo**: deleted things go to the trash. `Ctrl+Z` or the "Undo"
  button brings back the last deleted thing.
- **Pages** hold free HTML, for summaries, overviews and reports. You can
  edit the HTML in the app. A page may run its own scripts, but it cannot
  reach the app and cannot load anything from the internet. All pages share one house style, defined in
  `assets/page-style.html`.
- **Files** link local Markdown, HTML and PDF files into the sidebar. The
  file stays where it is. Markdown can be edited and is written back (never
  on network drives), HTML runs with its scripts, PDFs open in a viewer. Files can also be
  dragged from the Explorer into the window: dropped on a folder they are
  linked inside it.
- **Open in browser**: a small button in the header opens the whole app in
  your browser, on the current entry. Everything works there as in the app,
  and both sides show each other's changes within about a second. For this
  the app starts a small web server with the first click. It only listens on
  this computer (127.0.0.1) and needs the secret key in the address.
- **Pin** entries to keep them at the top of the sidebar.
- **Command line tool** for scripts and AI agents, see below.
- **Own title bar** with the search in the middle.
- **Settings**: light, dark, black or system design, statistics, updates and the
  location of the data file.

## Run from source

Needs [Node.js](https://nodejs.org) 22 or newer.

```
npm install
npx install-electron   # downloads the Electron program once
npm run dev            # start with live reload
```

Other commands:

| Command               | What it does                                             |
| --------------------- | -------------------------------------------------------- |
| `npm test`            | Unit tests for the database and the ordering logic       |
| `npm run typecheck`   | TypeScript check                                         |
| `npm run build`       | Build the app into `out/`                                |
| `npm start`           | Start the built app                                      |
| `npm run screenshots` | Click through the built app and save screenshots         |
| `npm run package`     | Build the installer `dist/Slateforge-Setup-x.y.z.exe`    |

## Release

On `main`, run `npm version x.y.z`, then `git push origin main --follow-tags`.
For the first release, the version is already 1.0.0: run
`git tag -a v1.0.0 -m v1.0.0` and `git push origin v1.0.0` instead.
The `v` tag starts the release workflow on GitHub. It builds the installer and
uploads it with its `.blockmap` and `latest.yml` to a new GitHub release, where
the installed apps find it.

To test updates without GitHub, set `SLATEFORGE_UPDATE_URL` to a web folder with
the `dist/` files of a newer build before starting the installed app.

## Command line tool for AI agents

`bin\slateforge.cmd` does everything the app can do: create, change, move and
delete boards, lists, notes, pages, folders and tasks. It works on the same
data file, and the running app shows the changes within about a second.

```
bin\slateforge help
bin\slateforge tree
bin\slateforge createPage "Weekly report" null @C:\tmp\report.html
bin\slateforge updateTask 12 done=true
```

It needs Node.js and a built app (`npm run build`).

## Where the data lives

One SQLite file: `%APPDATA%\Slateforge\slateforge.db` (the exact path is shown
in the settings). The installed app and the old portable folder use the same
file. Installing, updating and uninstalling never touch it. To make a backup,
close the app first and then copy this file. While the app runs, the newest
changes may still be in `slateforge.db-wal`.

## Code overview

| Path              | Content                                                       |
| ----------------- | ------------------------------------------------------------- |
| `src/main`        | Electron main process: window, database (`db.ts`), updates    |
| `src/preload`     | Bridge that gives the window access to the API                |
| `src/shared`      | Types and pure logic used on both sides (`logic.ts`)          |
| `src/renderer`    | The user interface (React)                                    |
| `tests`           | Unit tests                                                    |
| `scripts`         | Screenshot click-through and icon generation                  |
| `bench`           | Compares two versions of the source: speed and behaviour      |

## License

GPL-3.0, see [LICENSE](LICENSE).
