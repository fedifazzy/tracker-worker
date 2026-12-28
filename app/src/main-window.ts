import {app, BrowserWindow, Menu, MenuItemConstructorOptions, nativeTheme, Session, session, shell} from 'electron'

type Options = {
  /** The server, such as https://api.fedifazzy.download. */
  origin: string
  /** This Mac's key, or null while it is not paired. Asked for every request. */
  key: () => string | null
  /** Something was asked of this Mac, so the worker should come for it now rather than in a few seconds. */
  onAsked: () => void
  /** "Show in Finder" for the download with this hash. */
  onReveal: (hash: string) => void
  log: (line: string) => void
}

/** Cookies and caches of the page, apart from the window that connects the Mac. */
const PARTITION = 'persist:feditracker'
const RETRY_MS = 10_000
/** A torrent's hash: 40 hex digits, or 64 for BitTorrent v2. */
const REVEAL = /^feditracker:\/\/reveal\/([0-9a-f]{40}|[0-9a-f]{64})$/i

const OFFLINE_PAGE = `<!doctype html><meta charset="utf-8"><title>feditracker</title>
<style>:root{color-scheme:light dark}body{margin:0;height:100vh;display:flex;align-items:center;
justify-content:center;text-align:center;font:15px/1.5 -apple-system,sans-serif;color:#8e8e93}</style>
<p>The feditracker server cannot be reached.<br>Trying again…</p>`

/**
 * Search and downloads: the Mini App from the server, in a window of its own
 * and in English. The page runs as any website would, sandboxed and without
 * Node, and reaches nothing but the server. Its requests to the API leave with
 * this Mac's key, added here, so the page never has the key, and the server
 * lets it act as the Mac's owner on this Mac alone.
 */
export class MainWindow {
  private window: BrowserWindow | null = null
  private retry: NodeJS.Timeout | null = null
  private session: Session | null = null

  constructor(private readonly options: Options) {}

  get isOpen(): boolean {
    return this.window !== null
  }

  private get url(): string {
    return `${this.options.origin}/app/?client=mac`
  }

  show(): void {
    if (this.window) {
      if (this.window.isMinimized()) this.window.restore()
      this.window.show()
      this.window.focus()
      return
    }

    // While the window is open the app is in the Dock and in ⌘-Tab, as any
    // app with a window is; it goes back to the menu bar alone when it closes.
    void app.dock?.show()

    const window = new BrowserWindow({
      width: 560,
      height: 760,
      minWidth: 420,
      minHeight: 480,
      title: 'feditracker',
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
      webPreferences: {
        session: this.prepareSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    })
    this.window = window
    const contents = window.webContents

    contents.setWindowOpenHandler(({url}) => {
      this.open(url)
      return {action: 'deny'}
    })
    contents.on('will-navigate', (event, url) => {
      if (url.startsWith(`${this.options.origin}/app/`)) return
      event.preventDefault()
      this.open(url)
    })
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      // -3 is a load that another one replaced.
      if (isMainFrame && code !== -3) this.offline(description)
    })
    contents.on('did-navigate', (_event, url, status) => {
      if (url.startsWith(this.options.origin) && status >= 500) this.offline(`HTTP ${status}`)
    })
    window.on('page-title-updated', (event) => event.preventDefault())
    window.once('ready-to-show', () => {
      window.show()
      window.focus()
    })
    window.on('closed', () => {
      this.window = null
      if (this.retry) clearTimeout(this.retry)
      this.retry = null
      app.dock?.hide()
    })

    void window.loadURL(this.url)
  }

  /** For a Mac that was disconnected, whose page would be refused from then on. */
  close(): void {
    this.window?.close()
  }

  /**
   * One session for the page, set up once: nothing but the server is reached,
   * the key goes on the API's requests, and the page may not ask for the
   * camera, notifications or anything else.
   */
  private prepareSession(): Session {
    if (this.session) return this.session
    const {origin, key, onAsked} = this.options
    const ses = session.fromPartition(PARTITION)

    // Telegram's script, which the page loads when it is in Telegram, is not
    // needed here; nor is anything else that is not the server.
    ses.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith(`${origin}/`) || details.url.startsWith('data:')
      callback({cancel: !allowed})
    })
    ses.webRequest.onBeforeSendHeaders({urls: [`${origin}/api/*`]}, (details, callback) => {
      const current = key()
      const requestHeaders = {...details.requestHeaders}
      if (current) requestHeaders.Authorization = `Bearer ${current}`
      callback({requestHeaders})
    })
    ses.webRequest.onCompleted({urls: [`${origin}/api/*`]}, (details) => {
      if (details.method !== 'GET' && details.statusCode < 400) onAsked()
    })
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)

    this.session = ses
    return ses
  }

  /** Links to trackers open in the browser; a download is shown in Finder. */
  private open(url: string): void {
    const reveal = REVEAL.exec(url)
    if (reveal) {
      this.options.onReveal(reveal[1].toLowerCase())
      return
    }
    if (url.startsWith('https://')) void shell.openExternal(url)
  }

  private offline(reason: string): void {
    this.options.log(`window: could not open ${this.url}: ${reason}`)
    if (!this.window || this.retry) return
    void this.window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OFFLINE_PAGE)}`)
    this.retry = setTimeout(() => {
      this.retry = null
      void this.window?.loadURL(this.url)
    }, RETRY_MS)
  }
}

/**
 * The menu at the top of the screen while a window is in front. Copy and
 * paste in the search box need it. ⌘Q closes the window instead of quitting:
 * quitting stops every download, and in a window ⌘Q is pressed out of habit.
 */
export function setApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'feditracker',
      submenu: [
        {role: 'about'},
        {type: 'separator'},
        {role: 'hide'},
        {role: 'hideOthers'},
        {role: 'unhide'},
        {type: 'separator'},
        {
          label: 'Close Window',
          accelerator: 'Command+Q',
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: (_item, window) => window?.close(),
        },
        {label: 'Quit feditracker and stop downloading', click: () => app.quit()},
      ],
    },
    {label: 'File', submenu: [{role: 'close'}]},
    {role: 'editMenu'},
    {
      label: 'View',
      submenu: [{role: 'reload'}, {type: 'separator'}, {role: 'resetZoom'}, {role: 'zoomIn'}, {role: 'zoomOut'}],
    },
    {role: 'windowMenu'},
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
