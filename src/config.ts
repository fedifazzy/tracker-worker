import path from 'path'
import fs from 'fs'

type Config = {
  [K in (typeof AppConfig.fields)[number]]: string
}

/** Where the bot's server is, unless a worker is pointed somewhere else. */
const DEFAULT_TRACKER_API_URL = 'https://api.fedifazzy.download/worker'

class AppConfig {
  static readonly fields = [
    'TRACKER_API_URL',
    'S3_BUCKET',
    'S3_ACCESS_KEY',
    'S3_SECRET',
    'S3_REGION',
    // The name a worker from before keys goes by. A new worker needs none: it
    // is named after the computer when it is paired.
    'WORKER_ID',
    // The name to pair under, if not the computer's own.
    'WORKER_NAME',
    // Where the key lives. It has to survive an update of the worker.
    'STATE_DIR',
    // Set to 1 by the macOS app, which runs the worker as a process of its own.
    'FEDITRACKER_APP',
    // Where the torrent client puts downloads; the app checks it before a download.
    'DOWNLOADS_DIR',
    'STREAM_PORT',
    'TORRENT_CLIENT',
    // Where qBittorrent's web interface listens, if not on 127.0.0.1:8080.
    'QBT_URL',
    'QBT_USERNAME',
    'QBT_PASSWORD',
    'SEQUENTIAL_DOWNLOAD',
    'STREAM_HOST',
    'DLNA_RENDERER_URL',
    // The renderer's identity, so that it can be found again when its address moves.
    'DLNA_RENDERER_UDN',
  ] as const

  private readonly envPath = path.resolve(__dirname, '../.env')

  private container: Config

  constructor() {
    this.init()
  }

  private init(): void {
    require('dotenv').config({path: this.envPath})
    this.container = AppConfig.fields.reduce((acc, field) => {
      acc[field] = process.env[field]
      return acc
    }, {} as Config)
    this.container.TRACKER_API_URL ||= DEFAULT_TRACKER_API_URL
  }

  /**
   * Transmission runs its completion script with an empty environment, so the
   * script reads the settings from a file next to it instead.
   */
  shareWithDoneScript(): void {
    // In the app the worker sits inside a signed bundle that must not be
    // written to, and no completion script runs: completion-watcher.ts does.
    if (process.env.TR_APP_VERSION || this.container.FEDITRACKER_APP === '1') {
      return
    }
    fs.writeFileSync(
      this.envPath,
      Object.entries(this.container)
        .map(([key, value]) => `${key}=${value || ''}`)
        .join('\n'),
      {
        mode: 0o777,
      }
    )
  }

  get value(): Config {
    return this.container
  }
}

const configInstance = new AppConfig()

export const shareConfigWithDoneScript = () => configInstance.shareWithDoneScript()

export const appConfig = configInstance.value

/** Running inside the macOS app rather than in Docker. */
export const isApp = appConfig.FEDITRACKER_APP === '1'
