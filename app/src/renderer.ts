import type {WindowState} from './window-state'

declare global {
  interface Window {
    feditracker: {
      onState(callback: (state: WindowState) => void): void
      connect(): void
      openBot(): void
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
  $('owner').textContent = state.ownerName ?? 'неизвестно'
  $('downloads').textContent = state.downloads
  ;($('qr') as HTMLImageElement).src = state.qr ?? ''

  $('problem').hidden = !state.problem
  $('problem').textContent = state.problem ? `qBittorrent не работает: ${state.problem}` : ''
}

$('connect').addEventListener('click', () => window.feditracker.connect())
$('open-bot').addEventListener('click', () => window.feditracker.openBot())
window.feditracker.onState(render)
