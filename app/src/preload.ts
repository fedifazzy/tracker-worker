import {contextBridge, ipcRenderer} from 'electron'
import type {WindowState} from './window-state'

// The page gets these three and nothing else of Node or Electron.
contextBridge.exposeInMainWorld('feditracker', {
  onState: (callback: (state: WindowState) => void) => ipcRenderer.on('state', (_event, state) => callback(state)),
  connect: () => ipcRenderer.send('connect'),
  openBot: () => ipcRenderer.send('open-bot'),
})
