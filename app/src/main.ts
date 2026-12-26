import {app, Menu, Tray, shell} from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {QBittorrent, QbtState} from './qbittorrent'

/**
 * FediTracker in the menu bar. This first build only proves the parts that
 * cannot be proven anywhere but on a Mac: that it installs from one line in
 * Terminal, that macOS lets it run with a free signature, and that the
 * qBittorrent inside it starts. The worker comes next.
 */

// Everything of ours in one lowercase folder, Chromium's files included.
app.setPath('userData', path.join(app.getPath('appData'), 'feditracker'))

const smokeTest = process.argv.includes('--smoke-test')
const stateDir = app.getPath('userData')
const downloads = path.join(os.homedir(), 'feditracker')
const logFile = path.join(app.getPath('logs'), 'app.log')

function log(line: string) {
  const stamped = `${new Date().toISOString()} ${line}`
  console.log(stamped)
  try {
    fs.mkdirSync(path.dirname(logFile), {recursive: true})
    fs.appendFileSync(logFile, `${stamped}\n`)
  } catch {
    // the log is a convenience
  }
}

const qbittorrent = new QBittorrent({
  binary: path.join(process.resourcesPath, 'qbittorrent-nox.app', 'Contents', 'MacOS', 'qbittorrent-nox'),
  profile: path.join(stateDir, 'qbittorrent'),
  downloads,
  stateDir,
  log,
  onState: (state) => {
    qbtState = state
    log(`qBittorrent: ${JSON.stringify(state)}`)
    refreshMenu()
  },
})

let tray: Tray | null = null
let qbtState: QbtState = {status: 'starting'}

function stateLine(): string {
  switch (qbtState.status) {
    case 'starting':
      return 'qBittorrent запускается…'
    case 'running':
      return `qBittorrent ${qbtState.version} работает`
    case 'failed':
      return `qBittorrent не работает: ${qbtState.reason}`
  }
}

function refreshMenu() {
  if (!tray) return
  tray.setToolTip(`FediTracker — ${stateLine()}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {label: `FediTracker ${app.getVersion()}`, enabled: false},
      {label: stateLine(), enabled: false},
      {type: 'separator'},
      {label: 'Открыть папку загрузок', click: () => void shell.openPath(downloads)},
      {label: 'Показать журнал', click: () => shell.showItemInFolder(logFile)},
      {type: 'separator'},
      {label: 'Выйти', click: () => app.quit()},
    ])
  )
}

async function startQBittorrent() {
  try {
    await qbittorrent.start()
  } catch (error) {
    qbtState = {status: 'failed', reason: (error as Error).message}
    log(`qBittorrent failed to start: ${(error as Error).message}`)
    refreshMenu()
  }
}

/** Run by CI on a real Mac: the packed app has to start qBittorrent and answer. */
async function runSmokeTest() {
  const timer = setTimeout(() => {
    log('SMOKE FAIL: timed out')
    app.exit(1)
  }, 120_000)
  try {
    const version = await qbittorrent.start()
    const prefs = await (await qbittorrent.api('/app/preferences')).json()
    log(`SMOKE OK: qBittorrent ${version}, web interface on ${prefs.web_ui_address}:${prefs.web_ui_port}, downloads to ${prefs.save_path}`)
    await qbittorrent.stop()
    clearTimeout(timer)
    app.exit(0)
  } catch (error) {
    log(`SMOKE FAIL: ${(error as Error).message}`)
    await qbittorrent.stop().catch(() => undefined)
    app.exit(1)
  }
}

if (!smokeTest && !app.requestSingleInstanceLock()) {
  // A second copy would start a second qBittorrent on the same profile.
  app.quit()
} else {
  app.whenReady().then(async () => {
    log(`FediTracker ${app.getVersion()} starting`)
    if (smokeTest) return runSmokeTest()

    // A menu bar app: no Dock icon and no window to keep it alive.
    app.dock?.hide()
    tray = new Tray(path.join(process.resourcesPath, 'assets', 'trayTemplate.png'))
    refreshMenu()
    await startQBittorrent()
  })

  let stopped = false
  app.on('before-quit', (event) => {
    if (stopped) return
    // qBittorrent is stopped before the app goes, so that it saves the
    // list of torrents rather than being killed halfway.
    event.preventDefault()
    void qbittorrent.stop().finally(() => {
      stopped = true
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    // There are no windows; the app lives in the menu bar.
  })
}
