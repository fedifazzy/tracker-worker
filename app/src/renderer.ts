import type {WindowState} from './window-state'

declare global {
  interface Window {
    feditracker: {
      onState(callback: (state: WindowState) => void): void
      connect(): void
      openBot(): void
      openMain(): void
    }
  }
}

const $ = (id: string) => document.getElementById(id) as HTMLElement

function render(state: WindowState) {
  const paired = state.mode === 'key'
  $('pair').hidden = paired || state.mode === 'starting'
  $('paired').hidden = !paired
  $('starting').hidden = state.mode !== 'starting'

  $('worker').textContent = state.workerId ?? ''
  $('owner').textContent = state.ownerName ?? 'unknown'
  $('downloads').textContent = state.downloads
  ;($('qr') as HTMLImageElement).src = state.qr ?? ''

  $('problem').hidden = !state.problem
  $('problem').textContent = state.problem ? `qBittorrent is not running: ${state.problem}` : ''
}

$('connect').addEventListener('click', () => window.feditracker.connect())
$('open-bot').addEventListener('click', () => window.feditracker.openBot())
$('open-main').addEventListener('click', () => window.feditracker.openMain())
window.feditracker.onState(render)
