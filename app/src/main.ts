import {app, clipboard, dialog, Menu, MenuItemConstructorOptions, powerMonitor, powerSaveBlocker, shell, Tray} from 'electron'
import {findRenderers} from '../../src/services/ssdp'
import {freePort} from './qbittorrent'
import {execFileSync} from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import QRCode from 'qrcode'
import {loginItem} from './login-item'
import {MainWindow, setApplicationMenu} from './main-window'
import {QBittorrent, QbtState} from './qbittorrent'
import {Settings, SettingsStore} from './settings'
import {AppWindow} from './window'
import type {WindowState} from './window-state'
import {UpdateState, Updater} from './updater'
import {WorkerIdentity, WorkerProcess} from './worker-process'

/**
 * feditracker in the menu bar: qBittorrent, the worker that takes downloads
 * from the bot, and a window to connect the computer to Telegram.
 */

const BOT_URL = 'https://t.me/feditracker_bot'
/** The bot's server: the worker's API and the page of the main window. */
const SERVER = new URL(process.env.TRACKER_API_URL || 'https://api.fedifazzy.download/worker').origin
const INSTALL_LINE = 'curl -fsSL https://raw.githubusercontent.com/fedifazzy/tracker-worker/main/app/install.sh | sh'

// Everything of ours in one folder, Chromium's files included.
app.setPath('userData', path.join(app.getPath('appData'), 'feditracker'))
// English throughout, whatever language the Mac is set to.
app.commandLine.appendSwitch('lang', 'en-US')

const smokeTest = process.argv.includes('--smoke-test')
/** CI on a Mac: the app updates itself to the zip it is given, as if that were the latest release. */
const updateSmokeTest = process.argv.indexOf('--update-smoke-test')
/** Left by that test for the version it opens, which then only says it started. */
const UPDATE_SMOKE_FLAG = 'update-smoke-test'
const stateDir = app.getPath('userData')
const logFile = path.join(app.getPath('logs'), 'app.log')
const settings = new SettingsStore(path.join(stateDir, 'settings.json'), {
  downloads: path.join(os.homedir(), 'feditracker'),
  tv: null,
})

/** Where the worker serves films to the television; chosen when the app starts. */
let streamPort = 0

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

/** The name people gave the Mac in System Settings, which is what it is paired under. */
function computerName(): string {
  try {
    return execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {encoding: 'utf8'}).trim() || os.hostname()
  } catch {
    return os.hostname()
  }
}

let qbtState: QbtState = {status: 'starting'}
let identity: WorkerIdentity = {mode: 'starting', workerId: null, ownerName: null, link: null}
/** The worker's key once it is paired, read from the file the worker keeps it in. */
let pairedKey: string | null = null
let qr: string | null = null
let downloading = 0
let sleepBlocker: number | null = null
let playing = false
let updateState: UpdateState = {status: 'idle'}
let tray: Tray | null = null

const qbittorrent = new QBittorrent({
  binary: path.join(process.resourcesPath, 'qbittorrent-nox.app', 'Contents', 'MacOS', 'qbittorrent-nox'),
  profile: path.join(stateDir, 'qbittorrent'),
  downloads: () => settings.get().downloads,
  stateDir,
  log,
  onState: (state) => {
    qbtState = state
    log(`qBittorrent: ${JSON.stringify(state)}`)
    refresh()
  },
})

const worker = new WorkerProcess({
  script: path.join(__dirname, 'worker.js'),
  env: () => ({
    ...(process.env as Record<string, string>),
    FEDITRACKER_APP: '1',
    // Started from Finder or at login, the app has no locale; the worker
    // checks for a UTF-8 one because qBittorrent needs it.
    LANG: 'en_US.UTF-8',
    TORRENT_CLIENT: 'qbittorrent',
    QBT_URL: qbittorrent.url,
    QBT_USERNAME: 'feditracker',
    QBT_PASSWORD: qbittorrent.password,
    STATE_DIR: stateDir,
    DOWNLOADS_DIR: settings.get().downloads,
    WORKER_NAME: computerName(),
    BUILD_SHA: app.getVersion(),
    // The television: the worker serves it the film from this Mac, on the
    // address of this Mac on the television's own network.
    STREAM_PORT: String(streamPort),
    STREAM_HOST: 'auto',
    DLNA_RENDERER_URL: settings.get().tv?.location ?? '',
    DLNA_RENDERER_UDN: settings.get().tv?.udn ?? '',
  }),
  log,
  onIdentity: (next) => void onIdentity(next),
  onActivity: (count, isPlaying) => onActivity(count, isPlaying),
})

/** The app's bundle: the executable is in feditracker.app/Contents/MacOS. */
const bundlePath = path.resolve(app.getPath('exe'), '..', '..', '..')

const updater = new Updater({
  currentVersion: app.getVersion(),
  bundlePath,
  workDir: path.join(stateDir, 'updates'),
  systemVersion: process.getSystemVersion(),
  log,
  onState: (state) => {
    updateState = state
    log(`update: ${JSON.stringify(state)}`)
    refresh()
  },
})

/** Every six hours, as GitHub allows a Mac sixty questions an hour. */
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000
/** A ready update goes in once nothing has been going on for this many checks a minute apart. */
const IDLE_CHECKS = 2
let idleChecks = 0

/**
 * Installs a ready update when a restart costs nothing: nothing coming in,
 * nothing playing on the television, and no window open.
 */
function installWhenIdle() {
  if (updateState.status !== 'ready') return
  const idle = downloading === 0 && !playing && !mainWindow.isOpen
  idleChecks = idle ? idleChecks + 1 : 0
  if (idleChecks >= IDLE_CHECKS) updater.install(() => app.quit())
}

/** "Restart to update" in the menu, which asks first if something would be cut short. */
async function restartToUpdate() {
  if (downloading > 0 || playing) {
    const {response} = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: 'Restart feditracker to update it?',
      detail:
        'Downloads carry on where they stopped once it is back, in a few seconds. A film playing on the TV ' +
        'stops. Otherwise the update goes in by itself once nothing is going on.',
    })
    if (response !== 0) return
  }
  updater.install(() => app.quit())
}

const appWindow = new AppWindow({
  html: path.join(__dirname, '..', 'assets', 'window.html'),
  preload: path.join(__dirname, 'preload.js'),
  onConnect: () => identity.link && void shell.openExternal(identity.link),
  onOpenBot: () => void shell.openExternal(BOT_URL),
  onOpenMain: () => {
    appWindow.close()
    mainWindow.show()
  },
})

const mainWindow = new MainWindow({
  origin: SERVER,
  key: () => pairedKey,
  onAsked: () => worker.send({type: 'poll-now'}),
  onReveal: (hash) => void reveal(hash),
  log,
})

/** Search and downloads once the Mac is paired; until then the window that pairs it. */
function showWindow() {
  if (identity.mode === 'key') mainWindow.show()
  else appWindow.show()
}

/** "Show in Finder" for a download, found by its hash rather than by a path from the page. */
async function reveal(hash: string) {
  try {
    const response = await qbittorrent.api(`/torrents/info?hashes=${hash}`)
    const [torrent] = (await response.json()) as {content_path?: string}[]
    if (torrent?.content_path && path.isAbsolute(torrent.content_path)) shell.showItemInFolder(torrent.content_path)
    else log(`nothing to show in Finder for ${hash}`)
  } catch (error) {
    log(`could not show ${hash} in Finder: ${(error as Error).message}`)
  }
}

function readKey(): string | null {
  try {
    return fs.readFileSync(path.join(stateDir, 'worker-key'), 'utf8').trim() || null
  } catch {
    return null
  }
}

let pairingShown = false

async function onIdentity(next: WorkerIdentity) {
  // Disconnected: the page would only be refused from now on.
  if (identity.mode === 'key' && next.mode !== 'key') mainWindow.close()
  identity = next
  pairedKey = next.mode === 'key' ? readKey() : null
  qr = next.link ? await QRCode.toDataURL(next.link, {margin: 1, width: 352}) : null
  log(`worker: ${next.mode}${next.workerId ? ` as ${next.workerId}` : ''}`)
  refresh()
  // The first time round, the window is the way in; after that it waits for the menu.
  if (next.mode === 'unpaired' && !pairingShown && !smokeTest) {
    pairingShown = true
    appWindow.show()
  }
}

/** Keeps the Mac from going to sleep on its own while something is coming in. */
function onActivity(count: number, isPlaying: boolean) {
  playing = isPlaying
  if (count === downloading) return
  downloading = count
  if (count > 0 && sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-app-suspension')
  if (count === 0 && sleepBlocker !== null) {
    powerSaveBlocker.stop(sleepBlocker)
    sleepBlocker = null
  }
  refresh()
}

function statusLine(): string {
  if (qbtState.status === 'failed') return `qBittorrent is not running: ${qbtState.reason}`
  switch (identity.mode) {
    case 'starting':
      return 'Starting…'
    case 'key':
      return identity.ownerName ? `Connected: ${identity.workerId}, ${identity.ownerName}` : `Connected: ${identity.workerId}`
    case 'legacy':
      return `Working the old way: ${identity.workerId}`
    case 'unpaired':
      return 'Not connected'
  }
}

function windowState(): WindowState {
  return {
    mode: identity.mode,
    workerId: identity.workerId,
    ownerName: identity.ownerName,
    link: identity.link,
    qr,
    downloads: settings.get().downloads.replace(os.homedir(), '~'),
    problem: qbtState.status === 'failed' ? qbtState.reason : null,
  }
}

function refresh() {
  appWindow.update(windowState())
  if (!tray) return
  tray.setToolTip(`feditracker — ${statusLine()}`)

  const paired = identity.mode === 'key'
  const items: MenuItemConstructorOptions[] = [
    {label: `feditracker ${app.getVersion()}`, enabled: false},
    {label: statusLine(), enabled: false},
  ]
  if (downloading > 0) items.push({label: `Downloading: ${downloading}`, enabled: false})
  switch (updateState.status) {
    case 'downloading':
      items.push({label: `Downloading version ${updateState.version}…`, enabled: false})
      break
    case 'ready':
      items.push({label: `Restart to update to ${updateState.version}`, click: () => void restartToUpdate()})
      break
    case 'installing':
      items.push({label: `Updating to ${updateState.version}…`, enabled: false})
      break
    case 'manual': {
      const {version} = updateState
      items.push({label: `Version ${version} is available…`, click: () => void offerUpdate(version)})
      break
    }
  }
  items.push(
    {type: 'separator'},
    paired
      ? {label: 'Search and downloads…', click: () => mainWindow.show()}
      : {label: 'Connect…', click: () => appWindow.show()},
    {label: 'Open downloads folder', click: () => void shell.openPath(settings.get().downloads)},
    {label: 'Choose folder…', click: () => void chooseFolder()},
    {label: 'Open the bot', click: () => void shell.openExternal(BOT_URL)},
    {
      label: `TV: ${settings.get().tv?.name ?? 'none'}`,
      submenu: [
        {label: 'Find TVs…', click: () => void chooseTv()},
        ...(settings.get().tv ? [{label: 'Stop using this TV', click: () => setTv(null)}] : []),
      ],
    },
    {type: 'separator'},
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: loginItem.isEnabled(),
      click: (item) => loginItem.set(item.checked, app.getPath('exe')),
    }
  )
  if (paired) items.push({label: 'Disconnect this Mac…', click: () => void confirmDisconnect()})
  items.push(
    {label: 'Show log', click: () => shell.showItemInFolder(logFile)},
    {type: 'separator'},
    {label: 'Quit', click: () => app.quit()}
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

/** qBittorrent first: the worker is given its address and password. */
async function startServices() {
  try {
    await qbittorrent.start()
  } catch (error) {
    qbtState = {status: 'failed', reason: (error as Error).message}
    log(`qBittorrent failed to start: ${(error as Error).message}`)
    refresh()
    return
  }
  // The router is asked to forward qBittorrent's port, so that peers can
  // connect in as well as out, and more of them are found.
  qbittorrent.setPreferences({upnp: true}).catch((error) => log(`could not turn on UPnP: ${error.message}`))
  worker.start()
}

/**
 * Looks for televisions and lets the user pick one. The first search on
 * macOS 15 and later makes the system ask for the Local Network privilege,
 * and may come back empty while it asks; the message says to try again.
 */
async function chooseTv() {
  let found: Awaited<ReturnType<typeof findRenderers>> = []
  try {
    found = await findRenderers()
  } catch (error) {
    log(`TV search failed: ${(error as Error).message}`)
  }
  log(`TV search: ${found.map((tv) => `${tv.name} at ${tv.location}`).join(', ') || 'nothing'}`)

  if (found.length === 0) {
    await dialog.showMessageBox({
      type: 'info',
      buttons: ['OK'],
      message: 'No TV found',
      detail:
        'Make sure the TV is on and on the same network as this Mac. If macOS asked about finding devices on ' +
        'your local network, allow it, then choose “Find TVs…” again.',
    })
    return
  }

  const {response} = await dialog.showMessageBox({
    type: 'question',
    buttons: [...found.map((tv) => tv.name), 'Cancel'],
    cancelId: found.length,
    message: 'Which TV should films play on?',
    detail: 'Then “Watch on TV” for a download plays it there from this Mac, even before it has finished.',
  })
  if (response < found.length) setTv(found[response])
}

function setTv(tv: Settings['tv']) {
  settings.set({tv})
  log(tv ? `TV is now ${tv.name} at ${tv.location}` : 'no TV')
  refresh()
  // The worker reads the television from its environment.
  if (qbtState.status === 'running') worker.restart()
}

/** New downloads go to the new folder; the ones already there stay where they are. */
async function chooseFolder() {
  const {canceled, filePaths} = await dialog.showOpenDialog({
    title: 'Where to save downloads',
    defaultPath: settings.get().downloads,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (canceled || !filePaths[0]) return
  settings.set({downloads: filePaths[0]})
  log(`downloads now go to ${filePaths[0]}`)
  worker.stop()
  await qbittorrent.stop()
  await startServices()
}

async function confirmDisconnect() {
  const {response} = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Disconnect', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Disconnect this Mac?',
    detail:
      'The bot will stop sending downloads to it, and everyone you shared it with will lose access. ' +
      'You can connect it again from the feditracker menu.',
  })
  if (response === 0) worker.send({type: 'disconnect'})
}

/**
 * When the app could not update itself, it is installed the same way as the
 * first time: the line goes to the clipboard.
 */
async function offerUpdate(version: string) {
  clipboard.writeText(INSTALL_LINE)
  await dialog.showMessageBox({
    type: 'info',
    buttons: ['OK'],
    message: `Version ${version} is out`,
    detail:
      'It installs with the same line in Terminal as the first time, and the line is already copied: ' +
      'open Terminal, paste it and press Return. Your downloads stay where they are.',
  })
}

/**
 * Run by CI on a real Mac: the packed app has to start qBittorrent, and the
 * worker inside it has to get as far as asking the server whose it is.
 */
async function runSmokeTest() {
  const fail = (reason: string) => {
    log(`SMOKE FAIL: ${reason}`)
    worker.stop()
    void qbittorrent.stop().finally(() => app.exit(1))
  }
  const timer = setTimeout(() => fail('timed out'), 180_000)
  try {
    // Twice: a profile qBittorrent has opened once reads its settings in a
    // way a new one does not, and up to 0.4.1 every start after the first
    // looked for qBittorrent on the wrong port.
    for (const start of ['first', 'second']) {
      const version = await qbittorrent.start()
      const prefs = await (await qbittorrent.api('/app/preferences')).json()
      log(`SMOKE: ${start} start, qBittorrent ${version}, web interface on ${prefs.web_ui_address}:${prefs.web_ui_port}`)
      if (prefs.web_ui_port !== qbittorrent.configuredPort) {
        throw new Error(`the ${start} start is on ${prefs.web_ui_port}, not on ${qbittorrent.configuredPort} as set`)
      }
      if (start === 'first') await qbittorrent.stop()
    }
  } catch (error) {
    return fail((error as Error).message)
  }
  streamPort = await freePort()
  worker.start()
  const waitForWorker = setInterval(() => {
    if (identity.mode === 'starting') return
    clearInterval(waitForWorker)
    clearTimeout(timer)
    if (identity.mode !== 'unpaired' || !identity.link?.startsWith('https://t.me/')) {
      return fail(`the worker answered ${JSON.stringify(identity)}`)
    }
    log(`SMOKE OK: the worker shows ${identity.link}`)
    worker.stop()
    void qbittorrent.stop().finally(() => app.exit(0))
  }, 500)
}

/**
 * Run by CI on a real Mac with the app copied to ~/Applications: it puts the
 * zip in its own place the way an update does and quits, and the version it
 * opens writes that it started and quits too.
 */
async function runUpdateSmokeTest(zip: string) {
  try {
    await updater.useZip(zip, app.getVersion())
    updater.install(() => {
      fs.writeFileSync(path.join(stateDir, UPDATE_SMOKE_FLAG), '')
      app.quit()
    })
    if (updater.current.status !== 'installing') throw new Error(JSON.stringify(updater.current))
  } catch (error) {
    log(`SMOKE UPDATE FAIL: ${(error as Error).message}`)
    app.exit(1)
  }
}

if (!smokeTest && updateSmokeTest < 0 && !app.requestSingleInstanceLock()) {
  // A second copy would start a second qBittorrent on the same profile.
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
  // The Dock icon, while the main window has one.
  app.on('activate', () => showWindow())

  app.whenReady().then(async () => {
    log(`feditracker ${app.getVersion()} starting`)
    if (smokeTest) return runSmokeTest()
    if (updateSmokeTest >= 0) return runUpdateSmokeTest(process.argv[updateSmokeTest + 1])

    // Tells an update that it worked, before anything else can go wrong.
    updater.started()
    const smokeFlag = path.join(stateDir, UPDATE_SMOKE_FLAG)
    if (fs.existsSync(smokeFlag)) {
      fs.rmSync(smokeFlag)
      log('SMOKE UPDATE OK: the new version started')
      return app.exit(0)
    }

    // A menu bar app: no Dock icon and no window to keep it alive.
    app.dock?.hide()
    setApplicationMenu()
    // Until 0.1.2 the app was FediTracker.app, and a LaunchAgent written then
    // names a path that is gone. Written again, it names this one.
    if (loginItem.isEnabled()) loginItem.set(true, app.getPath('exe'))
    tray = new Tray(path.join(process.resourcesPath, 'assets', 'trayTemplate.png'))
    refresh()

    // After sleep the worker asks for tasks at once rather than at its next
    // tick, and the torrents find their peers again.
    powerMonitor.on('resume', () => {
      log('woke up')
      worker.send({type: 'poll-now'})
      qbittorrent
        .api('/torrents/reannounce', {method: 'POST', body: new URLSearchParams({hashes: 'all'})})
        .catch(() => undefined)
    })

    streamPort = await freePort()
    await startServices()
    void updater.check()
    setInterval(() => void updater.check(), UPDATE_CHECK_MS)
    setInterval(installWhenIdle, 60_000)
  })

  let stopped = false
  app.on('before-quit', (event) => {
    if (stopped) return
    // qBittorrent is stopped before the app goes, so that it saves the list
    // of torrents rather than being killed halfway.
    event.preventDefault()
    worker.stop()
    void qbittorrent.stop().finally(() => {
      stopped = true
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    // The app lives in the menu bar; closing the window does not quit it.
  })
}
