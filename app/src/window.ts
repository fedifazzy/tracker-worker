import {app, BrowserWindow, ipcMain} from 'electron'
import type {WindowState} from './window-state'

type Options = {
  html: string
  preload: string
  onConnect: () => void
  onOpenBot: () => void
  onOpenMain: () => void
}

/** The one window: how to connect the computer, and whose it is once it is. */
export class AppWindow {
  private window: BrowserWindow | null = null
  private state: WindowState | null = null

  constructor(private readonly options: Options) {
    ipcMain.on('connect', () => options.onConnect())
    ipcMain.on('open-bot', () => options.onOpenBot())
    ipcMain.on('open-main', () => options.onOpenMain())
  }

  show(): void {
    // An app without a Dock icon is not brought forward by showing a window.
    app.focus({steal: true})
    if (this.window) {
      this.window.show()
      this.window.focus()
      return
    }
    const window = new BrowserWindow({
      width: 420,
      height: 520,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      title: 'feditracker',
      show: false,
      webPreferences: {preload: this.options.preload, sandbox: true, contextIsolation: true},
    })
    this.window = window
    window.on('closed', () => {
      this.window = null
    })
    window.webContents.on('did-finish-load', () => this.push())
    window.once('ready-to-show', () => {
      window.show()
      window.focus()
    })
    void window.loadFile(this.options.html)
  }

  close(): void {
    this.window?.close()
  }

  update(state: WindowState): void {
    this.state = state
    this.push()
  }

  private push(): void {
    if (this.window && this.state) this.window.webContents.send('state', this.state)
  }
}
