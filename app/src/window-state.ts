/** What the window shows. Shared by the main process, the preload and the page. */
export type WindowState = {
  mode: 'starting' | 'key' | 'legacy' | 'unpaired'
  workerId: string | null
  ownerName: string | null
  /** The bot link with this computer's key hash in it; null once paired. */
  link: string | null
  /** The same link as a QR code, for a phone. */
  qr: string | null
  downloads: string
  /** Set when qBittorrent is not running, with the reason. */
  problem: string | null
}
